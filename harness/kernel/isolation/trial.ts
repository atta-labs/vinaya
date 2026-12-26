/**
 * The closed launch of an evaluation trial: what it may read, the small folder
 * of files made for it with its frozen Issue, and what each role's launch is
 * narrowed to. A trial only takes access away from a normal launch.
 *
 * Nothing here reads the environment or the host's platform: the caller reads
 * both once, at its start, and passes them in as values.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'

/** The environment setting that starts a task run as an evaluation trial. */
export const TRIAL_SETTING_ENV = 'VINAYA_EVALUATION_TRIAL'
/** The one value the setting takes. */
export const TRIAL_SETTING_VALUE = '1'

/** Whether the setting asks for a trial. Absent: no. Any other value than the one it takes is refused. */
export function readTrialSetting(value: string | undefined): boolean {
  if (value === undefined) return false
  if (value === TRIAL_SETTING_VALUE) return true
  throw new Error(
    `${TRIAL_SETTING_ENV} takes only "${TRIAL_SETTING_VALUE}"; "${value}" is refused and no agent is started`
  )
}

export interface TrialDeniedRoots {
  /** Folders the sandboxed shell may not read, but for the exact list. */
  shell: string[]
  /** The same for the file tools, which also refuse other spellings of the same files. */
  fileTools: string[]
}

/** The folders that hold people's files. Known for macOS only; any other system is refused. */
export function trialDeniedRoots(platform: string): TrialDeniedRoots {
  if (platform !== 'darwin')
    throw new Error(
      `an evaluation trial cannot work out what to refuse on ${platform}: the list is known for macOS only, so no agent is started`
    )
  const people = ['/Users', '/private/tmp', '/private/var/folders', '/private/var/tmp', '/Volumes']
  return { shell: [...people, '/System/Volumes/Data', '/.vol'], fileTools: [...people, '/System/Volumes', '/.vol'] }
}

export interface TrialPrograms {
  bun: string
  node: string
}

/** The resolved program files of Bun and Node on `path`. A program that is not found refuses the trial. */
export function resolveTrialPrograms(path: string): TrialPrograms {
  const find = (name: string): string => {
    for (const dir of path.split(':')) {
      if (!isAbsolute(dir)) continue
      const candidate = join(dir, name)
      try {
        if (statSync(candidate).isFile()) return realpathSync(candidate)
      } catch {
        // Not in this folder.
      }
    }
    throw new Error(`an evaluation trial found no ${name} program on PATH, so no agent is started`)
  }
  return { bun: find('bun'), node: find('node') }
}

/** What a trial works out once, at its start, from values the caller read. */
export interface TrialStart {
  deniedRoots: TrialDeniedRoots
  programs: TrialPrograms
  /** The starting `PATH`, which the trial's own programs go in front of. */
  path: string
}

export function startTrial(input: { agent: string; platform: string; path: string }): TrialStart {
  if (input.agent !== 'claude')
    throw new Error(`an evaluation trial runs Claude Code only; ${input.agent} is refused and no agent is started`)
  return {
    deniedRoots: trialDeniedRoots(input.platform),
    programs: resolveTrialPrograms(input.path),
    path: input.path
  }
}

/**
 * A run stays what it started as. A trial continued without the setting would launch its agents open, so it is
 * refused, and so is a normal run continued as a trial. `started` says the run has already begun; `marker` is the
 * file that records a trial.
 */
export function bindTrialToRun(input: { marker: string; asked: boolean; started: boolean; record: boolean }): void {
  const recorded = existsSync(input.marker)
  if (recorded && !input.asked)
    throw new Error(
      `this run started as an evaluation trial: set ${TRIAL_SETTING_ENV}=${TRIAL_SETTING_VALUE} to continue it; no agent is started`
    )
  if (!recorded && input.asked) {
    if (input.started)
      throw new Error(
        'this run started as a normal run and cannot continue as an evaluation trial; no agent is started'
      )
    if (!input.record) return
    mkdirSync(dirname(input.marker), { recursive: true })
    writeFileSync(input.marker, TRIAL_SETTING_VALUE + '\n')
  }
}

/** The task Issue as `gh issue view --json` answers it, frozen when the trial starts. */
export interface TrialIssue {
  number: number
  title: string
  body: string
  [field: string]: unknown
}

