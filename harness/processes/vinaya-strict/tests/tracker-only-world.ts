/**
 * A world for the tools and commands that read tasks: each runs as its own process over the in-memory tracker, with a
 * `gh` first on the PATH that records every call and refuses each one that names an Issue in any form — command,
 * address or search — unless it is one of the combined GraphQL requests, which is recorded and fails (unless an
 * answer is given for it), so a caller that has a fallback takes it. A ruling's look-up is the one combined request
 * none of these cases makes, so no shape is allowed for it.
 */

import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { programCommandLine } from '../tools/programs.js'

const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..')
const CLI = join(REPO_ROOT, 'apps', 'cli', 'src', 'index.ts')
const TRACKER_DIR = join(REPO_ROOT, 'harness', 'kernel', 'adapters', 'tracker')
const PRINCIPAL = 'daniboomerang'
const ASKS_ABOUT_AN_ISSUE = /(^| )issue( |$)|\/issues|issue\(|issueOrPullRequest|(^| )search( |\/)/
/** The Issue fields of each combined request, as its query writes them. */
const COMBINED_ISSUE_FIELDS: readonly RegExp[] = [
  // The batch's snapshot, and its single look at one Issue outside the batch.
  /\bi\d+: issue\(number: \d+\) \{ state stateReason updatedAt title labels\(/g,
  // The status table's facts.
  /\bi\d+: issue\(number: \d+\) \{ comments\(last: 100\)/g,
  // The titles asked for with the kind of each number.
  /\bi\d+: issue\(number: \d+\) \{ title \}/g,
  // A task's state with its branch.
  /\bissue\(number: \$n\) \{ closedByPullRequestsReferences\(/g
]

/** Whether one recorded `gh` call asks about an Issue other than as part of a combined request. */
export function asksAboutAnIssueAlone(call: string): boolean {
  if (!call.startsWith('api graphql') && !call.startsWith('api -i graphql')) return ASKS_ABOUT_AN_ISSUE.test(call)
  const rest = COMBINED_ISSUE_FIELDS.reduce((left, fields) => left.replace(fields, ''), call)
  return /issue\(|issueOrPullRequest|search\(/.test(rest)
}

const homes: string[] = []

/** Removes every world made since the last call. */
export function removeTrackerOnlyWorlds(): void {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
}

/** Replaces the one tracker factory with the in-memory tracker, holding two frozen tasks of one plan. */
const preload = `import { plugin } from 'bun'
import { createMemoryTracker } from '${join(TRACKER_DIR, 'memory-tracker.ts')}'

const tracker = createMemoryTracker({
  user: '${PRINCIPAL}',
  labels: [{ name: 'vinaya/tranche:demo' }],
  reference: (_kind, sequence) => String(9400 + sequence)
})
for (const id of [1, 2]) {
  const task = await tracker.createTask({
    title: '[demo] ' + id + ' — A task on the tracker',
    body: 'A task.',
    labels: ['vinaya/tranche:demo']
  })
  await tracker.postComment(task.ref, '<!-- vinaya:brief:v1 -->\\nBrief hash: deadbeef\\n\\nA brief body.')
}
;(globalThis as { memoryTracker?: unknown }).memoryTracker = tracker

plugin({
  name: 'in-memory-tracker',
  setup(build) {
    build.onLoad({ filter: /adapters\\/tracker\\/resolve-tracker\\.ts$/ }, () => ({
      contents: 'export function resolveTracker() { return globalThis.memoryTracker }',
      loader: 'ts'
    }))
  }
})
`

/**
 * Puts a `gh` that refuses every call first on this process's own PATH, for a command run in this process whose other
 * collaborators are stand-ins. Throws when a `gh` call from here would not reach it. `restore` takes it off again.
 */
export function refusingGh(): { refused: () => string[]; restore: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'vinaya-refusing-gh-'))
  const log = join(home, 'gh-calls.log')
  writeFileSync(log, '')
  const gh = join(home, 'gh')
  writeFileSync(
    gh,
    `#!/bin/sh
printf '%s' "$*" | tr '\\n' ' ' >> '${log}'
echo >> '${log}'
exit 1
`
  )
  chmodSync(gh, 0o755)
  const path = process.env.PATH
  process.env.PATH = `${home}:${path ?? ''}`
  const restore = () => {
    process.env.PATH = path
    rmSync(home, { recursive: true, force: true })
  }
  const recorded = () => readFileSync(log, 'utf8').split('\n').filter(Boolean)
  spawnSync('gh', ['issue', 'view', '0'])
  if (recorded().length !== 1) {
    restore()
    throw new Error('a `gh` call from this process does not reach the refusing `gh`')
  }
  writeFileSync(log, '')
  return { refused: () => recorded().filter(asksAboutAnIssueAlone), restore }
}

/** The code host's answer to the batch's one combined request over the two tasks: both open, no pull request. */
export const TWO_OPEN_TASKS_SNAPSHOT = (() => {
  const issue = (id: number) => ({
    state: 'OPEN',
    stateReason: null,
    updatedAt: '2026-01-01T00:00:00Z',
    title: `[demo] ${id} — A task on the tracker`,
    labels: { nodes: [{ name: 'vinaya/tranche:demo' }] },
    closedByPullRequestsReferences: { nodes: [] }
  })
  return {
    data: {
      repository: {
        defaultBranchRef: { name: 'main', target: { oid: 'a'.repeat(40) } },
        p0: { nodes: [] },
        p1: { nodes: [] },
        i0: issue(1),
        i1: issue(2)
      },
      rateLimit: { limit: 5000, remaining: 4999, resetAt: '2026-01-01T01:00:00Z' }
    }
  }
})()

/** `combinedAnswer` is what the code host answers a combined request with; without it, that request fails. */
export function trackerOnlyWorld(combinedAnswer?: unknown) {
  const home = mkdtempSync(join(tmpdir(), 'vinaya-tracker-only-'))
  homes.push(home)
  const bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  const log = join(home, 'gh-calls.log')
  writeFileSync(log, '')
  const config = Buffer.from(JSON.stringify({ principals: [PRINCIPAL] })).toString('base64')
  const gh = join(bin, 'gh')
  const answerPath = join(home, 'combined.json')
  if (combinedAnswer !== undefined) writeFileSync(answerPath, JSON.stringify(combinedAnswer))
  const combined =
    combinedAnswer === undefined ? "echo 'gh stub: no combined answer' >&2; exit 1" : `cat '${answerPath}'; exit 0`
  writeFileSync(
    gh,
    `#!/bin/sh
printf '%s' "$*" | tr '\\n' ' ' >> '${log}'
echo >> '${log}'
case "$*" in
  "api graphql"*) ${combined} ;;
  *contents/vinaya.config.json*) echo '${config}'; exit 0 ;;
  "repo view"*) echo 'acme/widget'; exit 0 ;;
  "pr list"*) echo '[]'; exit 0 ;;
esac
echo "gh stub: refused: $*" >&2
exit 1
`
  )
  chmodSync(gh, 0o755)
  const launcher = join(bin, 'record-launch')
  writeFileSync(
    launcher,
    `#!/bin/sh
dir="$HOME/.vinaya/runtime/acme-widget/tasks-execution/$((9400 + $4))"
mkdir -p "$dir"
echo "{\\"pid\\": $$, \\"startedAt\\": \\"2026-01-01T00:00:00.000Z\\"}" > "$dir/driver.pid.json"
exec sleep 3
`
  )
  chmodSync(launcher, 0o755)
  const preloadPath = join(home, 'preload.ts')
  writeFileSync(preloadPath, preload)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    // With no token, a command that would ask the code host over HTTP stops before it does.
    const dropped = key.startsWith('VINAYA_') || ['GITHUB_ACTIONS', 'GITHUB_TOKEN', 'GH_TOKEN'].includes(key)
    if (value !== undefined && !dropped) env[key] = value
  }
  Object.assign(env, {
    HOME: home,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    VINAYA_REPO: 'acme/widget',
    GITHUB_REPOSITORY: 'acme/widget',
    VINAYA_MCP_CALLER: 'operator',
    VINAYA_TASK_RUN_COMMAND: launcher
  })

  /**
   * A checkout of `acme/widget` on its default branch, for the commands that read the checkout they run in. Its origin
   * is an SSH address answered from a bare repository beside it, so a fetch reaches no network.
   */
  const checkout = (): string => {
    const remote = join(home, 'remote.git')
    const folder = join(home, 'checkout')
    const git = (cwd: string, ...args: string[]) => {
      const run = spawnSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@example.test', ...args], {
        cwd,
        encoding: 'utf8',
        // No setting of the person running the tests reaches this checkout.
        env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' }
      })
      if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`)
    }
    git(home, 'init', '--bare', '-b', 'main', remote)
    git(home, 'init', '-b', 'main', folder)
    writeFileSync(join(folder, 'vinaya.config.json'), JSON.stringify({ principals: [PRINCIPAL] }))
    git(folder, 'add', 'vinaya.config.json')
    git(folder, 'commit', '--no-verify', '-m', 'Chore: Start')
    git(folder, 'push', '--no-verify', remote, 'main')
    git(folder, 'remote', 'add', 'origin', 'git@github.com:acme/widget.git')
    const ssh = join(bin, 'local-ssh')
    writeFileSync(
      ssh,
      `#!/bin/sh
for last; do :; done
case "$last" in
  git-upload-pack*) exec git-upload-pack '${remote}' ;;
esac
exit 1
`
    )
    chmodSync(ssh, 0o755)
    env.GIT_SSH_COMMAND = ssh
    env.GIT_SSH_VARIANT = 'simple'
    return folder
  }

  const cli = (args: string[], input?: string, cwd: string = REPO_ROOT, program?: string) =>
    spawnSync('bun', program ? [program] : [...(programCommandLine(args) ?? [CLI, ...args])], {
      cwd,
      // Carried in the environment so a program this one starts reads the same tracker.
      env: { ...env, BUN_OPTIONS: `--preload ${preloadPath}` },
      encoding: 'utf8',
      timeout: 40_000,
      ...(input === undefined ? {} : { input })
    })
  const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean)
  /** Every recorded call that asks about an Issue outside a combined request. */
  const refused = () => calls().filter(asksAboutAnIssueAlone)
  /** Runs `source` as a program of its own in this world, for a command with a collaborator to stand in for. */
  const script = (source: string) => {
    const path = join(home, 'script.ts')
    writeFileSync(path, source)
    return cli([], undefined, REPO_ROOT, path)
  }
  return { home, checkout, cli, script, calls, refused }
}
