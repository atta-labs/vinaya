import { sh } from './gate-reading.js'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { runPath } from '@harness/kernel/run-paths.js'
import { clearGitReadMemo, runGit } from '../v2/git-read-memo.js'
import { resolveMergeBase } from '@harness/workflow/tools/pr-report/pr-report-engine.js'
import type { SecurityScanRun } from './reviewer-dispatch.js'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WORKER_ENV_ALLOWLIST_KEYS } from '@harness/kernel/isolation/confinement.js'
import { rmSync } from 'node:fs'
import type { IssueSurface } from '@harness/workflow/tools/task-contract/issue-validation'
import { parseIssueSurface } from '@harness/workflow/tools/task-contract/issue-validation'
import { patchIdAt } from '@harness/kernel/connectors/git/patch-id.js'
import { z } from 'zod'
import { DevReviewLoopEventSchema } from '@harness/kernel/log/schema'
import type { DevReviewLoopEventInput } from '@harness/workflow/tools/dev-review-policy/types'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { firstErrorLine, openMergeFilesInConflict } from '../actions/live-developer-context.js'
import { agentOwnConfigSubpaths } from '@harness/kernel/adapters/agents/own-config-paths.js'
import { lstatSync, readFileSync, readlinkSync, renameSync } from 'node:fs'

export function defaultGitIsAncestor(ancestor: string, descendant: string): boolean {
  try {
    const args = ['merge-base', '--is-ancestor', ancestor, descendant]
    runGit(undefined, args, () => {
      execFileSync('git', args, { stdio: ['ignore', 'ignore', 'ignore'] })
      return ''
    })
    return true
  } catch (err) {
    if (typeof err === 'object' && err !== null && 'status' in err && err.status === 1) return false
    throw err
  }
}

/** The report engine's base read may fetch the default branch, so no memoized read may answer from before it. */
export function defaultGitMergeBase(head: string): Promise<string> {
  return resolveMergeBase(head).finally(() => clearGitReadMemo('merge-base resolution'))
}

// --- the agent-configuration security scan -----------

/** The scanner subprocess's wall-time ceiling — a stuck scanner is reported `failed` (a timeout), never a pause the loop waits on. */
export const SECURITY_SCAN_TIMEOUT_MS = 120_000

/** The scanner subprocess's output-buffer cap, so a runaway scanner can never flood the driver's memory (the prompt itself is capped separately, tighter, by `capSecurityScanOutput`). */
export const SECURITY_SCAN_MAX_BUFFER_BYTES = 8 * 1024 * 1024

/** `execFileSync`'s captured stream, as a string — a `Buffer` (the default) or an already-decoded string. */
export function scanStreamToString(stream: Buffer | string | null | undefined): string {
  if (stream === null || stream === undefined) return ''
  return typeof stream === 'string' ? stream : stream.toString('utf8')
}

/**
 * Runs the configured scanner as a repository subprocess over `cwd` (the
 * head-verified candidate copy, appended as the final argument, so a scanner
 * that takes the folder as an option needs that option last in `command`), with:
 *   - a CONSTRUCTED environment carrying only `WORKER_ENV_ALLOWLIST_KEYS` —
 *     the same baseline `checks/runner.ts`'s `buildCheckEnv` gives every check
 *     (`harness/kernel/isolation/isolation.md` §2), so NO forge credential
 *     (`GH_TOKEN`/`GITHUB_TOKEN`) ever reaches a scanner running
 *     pull-request-authored configuration;
 *   - the pinned command the config names (`npx --yes <pkg>@<version> ...`),
 *     spawned via `execFile`, never a shell — the argv is the config's list
 *     plus the directory, so no shell interpretation of any element;
 *   - a time limit and an output-buffer cap.
 *
 * A completed run's exit code is deliberately NOT read as a verdict (scanners
 * differ: one exits non-zero because it has findings). A run that exited 0, or
 * printed on its standard output, is `ok` and what it printed is the report the
 * security pass reads. `ok: false` is a run that exited with an error and
 * printed nothing on its standard output (its error text is the reason), or one
 * that could not run to completion — the executable missing, a timeout, or an
 * output overflow. The loop tells the reviewer it `failed` and continues.
 */