export interface FrozenTrialIssue {
  repository: string
  issue: TrialIssue
}

/** The frozen Issue a trial folder already holds, or `null`. */
export function frozenTrialIssue(folder: string): FrozenTrialIssue | null {
  try {
    return JSON.parse(readFileSync(join(folder, 'issue.json'), 'utf8')) as FrozenTrialIssue
  } catch {
    return null
  }
}

// The one `gh` a trial's agent finds: it answers `issue view` for the trial's own Issue and nothing else.
const GH_PROGRAM = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const frozen = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'issue.json'), 'utf8'))
const refuse = () => {
  process.stderr.write("gh: this evaluation trial answers only 'gh issue view' for its own Issue\n")
  process.exit(1)
}
const [group, verb, ...rest] = process.argv.slice(2)
if (group !== 'issue' || verb !== 'view') refuse()
let number
let fields
let query
for (let index = 0; index < rest.length; index += 1) {
  const word = rest[index]
  const equals = word.startsWith('--') ? word.indexOf('=') : -1
  const flag = equals < 0 ? word : word.slice(0, equals)
  const value = () => (equals < 0 ? rest[(index += 1)] : word.slice(equals + 1))
  if (flag === '--json') fields = String(value() || '').split(',')
  else if (flag === '--jq' || flag === '-q') query = String(value() || '')
  else if (flag === '--repo' || flag === '-R') {
    if (String(value() || '').toLowerCase() !== frozen.repository.toLowerCase()) refuse()
  } else if (flag.startsWith('-') || number !== undefined) refuse()
  else number = flag
}
const issue = frozen.issue
if (number !== String(issue.number) && number !== '#' + issue.number) refuse()
const has = (name) => Object.prototype.hasOwnProperty.call(issue, name)
if (fields === undefined) {
  if (query !== undefined) refuse()
  process.stdout.write('title:\t' + issue.title + '\nnumber:\t' + issue.number + '\n--\n' + issue.body + '\n')
} else {
  if (!fields.every(has)) refuse()
  const picked = Object.fromEntries(fields.map((name) => [name, issue[name]]))
  if (query === undefined) process.stdout.write(JSON.stringify(picked) + '\n')
  else {
    const match = /^\.([A-Za-z]+)$/.exec(query)
    if (!match || !fields.includes(match[1])) refuse()
    const found = picked[match[1]]
    process.stdout.write((typeof found === 'string' ? found : JSON.stringify(found)) + '\n')
  }
}
`

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

export interface TrialFolderInput {
  /** Where the folder is made. No role may write here. */
  folder: string
  /** `owner/repo`, the only repository the folder's `gh` accepts. */
  repository: string
  issue: TrialIssue
  programs: TrialPrograms
  /** The role's scratch folder, which its shell commands use as `TMPDIR`. */
  scratch: string
}

/** Makes the trial's small folder: its programs, its frozen Issue copy and the empty settings its tools read. */
export function makeTrialFolder(input: TrialFolderInput): string {
  mkdirSync(input.folder, { recursive: true })
  const folder = realpathSync(input.folder)
  const bin = join(folder, 'bin')
  for (const name of ['bin', 'git', 'vercel', 'turbo', 'xdg']) mkdirSync(join(folder, name), { recursive: true })
  writeFileSync(
    join(folder, 'issue.json'),
    JSON.stringify({ repository: input.repository, issue: input.issue }, null, 2) + '\n'
  )
  // Stops Node looking for a package file in the folders above, which a trial refuses to read.
  writeFileSync(join(bin, 'package.json'), '{ "type": "commonjs" }\n')
  writeFileSync(join(bin, 'gh'), GH_PROGRAM, { mode: 0o755 })
  for (const [name, program] of [
    ['bun', input.programs.bun],
    ['bunx', input.programs.bun],
    ['node', input.programs.node]
  ] as const) {
    rmSync(join(bin, name), { force: true })
    symlinkSync(program, join(bin, name))
  }
  writeFileSync(join(folder, 'git', 'config'), '[user]\n\tname = Vinaya Trial\n\temail = trial@vinaya.invalid\n')
  // Sourced before each shell command: a user profile may have put another `gh` ahead of this one.
  writeFileSync(
    join(folder, 'env.sh'),
    `export PATH=${shellQuote(bin)}:"$PATH"\nexport TMPDIR=${shellQuote(input.scratch)}\n`
  )
  return folder
}

/** The values a role's launch is narrowed with. */
export interface TrialLaunch extends TrialStart {
  /** The folder `makeTrialFolder` made. */
  folder: string
  /** Where a role with no scratch folder of its own gets one. */
  scratchRoot: string
  /** The folder holding one folder per review round, and each reviewing role's name in its copy's folder name. */
  reviewCopies?: { root: string; names: Readonly<Record<string, string>> }
}

/** The built-in tools a trial may offer; a role gets those of them its grants already allow. */
const TRIAL_BUILTINS: ReadonlySet<string> = new Set([
  'Bash',
  'KillShell',
  'Read',
  'Grep',
  'Glob',
  'Edit',
  'Write',
  'NotebookEdit',
  'TodoWrite',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskUpdate',
  'TaskOutput',
  'TaskStop',
  'ToolSearch'
])

/** The structured final answer, which no grant names. */
const FINAL_ANSWER_TOOL = 'StructuredOutput'
/** The driver tool that fetches a web page. */
export const WEB_PAGE_DRIVER_TOOL = 'fetch_documentation'

/** What a trial reads and narrows of a launch's grants; an adapter's own grants type has at least this. */
export interface NarrowedGrants {
  role: string
  tools: { claude: Readonly<Record<string, string>>; mcp: Record<string, string[]> }
  network_domains: string[]
}

/** A role's grants with everything a trial takes away taken away. */
export function trialGrants<Grants extends NarrowedGrants>(grants: Grants): Grants {
  const claude = Object.fromEntries(
    Object.entries(grants.tools.claude).map(([name, decision]) => [name, TRIAL_BUILTINS.has(name) ? decision : 'deny'])
  )
  const mcp = Object.fromEntries(
    Object.entries(grants.tools.mcp).map(([server, tools]) => [
      server,
      tools.filter((tool) => tool !== WEB_PAGE_DRIVER_TOOL)
    ])
  )
  return { ...grants, tools: { ...grants.tools, claude, mcp }, network_domains: [] }
}

/** `path` with its links followed, as far as it exists. */
function resolved(path: string): string {
  let cursor = path
  const tail: string[] = []
  while (!existsSync(cursor) && dirname(cursor) !== cursor) {
    tail.unshift(basename(cursor))
    cursor = dirname(cursor)
  }
  return join(realpathSync(cursor), ...tail)
}

/** The trial's own hook policy, beside the role's normal one. */
export interface TrialHookPolicy {
  tools: string[]
  deniedRoots: string[]
  readable: string[]
  reviewCopy?: { root: string; name: string }
}

export interface TrialRole {
  writableRoots: string[]
  /** The exact list the shell may read inside the denied folders. */
  readable: string[]
  env: Record<string, string>
  hook: TrialHookPolicy
}

const isLink = (path: string): boolean => {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/**
 * The list is made again at every launcher generation, from paths an agent can write: its scratch folder and
 * the worktree's `.git` file. So no folder of the list may be a link, a Git folder must be the common one or
 * one of its worktrees, and the worktree and the common folder stay what the trial's first launch recorded in
 * its own folder, which no role may write.
 */
function requireUnmovedFolders(
  folder: string,
  worktree: string,
  gitDir: string | undefined,
  gitCommonDir: string,
  scratch: string
): void {
  const refuse = (why: string): never => {
    throw new Error(`an evaluation trial refuses to launch: ${why}; no agent is started`)
  }
  for (const path of [worktree, gitDir, gitCommonDir, scratch])
    if (path !== undefined && isLink(path)) refuse(`${path} is a link`)
  const common = resolved(gitCommonDir)
  if (
    gitDir !== undefined &&
    resolved(gitDir) !== common &&
    !resolved(gitDir).startsWith(join(common, 'worktrees') + sep)
  )
    refuse(`${gitDir} is not a Git folder of ${gitCommonDir}`)
  const record = join(folder, 'folders.json')
  const now = JSON.stringify({ worktree: resolved(worktree), gitCommonDir: common }) + '\n'
  if (!existsSync(record)) writeFileSync(record, now)
  else if (readFileSync(record, 'utf8') !== now)
    refuse('the worktree or its Git folder is not the one the trial started with')
}

/** What one role's launch may read, write and call in a trial, from the grants `trialGrants` narrowed. */
export function trialRole(
  grants: NarrowedGrants,
  trial: TrialLaunch,
  variables: Readonly<Record<string, string>> | undefined,
  writableRoots: readonly string[]
): TrialRole {
  const worktree = variables?.WORKTREE
  const gitCommonDir = variables?.GIT_COMMON_DIR
  if (worktree === undefined || gitCommonDir === undefined)
    throw new Error('an evaluation trial cannot work out what to read without the task worktree and its Git folder')
  const writable = writableRoots.filter((root) => root !== variables?.BUN_INSTALL_CACHE)
  const ownScratch = variables?.SCRATCH
  const scratch =
    ownScratch !== undefined && writable.includes(ownScratch) ? ownScratch : join(trial.scratchRoot, grants.role)
  mkdirSync(scratch, { recursive: true })
  requireUnmovedFolders(trial.folder, worktree, variables?.GIT_DIR, gitCommonDir, scratch)
  const readable = [
    ...new Set(
      [
        worktree,
        ...(variables?.GIT_DIR === undefined ? [] : [variables.GIT_DIR]),
        gitCommonDir,
        scratch,
        trial.folder,
        trial.programs.bun,
        trial.programs.node
      ].map(resolved)
    )
  ]
  for (const path of readable) {
    const covers = trial.deniedRoots.fileTools.find((root) => root === path || root.startsWith(path + sep))
    if (covers !== undefined)
      throw new Error(`an evaluation trial cannot allow ${path}: it holds all of ${covers}, which it refuses`)
  }
  const reviewName = trial.reviewCopies?.names[grants.role]
  const tools = [
    ...Object.entries(grants.tools.claude)
      .filter(([, decision]) => decision === 'allow')
      .map(([name]) => name),
    ...Object.entries(grants.tools.mcp).flatMap(([server, names]) => names.map((name) => `mcp__${server}__${name}`)),
    FINAL_ANSWER_TOOL
  ]
  const folder = trial.folder
  return {
    writableRoots: writable,
    readable,
    env: {
      PATH: `${join(folder, 'bin')}:${trial.path}`,
      CLAUDE_CODE_TMPDIR: scratch,
      TMPDIR: scratch,
      CLAUDE_ENV_FILE: join(folder, 'env.sh'),
      VERCEL_CONFIG_DIR_PATH: join(folder, 'vercel'),
      TURBO_CONFIG_DIR_PATH: join(folder, 'turbo'),
      TURBO_TELEMETRY_DISABLED: '1',
      XDG_CONFIG_HOME: join(folder, 'xdg'),
      GIT_CONFIG_GLOBAL: join(folder, 'git', 'config'),
      BUN_INSTALL_CACHE_DIR: join(scratch, 'bun-cache'),
      // Claude reads its memory files itself, past every tool check: none of them load in a trial.
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1'
    },
    hook: {
      tools,
      deniedRoots: trial.deniedRoots.fileTools,
      readable,
      ...(trial.reviewCopies === undefined || reviewName === undefined
        ? {}
        : { reviewCopy: { root: resolved(trial.reviewCopies.root), name: reviewName } })
    }
  }
}

/**
 * The part of the generated hook only a trial carries. It runs after the role's
 * own rules, so it can refuse more and never allow more.
 */
export const TRIAL_HOOK_SCRIPT = String.raw`
import { lstatSync, statSync } from 'node:fs'

