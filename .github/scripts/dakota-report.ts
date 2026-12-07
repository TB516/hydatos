import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { getOctokit, context as actionContext } from '@actions/github';
import type * as actionsCore from '@actions/core';

const execFileAsync = promisify(execFile);

type ScriptInputs = {
  github: ReturnType<typeof getOctokit>;
  context: typeof actionContext;
  core: typeof actionsCore;
};

const UPSTREAM = { owner: 'projectbluefin', repo: 'dakota' };
const DAKOTA_PATH = 'elements/dakota.bst';
const MARKER = '<!-- dakota-report -->';
const UNAVAILABLE_MESSAGE = 'Dakota impact summary unavailable; the next dependency update run will retry.';
const MAX_COMMIT_LOOKUPS = 25;

function parseGraphOutput(output: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of output.trim().split('\n')) {
    if (!line) continue;
    const [name, key] = line.split('\t');
    if (name && key) map.set(name, key);
  }
  return map;
}

function extractDakotaRef(contents: string): string {
  const match = contents.match(/^  ref: ([a-f0-9]{40})$/m);
  if (!match) throw new Error(`Dakota commit ref not found in ${DAKOTA_PATH}`);
  return match[1];
}

function extractGtkLayerShellSource(contents: string): { tag: string; ref: string } | undefined {
  const tag = contents.match(/gtk4-layer-shell\/archive\/refs\/tags\/(v[^/\s]+)\.tar\.gz/)?.[1];
  const ref = contents.match(/^  ref: ([a-f0-9]{64})$/m)?.[1];
  return tag && ref ? { tag, ref } : undefined;
}

function extractElementVersion(contents: string): string | undefined {
  // Check explicit release-like track tags (skip rolling branches like main/master/testing).
  const track = contents.match(/^\s+track:\s*['"]?([^\s'"]+)['"]?$/m)?.[1];
  if (track && /\d/.test(track) && !track.includes('*')) {
    return track;
  }

  // Check git_repo tag-style refs (e.g. freedesktop-sdk-26.08.4-0-g... or 51.1-36-g...).
  const gitRef = contents.match(/^\s+ref:\s*['"]?([^\s'"]+-g[a-f0-9]+)['"]?$/m)?.[1];
  if (gitRef) {
    return gitRef
      .replace(/^freedesktop-sdk-/, '')
      .replace(/-0-g[a-f0-9]+$/, '');
  }

  // Check tarball/download URL version patterns (e.g. tailscale_1.104.7_amd64.tgz, v1.3.0.tar.gz).
  const url = contents.match(/^\s+url:\s*(\S+)$/m)?.[1];
  if (url) {
    const tagged = url.match(/\/(?:v|tags\/v?|download\/v?)(\d+\.\d+[^/\s]*?)(?:\.tar\.|\.tgz|\/|$)/i);
    if (tagged) return tagged[1];

    const underscored = url.match(/[_-]v?(\d+\.\d+(?:\.\d+)*(?:-[0-9a-zA-Z.]+)?)(?:[_-](?:amd64|x86_64|linux)|\.tar\.|\.tgz)/i);
    if (underscored) return underscored[1];
  }

  return undefined;
}

function extractGitRef(contents: string): string | undefined {
  return contents.match(/^  ref:\s*['"]?([^\s'"]+)['"]?$/m)?.[1];
}

function shortCommit(ref: string): string {
  const match = ref.match(/-g([a-f0-9]+)$/);
  return match ? match[1] : ref;
}

function firstLine(message: string): string {
  return message.split('\n', 1)[0].trim();
}