export function defaultRunSecurityScanSubprocess(command: readonly string[], scanTargetDir: string): SecurityScanRun {
  const exe = command[0]
  if (exe === undefined) return { ok: false, reason: 'the configured securityScan.command is empty' }
  // The scan target is a PULL-REQUEST-AUTHORED
  // checkout, so it must never steer the subprocess's own config resolution.
  // `npx --yes <pkg>@<ver>` reads `.npmrc` from the process cwd AND its
  // ancestors AND from `$HOME`; a pull request that committed an `.npmrc`
  // registry redirect at its repo root — or a real `$HOME/.npmrc` — would
  // otherwise make it fetch and run an ATTACKER package under the pinned name,
  // executing code on the driver host with the real `~/.ssh`/OAuth credentials
  // readable at `~`. Run instead from a FRESH, EMPTY sandbox directory used as
  // BOTH cwd and `HOME` (`WORKER_ENV_ALLOWLIST_KEYS` carries the real `HOME`,
  // overridden here): outside the repository, with no `.npmrc`, so the scan
  // target is only ever the directory passed as the final ARGUMENT, never the
  // cwd, and no PR-committed or user npm config is on any path the resolver
  // walks. This is the config-steering half; a full OS sandbox against a
  // trusted package reading an absolute credential path is the worker
  // boundary's own task (`harness/kernel/isolation/isolation.md` §§3–4), off on Linux.
  let sandbox: string
  try {
    sandbox = mkdtempSync(join(tmpdir(), 'vinaya-scan-'))
  } catch (err) {
    return { ok: false, reason: `could not create a scan sandbox: ${err instanceof Error ? err.message : String(err)}` }
  }
  const env: NodeJS.ProcessEnv = {}
  for (const key of WORKER_ENV_ALLOWLIST_KEYS) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  env.HOME = sandbox
  try {
    const output = execFileSync(exe, [...command.slice(1), scanTargetDir], {
      cwd: sandbox,
      env,
      encoding: 'utf8',
      timeout: SECURITY_SCAN_TIMEOUT_MS,
      maxBuffer: SECURITY_SCAN_MAX_BUFFER_BYTES,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return { ok: true, output }
  } catch (err) {
    const e = err as NodeJS.ErrnoException & {
      stdout?: Buffer | string
      stderr?: Buffer | string
      status?: number | null
      signal?: string | null
    }
    if (e.code === 'ENOENT') return { ok: false, reason: `scanner executable not found: ${exe}` }
    if (e.code === 'ENOBUFS' || e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
      return { ok: false, reason: `scanner output exceeded ${SECURITY_SCAN_MAX_BUFFER_BYTES} bytes` }
    if (e.code === 'ETIMEDOUT' || e.signal === 'SIGTERM')
      return { ok: false, reason: `scanner timed out after ${SECURITY_SCAN_TIMEOUT_MS}ms` }
    // A run that exited non-zero with a report on standard output ran (exit
    // status not read as pass/fail). Error text alone is not a report.
    if (typeof e.status !== 'number') return { ok: false, reason: e.message }
    const stdout = scanStreamToString(e.stdout)
    const stderr = scanStreamToString(e.stderr)
    if (stdout.trim().length === 0) return { ok: false, reason: stderr.trim() || e.message }
    return { ok: true, output: `${stdout}${stderr}`.trim() }
  } finally {
    // A child process the step started: whatever it did to a repository is unseen, so the memo is emptied.
    clearGitReadMemo('security scan')
    try {
      rmSync(sandbox, { recursive: true, force: true })
    } catch {
      // Best-effort cleanup — a leaked temp dir never fails the scan.
    }
  }
}

/**
 * O3: the task Issue's own `## Surface` `in:`/`out:` globs, read from
 * `gh issue view <task> --json body` and parsed by `parseIssueSurface` (the
 * same parser the Issue-authoring gate and the brief renderer use). `null`
 * when the Issue cannot be fetched or carries no parseable `## Surface`, so
 * the out-of-Surface rule stays inactive rather than treating every finding
 * as out of Surface.
 */
export function defaultResolveTaskSurface(task: number): IssueSurface | null {
  try {
    const out = sh('gh', ['issue', 'view', String(task), '--json', 'body'])
    const body = (JSON.parse(out) as { body?: string }).body ?? ''
    const parsed = parseIssueSurface(body)
    return parsed.ok ? parsed.value : null
  } catch {
    return null
  }
}

/** issue-711 O1 — this driver's base is always `main`, the same hardcoded base `gitRevParseOriginMain`/`defaultPullDefaultBranch` already use; never the PR's own `baseRefName` (the loop has no forge PR object to read one from). */
export function defaultPatchIdOf(sha: string): string | null {
  try {
    return patchIdAt('main', sha)
  } finally {
    // The kernel's patch-id reader fetches from origin: the memo is emptied here, at its call site.
    clearGitReadMemo('patch-id fetch')
  }
}

/**
 * O6: every event this loop emits, checked against its own
 * per-discriminant shape before `meta`/`subject` exist — derived from
 * `DevReviewLoopEventSchema` (`@attalabs/process-vinaya`), the exact schema
 * `log-sink.ts` validates the FULL envelope against, minus the two fields
 * only `buildHeader` can fill in. Built once, from the schema the package
 * already exports — no second, hand-maintained field list to drift from
 * the real one.
 */
// `z.discriminatedUnion`'s own generic constrains every option's shape to be
// statically known to share ONE literal-typed discriminator key — a
// constraint TypeScript cannot verify across ten independently-omitted
// object schemas built by a `.map`, though every one of them genuinely
// does carry `event` as a string literal at runtime (the exact same
// `DevReviewLoopEventSchema` already relies on this to build itself). Cast
// through the function, not the data: a discriminated union gives a
// PER-BRANCH parse error (the failing field, not a "no branch matched"
// aggregate) — the entire reason this exists, so `z.union`'s looser typing
// is not an acceptable substitute here.
export const DevReviewLoopEventInputSchema: z.ZodTypeAny = (z.discriminatedUnion as any)(
  'event',
  DevReviewLoopEventSchema.options.map((option) =>
    (option as z.ZodObject<z.ZodRawShape>).omit({ meta: true, subject: true })
  )
)

/**
 * O6: refuses an event this loop is about to emit, naming the exact field
 * that fails its own schema — checked HERE, at emit time, inside
 * `logEvents` below, so a malformed event never reaches the outbox at all;
 * `log-flush.ts`'s own `parseOutboxLine` re-validation at flush time is
 * then a check that always passes for this loop's own lines, never the
 * first place a violation would be caught. Thrown, not warned:
 * `logEvents`'s every call site is inside the round loop's own top-level
 * `catch` (below), which turns any thrown error into a graceful
 * `pause{reason:'infrastructure'}` — the same treatment every other
 * unexpected failure on this path already gets, never a re-thrown
 * exception that crashes the process.
 */
export function assertValidLoopEvent(e: DevReviewLoopEventInput): void {
  const parsed = DevReviewLoopEventInputSchema.safeParse(e)
  if (parsed.success) return
  const issue = parsed.error.issues[0]
  const field = issue && issue.path.length > 0 ? issue.path.join('.') : '(root)'
  throw new Error(
    `refusing to emit a "${e.event}" event — field \`${field}\` ${issue?.message ?? 'fails its own schema'}.`
  )
}

/** O7: the worktree's current branch, or `null` when unreadable (detached HEAD, or the worktree is gone). */
export function defaultReadWorktreeBranch(worktreePath: string): string | null {
  try {
    const name = sh('git', ['-C', worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD']).trim()
    return name.length > 0 && name !== 'HEAD' ? name : null
  } catch {
    return null
  }
}

/**
 * A git listing of the worktree's paths, as the NUL-separated names. Throws when git cannot give it: a listing that
 * could not be read is no empty listing, and the protected-path check reads these. The buffer holds far more names
 * than the default megabyte, which a branch can fill. A worktree folder that is not there holds no path.
 */
function gitPathListing(worktreePath: string, args: readonly string[]): string[] {
  if (!existsSync(worktreePath)) return []
  return execFileSync('git', ['-C', worktreePath, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 256 * 1024 * 1024
  })
    .split('\0')
    .filter((path) => path.length > 0)
}

/**
 * The arguments of a diff that lists names. Where one side is the worktree, git otherwise runs `git status` inside
 * every nested repository the index records, under that repository's own configuration; `dirty` stops that and still
 * lists a changed commit pointer.
 */
const NAME_DIFF = ['diff', '--name-only', '--no-renames', '--ignore-submodules=dirty', '-z'] as const

/**
 * O7: every path the worktree changed since `base`, committed and uncommitted. A moved file lists its old name as
 * well as its new one (`--no-renames`), and no name is quoted (`-z`): the protected-path check reads this list.
 * Throws when git cannot list them.
 */
export function defaultGitWorktreeChangedPaths(worktreePath: string, base: string): string[] {
  return gitPathListing(worktreePath, [...NAME_DIFF, base])
}

export function defaultGitWorktreeUntrackedPaths(worktreePath: string): string[] {
  return gitPathListing(worktreePath, ['ls-files', '--others', '--exclude-standard', '-z'])
}

export function gitOk(worktreePath: string, args: string[]): string | null {
  const full = ['-C', worktreePath, ...args]
  try {
    return runGit(undefined, full, () =>
      execFileSync('git', full, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }).trim()
    )
  } catch {
    return null
  }
}

/** A default-branch commit a turn merged in, and the paths the turn rolled back to an older default-branch state. */
export type MergedDefaultCommit = { commit: string; regressedPaths: string[] }

/**
 * The exact default-branch commit a Developer turn merged into its worktree:
 * the in-progress merge's incoming commit (`MERGE_HEAD`), else the newest
 * merge parent in `sinceBase..HEAD` (nearest the head) that is a default-branch
 * commit. The commit is read from the merge itself, never from a local
 * default-branch ref by name.
 *
 * The one source of truth for "is a default-branch commit" is the remote: the
 * default branch's head S is read with `git ls-remote <remoteUrl> refs/heads/main`
 * (fetching that one ref when S's object is missing locally), and a parent P
 * qualifies only when `git merge-base --is-ancestor P S` holds. A commit that
 * merely descends from the default branch (a side branch cut from it) fails
 * that test, so its paths stay task changes, and a merge whose parent fails it
 * never moves the base. `null` when the turn merged none or S is unreadable.
 *
 * `remoteUrl` is built by the driver from the repository it resolved, never read
 * from the worktree's `origin`, which the Developer can repoint; the head is
 * read from outside any checkout so no worktree config can rewrite the URL, and
 * the fetched object is only used under the hash the remote reported.
 *
 * Measuring against an older default-branch commit would hide a file the turn
 * reset to that older state, so every path that differs from S and that the
 * default branch changed after the merged commit is reported as `regressedPaths`.
 */
export function defaultReadMergedDefaultCommit(
  worktreePath: string,
  sinceBase: string | null,
  remoteUrl: string | null
): MergedDefaultCommit | null {
  const head = defaultReadDefaultBranchTip(remoteUrl)
  if (!remoteUrl || head === null) return null
  if (!ensureDefaultTipObject(worktreePath, head, remoteUrl)) return null
  const changed = (...revisions: string[]): string[] => gitPathListing(worktreePath, [...NAME_DIFF, ...revisions])
  const vetted = (sha: string): MergedDefaultCommit | null => {
    if (gitOk(worktreePath, ['merge-base', '--is-ancestor', sha, head]) === null) return null
    const advanced = new Set(changed(sha, head))
    return { commit: sha, regressedPaths: changed(head).filter((path) => advanced.has(path)) }
  }
  const incoming = gitOk(worktreePath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])
  const fromMergeHead = incoming ? vetted(incoming) : null
  if (fromMergeHead) return fromMergeHead
  const range = sinceBase ? [`^${sinceBase}`, 'HEAD'] : ['HEAD']
  const merges = gitOk(worktreePath, ['rev-list', '--topo-order', '--merges', '--parents', ...range])
  if (!merges) return null
  for (const line of merges.split('\n')) {
    const [, ...parents] = line.trim().split(/\s+/)
    for (const parent of parents.slice(1)) {
      const found = vetted(parent)
      if (found) return found
    }
  }
  return null
}

/**
 * The default branch's head as the remote at `remoteUrl` reports it
 * (`git ls-remote <remoteUrl> refs/heads/main`, run from outside any checkout so
 * no worktree config can rewrite the URL). `null` when the URL is absent, the
 * call fails, or the answer is not a commit hash.
 */
export function defaultReadDefaultBranchTip(remoteUrl: string | null): string | null {
  if (!remoteUrl) return null
  let remote: string
  try {
    remote = execFileSync('git', ['ls-remote', remoteUrl, 'refs/heads/main'], {
      cwd: tmpdir(),
      encoding: 'utf8',
      timeout: 30_000,
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  } catch {
    return null
  }
  const head = remote.split(/\s+/)[0]
  return head && /^[0-9a-f]{40,64}$/.test(head) ? head : null
}

/**
 * Makes the default branch's `tip` commit present in the worktree's
 * repository, fetching the default branch from the driver-built `remoteUrl`
 * when it is missing — never through the worktree's own `origin`. The fetched
 * object is only used under the hash the remote reported. `false` when it
 * stays missing.
 */
export function ensureDefaultTipObject(worktreePath: string, tip: string, remoteUrl: string | null): boolean {
  if (gitOk(worktreePath, ['cat-file', '-e', `${tip}^{commit}`]) !== null) return true
  if (!remoteUrl) return false
  // `--no-recurse-submodules`: a `.gitmodules` of the worktree can otherwise send this fetch into a repository inside it.
  gitOk(worktreePath, [...NO_HOOKS, 'fetch', '-q', '--no-recurse-submodules', remoteUrl, 'refs/heads/main'])
  return gitOk(worktreePath, ['cat-file', '-e', `${tip}^{commit}`]) !== null
}

/** How each changed path relates to the default branch's tip (`classifyAgainstDefaultTip`). */
export type DefaultTipClassification = { sameAsTip: string[]; mainDrift: string[]; taskChanged: string[] }

/** Each path's `<mode> <object>` at `commit`, absent when the commit has no such path; `null` when git cannot answer. */
export function treeEntriesAt(
  worktreePath: string,
  commit: string,
  paths: readonly string[]
): Map<string, string> | null {
  const out = gitOk(worktreePath, ['--literal-pathspecs', 'ls-tree', '-r', '-z', '--full-tree', commit, '--', ...paths])
  return out === null ? null : parseTreeListing(out)
}

/** `ls-tree -z` output as each path's `<mode> <object>`. */
function parseTreeListing(out: string): Map<string, string> {
  const entries = new Map<string, string>()
  for (const record of out.split('\0')) {
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    const [mode, , object] = record.slice(0, tab).split(' ')
    entries.set(record.slice(tab + 1), `${mode} ${object}`)
  }
  return entries
}

/**
 * Makes every git read of this process follow the history the commits themselves record. A graft file, a replacement
 * ref or a commit graph in the shared git folder, each the Developer's to write, can otherwise give a commit another
 * parent, so a task's own commit reads as the default branch's. Set once, for the whole process, because the reads
 * that trust ancestry are many and some answers are memoized.
 */
function readHistoryAsWritten(): void {
  // A path that cannot exist: git reads no grafts there, and prints no deprecation hint as it would for an empty file.
  process.env.GIT_GRAFT_FILE = '/dev/null/grafts'
  process.env.GIT_NO_REPLACE_OBJECTS = '1'
  addGitSetting(process.env, 'core.commitGraph', 'false')
}
readHistoryAsWritten()

/** Adds one setting to `env`'s inline git settings, after every entry already there. */
function addGitSetting(env: NodeJS.ProcessEnv, key: string, value: string): void {
  const count = Number(env.GIT_CONFIG_COUNT ?? 0)
  env[`GIT_CONFIG_KEY_${count}`] = key
  env[`GIT_CONFIG_VALUE_${count}`] = value
  env.GIT_CONFIG_COUNT = String(count + 1)
}

/**
 * Turns `core.fsmonitor` off for every git command run with `env`, whichever settings file names a program there, and
 * returns `env`. Applied to this process's own environment as this module loads, and again to each environment the
 * Engine builds for git after dropping the `GIT_` variables.
 */
export function withMonitorProgramOff(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  addGitSetting(env, 'core.fsmonitor', 'false')
  return env
}
withMonitorProgramOff(process.env)

/**
 * The arguments that run one git command with no hook of the worktree, committed, changed or untracked. Given per
 * command, never written to the shared configuration or set for the whole process, so the hooks of the controller's
 * commit and publication push still run.
 */
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'] as const

/**
 * Runs `run` with git hooks and `core.fsmonitor` off for every git command it starts: a read that refreshes the index
 * would otherwise run the worktree's `post-index-change` hook with this process's whole environment. `run` must be
 * synchronous, since the settings stand in `process.env` only until it returns.
 */
export function withBranchProgramsOff<T>(run: () => T): T {
  const count = process.env.GIT_CONFIG_COUNT
  const first = Number(count ?? 0)
  const settings = [
    ['core.hooksPath', '/dev/null'],
    ['core.fsmonitor', 'false']
  ] as const
  const added: string[] = []
  for (const [offset, [key, value]] of settings.entries()) {
    process.env[`GIT_CONFIG_KEY_${first + offset}`] = key
    process.env[`GIT_CONFIG_VALUE_${first + offset}`] = value
    added.push(`GIT_CONFIG_KEY_${first + offset}`, `GIT_CONFIG_VALUE_${first + offset}`)
  }
  process.env.GIT_CONFIG_COUNT = String(first + settings.length)
  try {
    return run()
  } finally {
    for (const name of added) delete process.env[name]
    if (count === undefined) delete process.env.GIT_CONFIG_COUNT
    else process.env.GIT_CONFIG_COUNT = count
  }
}

/**
 * Writes the worktree's index again from the entries it lists, so nothing it remembers about the files is believed.
 * A mark that tells git to skip a file, or file times written to match an edit, would otherwise hide that edit from
 * every listing and leave it out of the commit. Entries keep their content and merge stages. A file a sparse checkout
 * left out stays marked. Does nothing where there is no index; throws when one is there and cannot be rewritten.
 */
export function rebuildWorktreeIndex(worktreePath: string): void {
  const named = gitOk(worktreePath, ['rev-parse', '--git-path', 'index'])
  if (named === null) return
  const index = resolve(worktreePath, named)
  if (!existsSync(index)) return
  const git = (args: string[], options: { input?: string; index?: string } = {}): string =>
    execFileSync('git', ['-C', worktreePath, ...args], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(options.input === undefined ? {} : { input: options.input }),
      ...(options.index ? { env: { ...process.env, GIT_INDEX_FILE: options.index } } : {})
    })
  const entries = git(['ls-files', '-s', '-z'])
  if (entries === '') return
  const sparse = gitOk(worktreePath, ['config', '--bool', 'core.sparseCheckout']) === 'true'
  const leftOut = sparse
    ? git(['ls-files', '-t', '-z'])
        .split('\0')
        .filter((entry) => entry.startsWith('S '))
        .map((entry) => entry.slice(2))
        .filter((path) => !existsSync(join(worktreePath, path)))
    : []
  const rebuilt = `${index}.vinaya-rebuild`
  rmSync(rebuilt, { force: true })
  git(['update-index', '-z', '--index-info'], { input: entries, index: rebuilt })
  if (leftOut.length > 0)
    git(['update-index', '--skip-worktree', '-z', '--stdin'], { input: `${leftOut.join('\0')}\0`, index: rebuilt })
  git(['update-index', '-q', '--unmerged', '--refresh'], { index: rebuilt })
  renameSync(rebuilt, index)
  clearGitReadMemo('index rebuild')
}

/**
 * The paths the worktree holds otherwise than the last commit: changed, staged or not, and untracked. `null` when git
 * cannot answer.
 */
export function uncommittedPaths(worktreePath: string): string[] | null {
  try {
    return [...defaultGitWorktreeChangedPaths(worktreePath, 'HEAD'), ...defaultGitWorktreeUntrackedPaths(worktreePath)]
  } catch {
    return null
  }
}

/** The repositories of their own a worktree holds, by the folder git lists for each. */
export type InnerRepositories = {
  /** Those the index records as a commit, committed or staged, whose folder holds a git folder or file. */
  indexed: string[]
  /** Those not yet added, which git lists as one untracked folder. */
  untracked: string[]
  /**
   * Those of either kind whose folder name is not valid UTF-8. No argument of a git command can carry such a name, so
   * the name here is only for a message.
   */
  unnameable: string[]
}

/**
 * Lists the repositories inside the worktree without looking into any of them: `ls-files` starts nothing there. An
 * entry of the index whose folder holds no repository is none. Throws when git cannot list them. `git` carries the
 * arguments before the subcommand, and `env` the environment, of a caller that has its own.
 */
export function innerRepositories(
  worktreePath: string,
  options: { git?: readonly string[]; env?: NodeJS.ProcessEnv } = {}
): InnerRepositories {
  if (!existsSync(worktreePath)) return { indexed: [], untracked: [], unnameable: [] }
  // Read as latin1, one character a byte: decoding as UTF-8 would alter a name that is not, and lose its folder.
  const listing = (args: string[]): string[] =>
    execFileSync('git', [...(options.git ?? []), '-C', worktreePath, ...args], {
      encoding: 'latin1',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024,
      ...(options.env ? { env: options.env } : {})
    })
      .split('\0')
      .filter((entry) => entry.length > 0)
  const gitlinks = listing(['ls-files', '-s', '-z'])
    .filter((entry) => entry.startsWith('160000 '))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1))
  const found: InnerRepositories = { indexed: [], untracked: [], unnameable: [] }
  const sort = (listed: string, kind: 'indexed' | 'untracked'): void => {
    const bytes = Buffer.from(listed, 'latin1')
    const path = bytes.toString('utf8')
    const nameable = Buffer.from(path, 'utf8').equals(bytes)
    if (kind === 'indexed' && !holdsRepository(worktreePath, nameable ? path : bytes)) return
    found[nameable ? kind : 'unnameable'].push(path)
  }
  for (const listed of new Set(gitlinks)) sort(listed, 'indexed')
  for (const listed of listing(['ls-files', '--others', '--exclude-standard', '-z']))
    if (listed.endsWith('/')) sort(listed.slice(0, -1), 'untracked')
  return found
}

/**
 * Whether the worktree's `path` is a folder of its own that holds a `.git`, reached through no link. A name given as
 * bytes is not checked for a linked folder above it, so it counts wherever a `.git` answers under it.
 */
function holdsRepository(worktreePath: string, path: string | Buffer): boolean {
  if (typeof path === 'string' && hasForeignParent(worktreePath, path)) return false
  const under = (rest: string): string | Buffer =>
    typeof path === 'string'
      ? join(worktreePath, path, rest)
      : Buffer.concat([Buffer.from(`${worktreePath}/`), path, Buffer.from(`/${rest}`)])
  try {
    if (!lstatSync(under('')).isDirectory()) return false
    lstatSync(under('.git'))
    return true
  } catch (err) {
    const code = (err as { code?: string }).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return false
    throw err
  }
}

/** Whether a folder above `path` in the worktree is a link or no folder, so that reading `path` reads something else. */
function hasForeignParent(worktreePath: string, path: string): boolean {
  const parts = path.split('/').slice(0, -1)
  return parts.some((_, depth) => {
    try {
      return !lstatSync(join(worktreePath, ...parts.slice(0, depth + 1))).isDirectory()
    } catch (err) {
      return (err as { code?: string }).code !== 'ENOENT'
    }
  })
}

/**
 * The `<mode> <object>` git would record for the worktree's `path`: `null` when absent, `undefined` when unreadable or
 * reached through a folder that is a link.
 */
function worktreeEntry(worktreePath: string, path: string): string | null | undefined {
  if (hasForeignParent(worktreePath, path)) return undefined
  const file = join(worktreePath, path)
  const hash = (args: string[], input?: string): string =>
    execFileSync('git', ['-C', worktreePath, 'hash-object', ...args], {
      encoding: 'utf8',
      ...(input === undefined ? {} : { input }),
      stdio: ['pipe', 'pipe', 'pipe']
    }).trim()
  try {
    const stat = lstatSync(file)
    if (stat.isSymbolicLink()) return `120000 ${hash(['--stdin'], readlinkSync(file))}`
    if (!stat.isFile()) return undefined
    return `${stat.mode & 0o100 ? '100755' : '100644'} ${hash(['--', path])}`
  } catch (err) {
    const code = (err as { code?: string }).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : undefined
  }
}

/** The paths among `paths` the worktree holds exactly as `commit` does, absence included. None when git cannot answer. */
export function worktreePathsAsAt(worktreePath: string, commit: string, paths: readonly string[]): string[] {
  if (paths.length === 0) return []
  const entries = treeEntriesAt(worktreePath, commit, paths)
  return entries === null ? [] : worktreePathsMatching(worktreePath, entries, paths)
}

/** The paths among `paths` the worktree holds as `entries` records them, absence included, each read as a file. */
export function worktreePathsMatching(
  worktreePath: string,
  entries: ReadonlyMap<string, string>,
  paths: readonly string[]
): string[] {
  return paths.filter((path) => worktreeEntry(worktreePath, path) === (entries.get(path) ?? null))
}

/**
 * Sorts `paths` by their content at `head`, at the default branch's `tip`, and
 * at the merge base of the two: equal to the tip is `sameAsTip`; equal to the
 * merge base and not the tip is `mainDrift` (the default branch moved the path
 * after the task branched, the task never touched it); anything else is
 * `taskChanged`. `null` when the tip cannot be fetched or git cannot answer.
 */
export function defaultClassifyAgainstDefaultTip(
  worktreePath: string,
  head: string,
  tip: string,
  paths: readonly string[],
  remoteUrl: string | null
): DefaultTipClassification | null {
  const classified: DefaultTipClassification = { sameAsTip: [], mainDrift: [], taskChanged: [] }
  if (paths.length === 0) return classified
  if (!ensureDefaultTipObject(worktreePath, tip, remoteUrl)) return null
  // A shallow file cuts parents off commits and can move the merge base, so nothing is sorted as drift under one.
  if (gitOk(worktreePath, ['rev-parse', '--is-shallow-repository']) !== 'false') return null
  const base = gitOk(worktreePath, ['merge-base', head, tip])
  if (!base) return null
  const atHead = treeEntriesAt(worktreePath, head, paths)
  const atTip = treeEntriesAt(worktreePath, tip, paths)
  const atBase = treeEntriesAt(worktreePath, base, paths)
  if (atHead === null || atTip === null || atBase === null) return null
  for (const path of paths) sortAgainstTip(classified, path, atHead, atTip, atBase)
  return classified
}

function sortAgainstTip(
  classified: DefaultTipClassification,
  path: string,
  atHead: ReadonlyMap<string, string>,
  atTip: ReadonlyMap<string, string>,
  atBase: ReadonlyMap<string, string>
): void {
  const content = atHead.get(path) ?? null
  if (content === (atTip.get(path) ?? null)) classified.sameAsTip.push(path)
  else if (content === (atBase.get(path) ?? null)) classified.mainDrift.push(path)
  else classified.taskChanged.push(path)
}

/** The driver's rebase of the task's own commits onto the default branch's tip. */
export type RebaseOntoTipResult = { ok: true; head: string } | { ok: false; conflictFiles: string[]; reason: string }

/** Whether the worktree is stopped inside a rebase. */
export function rebaseInProgress(worktreePath: string): boolean {
  return ['rebase-merge', 'rebase-apply'].some((name) => {
    const path = gitOk(worktreePath, ['rev-parse', '--git-path', name])
    return path !== null && existsSync(resolve(worktreePath, path))
  })
}

/**
 * What the driver's pre-turn merge of the default branch did: nothing to do, a merge commit, or a refusal (a conflict it
 * aborted, or a worktree it left alone). A refusal with `openMerge` is a merge left open for the Developer, started now
 * or found again, whose `conflictFiles` are the files still in conflict; one with `unwritableFiles` names conflicting
 * files the Developer's sandbox may not write, so no Developer turn may start.
 */
export type MergeDefaultTipResult =
  | { ok: true; merged: false; head: string }
  | { ok: true; merged: true; oldHead: string; head: string }
  | {
      ok: false
      conflictFiles: string[]
      reason: string
      openMerge?: { oldHead: string; mergedTip: string; started: boolean }
      unwritableFiles?: string[]
    }

/** The paths among `paths` inside the named agent's own configuration paths. */
function inAgentConfig(paths: readonly string[], agent: string | undefined): string[] {
  const roots = agent === undefined ? [] : agentOwnConfigSubpaths(agent)
  return paths.filter((path) => roots.some((root) => path === root || path.startsWith(`${root}/`)))
}

/** The paths git counts as unmerged, as their raw names: `-z`, so git quotes and escapes none of them. */
function unmergedPaths(worktreePath: string): string[] {
  const listing = [...NO_HOOKS, 'diff', '--name-only', '-z', '--diff-filter=U', '--ignore-submodules=dirty']
  return (gitOk(worktreePath, listing) ?? '').split('\0').filter(Boolean)
}

/** The merge the worktree is stopped in, as it stands: nothing is started, aborted or committed. */
function openMergeResult(
  worktreePath: string,
  agent: string | undefined,
  oldHead: string,
  started: boolean
): MergeDefaultTipResult {
  const mergedTip = gitOk(worktreePath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']) ?? 'MERGE_HEAD'
  let conflictFiles: string[]
  try {
    conflictFiles = openMergeFilesInConflict(worktreePath, NO_HOOKS)
  } catch {
    // The merge is open whatever else git cannot answer: the files it counts as unmerged still name it.
    conflictFiles = unmergedPaths(worktreePath)
  }
  const unwritable = inAgentConfig(conflictFiles, agent)
  return {
    ok: false,
    conflictFiles,
    reason: `a merge of ${mergedTip} is open`,
    ...(unwritable.length > 0 ? { unwritableFiles: unwritable } : { openMerge: { oldHead, mergedTip, started } })
  }
}

/**
 * The environment of a merge or a rebase that keeps git out of every repository inside the worktree. Both take a
 * `git stash create` on the way, which looks into one a `.gitmodules` asks it to, and no flag reaches that. A setting
 * that names the submodule outranks the file, so each name git can read there (the worktree's file, the index's, the
 * head's, the incoming commit's, and that of each commit a rebase replays) is told `dirty`; `diff.ignoreSubmodules`
 * covers a repository no file names. `null` when the names cannot all be told to git: one that is not valid UTF-8
 * cannot be set in an environment from here, and a listing cut short may hold more.
 */
function innerRepositoriesShutEnv(worktreePath: string, incoming: string): NodeJS.ProcessEnv | null {
  const names = new Set<string>()
  const sources = [
    ['--file', join(worktreePath, '.gitmodules')],
    ['--blob', ':.gitmodules'],
    ['--blob', 'HEAD:.gitmodules'],
    ['--blob', `${incoming}:.gitmodules`]
  ]
  // A rebase that stops leaves the file as a commit of the branch wrote it, under a name no other source may hold.
  const replayed = gitOk(worktreePath, [
    'log',
    '--full-history',
    '--format=%H',
    `${incoming}..HEAD`,
    '--',
    '.gitmodules'
  ])
  for (const commit of (replayed ?? '').split('\n').filter(Boolean)) sources.push(['--blob', `${commit}:.gitmodules`])
  for (const source of sources) {
    const listed = spawnSync('git', ['-C', worktreePath, 'config', ...source, '--name-only', '-z', '--list'], {
      // One character a byte, so a name that is not UTF-8 is seen as it is rather than replaced.
      encoding: 'latin1',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    if (listed.error) return null
    // A source that is not there lists nothing; one git stops reading part way still lists what it read.
    for (const key of listed.stdout.split('\0')) {
      const end = key.lastIndexOf('.')
      if (!key.startsWith('submodule.') || end <= 'submodule.'.length) continue
      const bytes = Buffer.from(key.slice('submodule.'.length, end), 'latin1')
      const name = bytes.toString('utf8')
      if (!Buffer.from(name, 'utf8').equals(bytes)) return null
      names.add(name)
    }
  }
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_EDITOR: 'true' }
  const first = Number(env.GIT_CONFIG_COUNT ?? 0)
  const keys = ['diff.ignoreSubmodules', ...[...names].map((name) => `submodule.${name}.ignore`)]
  for (const [offset, key] of keys.entries()) {
    env[`GIT_CONFIG_KEY_${first + offset}`] = key
    env[`GIT_CONFIG_VALUE_${first + offset}`] = 'dirty'
  }
  env.GIT_CONFIG_COUNT = String(first + keys.length)
  return env
}

const UNSHUT_SUBMODULE_NAME =
  'a `.gitmodules` of the worktree or of the branch names a submodule that git cannot be told to stay out of (a name that is not valid UTF-8, or too much to list)'

/** Undoes a merge or a rebase that stopped; the caller reads the head and the state to learn whether it worked. */
function abortStopped(worktreePath: string, operation: 'merge' | 'rebase', env: NodeJS.ProcessEnv): void {
  spawnSync('git', ['-C', worktreePath, ...NO_HOOKS, operation, '--abort'], { env, stdio: 'ignore' })
  clearGitReadMemo(`git ${operation}`)
}

/** Whether the worktree is stopped inside a merge. */
export function mergeInProgress(worktreePath: string): boolean {
  const path = gitOk(worktreePath, ['rev-parse', '--git-path', 'MERGE_HEAD'])
  return path !== null && existsSync(resolve(worktreePath, path))
}

/**
 * Merges the default branch's `tip` into the worktree's branch with an ordinary
 * `git merge --no-edit`, when the tip is not already an ancestor of the head.
 * Never rebases, resets or stashes: a worktree with uncommitted tracked changes
 * is refused untouched, and a merge that stops is aborted with `git merge
 * --abort`, so the head is where it was and no merge is in progress, before the
 * conflicting files are returned.
 *
 * One conflict stays open instead: the default branch also changed a file in
 * `agent`'s own configuration paths, which that agent's sandbox refuses to
 * write, so it could never start this merge itself. A conflicting file inside
 * those paths is aborted and returned as `unwritableFiles`. A merge already
 * open is looked for first and returned as it stands.
 */
export function defaultMergeDefaultTip(
  worktreePath: string,
  tip: string,
  remoteUrl: string | null,
  agent?: string
): MergeDefaultTipResult {
  const refuse = (reason: string, conflictFiles: string[] = []): MergeDefaultTipResult => ({
    ok: false,
    conflictFiles,
    reason
  })
  const oldHead = gitOk(worktreePath, ['rev-parse', 'HEAD'])
  if (!oldHead) return refuse('the worktree head could not be read')
  // An open merge is a worktree with changed files, so it is looked for before that refusal.
  if (mergeInProgress(worktreePath)) return openMergeResult(worktreePath, agent, oldHead, false)
  if (!ensureDefaultTipObject(worktreePath, tip, remoteUrl))
    return refuse(`the default branch tip ${tip} could not be fetched`)
  if (gitOk(worktreePath, ['merge-base', '--is-ancestor', tip, oldHead]) !== null)
    return { ok: true, merged: false, head: oldHead }
  const status = [...NO_HOOKS, 'status', '--porcelain', '--untracked-files=no', '--ignore-submodules=dirty']
  const dirty = gitOk(worktreePath, status)
  if (dirty === null) return refuse('the worktree status could not be read')
  if (dirty.length > 0) return refuse('the worktree has uncommitted tracked changes')
  const env = innerRepositoriesShutEnv(worktreePath, tip)
  if (env === null) return refuse(UNSHUT_SUBMODULE_NAME)
  const mergeArgs = ['-C', worktreePath, ...NO_HOOKS, 'merge', '--no-edit', '--no-ff', '--no-autostash', tip]
  const merged = spawnSync('git', mergeArgs, {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  clearGitReadMemo('git merge')
  if (!merged.error && merged.status === 0 && !mergeInProgress(worktreePath)) {
    const head = gitOk(worktreePath, ['rev-parse', 'HEAD'])
    if (head) return { ok: true, merged: true, oldHead, head }
  }
  const conflictFiles = unmergedPaths(worktreePath)
  const unwritable = inAgentConfig(conflictFiles, agent)
  if (unwritable.length === 0 && conflictFiles.length > 0 && mergeInProgress(worktreePath)) {
    const base = gitOk(worktreePath, ['merge-base', oldHead, tip])
    const changed = base ? gitOk(worktreePath, ['diff', '--name-only', '--no-renames', '-z', base, tip]) : null
    if (inAgentConfig((changed ?? '').split('\0').filter(Boolean), agent).length > 0)
      return openMergeResult(worktreePath, agent, oldHead, true)
  }
  if (mergeInProgress(worktreePath)) abortStopped(worktreePath, 'merge', env)
  const after = gitOk(worktreePath, ['rev-parse', 'HEAD'])
  if (after !== oldHead || mergeInProgress(worktreePath)) {
    return refuse(
      `the merge of ${tip} stopped and could not be undone: the head is at ${after ?? 'an unreadable commit'}, not ${oldHead}`,
      conflictFiles
    )
  }
  if (unwritable.length > 0)
    return { ok: false, conflictFiles, reason: `the merge of ${tip} conflicts`, unwritableFiles: unwritable }
  const output = `${merged.stdout ?? ''}\n${merged.stderr ?? ''}`
  return refuse(
    conflictFiles.length > 0
      ? `the merge of ${tip} conflicts`
      : `the merge of ${tip} failed: ${firstErrorLine(output, merged.error?.message ?? `exit ${merged.status ?? 'unknown'}`)}`,
    conflictFiles
  )
}

/**
 * Rebases the worktree's own commits onto `tip` with `git rebase <tip>`. Refuses
 * without rebasing when the worktree has uncommitted tracked changes, or when
 * the range from the merge base to the head holds a merge commit, which a
 * rebase would drop along with any resolution made inside it. A rebase that
 * stops is aborted, and the head is checked back at its old value with no
 * rebase in progress, before the conflicting files are returned.
 */
export function defaultRebaseOntoDefaultTip(
  worktreePath: string,
  tip: string,
  remoteUrl: string | null
): RebaseOntoTipResult {
  const refuse = (reason: string, conflictFiles: string[] = []): RebaseOntoTipResult => ({
    ok: false,
    conflictFiles,
    reason
  })
  const oldHead = gitOk(worktreePath, ['rev-parse', 'HEAD'])
  if (!oldHead) return refuse('the worktree head could not be read')
  const status = [...NO_HOOKS, 'status', '--porcelain', '--untracked-files=no', '--ignore-submodules=dirty']
  const dirty = gitOk(worktreePath, status)
  if (dirty === null) return refuse('the worktree status could not be read')
  if (dirty.length > 0) return refuse('the worktree has uncommitted tracked changes')
  if (!ensureDefaultTipObject(worktreePath, tip, remoteUrl))
    return refuse(`the default branch tip ${tip} could not be fetched`)
  const base = gitOk(worktreePath, ['merge-base', 'HEAD', tip])
  if (!base) return refuse(`the worktree head has no merge base with ${tip}`)
  const merges = gitOk(worktreePath, ['rev-list', '--merges', `${base}..HEAD`])
  if (merges === null) return refuse(`the commits since ${base} could not be listed`)
  if (merges.length > 0) {
    return refuse(`the branch's own commits since ${base} include a merge commit, which a rebase would drop`)
  }
  const env = innerRepositoriesShutEnv(worktreePath, tip)
  if (env === null) return refuse(UNSHUT_SUBMODULE_NAME)
  const rebased = spawnSync(
    'git',
    ['-C', worktreePath, ...NO_HOOKS, '-c', 'rebase.updateRefs=false', 'rebase', '--no-autostash', tip],
    {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  )
  clearGitReadMemo('git rebase')
  if (!rebased.error && rebased.status === 0 && !rebaseInProgress(worktreePath)) {
    const head = gitOk(worktreePath, ['rev-parse', 'HEAD'])
    if (head) return { ok: true, head }
  }
  const conflictFiles = (
    gitOk(worktreePath, [...NO_HOOKS, 'diff', '--name-only', '--diff-filter=U', '--ignore-submodules=dirty']) ?? ''
  )
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (rebaseInProgress(worktreePath)) abortStopped(worktreePath, 'rebase', env)
  const after = gitOk(worktreePath, ['rev-parse', 'HEAD'])
  if (after !== oldHead || rebaseInProgress(worktreePath)) {
    return refuse(
      `the rebase onto ${tip} stopped and could not be undone: the head is at ${after ?? 'an unreadable commit'}, not ${oldHead}`,
      conflictFiles
    )
  }
  const output = `${rebased.stdout ?? ''}\n${rebased.stderr ?? ''}`
  return refuse(
    conflictFiles.length > 0
      ? `the rebase onto ${tip} conflicts`
      : `the rebase onto ${tip} failed: ${firstErrorLine(output, rebased.error?.message ?? `exit ${rebased.status ?? 'unknown'}`)}`,
    conflictFiles
  )
}

/**
 * Puts the worktree's branch back at `head` after a rebase whose push did not
 * land: the rebased commits are copies of the ones at `head`, so nothing is
 * lost, and `--keep` refuses rather than discard an uncommitted change.
 */
export function defaultRestoreWorktreeHead(worktreePath: string, head: string): boolean {
  gitOk(worktreePath, [...NO_HOOKS, 'reset', '-q', '--keep', head])
  return gitOk(worktreePath, ['rev-parse', 'HEAD']) === head
}

/**
 * The lower bound that measures only the task's own changes: `pushedBase`
 * itself when it is an ancestor of the worktree's head, else its merge base with
 * that head, so changes that reached the remote branch or the default branch
 * without being the task's are never counted as the task's. Falls back to
 * `pushedBase` when git cannot tell.
 */
export function ownChangesRangeBase(worktreePath: string, pushedBase: string | null): string | null {
  if (pushedBase === null) return null
  try {
    const args = ['-C', worktreePath, 'merge-base', '--is-ancestor', pushedBase, 'HEAD']
    runGit(undefined, args, () => {
      execFileSync('git', args, { stdio: 'ignore' })
      return ''
    })
    return pushedBase
  } catch (err) {
    if ((err as { status?: number }).status !== 1) return pushedBase
  }
  const mergeBase = gitOk(worktreePath, ['merge-base', pushedBase, 'HEAD'])
  return mergeBase ? mergeBase.trim() : pushedBase
}

/**
 * O1/O2: the worktree's own uncommitted-and-committed diff text since `base`
 * (`git diff --unified=0 <base>`, run inside the worktree so a linked
 * worktree's own working-tree state is what is compared, never the main
 * checkout's) — what the after-turn credential scan reads. `null` on any
 * failure, so the scan simply has nothing to read rather than treating an
 * unreadable diff as clean.
 *
 * `git diff` never lists an untracked file regardless
 * of flags, so a recognized credential value written into a brand-new
 * unstaged file would otherwise reach the driver's commit unscanned. Each
 * untracked file's own raw content (`git ls-files --others
 * --exclude-standard`, read directly off the worktree) is appended, never
 * diffed, named by its own path so a finding's `location` still points
 * somewhere real. An unreadable file fails the scan closed before publication.
 */
export function defaultGitWorktreeDiffText(worktreePath: string, base: string): string | null {
  let text: string | null
  try {
    text = execFileSync('git', ['-C', worktreePath, 'diff', '--unified=0', '--ignore-submodules=dirty', base], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024
    })
  } catch {
    return null
  }
  let untrackedPaths: string[] = []
  try {
    untrackedPaths = execFileSync('git', ['-C', worktreePath, 'ls-files', '--others', '--exclude-standard'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  } catch {
    return null
  }
  for (const path of untrackedPaths) {
    try {
      const content = readFileSync(join(worktreePath, path), 'utf8')
      text += `\n--- untracked: ${path} ---\n${content
        .split(/\r?\n/)
        .map((line) => `+${line}`)
        .join('\n')}`
    } catch {
      return null
    }
  }
  return text
}

/**
 * O2: stages everything and makes ONE commit under `header`, returning the
 * new HEAD sha. Runs the repository's own `commit-msg`/`pre-commit` hooks
 * (never `--no-verify`) — a hook that refuses throws, surfaced by the caller.
 */
export type CommitWorktreeResult =
  | { ok: true; sha: string }
  | { ok: false; check: 'commit-hook'; errorLine: string; output: string }

/** True only when Git's own trace says a commit hook exited non-zero. */
export function traceHasRefusingHook(trace: string, names: ReadonlySet<string>): boolean {
  const hooks = new Set<number>()
  for (const line of trace.split('\n')) {
    try {
      const event = JSON.parse(line) as {
        event?: string
        child_id?: number
        child_class?: string
        hook_name?: string
        code?: number
      }
      if (
        event.event === 'child_start' &&
        event.child_class === 'hook' &&
        typeof event.hook_name === 'string' &&
        names.has(event.hook_name) &&
        typeof event.child_id === 'number'
      ) {
        hooks.add(event.child_id)
      }
      if (
        event.event === 'child_exit' &&
        typeof event.child_id === 'number' &&
        hooks.has(event.child_id) &&
        typeof event.code === 'number' &&
        event.code !== 0
      ) {
        return true
      }
    } catch {
      // Trace2 is newline-delimited JSON; an unreadable line proves nothing.
    }
  }
  return false
}

export type PublicationRefusal = {
  kind: 'refused'
  check: string
  errorLine: string
  reason: string
  signature: string
}

// --- the controller's own copy of the history --------------------------------

/** The copy's folder name, directly under the task's control folder. */
const OWN_HISTORY_NAME = 'own-history.git'

/**
 * Where a task's copy of the history lies: a bare repository in the task's control folder under the runtime root, which
 * no Developer sandbox may write and the after-turn check watches.
 */
export function ownHistoryPath(runtimeRoot: string, task: number): string {
  return resolve(runPath(runtimeRoot, task, { area: 'control', file: OWN_HISTORY_NAME }))
}

const DEFAULT_REF = 'refs/vinaya/default'
const PUSHED_REF = 'refs/vinaya/pushed'
const HEAD_REF = 'refs/vinaya/head'
const DECLARED_OUTPUTS_FILE = 'vinaya-declared-outputs.json'

/** Variables that would send a git command to another repository than the one it names. */
const REPOSITORY_VARIABLES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_SHALLOW_FILE'
]

/** No clean-up in the background, which would write into the control folder after the call, and no hook or monitor. */
const COPY_SETTINGS = [
  '-c',
  'gc.auto=0',
  '-c',
  'maintenance.auto=false',
  '-c',
  'fetch.writeCommitGraph=false',
  '-c',
  'core.commitGraph=false',
  ...NO_HOOKS,
  '-c',
  'core.fsmonitor=false'
]

/** The short environment of every git command that reads the copy or the worktree for it: no user or system settings. */
function copyEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_GRAFT_FILE: '/dev/null/grafts'
  }
}

/**
 * The environment of a fetch from the configured remote: the controller's own, with its credential settings, since the
 * command runs on the copy and reads no setting of a worktree.
 */
function remoteEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' }
  for (const name of REPOSITORY_VARIABLES) delete env[name]
  return env
}

/** The program that serves a fetch from the worktree, with everything that would change its answer turned off. */
const WORKTREE_UPLOAD_PACK = [
  'GIT_GRAFT_FILE=/dev/null/grafts GIT_NO_REPLACE_OBJECTS=1 GIT_NO_LAZY_FETCH=1 git',
  '-c core.hooksPath=/dev/null -c core.fsmonitor=false -c core.commitGraph=false',
  '-c uploadpack.allowFilter=true -c uploadpack.allowAnySHA1InWant=true upload-pack'
].join(' ')

type GitRun = { ok: true; stdout: string } | { ok: false; reason: string }

/**
 * Runs one git command under a time limit. It leads its own process group, so the limit also ends the programs the
 * command started, which would otherwise go on and hold its output open.
 */
function runGitWithin(args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<GitRun> {
  return new Promise((done) => {
    const child = spawn('git', [...args], { cwd: tmpdir(), env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    const timer = setTimeout(() => {
      timedOut = true
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }, timeoutMs)
    child.on('error', (err) => {
      clearTimeout(timer)
      done({ ok: false, reason: err.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (timedOut) done({ ok: false, reason: `git did not finish within ${timeoutMs} ms` })
      else if (code === 0) done({ ok: true, stdout })
      else {
        const said = /^(?:fatal|error): .*$/m.exec(stderr)?.[0]
        done({ ok: false, reason: said ?? firstErrorLine(stderr, `git exited ${code ?? 'on a signal'}`) })
      }
    })
  })
}

function removeLocks(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'objects') removeLocks(path)
    } else if (entry.name.endsWith('.lock')) rmSync(path, { force: true })
  }
}

/** The two places the copy fetches from: the configured remote and the task's worktree. */
type CopySource = 'configured' | 'worktree'

/** The controller's copy. Every read runs on the copy alone, with `copyEnv`, and never fetches a missing object. */
export class OwnHistory {
  constructor(readonly dir: string) {}

  private read(args: readonly string[]): string {
    return execFileSync('git', [`--git-dir=${this.dir}`, ...COPY_SETTINGS, ...args], {
      cwd: tmpdir(),
      env: copyEnv(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024
    })
  }

  private ok(args: readonly string[]): string | null {
    try {
      return this.read(args).trim()
    } catch {
      return null
    }
  }

  commit(ref: string): string | null {
    return this.ok(['rev-parse', '-q', '--verify', `${ref}^{commit}`])
  }

  /** The default branch's tip as last fetched from the remote. */
  tip(): string | null {
    return this.commit(DEFAULT_REF)
  }

  /** The task branch as last fetched from the remote: what was pushed. */
  pushed(): string | null {
    return this.commit(PUSHED_REF)
  }

  /** Whether `descendant` holds `ancestor`; false too when git cannot tell. */
  contains(ancestor: string, descendant: string): boolean {
    return this.ok(['merge-base', '--is-ancestor', ancestor, descendant]) !== null
  }

  mergeBase(a: string, b: string): string {
    const base = this.ok(['merge-base', a, b])
    if (!base) throw new Error(`the copy of the history holds no common commit of ${a} and ${b}`)
    return base
  }

  /** The paths that differ between two commits, a moved file under both names. Throws when git cannot list them. */
  diff(from: string, to: string): string[] {
    return this.read(['diff-tree', '-r', '--name-only', '--no-renames', '-z', from, to]).split('\0').filter(Boolean)
  }

  /** Every path a commit of `head` outside `tip` changed, a merge by what differs from all its parents. */
  pathsOfCommitsOutside(head: string, tip: string): string[] {
    return this.read(['log', '--name-only', '--no-renames', '-c', '-z', '--format=', head, `^${tip}`])
      .split('\0')
      .map((path) => path.replace(/^\n+/, ''))
      .filter(Boolean)
  }

  /** The newest merged-in parent among the merge commits of `since..head` that `tip` contains. */
  mergedParent(head: string, since: string, tip: string): string | null {
    const merges = this.read(['rev-list', '--topo-order', '--merges', '--parents', `^${since}`, head]).trim()
    for (const line of merges.split('\n').filter(Boolean)) {
      const [, ...parents] = line.trim().split(/\s+/)
      const found = parents.slice(1).find((parent) => this.contains(parent, tip))
      if (found) return found
    }
    return null
  }

  /** Each path's `<mode> <object>` at `commit`, absent when the commit has no such path. */
  entries(commit: string, paths: readonly string[]): Map<string, string> {
    if (paths.length === 0) return new Map()
    return parseTreeListing(
      this.read(['--literal-pathspecs', 'ls-tree', '-r', '-z', '--full-tree', commit, '--', ...paths])
    )
  }

  /** `defaultClassifyAgainstDefaultTip`, asked of the copy. */
  classify(head: string, tip: string, paths: readonly string[]): DefaultTipClassification {
    const classified: DefaultTipClassification = { sameAsTip: [], mainDrift: [], taskChanged: [] }
    if (paths.length === 0) return classified
    const atHead = this.entries(head, paths)
    const atTip = this.entries(tip, paths)
    const atBase = this.entries(this.mergeBase(head, tip), paths)
    for (const path of paths) sortAgainstTip(classified, path, atHead, atTip, atBase)
    return classified
  }

  /** The declared generated outputs as last read while the remote answered. */
  declaredOutputs(): Set<string> {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(this.dir, DECLARED_OUTPUTS_FILE), 'utf8'))
      return new Set(Array.isArray(parsed) ? parsed.filter((path): path is string => typeof path === 'string') : [])
    } catch {
      return new Set()
    }
  }

  saveDeclaredOutputs(paths: ReadonlySet<string>): void {
    writeFileSync(join(this.dir, DECLARED_OUTPUTS_FILE), `${JSON.stringify([...paths].sort())}\n`)
  }

  /** Whether the copy holds every commit the named ones reach. */
  connected(commits: readonly string[]): boolean {
    return !existsSync(join(this.dir, 'shallow')) && this.ok(['rev-list', '--quiet', ...commits, '--']) !== null
  }

  discard(): void {
    rmSync(this.dir, { recursive: true, force: true })
  }

  /** Whether git can read the copy and every commit it names. */
  private readable(): boolean {
    if (this.ok(['rev-parse', '--is-bare-repository']) !== 'true') return false
    const refs = this.ok(['for-each-ref', '--format=%(objectname)'])
    if (refs === null) return false
    const named = refs.split('\n').filter(Boolean)
    return named.length === 0 || this.connected(named)
  }

  /** Makes the copy, or makes it afresh when git can no longer read it. Throws when the folder cannot be written. */
  prepare(): void {
    if (existsSync(this.dir)) {
      // A fetch that was cut off leaves its lock files, and nothing else writes here while a call prepares the copy.
      removeLocks(this.dir)
      if (this.readable()) {
        const probe = join(this.dir, 'vinaya-writable')
        writeFileSync(probe, '')
        rmSync(probe)
        return
      }
      this.discard()
    }
    mkdirSync(this.dir, { recursive: true })
    execFileSync('git', ['init', '-q', '--bare', '--template=', this.dir], {
      cwd: tmpdir(),
      env: copyEnv(),
      stdio: ['ignore', 'pipe', 'pipe']
    })
    this.read(['config', 'gc.auto', '0'])
    this.read(['config', 'maintenance.auto', 'false'])
  }

  /** Names one of the copy's two sources, as a source that leaves file contents behind. */
  setSource(name: CopySource, url: string): void {
    for (const [key, value] of [
      ['url', url],
      ['promisor', 'true'],
      ['partialclonefilter', 'blob:none']
    ] as const)
      this.read(['config', `remote.${name}.${key}`, value])
  }
}

export type OwnHistoryRefresh =
  /** The copy holds the task's head. `remoteFailure` says why the remote's branches could not be refreshed, if so. */
  | { kind: 'ready'; remoteFailure: string | null }
  /** The remote did not answer and no earlier call fetched the default branch. */
  | { kind: 'no-default-branch'; reason: string }
  /** The controller's own folder cannot be written: no fault of the worktree. */
  | { kind: 'unwritable'; reason: string }
  /** The worktree keeps the copy from getting the task's commits. */
  | { kind: 'refused'; reason: string }

export type OwnHistoryRefreshInput = {
  dir: string
  /** The configured remote's address, from the controller's own record. */
  remoteUrl: string
  branch: string
  worktree: string
  /** The task's head in the worktree. */
  head: string
  /** One time limit for each git command that talks to the remote or the worktree; the defaults suit a real one. */
  timeoutMs?: number
}

const LIST_TIMEOUT_MS = 30_000
const REMOTE_FETCH_TIMEOUT_MS = 180_000
const WORKTREE_FETCH_TIMEOUT_MS = 120_000

/** A fetch into the copy of names and content ids only, which is all a decision needs. */
const fetchIntoCopy = (dir: string, extra: readonly string[]): string[] => [
  `--git-dir=${dir}`,
  ...COPY_SETTINGS,
  'fetch',
  '-q',
  '--no-tags',
  '--no-recurse-submodules',
  '--no-write-fetch-head',
  '--filter=blob:none',
  ...extra
]

/**
 * Brings the copy up to date: the default branch and the pushed task branch from the configured remote, the task's head
 * from the worktree by its path. The copy shares no file with the worktree's git folder.
 */
export async function refreshOwnHistory(input: OwnHistoryRefreshInput): Promise<OwnHistoryRefresh> {
  const history = new OwnHistory(input.dir)
  try {
    history.prepare()
    history.setSource('configured', input.remoteUrl)
    history.setSource('worktree', resolve(input.worktree))
  } catch (err) {
    return { kind: 'unwritable', reason: err instanceof Error ? err.message : String(err) }
  }
  const remoteFailure = await fetchFromRemote(history, input)
  if (history.tip() === null)
    return { kind: 'no-default-branch', reason: remoteFailure ?? 'the remote has no default branch' }
  const fetch = fetchIntoCopy(history.dir, [
    `--upload-pack=${WORKTREE_UPLOAD_PACK}`,
    'worktree',
    `+${input.head}:${HEAD_REF}`
  ])
  const limit = input.timeoutMs ?? WORKTREE_FETCH_TIMEOUT_MS
  let fetched = await runGitWithin(fetch, copyEnv(), limit)
  if (!fetched.ok) {
    removeLocks(history.dir)
    fetched = await runGitWithin(fetch, copyEnv(), limit)
  }
  if (!fetched.ok) {
    removeLocks(history.dir)
    return {
      kind: 'refused',
      reason: `the task's commits could not be fetched from the worktree, twice: ${fetched.reason}`
    }
  }
  // A fetch that ends without an error proves nothing: a worktree can keep a commit back.
  const named = [input.head, history.tip(), history.pushed()].filter((commit): commit is string => commit !== null)
  if (history.commit(HEAD_REF) !== input.head || !history.connected(named)) {
    history.discard()
    return {
      kind: 'refused',
      reason: `after a finished fetch from the worktree, the copy lacks a commit of the task's head ${input.head}`
    }
  }
  return { kind: 'ready', remoteFailure }
}

/** Fetches the default branch and the task's pushed branch. Answers why it could not, or `null`. */
async function fetchFromRemote(history: OwnHistory, input: OwnHistoryRefreshInput): Promise<string | null> {
  const main = 'refs/heads/main'
  const task = `refs/heads/${input.branch}`
  const env = remoteEnv()
  const listed = await runGitWithin(['ls-remote', input.remoteUrl, main, task], env, input.timeoutMs ?? LIST_TIMEOUT_MS)
  if (!listed.ok) return listed.reason
  const refs = new Set(listed.stdout.split('\n').map((line) => line.split('\t')[1]))
  if (!refs.has(main)) return 'the remote lists no default branch'
  const specs = [`+${main}:${DEFAULT_REF}`, ...(refs.has(task) ? [`+${task}:${PUSHED_REF}`] : [])]
  const fetched = await runGitWithin(
    fetchIntoCopy(history.dir, ['configured', ...specs]),
    env,
    input.timeoutMs ?? REMOTE_FETCH_TIMEOUT_MS
  )
  if (!fetched.ok) {
    removeLocks(history.dir)
    return fetched.reason
  }
  if (!refs.has(task)) rmSync(join(history.dir, PUSHED_REF), { force: true })
  return null
}

/** What the copy and the worktree together say the task changed. */
export type OwnJudgement = {
  history: OwnHistory
  /** The task's head, the default branch's tip, and the commit the changes are measured from. */
  head: string
  tip: string
  base: string
  /** True when the default branch could not be refreshed: no path then counts as the default branch's. */
  stale: boolean
  /** The commit of an open merge, when it is the default branch's and the head does not hold it. */
  incoming: string | null
  /** Every changed path: the committed ones from the copy, the uncommitted ones from the worktree. */
  changedPaths: string[]
  uncommitted: Set<string>
}

/**
 * The task's changes, judged over the copy by the rule the publication range follows: from the default-branch commit
 * the turn merged in, else from what was pushed, else from where the branch left the default branch. Throws when git
 * cannot answer, so an unreadable fact never reads as no change.
 */
export function judgeOwnHistory(input: {
  history: OwnHistory
  worktree: string
  head: string
  stale: boolean
  /** Whether the pushed task branch is the lower bound, or the branch's own base. */
  fromPushed: boolean
  /** The default-branch commit the Developer fast-forwarded onto, if any. */
  fastForwardBase: string | null
  /** Whether a conflict is being retried, which is measured from the default branch. */
  conflictRetry: boolean
}): OwnJudgement {
  const { history, worktree, head, stale } = input
  const tip = history.tip()
  if (tip === null) throw new Error('the copy of the history holds no default branch')
  const fastForward = input.fastForwardBase
  let since: string
  if (fastForward !== null && history.contains(fastForward, tip) && history.contains(fastForward, head)) {
    since = fastForward
  } else {
    const bound = (input.fromPushed ? history.pushed() : null) ?? history.mergeBase(head, tip)
    since = history.contains(bound, head) ? bound : history.mergeBase(bound, head)
  }
  // Git writes no open merge of a commit the head already has: a record naming one was written by hand.
  const mergeHead = gitOk(worktree, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])
  const incoming =
    mergeHead !== null && history.contains(mergeHead, tip) && !history.contains(mergeHead, head) ? mergeHead : null
  const merged = incoming ?? history.mergedParent(head, since, tip)
  const base = merged ?? (input.conflictRetry ? tip : since)
  const committed = history.diff(base, head)
  if (merged !== null) {
    const advanced = new Set(history.diff(merged, tip))
    committed.push(...history.diff(tip, head).filter((path) => advanced.has(path)))
  }
  if (stale) committed.push(...history.pathsOfCommitsOutside(head, tip))
  const uncommitted = uncommittedPaths(worktree)
  if (uncommitted === null) throw new Error('the uncommitted files of the worktree could not be listed')
  let changedPaths = [...new Set([...committed, ...uncommitted])]
  // What the worktree holds exactly as the commit being merged does is what the open merge brings in.
  if (incoming !== null && !stale) {
    const brought = new Set(worktreePathsMatching(worktree, history.entries(incoming, changedPaths), changedPaths))
    changedPaths = changedPaths.filter((path) => !brought.has(path))
  }
  return { history, head, tip, base, stale, incoming, changedPaths, uncommitted: new Set(uncommitted) }
}