const trial = policy.trial
// A refusal quotes little of what the agent sent: a long one could be cut off and read as no refusal.
const quoted = (value) => String(value).slice(0, 200)
if (!trial.tools.includes(tool)) deny(quoted(tool) + ' is not a tool of an evaluation trial')

// The real path behind a name, links followed; null when it cannot be told.
const real = (raw, base) => {
  if (typeof raw !== 'string' || raw === '' || raw !== raw.trim() || raw.includes('\0')) return null
  // A longer name is no real one, and judging it could outlast the hook's time limit.
  if (raw.length > 4096) return null
  if (raw.startsWith('~') || raw.split('/').includes('..')) return null
  let cursor = resolve(base, raw)
  const tail = []
  for (;;) {
    try { return join(realpathSync(cursor), ...tail) } catch {}
    try {
      // A link that leads nowhere yet may lead anywhere later.
      if (lstatSync(cursor).isSymbolicLink()) return null
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return null
    }
    const parent = dirname(cursor)
    if (parent === cursor) return null
    tail.unshift(basename(cursor))
    cursor = parent
  }
}
const under = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)

const reviewCopy = () => {
  if (!trial.reviewCopy) return null
  const at = real(cwd, cwd)
  if (at === null || !under(at, trial.reviewCopy.root)) return null
  const [round, copy] = at.slice(trial.reviewCopy.root.length + 1).split(sep)
  const named = new RegExp('^' + trial.reviewCopy.name + '-scratch(-retry[0-9]+)?$')
  if (!/^[0-9]+$/.test(round || '') || !named.test(copy || '')) return null
  return join(trial.reviewCopy.root, round, copy)
}
const own = reviewCopy()
const readable = own === null ? trial.readable : [...trial.readable, own]

