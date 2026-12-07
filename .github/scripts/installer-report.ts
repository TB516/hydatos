import type { getOctokit, context as actionContext } from '@actions/github';
import type { warning } from '@actions/core';

type ScriptInputs = {
  github: ReturnType<typeof getOctokit>;
  context: typeof actionContext;
  core: { warning: typeof warning };
};

const INSTALLER_WORKFLOW = '.github/workflows/installer.yml';
const MARKER = '<!-- installer-report -->';
const UPSTREAM = { owner: 'projectbluefin', repo: 'dakota-iso' };
const BUNDLE_LOCK = 'live/src/installer-bundle.lock';
const BUNDLE_REPO = { owner: 'tuna-os', repo: 'bootc-installer' };
const MAX_COMMIT_LOOKUPS = 20;

function isRelevantFile(filename: string): boolean {
  return filename.startsWith('live/') || filename === 'scripts/build-live-squashfs.sh';
}

function firstLine(message: string): string {
  return message.split('\n', 1)[0].trim();
}

function parseBundleTag(contents: string): string | undefined {
  return contents.match(/^tag=(\S+)$/m)?.[1];
}

function trimReleaseNotes(body: string, maxLines = 25): string {
  const lines = body.trim().split('\n');

  if (lines.length <= maxLines) return lines.join('\n');

  return [...lines.slice(0, maxLines), '', '*(truncated — see full release notes)*'].join('\n');
}

