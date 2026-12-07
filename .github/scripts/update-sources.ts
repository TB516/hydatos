import { execFile, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import type { getOctokit, context as actionContext } from '@actions/github';
import type * as actionsCore from '@actions/core';

const execFileAsync = promisify(execFile);

type ScriptInputs = {
  github: ReturnType<typeof getOctokit>;
  context: typeof actionContext;
  core: typeof actionsCore;
};

type ReleaseInfo = {
  version: string;
  url?: string;
  notes?: string;
};

type TrackedGitPackage = {
  kind: 'git';
  name: string;
  element: string;
  owner: string;
  repo: string;
  note?: string;
};

type TrackedTarPackage = {
  kind: 'nodejs' | 'pnpm';
  name: string;
  element: string;
  owner: string;
  repo: string;
};

type TrackedPackage = TrackedGitPackage | TrackedTarPackage;

const PACKAGES: TrackedPackage[] = [
  {
    kind: 'git',
    name: 'niri',
    element: 'niri/niri.bst',
    owner: 'niri-wm',
    repo: 'niri',
    note: 'Check whether this release supports freedesktop-sdk\'s `libdisplay-info` 0.4 so `elements/niri/libdisplay-info-0.3.bst` can be removed.',
  },
  {
    kind: 'git',
    name: 'hydatos-shell',
    element: 'niri/hydatos-shell.bst',
    owner: 'TB516',
    repo: 'hydatos-desktop',
  },
  {
    kind: 'git',
    name: 'greetd',
    element: 'niri/greetd.bst',
    owner: 'kennylevinsen',
    repo: 'greetd',
  },
  {
    kind: 'git',
    name: 'regreet',
    element: 'niri/regreet.bst',
    owner: 'rharish101',
    repo: 'ReGreet',
  },
  {
    kind: 'git',
    name: 'wl-clip-persist',
    element: 'niri/wl-clip-persist.bst',
    owner: 'Linus789',
    repo: 'wl-clip-persist',
  },
  {
    kind: 'nodejs',
    name: 'nodejs',
    element: 'niri/nodejs.bst',
    owner: 'nodejs',
    repo: 'node',
  },
  {
    kind: 'pnpm',
    name: 'pnpm',
    element: 'niri/pnpm.bst',
    owner: 'pnpm',
    repo: 'pnpm',
  },
];

const STABLE_VERSION = /^v?(\d+(?:\.\d+)+)$/;
const REVIEWER = 'TB516';

function parseVersionTuple(tag: string): number[] | undefined {
  const match = tag.match(STABLE_VERSION);
  if (!match) return undefined;
  return match[1].split('.').map(Number);
}

function compareVersions(a: string, b: string): number {
  const ta = parseVersionTuple(a);
  const tb = parseVersionTuple(b);
  if (!ta || !tb) return a.localeCompare(b);

  const length = Math.max(ta.length, tb.length);
  for (let i = 0; i < length; i++) {
    const diff = (ta[i] ?? 0) - (tb[i] ?? 0);
    if (diff !== 0) return diff;
  }

  return 0;
}

function trimNotes(body: string, maxLines = 40): string {
  const lines = body.trim().split('\n');
  if (lines.length <= maxLines) return lines.join('\n');
  return [...lines.slice(0, maxLines), '', '*(truncated — see full release notes)*'].join('\n');
}

async function runAsync(
  command: string,
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<string> {
  const { stdout } = await execFileAsync(command, args, {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
    maxBuffer: 32 * 1024 * 1024,
  });
  return stdout;
}

function run(command: string, args: string[], extraEnv: Record<string, string> = {}): string {
  return execFileSync(command, args, {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function git(args: string[]): string {
  return run('git', args);
}

function gitPush(branch: string, token: string): void {
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  try {
    execFileSync(
      'git',
      [
        '-c',
        `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`,
        'push',
        '--force',
        'origin',
        `HEAD:refs/heads/${branch}`,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.replaceAll(basic, '***').replaceAll(token, '***'));
  }
}

function readCurrentVersion(pkg: TrackedPackage, contents: string): string {
  if (pkg.kind === 'git') {
    const match = contents.match(/^  track: (\S+)$/m);
    if (!match) throw new Error(`track not found in elements/${pkg.element}`);
    return match[1];
  }

  if (pkg.kind === 'nodejs') {
    const match = contents.match(/url: nodejs:(v\d+\.\d+\.\d+)\/node-\1-linux-x64\.tar\.xz/);
    if (!match) throw new Error(`Node.js version URL not found in elements/${pkg.element}`);
    return match[1];
  }

  const match = contents.match(/url: github:pnpm\/pnpm\/releases\/download\/(v\d+\.\d+\.\d+)\/pnpm-linux-x64\.tar\.gz/);
  if (!match) throw new Error(`pnpm version URL not found in elements/${pkg.element}`);
  return match[1];
}

function rewriteVersion(pkg: TrackedPackage, contents: string, current: string, next: string): string {
  if (pkg.kind === 'git') {
    return contents.replace(`  track: ${current}\n`, `  track: ${next}\n`);
  }

  if (pkg.kind === 'nodejs') {
    return contents.replace(
      `url: nodejs:${current}/node-${current}-linux-x64.tar.xz`,
      `url: nodejs:${next}/node-${next}-linux-x64.tar.xz`,
    );
  }

  return contents.replace(
    `url: github:pnpm/pnpm/releases/download/${current}/pnpm-linux-x64.tar.gz`,
    `url: github:pnpm/pnpm/releases/download/${next}/pnpm-linux-x64.tar.gz`,
  );
}

async function fetchLatestGitHubRelease(
  github: ReturnType<typeof getOctokit>,
  owner: string,
  repo: string,
): Promise<ReleaseInfo | undefined> {
  try {
    const { data } = await github.rest.repos.getLatestRelease({ owner, repo });
    if (parseVersionTuple(data.tag_name)) {
      return {
        version: data.tag_name,
        url: data.html_url,
        notes: data.body?.trim() || undefined,
      };
    }
  } catch {
    // Repository may publish git tags without GitHub Releases (e.g. hydatos-desktop, greetd).
  }

  const { data: tags } = await github.rest.repos.listTags({ owner, repo, per_page: 50 });
  const stableTags = tags
    .map(tag => tag.name)
    .filter(name => parseVersionTuple(name) !== undefined)
    .sort((a, b) => compareVersions(b, a));

  if (stableTags.length === 0) return undefined;

  const latest = stableTags[0];
  return {
    version: latest,
    url: `https://github.com/${owner}/${repo}/releases/tag/${latest}`,
  };
}

async function fetchLatestNodeRelease(
  github: ReturnType<typeof getOctokit>,
): Promise<ReleaseInfo | undefined> {
  const response = await fetch('https://nodejs.org/dist/index.json', {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`nodejs.org index.json returned HTTP ${response.status}`);
  }

  const entries = (await response.json()) as Array<{ version: string }>;
  const stable = entries
    .map(entry => entry.version)
    .filter(version => /^v\d+\.\d+\.\d+$/.test(version))
    .sort((a, b) => compareVersions(b, a));

  if (stable.length === 0) return undefined;

  const version = stable[0];
  let notes: string | undefined;
  let url = `https://github.com/nodejs/node/releases/tag/${version}`;

  try {
    const { data } = await github.rest.repos.getReleaseByTag({
      owner: 'nodejs',
      repo: 'node',
      tag: version,
    });
    notes = data.body?.trim() || undefined;
    url = data.html_url;
  } catch {
    // Release notes optional.
  }

  return { version, url, notes };
}

async function fetchCommitTitles(
  github: ReturnType<typeof getOctokit>,
  owner: string,
  repo: string,
  base: string,
  head: string,
): Promise<string[] | undefined> {
  try {
    const { data } = await github.rest.repos.compareCommits({ owner, repo, base, head });
    const lines = data.commits
      .slice(0, 20)
      .map(commit => `- ${commit.commit.message.split('\n', 1)[0].trim()} (\`${commit.sha.slice(0, 7)}\`)`);
    if (data.total_commits > 20) {
      lines.push(`- *…and ${data.total_commits - 20} more commits*`);
    }
    return lines.length > 0 ? lines : undefined;
  } catch {
    return undefined;
  }
}

async function buildPrBody(
  github: ReturnType<typeof getOctokit>,
  owner: string,
  repo: string,
  name: string,
  current: string,
  latest: ReleaseInfo,
  extraNote?: string,
): Promise<string> {
  const compareUrl = `https://github.com/${owner}/${repo}/compare/${current}...${latest.version}`;
  const releaseLink = latest.url ? `[Release](${latest.url})` : `[Tag](https://github.com/${owner}/${repo}/releases/tag/${latest.version})`;
  const lines = [
    '| Package | Change | Links |',
    '|---|---|---|',
    `| \`${name}\` | \`${current}\` → \`${latest.version}\` | ${releaseLink} · [Compare](${compareUrl}) |`,
  ];

  if (extraNote) {
    lines.push('', `> ${extraNote}`);
  }

  if (latest.notes) {
    lines.push(
      '',
      '<details open>',
      `<summary>Release notes (${latest.version})</summary>`,
      '',
      trimNotes(latest.notes),
      '',
      '</details>',
    );
  } else {
    const commits = await fetchCommitTitles(github, owner, repo, current, latest.version);
    if (commits) {
      lines.push('', `**Changes in ${latest.version}:**`, ...commits);
    }
  }

  return lines.join('\n');
}

async function ensurePullRequest(
  github: ReturnType<typeof getOctokit>,
  repo: { owner: string; repo: string },
  branch: string,
  title: string,
  body: string,
  label: string,
): Promise<void> {
  const { data: openPrs } = await github.rest.pulls.list({
    ...repo,
    state: 'open',
    head: `${repo.owner}:${branch}`,
  });

  if (openPrs.length > 0) {
    const pr = openPrs[0];
    if (pr.title !== title || pr.body !== body) {
      await github.rest.pulls.update({ ...repo, pull_number: pr.number, title, body });
    }
    return;
  }

  const { data: created } = await github.rest.pulls.create({
    ...repo,
    title,
    head: branch,
    base: 'main',
    body,
  });

  await github.rest.issues.addLabels({ ...repo, issue_number: created.number, labels: [label] });
  await github.rest.pulls.requestReviewers({
    ...repo,
    pull_number: created.number,
    reviewers: [REVIEWER],
  });
}

function resetToMain(): void {
  git(['checkout', '--force', '-B', 'main', 'origin/main']);
  git(['clean', '-fd', 'elements']);
}

/** Check and open PRs for newer local BuildStream sources under elements/niri/. */
export default async function updateSources({ github, context, core }: ScriptInputs) {
  const dryRun = process.env.DRY_RUN === '1';
  const token = process.env.BOT_TOKEN ?? '';
  const botLogin = process.env.BOT_LOGIN ?? 'tbot516[bot]';
  const repo = context.repo;

  if (!dryRun) {
    if (!token) throw new Error('BOT_TOKEN is not set');
    git(['config', 'user.name', botLogin]);
    git(['config', 'user.email', `${botLogin}@users.noreply.github.com`]);
    git(['fetch', '--no-tags', 'origin', 'main']);
    resetToMain();
  }

  const failures: string[] = [];

  async function hasExistingPrForTitle(branch: string, title: string): Promise<boolean> {
    if (dryRun) return false;
    const { data: openPrs } = await github.rest.pulls.list({
      ...repo,
      state: 'open',
      head: `${repo.owner}:${branch}`,
    });
    return openPrs.some(pr => pr.title === title);
  }

  for (const pkg of PACKAGES) {
    try {
      const filePath = `elements/${pkg.element}`;
      const contents = readFileSync(filePath, 'utf8');
      const current = readCurrentVersion(pkg, contents);
      const latest = pkg.kind === 'nodejs'
        ? await fetchLatestNodeRelease(github)
        : await fetchLatestGitHubRelease(github, pkg.owner, pkg.repo);

      if (!latest) {
        core.warning(`No stable version found for ${pkg.name}`);
        continue;
      }

      if (compareVersions(latest.version, current) <= 0) {
        core.info(`${pkg.name}: up to date (${current})`);
        continue;
      }

      const branch = `update/${pkg.name}`;
      const title = `Update ${pkg.name} to ${latest.version}`;

      if (await hasExistingPrForTitle(branch, title)) {
        core.info(`${pkg.name}: PR already open for ${latest.version}`);
        continue;
      }

      core.info(`${pkg.name}: ${current} → ${latest.version}`);
      if (dryRun) continue;

      git(['checkout', '-B', branch, 'origin/main']);
      const updated = rewriteVersion(pkg, contents, current, latest.version);
      if (updated === contents) {
        throw new Error(`Failed to rewrite version in ${filePath}`);
      }
      writeFileSync(filePath, updated);

      await runAsync('./scripts/bst', ['source', 'track', pkg.element]);

      const diff = git(['status', '--porcelain', filePath]).trim();
      if (!diff) {
        core.warning(`${pkg.name}: no changes after bst source track`);
        resetToMain();
        continue;
      }

      git(['add', filePath]);
      git(['commit', '-m', title]);
      gitPush(branch, token);

      const body = await buildPrBody(
        github,
        pkg.owner,
        pkg.repo,
        pkg.name,
        current,
        latest,
        pkg.kind === 'git' ? pkg.note : undefined,
      );
      await ensurePullRequest(github, repo, branch, title, body, 'niri');
    } catch (error) {
      const message = `${pkg.name}: ${error instanceof Error ? error.message : String(error)}`;
      core.warning(message);
      failures.push(message);
    } finally {
      if (!dryRun) resetToMain();
    }
  }

  if (failures.length > 0) {
    core.setFailed(`Failed to check/update ${failures.length} source(s):\n${failures.join('\n')}`);
  }
}
