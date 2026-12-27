/**
 * The controller's own copy of a task's history: where it lies, how it is filled, and what it says the task changed.
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, type Stats, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { runPath } from '@harness/kernel/run-paths.js'
import { firstErrorLine } from '../actions/live-developer-context.js'
import {
  type DefaultTipClassification,
  gitOk,
  NO_HOOKS,
  parseTreeListing,
  sortAgainstTip,
  uncommittedPaths,
  worktreePathsMatching
} from './git-defaults.js'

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

/**
 * No clean-up in the background, which would write into the control folder after the call, and no hook or monitor. A
 * function, since this module and `git-defaults.js` load each other and `NO_HOOKS` may not be set yet at load time.
 */
const copySettings = (): string[] => [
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

/** Where a git command that names no repository runs: a folder no Developer can put one in. */
const NO_REPOSITORY_CWD = '/'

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
    const child = spawn('git', [...args], {
      cwd: NO_REPOSITORY_CWD,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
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

/** git could not read the copy itself, so the copy is made afresh. */
export class CopyReadError extends Error {}

/** The operator's own ignore file, which the controller's commit honours and no Developer sandbox may write. */
function operatorExcludesFile(dir: string): string {
  try {
    const named = execFileSync('git', [`--git-dir=${dir}`, 'config', '--path', '--get', 'core.excludesFile'], {
      cwd: NO_REPOSITORY_CWD,
      env: remoteEnv(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
    if (named) return named
  } catch {
    // Unset: git's own default place.
  }
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'git', 'ignore')
}

/** The `.gitignore` files of a tree listing, as their paths and content ids. */
function ignoreFiles(listing: string): { path: string; id: string }[] {
  return [...parseTreeListing(listing)]
    .filter(([path, entry]) => /(^|\/)\.gitignore$/.test(path) && entry.startsWith('100'))
    .map(([path, entry]) => ({ path, id: entry.slice(entry.indexOf(' ') + 1) }))
}

function statOf(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch (err) {
    const code = (err as { code?: string }).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw err
  }
}

/** The controller's copy. Every read runs on the copy alone, with `copyEnv`, and never fetches a missing object. */
export class OwnHistory {
  constructor(readonly dir: string) {}

  private read(args: readonly string[]): string {
    try {
      return execFileSync('git', [`--git-dir=${this.dir}`, ...copySettings(), ...args], {
        cwd: tmpdir(),
        env: copyEnv(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 256 * 1024 * 1024
      })
    } catch (err) {
      throw new CopyReadError(err instanceof Error ? err.message : String(err))
    }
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

  /**
   * Fetches the content of the default branch's `.gitignore` files, the only file contents the copy holds. Answers why
   * it could not, or `null`.
   */
  async holdIgnoreFiles(env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string | null> {
    const tip = this.tip()
    if (tip === null) return null
    for (const { id } of ignoreFiles(this.read(['ls-tree', '-r', '-z', '--full-tree', tip]))) {
      if (this.ok(['cat-file', '-e', id]) !== null) continue
      const { GIT_NO_LAZY_FETCH: _, ...lazy } = env
      const got = await runGitWithin(
        [`--git-dir=${this.dir}`, ...copySettings(), 'cat-file', '-e', id],
        lazy,
        timeoutMs
      )
      if (!got.ok) return got.reason
    }
    return null
  }

  /**
   * The paths the worktree's files hold otherwise than `head`: changed, gone or untracked. Read by git of the copy, with
   * an index of its own, so nothing the worktree's git folder says of a file is asked: not its index, its objects or its
   * exclude file. A file is ignored only by the `.gitignore` files the default branch commits and the operator's own.
   */
  differingFiles(worktree: string, head: string): string[] {
    if (!existsSync(worktree)) return []
    const scratch = join(this.dir, 'vinaya-worktree')
    rmSync(scratch, { recursive: true, force: true })
    const rules = join(scratch, 'rules')
    mkdirSync(rules, { recursive: true })
    try {
      const env = { ...copyEnv(), GIT_INDEX_FILE: join(scratch, 'index') }
      const excludes = operatorExcludesFile(this.dir)
      const git = (tree: string, args: readonly string[], input?: string): string =>
        execFileSync(
          'git',
          [
            `--git-dir=${this.dir}`,
            `--work-tree=${tree}`,
            ...copySettings(),
            '-c',
            `core.excludesFile=${excludes}`,
            ...args
          ],
          {
            cwd: tree,
            env,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
            maxBuffer: 256 * 1024 * 1024,
            ...(input === undefined ? {} : { input })
          }
        )
      const root = resolve(worktree)
      git(root, ['read-tree', head])
      git(root, ['update-index', '-q', '--refresh'])
      const changed = git(root, ['diff-files', '--name-only', '--no-renames', '--ignore-submodules=dirty', '-z'])
        .split('\0')
        .filter(Boolean)

      const tip = this.tip()
      const listing = tip === null ? '' : this.read(['ls-tree', '-r', '-z', '--full-tree', tip])
      for (const { path, id } of ignoreFiles(listing)) {
        // A content the copy does not hold ignores nothing, which only adds to the listing.
        if (this.ok(['cat-file', '-e', id]) === null) continue
        mkdirSync(dirname(join(rules, path)), { recursive: true })
        writeFileSync(join(rules, path), this.read(['cat-file', 'blob', id]))
      }

      // Every untracked path, a folder with nothing tracked as one name, then opened only when no rule ignores it.
      let batch = git(root, ['ls-files', '--others', '--directory', '--no-empty-directory', '-z'])
        .split('\0')
        .filter(Boolean)
        .map((path) => path.replace(/\/$/, ''))
      const untracked: string[] = []
      while (batch.length > 0) {
        for (const path of batch)
          if (statOf(join(root, path))?.isDirectory() && statOf(join(rules, path)) === null)
            mkdirSync(join(rules, path), { recursive: true })
        const ignored = ignoredByRules(git, rules, batch)
        const next: string[] = []
        for (const path of batch) {
          if (ignored.has(path)) continue
          if (!statOf(join(root, path))?.isDirectory()) untracked.push(path)
          else if (statOf(join(root, path, '.git')) !== null) untracked.push(`${path}/`)
          else for (const name of readdirSync(join(root, path))) next.push(`${path}/${name}`)
        }
        batch = next
      }
      return [...changed, ...untracked]
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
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

/** Which of `paths` the ignore files under `rules` ignore. */
function ignoredByRules(
  git: (tree: string, args: readonly string[], input?: string) => string,
  rules: string,
  paths: readonly string[]
): Set<string> {
  let out: string
  try {
    // `./` keeps a name that begins with a colon from reading as a pattern.
    const input = `${paths.map((path) => `./${path}`).join('\0')}\0`
    out = git(rules, ['check-ignore', '--no-index', '-v', '-n', '-z', '--stdin'], input)
  } catch (err) {
    // Exit 1 says that no path matched.
    const failed = err as { status?: number; stdout?: string }
    if (failed.status !== 1) throw err
    out = String(failed.stdout ?? '')
  }
  const fields = out.split('\0')
  const ignored = new Set<string>()
  // Four fields a path: the rule's file, its line, its pattern and the path.
  for (let at = 0; at + 3 < fields.length; at += 4) {
    const pattern = fields[at + 2] ?? ''
    if (pattern !== '' && !pattern.startsWith('!')) ignored.add((fields[at + 3] ?? '').replace(/^\.\//, ''))
  }
  return ignored
}

const LIST_TIMEOUT_MS = 30_000
const REMOTE_FETCH_TIMEOUT_MS = 180_000
const WORKTREE_FETCH_TIMEOUT_MS = 120_000

/** A fetch into the copy of names and content ids only, which is all a decision needs. */
const fetchIntoCopy = (dir: string, extra: readonly string[]): string[] => [
  `--git-dir=${dir}`,
  ...copySettings(),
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
  // Names the copy, so no repository around the working folder is found and its settings obeyed.
  const list = [`--git-dir=${history.dir}`, 'ls-remote', input.remoteUrl, main, task]
  const listed = await runGitWithin(list, env, input.timeoutMs ?? LIST_TIMEOUT_MS)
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
  return history.holdIgnoreFiles(env, input.timeoutMs ?? REMOTE_FETCH_TIMEOUT_MS)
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

/** The files a sparse checkout left out of the worktree; `core.sparseCheckout` is read from settings no Developer writes. */
function sparseLeftOut(worktree: string): Set<string> {
  if (gitOk(worktree, ['config', '--bool', 'core.sparseCheckout']) !== 'true') return new Set()
  return new Set(
    (gitOk(worktree, ['ls-files', '-t', '-z']) ?? '')
      .split('\0')
      .filter((entry) => entry.startsWith('S '))
      .map((entry) => entry.slice(2))
      .filter((path) => !existsSync(join(worktree, path)))
  )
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
  const listed = uncommittedPaths(worktree)
  if (listed === null) throw new Error('the uncommitted files of the worktree could not be listed')
  // The worktree's own listing can leave a file out, so the files are also read against the copy.
  const uncommitted = [...new Set([...listed, ...history.differingFiles(worktree, head)])]
  // A file a sparse checkout left out is no change.
  const leftOut = sparseLeftOut(worktree)
  let changedPaths = [...new Set([...committed, ...uncommitted.filter((path) => !leftOut.has(path))])]
  // What the worktree holds exactly as the commit being merged does is what the open merge brings in.
  if (incoming !== null && !stale) {
    const brought = new Set(worktreePathsMatching(worktree, history.entries(incoming, changedPaths), changedPaths))
    changedPaths = changedPaths.filter((path) => !brought.has(path))
  }
  return {
    history,
    head,
    tip,
    base,
    stale,
    incoming,
    changedPaths,
    uncommitted: new Set(uncommitted.filter((path) => !leftOut.has(path)))
  }
}