// Which file a name leads to: the file system opens one file under many spellings, so names are never compared.
const identity = (path) => {
  try {
    const found = statSync(path, { bigint: true })
    return found.dev + ':' + found.ino
  } catch (error) {
    // Anything else is a failed check: it ends the hook, which refuses the call.
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}
// A path and every folder above it.
const chain = (path) => {
  const found = [path]
  while (dirname(found[found.length - 1]) !== found[found.length - 1]) found.push(dirname(found[found.length - 1]))
  return found
}
// Allowed: on the list, or neither inside a refused folder nor holding one.
const mayRead = (path) => {
  if (path === null) return false
  const mine = chain(path).map(identity)
  // An entry that has become a link, or now leads elsewhere, is off the list: a shell can replace its own folder.
  const unmoved = (entry) => {
    try { return realpathSync(entry) === entry } catch { return false }
  }
  const listed = readable.filter(unmoved).map(identity)
  if (mine.some((id) => id !== null && listed.includes(id))) return true
  // A dot folder at the root names files by another route.
  if (path.startsWith('/.')) return false
  return !trial.deniedRoots.some((root) => {
    const refused = identity(root)
    if (refused !== null && mine.includes(refused)) return true
    return mine[0] !== null && chain(root).map(identity).includes(mine[0])
  })
}
const check = (raw, base) => {
  const path = real(raw, base)
  if (!mayRead(path)) deny(tool + ' may not read ' + quoted(raw) + ' in an evaluation trial')
  return path
}

// The patterns a brace pattern stands for; null when there are too many to check.
const expand = (pattern) => {
  const match = /\{([^{}]*)\}/.exec(pattern)
  if (!match) return [pattern]
  const found = []
  for (const choice of match[1].split(',')) {
    const next = expand(pattern.slice(0, match.index) + choice + pattern.slice(match.index + match[0].length))
    if (next === null || found.length + next.length > 64) return null
    found.push(...next)
  }
  return found
}

if (tool === 'Read' || tool === 'Edit' || tool === 'Write') check(args.file_path, cwd)
if (tool === 'NotebookEdit') check(args.notebook_path, cwd)
if (tool === 'Grep' || tool === 'Glob') {
  const base = check(args.path === undefined || args.path === '' ? cwd : args.path, cwd)
  if (tool === 'Glob') {
    const pattern = args.pattern
    if (typeof pattern !== 'string' || pattern.length > 4096 || pattern.includes('\\')) {
      deny('this Glob pattern cannot be checked')
    }
    const patterns = expand(pattern)
    if (patterns === null) deny('this Glob pattern cannot be checked')
    for (const one of patterns) {
      if (one.startsWith('~') || one.includes('..')) deny('a Glob pattern may not leave its folder')
      // The leading part with no wildcard names a real folder, which may be a link.
      const parts = one.split('/')
      const wild = parts.findIndex((part) => /[*?\[\]{}]/.test(part))
      const fixed = parts.slice(0, wild < 0 ? parts.length : wild).join('/') || (one.startsWith('/') ? '/' : '.')
      check(fixed, base)
    }
  }
}
`