/** Add Hydatos-relevant installer and bootc-installer summaries to Renovate PRs. */
export default async function report({ github, context, core }: ScriptInputs) {
  const repo = context.repo;
  const botLogin = process.env.BOT_LOGIN;

  if (!botLogin) {
    throw new Error('BOT_LOGIN is not set');
  }

  async function readFile(target: { owner: string; repo: string }, path: string, ref: string) {
    const { data } = await github.rest.repos.getContent({ ...target, path, ref });

    if (Array.isArray(data) || data.type !== 'file') {
      throw new Error(`${path} is not a file`);
    }

    return Buffer.from(data.content, 'base64').toString('utf8');
  }

  async function installerPin(ref: string): Promise<string> {
    const contents = await readFile(repo, INSTALLER_WORKFLOW, ref);
    const match = contents.match(
      /# renovate: datasource=git-refs depName=projectbluefin\/dakota-iso currentValue=\S+\n\s+ref: ([a-f0-9]{40})/,
    );

    if (!match) {
      throw new Error('dakota-iso commit ref not found in installer.yml');
    }

    return match[1];
  }

  async function bundleReleaseSection(oldSha: string, newSha: string): Promise<string[] | undefined> {
    const [oldLock, newLock] = await Promise.all([
      readFile(UPSTREAM, BUNDLE_LOCK, oldSha),
      readFile(UPSTREAM, BUNDLE_LOCK, newSha),
    ]);
    const oldTag = parseBundleTag(oldLock);
    const newTag = parseBundleTag(newLock);

    if (!oldTag || !newTag || oldTag === newTag) return undefined;

    const compareUrl = `https://github.com/${BUNDLE_REPO.owner}/${BUNDLE_REPO.repo}/compare/${oldTag}...${newTag}`;
    const lines = [`- **bootc-installer**: \`${oldTag}\` → \`${newTag}\` ([compare](${compareUrl}))`];

    try {
      const { data: release } = await github.rest.repos.getReleaseByTag({
        ...BUNDLE_REPO,
        tag: newTag,
      });

      if (release.body?.trim()) {
        lines.push(
          '',
          '<details>',
          `<summary>bootc-installer ${newTag} release notes</summary>`,
          '',
          trimReleaseNotes(release.body),
          '',
          '</details>',
        );
      }
    } catch {
      // Tag may not have a GitHub release; compare link above still works.
    }

    return lines;
  }

  async function summarize(oldSha: string, newSha: string): Promise<string> {
    const { data: comparison } = await github.rest.repos.compareCommits({
      ...UPSTREAM,
      base: oldSha,
      head: newSha,
    });
    const compareUrl = `https://github.com/${UPSTREAM.owner}/${UPSTREAM.repo}/compare/${oldSha.slice(0, 12)}...${newSha.slice(0, 12)}`;
    const relevantFiles = (comparison.files ?? [])
      .map(file => file.filename)
      .filter(isRelevantFile);
    const totalCommits = comparison.total_commits;

    if (relevantFiles.length === 0) {
      return [
        '**No Hydatos installer files changed** (only unrelated `dakota-iso` files such as Utah, Bluefin, tests, or CI).',
        '',
        `${totalCommits} unrelated commit${totalCommits === 1 ? '' : 's'} omitted · [Full comparison](${compareUrl}).`,
      ].join('\n');
    }

    const lines: string[] = [];

    if (relevantFiles.includes(BUNDLE_LOCK)) {
      const bundleLines = await bundleReleaseSection(oldSha, newSha);

      if (bundleLines) {
        lines.push(...bundleLines, '');
      }
    }

    const relevantCommits: string[] = [];
    const commitsToInspect = comparison.commits.slice(0, MAX_COMMIT_LOOKUPS);

    for (const entry of commitsToInspect) {
      const { data: detail } = await github.rest.repos.getCommit({
        ...UPSTREAM,
        ref: entry.sha,
      });
      const touched = (detail.files ?? []).some(file => isRelevantFile(file.filename));

      if (touched) {
        relevantCommits.push(`- ${firstLine(entry.commit.message)} (\`${entry.sha.slice(0, 7)}\`)`);
      }
    }

    if (relevantCommits.length > 0) {
      lines.push('**Hydatos live ISO changes:**', ...relevantCommits);
    } else {
      lines.push(
        `**Hydatos live ISO files changed (${relevantFiles.length}):** `
        + relevantFiles.slice(0, 8).map(file => `\`${file}\``).join(', '),
      );
    }

    const omitted = Math.max(0, totalCommits - relevantCommits.length);
    const footer: string[] = [];

    if (comparison.commits.length > MAX_COMMIT_LOOKUPS) {
      footer.push(`Inspected first ${MAX_COMMIT_LOOKUPS} of ${totalCommits} commits`);
    } else if (omitted > 0) {
      footer.push(`${omitted} unrelated commit${omitted === 1 ? '' : 's'} omitted`);
    }

    footer.push(`[Full comparison](${compareUrl})`);
    lines.push('', `${footer.join(' · ')}.`);

    return lines.join('\n');
  }

  const pulls = await github.paginate(github.rest.pulls.list, { ...repo, state: 'open' });

  for (const pull of pulls) {
    if (!pull.head.ref.startsWith('renovate/')) continue;
    if (pull.head.repo?.full_name !== `${repo.owner}/${repo.repo}`) continue;

    const pullRequest = { ...repo, pull_number: pull.number };
    const files = await github.paginate(github.rest.pulls.listFiles, pullRequest);

    if (!files.some(file => file.filename === INSTALLER_WORKFLOW)) continue;

    const issue = { ...repo, issue_number: pull.number };
    const comments = await github.paginate(github.rest.issues.listComments, issue);
    const existing = comments.find(
      comment => comment.user?.login === botLogin && comment.body?.startsWith(MARKER),
    );
    const revision = `For PR revision \`${pull.head.sha.slice(0, 12)}\`.`;
    const sections = [MARKER, '## Installer update', revision];

    try {
      const [oldSha, newSha] = await Promise.all([pull.base.sha, pull.head.sha].map(installerPin));

      if (oldSha === newSha) continue;

      sections.push(await summarize(oldSha, newSha));
    } catch (error) {
      core.warning(`Installer report for PR #${pull.number}: ${String(error)}`);

      if (existing?.body?.includes(revision)) continue;

      sections.push('Installer change summary unavailable; the next dependency update run will retry.');
    }

    const body = sections.join('\n\n');
    const { data: current } = await github.rest.pulls.get(pullRequest);

    if (current.state !== 'open' || current.head.sha !== pull.head.sha) continue;

    if (!existing) {
      await github.rest.issues.createComment({ ...issue, body });
      continue;
    }

    if (existing.body === body) continue;

    await github.rest.issues.updateComment({ ...repo, comment_id: existing.id, body });
  }
}