function labelForElement(path: string): string {
  return path.replace(/^elements\/(?:bluefin|core|gnomeos-deps)\//, '').replace(/\.bst$/, '');
}

async function readRepoFile(
  github: ReturnType<typeof getOctokit>,
  target: { owner: string; repo: string },
  path: string,
  ref: string,
): Promise<{ content: string; sha: string } | undefined> {
  try {
    const { data } = await github.rest.repos.getContent({ ...target, path, ref });
    if (Array.isArray(data) || data.type !== 'file') return undefined;
    return {
      content: Buffer.from(data.content, 'base64').toString('utf8'),
      sha: data.sha,
    };
  } catch {
    return undefined;
  }
}

function sanitizedBstEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR', 'USER', 'BST_IMAGE']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

async function loadGraphAtCommit(sha: string): Promise<Map<string, string>> {
  await execFileAsync('git', ['fetch', '--no-tags', '--depth=1', 'origin', sha], {
    maxBuffer: 4 * 1024 * 1024,
  });

  const dir = mkdtempSync(join(tmpdir(), 'hydatos-graph-'));
  try {
    await execFileAsync('git', ['worktree', 'add', '--detach', dir, sha], {
      maxBuffer: 4 * 1024 * 1024,
    });
    const { stdout } = await execFileAsync(
      join(dir, 'scripts/bst'),
      ['show', '--deps', 'all', '--format', '%{name}\t%{full-key}', 'oci/image.bst'],
      {
        encoding: 'utf8',
        env: sanitizedBstEnv(),
        maxBuffer: 32 * 1024 * 1024,
      },
    );
    return parseGraphOutput(stdout);
  } finally {
    try {
      await execFileAsync('git', ['worktree', 'remove', '--force', dir], {
        maxBuffer: 4 * 1024 * 1024,
      });
    } catch {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** Verify elements/niri/gtk4-layer-shell-gir.bst stays version-matched to Dakota. */
export async function checkGtk4LayerShellSync({ github, core }: Pick<ScriptInputs, 'github' | 'core'>) {
  const dakotaRef = extractDakotaRef(readFileSync(DAKOTA_PATH, 'utf8'));
  const local = extractGtkLayerShellSource(readFileSync('elements/niri/gtk4-layer-shell-gir.bst', 'utf8'));

  if (!local) {
    throw new Error('Could not parse gtk4-layer-shell version/ref in elements/niri/gtk4-layer-shell-gir.bst');
  }

  const upstreamFile = await readRepoFile(github, UPSTREAM, 'elements/bluefin/gtk4-layer-shell.bst', dakotaRef);
  if (!upstreamFile) {
    core.warning('Could not read elements/bluefin/gtk4-layer-shell.bst from Dakota; skipping version sync check.');
    return { inSync: true, localTag: local.tag, upstreamTag: local.tag };
  }

  const upstream = extractGtkLayerShellSource(upstreamFile.content);
  if (!upstream) {
    core.warning('Could not parse version in Dakota bluefin/gtk4-layer-shell.bst; skipping version sync check.');
    return { inSync: true, localTag: local.tag, upstreamTag: local.tag };
  }

  const inSync = local.tag === upstream.tag && local.ref === upstream.ref;
  if (!inSync) {
    core.setFailed(
      `elements/niri/gtk4-layer-shell-gir.bst (${local.tag}) does not match Dakota's bluefin/gtk4-layer-shell.bst (${upstream.tag}). Sync it before merging.`,
    );
  } else {
    core.info(`gtk4-layer-shell-gir.bst matches Dakota (${local.tag}).`);
  }

  return { inSync, localTag: local.tag, upstreamTag: upstream.tag };
}

/** Build the markdown summary for a Dakota pin update given its base and head BuildStream graphs. */
export async function summarizeDakotaChange({
  github,
  oldSha,
  newSha,
  baseGraph,
  headGraph,
  localGirRaw,
}: {
  github: ReturnType<typeof getOctokit>;
  oldSha: string;
  newSha: string;
  baseGraph: Map<string, string>;
  headGraph: Map<string, string>;
  localGirRaw?: string;
}): Promise<string> {
  const allElements = new Set([...baseGraph.keys(), ...headGraph.keys()]);
  const changedElements = new Set<string>();

  for (const name of allElements) {
    if (baseGraph.get(name) !== headGraph.get(name)) {
      changedElements.add(name);
    }
  }

  const graphDakotaFiles = new Set<string>();
  const graphElementNames = new Set<string>();
  for (const name of allElements) {
    if (!name.startsWith('dakota.bst:')) continue;
    const rest = name.slice('dakota.bst:'.length);
    if (!rest.includes(':')) {
      graphDakotaFiles.add(`elements/${rest}`);
      graphElementNames.add(labelForElement(`elements/${rest}`));
    }
  }

  const { data: comparison } = await github.rest.repos.compareCommits({
    ...UPSTREAM,
    base: oldSha,
    head: newSha,
  });
  const compareUrl = `https://github.com/${UPSTREAM.owner}/${UPSTREAM.repo}/compare/${oldSha.slice(0, 12)}...${newSha.slice(0, 12)}`;
  const changedFiles = (comparison.files ?? []).map(file => file.filename);
  const totalCommits = comparison.total_commits;

  if (changedElements.size === 0) {
    return [
      '**No Hydatos elements affected** (only unrelated Dakota changes such as Bluefin extensions, Homebrew, gaming, or CI).',
      '',
      `${totalCommits} unrelated commit${totalCommits === 1 ? '' : 's'} omitted · [Full comparison](${compareUrl}).`,
    ].join('\n');
  }

  const isRelevantDakotaFile = (filename: string): boolean => {
    if (graphDakotaFiles.has(filename)) return true;
    if (filename === 'elements/gnome-build-meta.bst' || filename === 'elements/freedesktop-sdk.bst') return true;
    if (filename.startsWith('patches/gnome-build-meta/')) return true;
    if (filename.startsWith('patches/freedesktop-sdk/') || filename.startsWith('patches/freedesktop-sdk-dakota/')) return true;
    if (filename === 'project.conf' || filename.startsWith('include/')) return true;
    const patchDir = filename.match(/^patches\/([^/]+)\//)?.[1];
    if (patchDir && graphElementNames.has(patchDir)) return true;
    return false;
  };

  const body: string[] = [];

  // 1. Base runtime junctions (GNOME + freedesktop-sdk).
  const baseUpdates: string[] = [];
  for (const base of [
    {
      label: 'gnome-build-meta',
      file: 'elements/gnome-build-meta.bst',
      repoUrl: 'https://gitlab.gnome.org/GNOME/gnome-build-meta',
    },
    {
      label: 'freedesktop-sdk',
      file: 'elements/freedesktop-sdk.bst',
      repoUrl: 'https://gitlab.com/freedesktop-sdk/freedesktop-sdk',
    },
  ]) {
    if (!changedFiles.includes(base.file)) continue;
    const [beforeFile, afterFile] = await Promise.all([
      readRepoFile(github, UPSTREAM, base.file, oldSha),
      readRepoFile(github, UPSTREAM, base.file, newSha),
    ]);
    const beforeRaw = beforeFile?.content;
    const afterRaw = afterFile?.content;
    const beforeRef = beforeRaw ? extractGitRef(beforeRaw) : undefined;
    const afterRef = afterRaw ? extractGitRef(afterRaw) : undefined;
    if (beforeRef && afterRef && beforeRef !== afterRef) {
      const beforeVer = extractElementVersion(beforeRaw!) ?? shortCommit(beforeRef).slice(0, 10);
      const afterVer = extractElementVersion(afterRaw!) ?? shortCommit(afterRef).slice(0, 10);
      const url = `${base.repoUrl}/-/compare/${shortCommit(beforeRef)}...${shortCommit(afterRef)}`;
      baseUpdates.push(`- **${base.label}**: \`${beforeVer}\` → \`${afterVer}\` ([compare](${url}))`);
    }
  }

  if (baseUpdates.length > 0) {
    body.push('**Base runtime updates:**', ...baseUpdates, '');
  }

  // 2. Direct Dakota package version bumps inside Hydatos's graph.
  const packageUpdates: string[] = [];
  const bumpedFiles = new Set<string>();
  const relevantChangedElements = changedFiles.filter(
    file => graphDakotaFiles.has(file) && changedElements.has(`dakota.bst:${file.slice('elements/'.length)}`),
  );

  for (const file of relevantChangedElements) {
    const [beforeFile, afterFile] = await Promise.all([
      readRepoFile(github, UPSTREAM, file, oldSha),
      readRepoFile(github, UPSTREAM, file, newSha),
    ]);
    const beforeRaw = beforeFile?.content;
    const afterRaw = afterFile?.content;
    const beforeVer = beforeRaw ? extractElementVersion(beforeRaw) : undefined;
    const afterVer = afterRaw ? extractElementVersion(afterRaw) : undefined;
    const name = labelForElement(file);

    if (beforeVer && afterVer && beforeVer !== afterVer) {
      packageUpdates.push(`- **${name}**: \`${beforeVer}\` → \`${afterVer}\``);
      bumpedFiles.add(file);
    } else {
      packageUpdates.push(`- **${name}**: recipe updated`);
    }
  }

  if (packageUpdates.length > 0) {
    body.push('**Changed Dakota packages used by Hydatos:**', ...packageUpdates, '');
  }

  // 3. Relevant Dakota commit titles (for patches/configs/non-version changes).
  const relevantCommits: string[] = [];
  for (const entry of comparison.commits.slice(0, MAX_COMMIT_LOOKUPS)) {
    const { data: detail } = await github.rest.repos.getCommit({ ...UPSTREAM, ref: entry.sha });
    const files = (detail.files ?? []).map(file => file.filename);
    const nonVersionRelevant = files.filter(isRelevantDakotaFile).filter(file => !bumpedFiles.has(file));

    if (nonVersionRelevant.length > 0) {
      relevantCommits.push(`- ${firstLine(entry.commit.message)} (\`${entry.sha.slice(0, 7)}\`)`);
    }
  }

  if (relevantCommits.length > 0) {
    body.push('**Other Hydatos-relevant Dakota changes:**', ...relevantCommits, '');
  }

  // 4. Fallback if cache keys changed via an indirect file we didn't match above.
  if (baseUpdates.length === 0 && packageUpdates.length === 0 && relevantCommits.length === 0) {
    const topChanged = [...changedElements]
      .filter(name => name.startsWith('dakota.bst:'))
      .sort()
      .slice(0, 12);
    body.push(
      `**Hydatos elements rebuilt (${changedElements.size} total):**`,
      ...topChanged.map(name => `- \`${name}\``),
      '',
    );
  }

  // 5. Coupled-component callouts.
  const callouts: string[] = [];
  const localGir = localGirRaw ? extractGtkLayerShellSource(localGirRaw) : undefined;
  const upstreamGtkFile = await readRepoFile(github, UPSTREAM, 'elements/bluefin/gtk4-layer-shell.bst', newSha);
  const upstreamGtk = upstreamGtkFile ? extractGtkLayerShellSource(upstreamGtkFile.content) : undefined;

  if (localGir && upstreamGtk) {
    if (localGir.tag !== upstreamGtk.tag || localGir.ref !== upstreamGtk.ref) {
      callouts.push(
        `- **Action needed:** \`gtk4-layer-shell\` moved to \`${upstreamGtk.tag}\` in Dakota while \`elements/niri/gtk4-layer-shell-gir.bst\` is still on \`${localGir.tag}\`.`,
      );
    } else {
      callouts.push(`- \`gtk4-layer-shell-gir.bst\`: in sync (\`${localGir.tag}\`).`);
    }
  }

  if (changedElements.has('dakota.bst:gnome-build-meta.bst:core/gnome-disk-utility.bst')) {
    callouts.push('- **Note:** `gnome-disk-utility` changed — check `elements/core/disks.bst` runtime dependencies if needed.');
  }

  // Reaching this point means BuildStream loaded the patched Dakota junction without error.
  callouts.push('- Local Dakota patches (`patches/dakota/*`) applied cleanly.');
  body.push('**Checks:**', ...callouts);

  const footer: string[] = [];
  if (comparison.commits.length > MAX_COMMIT_LOOKUPS) {
    footer.push(`Inspected first ${MAX_COMMIT_LOOKUPS} of ${totalCommits} commits`);
  } else if (totalCommits > 0) {
    footer.push(`${totalCommits} total Dakota commit${totalCommits === 1 ? '' : 's'} in range`);
  }
  footer.push(`[Full comparison](${compareUrl})`);
  body.push('', `${footer.join(' · ')}.`);

  return body.join('\n');
}

/** Add Hydatos impact summaries to open Renovate PRs that update elements/dakota.bst. */
export default async function report({ github, context, core }: ScriptInputs) {
  const repo = context.repo;
  const botLogin = process.env.BOT_LOGIN;

  if (!botLogin) {
    throw new Error('BOT_LOGIN is not set');
  }

  const pulls = await github.paginate(github.rest.pulls.list, { ...repo, state: 'open' });

  for (const pull of pulls) {
    if (!pull.head.ref.startsWith('renovate/')) continue;
    if (pull.head.repo?.full_name !== `${repo.owner}/${repo.repo}`) continue;

    const pullRequest = { ...repo, pull_number: pull.number };
    const files = await github.paginate(github.rest.pulls.listFiles, pullRequest);

    if (!files.some(file => file.filename === DAKOTA_PATH)) continue;

    const issue = { ...repo, issue_number: pull.number };
    const comments = await github.paginate(github.rest.issues.listComments, issue);
    const existing = comments.find(
      comment => comment.user?.login === botLogin && comment.body?.startsWith(MARKER),
    );

    let headSha = pull.head.sha;
    let syncedNote: string | undefined;

    try {
      const [baseDakotaFile, headDakotaFile, localGirFile] = await Promise.all([
        readRepoFile(github, repo, DAKOTA_PATH, pull.base.sha),
        readRepoFile(github, repo, DAKOTA_PATH, headSha),
        readRepoFile(github, repo, 'elements/niri/gtk4-layer-shell-gir.bst', headSha),
      ]);

      if (!baseDakotaFile || !headDakotaFile) {
        throw new Error('Could not read elements/dakota.bst from base or head');
      }

      const oldSha = extractDakotaRef(baseDakotaFile.content);
      const newSha = extractDakotaRef(headDakotaFile.content);
      if (oldSha === newSha) continue;

      // Sync gtk4-layer-shell-gir.bst directly onto the Dakota PR branch so both land atomically.
      let localGirRaw = localGirFile?.content;
      if (localGirFile) {
        const localGir = extractGtkLayerShellSource(localGirFile.content);
        const upstreamGtkFile = await readRepoFile(
          github,
          UPSTREAM,
          'elements/bluefin/gtk4-layer-shell.bst',
          newSha,
        );
        const upstreamGtk = upstreamGtkFile
          ? extractGtkLayerShellSource(upstreamGtkFile.content)
          : undefined;

        if (
          localGir
          && upstreamGtk
          && (localGir.tag !== upstreamGtk.tag || localGir.ref !== upstreamGtk.ref)
        ) {
          const updatedGir = localGirFile.content
            .replace(
              `gtk4-layer-shell/archive/refs/tags/${localGir.tag}.tar.gz`,
              `gtk4-layer-shell/archive/refs/tags/${upstreamGtk.tag}.tar.gz`,
            )
            .replace(`  ref: ${localGir.ref}`, `  ref: ${upstreamGtk.ref}`);

          const { data: committed } = await github.rest.repos.createOrUpdateFileContents({
            ...repo,
            path: 'elements/niri/gtk4-layer-shell-gir.bst',
            branch: pull.head.ref,
            sha: localGirFile.sha,
            message: `Sync gtk4-layer-shell-gir to ${upstreamGtk.tag}`,
            content: Buffer.from(updatedGir).toString('base64'),
          });

          if (committed.commit.sha) {
            headSha = committed.commit.sha;
          }
          localGirRaw = updatedGir;
          syncedNote = `Synced \`elements/niri/gtk4-layer-shell-gir.bst\` (\`${localGir.tag}\` → \`${upstreamGtk.tag}\`) onto this PR branch to match Dakota.`;
          core.info(`PR #${pull.number}: synced gtk4-layer-shell-gir.bst to ${upstreamGtk.tag}`);
        }
      }

      const revision = `For PR revision \`${headSha.slice(0, 12)}\`.`;

      // Skip expensive BuildStream graph resolution if this PR revision already has a full report.
      if (existing?.body?.includes(revision) && !existing.body.includes(UNAVAILABLE_MESSAGE)) {
        continue;
      }

      const baseGraph = await loadGraphAtCommit(pull.base.sha);
      const headGraph = await loadGraphAtCommit(headSha);
      const summary = await summarizeDakotaChange({
        github,
        oldSha,
        newSha,
        baseGraph,
        headGraph,
        localGirRaw,
      });

      const sections = [MARKER, '## Dakota update', revision];
      if (syncedNote) sections.push(`> ${syncedNote}`);
      sections.push(summary);

      const body = sections.join('\n\n');
      const { data: current } = await github.rest.pulls.get(pullRequest);

      if (current.state !== 'open' || current.head.sha !== headSha) continue;

      if (!existing) {
        await github.rest.issues.createComment({ ...issue, body });
        continue;
      }

      if (existing.body === body) continue;

      await github.rest.issues.updateComment({ ...repo, comment_id: existing.id, body });
    } catch (error) {
      core.warning(`Dakota report for PR #${pull.number}: ${String(error)}`);
      const revision = `For PR revision \`${headSha.slice(0, 12)}\`.`;

      if (existing?.body?.includes(revision)) continue;

      const body = [
        MARKER,
        '## Dakota update',
        revision,
        UNAVAILABLE_MESSAGE,
      ].join('\n\n');
      const { data: current } = await github.rest.pulls.get(pullRequest);

      if (current.state !== 'open' || current.head.sha !== headSha) continue;

      if (!existing) {
        await github.rest.issues.createComment({ ...issue, body });
        continue;
      }

      if (existing.body === body) continue;

      await github.rest.issues.updateComment({ ...repo, comment_id: existing.id, body });
    }
  }
}
