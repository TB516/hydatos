import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import type * as actionsCore from '@actions/core';

type ScriptInputs = {
  core: typeof actionsCore;
};

/** Compute the next UTC YYYYMMDD.N version from GHCR tags and write it to include/image.yml. */
export default async function setImageVersion({ core }: ScriptInputs) {
  const imageFile = 'include/image.yml';
  const contents = readFileSync(imageFile, 'utf8');
  const repoMatch = contents.match(/^  image-repository: (\S+)$/m);

  if (!repoMatch) {
    throw new Error(`image-repository not found in ${imageFile}`);
  }

  const imageRepository = repoMatch[1];
  const imageName = imageRepository.replace(/^ghcr\.io\//, '');
  const buildEpoch = Math.floor(Date.now() / 1000);
  const buildDate = new Date(buildEpoch * 1000).toISOString().slice(0, 10).replaceAll('-', '');

  const credentials = process.env.REGISTRY_CREDENTIALS;

  if (!credentials) {
    throw new Error('REGISTRY_CREDENTIALS is not set');
  }

  let buildNumber = 1;

  try {
    const raw = execFileSync(
      'skopeo',
      ['list-tags', '--creds', credentials, `docker://ghcr.io/${imageName}`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const { Tags = [] } = JSON.parse(raw) as { Tags?: string[] };
    const prefix = `${buildDate}.`;
    const existing = Tags
      .filter(tag => tag.startsWith(prefix))
      .map(tag => Number(tag.slice(prefix.length)))
      .filter(Number.isInteger);

    if (existing.length > 0) {
      buildNumber = Math.max(...existing) + 1;
    }
  } catch (error) {
    const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr) : String(error);

    if (!/name unknown/i.test(stderr)) {
      throw new Error(`skopeo list-tags failed: ${stderr.trim()}`);
    }
  }

  const imageVersion = `${buildDate}.${buildNumber}`;
  const updated = contents.replace(
    /^  image-version:.*$/m,
    `  image-version: '${imageVersion}'`,
  );

  if (updated === contents && !contents.includes(`  image-version: '${imageVersion}'`)) {
    throw new Error(`image-version not found in ${imageFile}`);
  }

  writeFileSync(imageFile, updated);
  core.exportVariable('IMAGE_NAME', imageName);
  core.exportVariable('BUILD_EPOCH', String(buildEpoch));
  core.exportVariable('IMAGE_VERSION', imageVersion);
  core.setOutput('version', imageVersion);
  core.info(`Building ${imageVersion}`);
}
