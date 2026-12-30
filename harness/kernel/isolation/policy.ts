import { existsSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { TRACKED_HOOK_DIR } from '../gates/ring0-hooks/init-hook-paths'
import { claudeShellRule } from '../adapters/agents/claude-code/capabilities'
import { CODEX_READ_ONLY_COMMANDS } from '../adapters/agents/codex/capabilities'
import type { Decision, RoleGrants } from '../adapters/agents/manifest'
import { GUARD_REASONS } from './guard-reasons'
import { TRIAL_HOOK_SCRIPT, type TrialHookPolicy, type TrialLaunch } from './trial'

export interface GeneratedAgentConfig {
  vendor: 'claude-code' | 'codex'
  launch: string[]
  env: Record<string, string>
  files: Record<string, string>
  executableFiles: string[]
  /**
   * The launch that continues an earlier session: `launch` with the vendor's resume form, the session id
   * standing as `RESUME_SESSION_PLACEHOLDER`. Absent: the vendor's sessions are not continued.
   */
  resumeLaunch?: string[]
}

/** Stands for the session id in `GeneratedAgentConfig.resumeLaunch`. */
export const RESUME_SESSION_PLACEHOLDER = '<session-id>'

export interface GeneratorPaths {
  generatedDir: string
  outputSchemaPath: string
  outputSchema: Record<string, unknown>
  mcpCommand?: string
  variables?: Record<string, string>
  /** Claude's sandbox may connect to Unix sockets: the Linux host opt-in for a kernel that refuses the sandbox's seccomp step. */
  allowUnixSockets?: boolean
  /**
   * The repository's `agentLocalPorts` opt-in: a role that runs commands may listen on this machine's ports and
   * connect to them. It holds in an evaluation trial as in a normal launch.
   */
  allowLocalPorts?: boolean
  /**
   * The repository's `agentPackageServers`, as read from the default branch: a role that runs commands may reach
   * these hosts too. A trial gets none.
   */
  packageServers?: readonly string[]
  /** The system the launch runs on, where a generated file differs by system; this machine's when absent. */
  platform?: NodeJS.Platform
  /** Seconds one dev-tools call may run; the generators never go below `DEV_TOOLS_TOOL_TIMEOUT_SEC`, which an absent value keeps. */
  devToolsTimeoutSec?: number
  /** The tracked hook folders the task's Surface covers, which are therefore left writable. */
  openHookFolders?: readonly string[]
  /** Present only for an evaluation trial: Claude's launch is narrowed to it. */
  trial?: TrialLaunch
}

export function resolveGrantValues(values: string[], variables: Record<string, string> = {}): string[] {
  return (
    values
      // A linked worktree's exact git dir is optional until the driver creates it.
      .filter((value) => value !== '${GIT_DIR}' || variables.GIT_DIR !== undefined)
      .map((value) => value.replace(/\$\{([A-Z0-9_]+)\}/g, (_, name: string) => variables[name] ?? `\${${name}}`))
  )
}

/**
 * The package servers one launch adds to its role's own hosts. "A shell of its own" is the role contract's
 * `run_commands`, which Claude's Bash decision states for either agent. An evaluation trial adds none: its host
 * list stays empty.
 */
export function addedPackageServers(grants: RoleGrants, paths: GeneratorPaths): string[] {
  if (paths.trial !== undefined || grants.tools.claude.Bash !== 'allow') return []
  return [...new Set(paths.packageServers ?? [])]
}

/** The hosts one launch may reach, for both agents: the role's own, then each added server it does not hold yet. */
export function allowedHosts(grants: RoleGrants, paths: GeneratorPaths): string[] {
  const added = addedPackageServers(grants, paths).filter((host) => !grants.network_domains.includes(host))
  return [...grants.network_domains, ...added]
}

/** The folders, relative to a worktree, that hold the tracked hooks Vinaya installs. */
export const TRACKED_HOOK_FOLDERS: readonly string[] = [TRACKED_HOOK_DIR, '.husky']

/**
 * The places that make git start a program, or point it at a folder that does: the tracked hook folder, the shared
 * configuration, hooks and attributes, the worktree's `.git` file, and its own settings and folder pointers. The
 * machine runs git in a task's worktree outside any sandbox, so an agent inside one may write none of them.
 *
 * A place that does not exist yet is named all the same, so it cannot be created. `.husky` alone is named only
 * where the worktree has it: git is never routed to one an agent would add, and a refused folder that is absent
 * can show inside a Linux sandbox as a placeholder, which would make the repository read as one using husky. In a
 * clone the Git folder lies inside the worktree and `.git` is that folder, so only the places within it are named.
 */
export function gitProgramPlaces(
  variables: Readonly<Record<string, string>> | undefined,
  openHookFolders: readonly string[] = []
): string[] {
  const { WORKTREE: worktree, GIT_COMMON_DIR: commonDir, GIT_DIR: gitDir } = variables ?? {}
  const places: string[] = []
  if (worktree !== undefined) {
    for (const folder of TRACKED_HOOK_FOLDERS) {
      if (openHookFolders.includes(folder)) continue
      if (folder === TRACKED_HOOK_DIR || existsSync(join(worktree, folder))) places.push(join(worktree, folder))
    }
  }
  if (commonDir !== undefined) {
    for (const name of ['config', 'config.worktree', 'hooks', 'info/attributes']) places.push(join(commonDir, name))
    if (worktree !== undefined && !resolve(commonDir).startsWith(resolve(worktree) + sep))
      places.push(join(worktree, '.git'))
  }
  if (gitDir !== undefined) {
    for (const name of ['config.worktree', 'commondir', 'gitdir']) places.push(join(gitDir, name))
  }
  return [...new Set(places)]
}

export interface HookPolicy {
  tools: Record<string, Decision>
  shellAllow: string[]
  shellDeny: string[]
  /** A command no allow rule names is allowed (only the deny rules and the guards refuse); absent means it is refused. */
  shellDefaultAllow?: boolean
  writableRoots: string[]
  /** Places inside the writable roots a file tool may still not write; absent when there are none. */
  refusedPlaces?: string[]
  guards: RoleGrants['hooks']
  /** Where the guard adds one line for each call it judged: a tool and a refusal reason, or none. */
  callsFile: string
  /** Present only in an evaluation trial. */
  trial?: TrialHookPolicy
}

export function shellTokens(rule: string): string[] {
  return rule
    .replace(/^Bash\(/, '')
    .replace(/(?::\*|\*)\)$/, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
}

// Appended to the hook only when the role has refused places. A file system may take two spellings for one name,
// in letter case and beyond it (a long s for an s, a ligature for its letters), so names are fully folded and a
// place that exists is also told by the file's identity, which a hard link shares. A path is followed one part
// at a time, as the file system follows it: a link's relative target starts from the folder the link is really in.
const REFUSED_PLACES_HOOK_SCRIPT = String.raw`
const { lstatSync: placeStat, readlinkSync: placeLink, readdirSync: placeList } = await import('node:fs')
const followedPlace = (path) => {
  const parts = path.split(sep)
  let at = sep
  let hops = 0
  while (parts.length) {
    const part = parts.shift()
    if (part === '' || part === '.') continue
    if (part === '..') { at = dirname(at); continue }
    const next = join(at, part)
    let target = null
    try { target = placeLink(next) } catch {}
    if (target === null || (hops += 1) > 40) { at = next; continue }
    if (target.startsWith(sep)) at = sep
    parts.unshift(...target.split(sep))
  }
  return at
}
const foldName = (path) => path.normalize('NFKC').toUpperCase().toLowerCase()
const placeIdentity = (path) => {
  try { const found = placeStat(path); return found.dev + ':' + found.ino } catch { return null }
}
const isExistingPlace = (path) => {
  const ids = new Set(policy.refusedPlaces.map((place) => placeIdentity(canonical(place))).filter(Boolean))
  for (let at = path; ; at = dirname(at)) {
    if (ids.has(placeIdentity(at))) return true
    if (dirname(at) === at) return false
  }
}
const fileIds = (path) => {
  let found
  try { found = placeStat(path) } catch { return [] }
  if (found.isDirectory()) return placeList(path).flatMap((name) => fileIds(join(path, name)))
  return [found.dev + ':' + found.ino]
}
const linkedToPlace = (path) => {
  let found
  try { found = placeStat(path) } catch { return false }
  if (found.isDirectory() || found.nlink < 2) return false
  return policy.refusedPlaces.flatMap(fileIds).includes(found.dev + ':' + found.ino)
}
if (['Write', 'Edit', 'NotebookEdit', 'apply_patch'].includes(tool)) {
  const written = tool === 'apply_patch'
    ? patchPaths(command)
    : [args.file_path, args.path, args.notebook_path].filter(Boolean).map(String)
  const places = policy.refusedPlaces.map((place) => foldName(canonical(place)))
  // Both readings of a '..' after a link: as the file system takes it, and as a tool that shortens the path first.
  const reached = written.flatMap((raw) =>
    [followedPlace(raw.startsWith(sep) ? raw : cwd + sep + raw), followedPlace(resolve(cwd, raw))])
  const named = reached.some((path) => {
    const folded = foldName(path)
    return places.some((place) => folded === place || folded.startsWith(place + sep))
  })
  if (named || reached.some(isExistingPlace) || reached.some(linkedToPlace)) deny('protected-git-place')
}
`

/**
 * Dependency-free handler shared by both vendors. It consumes their common
 * PreToolUse input/deny protocol and embeds the complete per-role policy.
 */
export function preToolUseScript(policy: HookPolicy): string {
  return String.raw`#!/usr/bin/env node
import { closeSync, constants, existsSync, fstatSync, openSync, realpathSync, writeSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { basename, dirname, join, resolve, sep } from 'node:path'

const policy = ${JSON.stringify(policy)}
const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
const tool = input.tool_name || input.toolName || ''
const args = input.tool_input || input.toolInput || {}
const command = String(args.command || '')
const cwd = resolve(String(input.cwd || process.cwd()))
const messages = ${JSON.stringify(GUARD_REASONS)}
// The count of judged calls, written after the decision is made: nothing here may change or delay the answer, so
// the file is opened without following a link or waiting on a pipe, and every failure is dropped.
const judged = (reason) => {
  try {
    const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK
    const file = openSync(policy.callsFile, flags, 0o600)
    try {
      if (fstatSync(file).isFile()) writeSync(file, JSON.stringify({ tool: String(tool).slice(0, 200), reason }) + '\n')
    } finally {
      closeSync(file)
    }
  } catch {}
}
const deny = (reason, subject = '') => {
  const { refused, instead } = messages[reason]
  const text = 'Refused: ' + refused.replace('{tool}', () => subject) + '. Instead: ' + instead + '.'
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: text
  } }))
  judged(reason)
  process.exit(0)
}
const tokens = (rule) => rule.replace(/^Bash\(/, '').replace(/(?::\*|\*)\)$/, '').trim().split(/\s+/)

// One shell-aware pass over the whole command line. Words carry a dynamic flag
// when the shell would expand them (variables, globs, braces, tilde), so their
// real value is unknowable here. Anything that cannot be tokenized with
// certainty returns the reason it is refused for.
const BACKTICK = String.fromCharCode(96)
const tokenize = (line) => {
  const statements = []
  let argv = []
  let word = ''
  let quote = null
  let started = false
  let dynamic = false
  let background = false
  // An unquoted output redirect to a file (\`>\`, \`>>\`, \`N>\`, \`&>\`); a duplication onto another
  // descriptor (\`2>&1\`) and \`/dev/null\` write no file.
  let redirect = false
  const pushWord = () => {
    if (started) argv.push({ text: word, dynamic })
    word = ''
    started = false
    dynamic = false
  }
  // A statement followed by \`&&\` is marked: what comes next runs only if it succeeded.
  const pushStatement = (andThen = false) => {
    pushWord()
    if (argv.length) {
      if (andThen) argv.andThen = true
      statements.push(argv)
    }
    argv = []
  }
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    const next = line[index + 1]
    if (quote === "'") {
      if (char === "'") quote = null
      else word += char
      continue
    }
    if (char === '\\') {
      if (next === undefined) return { refused: 'open-quote' }
      index += 1
      if (next === '\n') continue
      if (quote === '"' && !'$"\\'.includes(next) && next !== BACKTICK) word += char
      word += next
      started = true
      continue
    }
    if (quote === '"') {
      if (char === '"') quote = null
      else if (char === BACKTICK || (char === '$' && next === '(')) return { refused: 'command-substitution' }
      else {
        if (char === '$') dynamic = true
        word += char
      }
      continue
    }
    if (char === "'" || char === '"') { quote = char; started = true; continue }
    if (char === BACKTICK) return { refused: 'command-substitution' }
    if ((char === '<' || char === '>') && next === '(') return { refused: 'process-substitution' }
    if (char === '<' && next === '<') return { refused: 'here-document' }
    if (char === '$') {
      if (next === '(') return { refused: 'command-substitution' }
      dynamic = true
      word += char
      started = true
      continue
    }
    if (char === '\n') { pushStatement(); continue }
    if (/\s/.test(char)) { pushWord(); continue }
    if (char === ';' || char === '(' || char === ')') { pushStatement(); continue }
    if (char === '&') {
      if (next === '>' || word.endsWith('>') || word.endsWith('<')) { word += char; started = true; continue }
      pushStatement(next === '&')
      if (next === '&') index += 1
      else background = true
      continue
    }
    if (char === '|') {
      pushStatement()
      if (next === '|' || next === '&') index += 1
      continue
    }
    if (char === '>') {
      let at = index + 1
      if (line[at] === '>') at += 1
      while (line[at] === ' ' || line[at] === '\t') at += 1
      const duplicate = line[at] === '&' && /[0-9-]/.test(line[at + 1] ?? '')
      const target = /^[^\s;|&()]*/.exec(line.slice(at))?.[0] ?? ''
      if (!duplicate && target !== '/dev/null') redirect = true
    }
    if (/[*?\[\]{}]/.test(char) || (char === '~' && !started)) dynamic = true
    word += char
    started = true
  }
  if (quote) return { refused: 'open-quote' }
  pushStatement()
  return { statements, background, redirect }
}

const RESERVED = new Set(['!', '{', '}', 'if', 'then', 'elif', 'else', 'fi', 'while', 'until', 'do', 'done', 'time', 'coproc'])
const WRAPPERS = new Set(['command', 'builtin', 'exec', 'nohup', 'setsid', 'nice', 'ionice', 'stdbuf', 'timeout', 'sudo', 'doas', 'env'])
const BACKGROUNDERS = new Set(['nohup', 'disown', 'setsid', 'coproc', 'at', 'batch', 'screen', 'tmux', 'systemd-run', 'daemonize'])
const UNTRACEABLE = new Set(['alias', 'eval', 'source', '.', 'xargs', 'parallel', 'watch', 'trap', 'function'])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh'])
const INTERPRETERS = new Set(['python', 'python3', 'node', 'deno', 'perl', 'ruby', 'php', 'osascript'])
const HARMLESS_MENTIONS = new Set(['echo', 'printf', 'grep', 'rg', 'cat', 'ls', 'which', 'type', 'man'])
const BRANCH_CHANGERS = new Set(['checkout', 'switch', 'symbolic-ref', 'update-ref', 'reset', 'rebase'])
const COMMIT_LIKE = new Set(['commit', 'merge', 'cherry-pick', 'revert', 'am', 'push'])
const UNSAFE_CONFIG = /^(alias\.|core\.hookspath|include|core\.fsmonitor|core\.pager|core\.editor|core\.sshcommand|sequence\.editor)/i
const base = (word) => word.split('/').pop()
const starts = (argv, prefix) => prefix.every((word, index) => argv[index] === word)
// A rule 'prefix ... -flag' matches the prefix and then the flag anywhere after it ('--flag=value', and a short
// flag with its value attached, included).
const hasFlag = (words, flag) => words.some((word) => word === flag || word.startsWith(flag + '=') || (/^-[^-]$/.test(flag) && word.startsWith(flag)))
const matches = (argv, rule) => {
  const gap = rule.indexOf('...')
  if (gap < 0) return starts(argv, rule)
  const prefix = rule.slice(0, gap)
  return starts(argv, prefix) && rule.slice(gap + 1).every((flag) => hasFlag(argv.slice(prefix.length), flag))
}
const git = (dir, argv) => {
  try { return execFileSync('git', ['-C', dir, ...argv], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() || null }
  catch { return null }
}
const defaultBranches = (dir) => {
  const remote = git(dir, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  return remote && remote.startsWith('origin/') ? [remote.slice('origin/'.length)] : ['main', 'master']
}

// Returns the set of violations: no_verify, force_push, default_branch,
// background, unsafe (cannot be proven safe, so denied). The first place that
// finds a command unsafe names the reason.
const analyze = (parsed) => {
  const found = new Set()
  const unsafe = (reason) => {
    found.add('unsafe')
    found.unsafeReason ??= reason
  }
  if (parsed.background) found.add('background')
  let dirs = [cwd]
  let dirUnknown = false
  let branchUnknown = false
  for (const words of parsed.statements) {
    let index = 0
    for (;;) {
      const text = words[index]?.text
      if (text === undefined) break
      if (RESERVED.has(text)) { index += 1; continue }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(text)) {
        if (/^GIT_/i.test(text)) unsafe('hidden-git-options')
        index += 1
        continue
      }
      if (WRAPPERS.has(base(text))) {
        if (BACKGROUNDERS.has(base(text))) found.add('background')
        index += 1
        while (words[index]?.text.startsWith('-')) {
          if (/^(-S|--split-string)/.test(words[index].text)) unsafe('indirect-command')
          index += 1
        }
        continue
      }
      break
    }
    const rest = words.slice(index)
    if (rest.length === 0) continue
    const argv = rest.map((word) => word.text)
    const head = base(argv[0])
    if (rest[0].dynamic) unsafe('variable-command')
    if (BACKGROUNDERS.has(head)) found.add('background')
    if (UNTRACEABLE.has(head)) unsafe('indirect-command')
    if (head === 'find' && argv.some((arg) => /^-(exec|execdir|ok|okdir)$/.test(arg))) unsafe('indirect-command')
    if (SHELLS.has(head) && (argv.length === 1 || argv.slice(1).some((arg) => /^-[A-Za-z]*[cs]$/.test(arg) || arg === '--command'))) unsafe('inline-program')
    if (INTERPRETERS.has(head) && argv.slice(1).some((arg) => /^(-[A-Za-z]*[cepEr]|--eval|--print)$/.test(arg))) unsafe('inline-program')
    if (head === 'bun' && /^(-e|-p|--eval|--print)$/.test(argv[1] ?? '')) unsafe('inline-program')
    if (['export', 'declare', 'typeset', 'readonly', 'local'].includes(head) && argv.some((arg) => /^GIT_/i.test(arg))) unsafe('hidden-git-options')
    if (head === 'cd' || head === 'pushd' || head === 'popd') {
      const target = argv.filter((arg, at) => at > 0 && !arg.startsWith('-') || arg === '-')[0]
      if (head !== 'cd' || target === undefined || target === '-' || rest.some((word) => word.dynamic)) dirUnknown = true
      // \`cd X && …\`: the rest runs only in X. Any other separator may run it where the shell already was.
      else if (words.andThen) dirs = dirs.map((dir) => resolve(dir, target))
      else dirs = [...dirs, ...dirs.map((dir) => resolve(dir, target))]
      continue
    }
    if (head !== 'git') {
      if (!HARMLESS_MENTIONS.has(head) && argv.slice(1).some((arg) => base(arg) === 'git')) unsafe('indirect-command')
      continue
    }
    if (rest.some((word) => word.dynamic)) unsafe('variable-command')
    let at = 1
    let scoped = dirs
    while (at < argv.length && argv[at].startsWith('-')) {
      const option = argv[at]
      if (option === '-C') { scoped = scoped.map((dir) => resolve(dir, argv[at + 1] ?? '')); at += 2; continue }
      if (option === '-c') {
        if (UNSAFE_CONFIG.test(argv[at + 1] ?? '')) unsafe('hidden-git-options')
        at += 2
        continue
      }
      if (/^--(git-dir|work-tree|exec-path|config-env|namespace|super-prefix)/.test(option)) unsafe('hidden-git-options')
      at += 1
    }
    const sub = argv[at]
    if (sub === undefined) continue
    const options = argv.slice(at + 1)
    if (options.some((arg) => /^--no-v/.test(arg))) found.add('no_verify')
    if (sub === 'commit') {
      for (const arg of options) {
        if (!/^-[^-]/.test(arg)) continue
        for (const letter of arg.slice(1)) {
          if (letter === 'n') { found.add('no_verify'); break }
          if ('mFCctSu'.includes(letter)) break
        }
      }
    }
    if (sub === 'push') {
      for (const arg of options) {
        if (/^--for/.test(arg) || (arg.startsWith('+') && arg.length > 1)) found.add('force_push')
        if (!/^-[^-]/.test(arg)) continue
        for (const letter of arg.slice(1)) {
          if (letter === 'f') { found.add('force_push'); break }
          if (letter === 'o') break
        }
      }
    }
    if (sub === 'config' && options.some((arg) => UNSAFE_CONFIG.test(arg))) unsafe('hidden-git-options')
    if (!['commit', 'push', 'config', 'status', 'diff', 'log', 'show', 'add', 'fetch', 'branch', 'worktree', ...BRANCH_CHANGERS, ...COMMIT_LIKE].includes(sub)) {
      if (scoped.some((dir) => git(dir, ['config', '--get', 'alias.' + sub]) !== null)) unsafe('hidden-git-options')
    }
    if (sub === 'branch' && options.some((arg) => /^(-[A-Za-z]*[mMcC]|--move|--copy)/.test(arg))) branchUnknown = true
    if (COMMIT_LIKE.has(sub)) {
      if (dirUnknown || branchUnknown) unsafe('default-branch')
      for (const dir of scoped) {
        const current = git(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
        const defaults = defaultBranches(dir)
        if (current && defaults.includes(current)) found.add('default_branch')
        if (sub === 'push') {
          const targets = options.filter((arg) => !arg.startsWith('-')).slice(1)
          for (const target of targets) {
            const destination = target.replace(/^\+/, '').split(':').pop().replace(/^refs\/heads\//, '')
            if (defaults.includes(destination)) found.add('default_branch')
          }
        }
      }
    }
    if (BRANCH_CHANGERS.has(sub)) branchUnknown = true
  }
  return found
}
const canonical = (raw) => {
  let cursor = resolve(cwd, raw)
  const tail = []
  while (!existsSync(cursor)) {
    const parent = dirname(cursor)
    if (parent === cursor) break
    tail.unshift(basename(cursor))
    cursor = parent
  }
  try { cursor = realpathSync(cursor) } catch {}
  return join(cursor, ...tail)
}
const inside = (path, root) => {
  const candidate = canonical(path)
  const boundary = canonical(root)
  return candidate === boundary || candidate.startsWith(boundary.endsWith(sep) ? boundary : boundary + sep)
}
// Codex reads a patch header with the white space around the line removed, so it is removed here too: the same
// characters, and in one pass, since a hook that runs out of time refuses nothing.
const SPACE = /\p{White_Space}/u
const trimmedLine = (line) => {
  let start = 0
  let end = line.length
  while (start < end && SPACE.test(line[start])) start += 1
  while (end > start && SPACE.test(line[end - 1])) end -= 1
  return line.slice(start, end)
}
const patchPaths = (patch) => {
  const found = []
  for (const line of String(patch).split('\n')) {
    const match = /^\*\*\* (?:Add File|Update File|Delete File|Move to): ([\s\S]+)$/.exec(trimmedLine(line))
    if (match) found.push(match[1])
  }
  return found
}

if (policy.tools[tool] === 'deny') deny('tool-not-allowed', tool)
if (tool === 'Bash') {
  const parsed = tokenize(command)
  if (parsed.refused) deny(parsed.refused)
  const found = analyze(parsed)
  const gitGuards = policy.guards.force_push || policy.guards.no_verify || policy.guards.default_branch_commit
  if (policy.guards.background_shell && (args.run_in_background === true || found.has('background'))) deny('background-work')
  if (policy.guards.force_push && found.has('force_push')) deny('force-push')
  if (policy.guards.no_verify && found.has('no_verify')) deny('hook-bypass')
  if (policy.guards.default_branch_commit && found.has('default_branch')) deny('default-branch')
  if (gitGuards && found.has('unsafe')) deny(found.unsafeReason)
  // A role with nowhere to write may not redirect output into a file either.
  if (parsed.redirect && policy.writableRoots.length === 0) deny('output-into-file')
  const statements = parsed.statements.map((words) => words.map((word) => word.text))
  if (statements.some((argv) => policy.shellDeny.some((rule) => matches(argv, tokens(rule))))) deny('denied-command')
  if (!policy.shellDefaultAllow && (statements.length === 0 || statements.some((argv) => !policy.shellAllow.some((rule) => matches(argv, tokens(rule)))))) deny('command-not-allowed')
}
// A subagent tool can start work that outlives the caller's turn: Claude Code
// launches Agent and Task asynchronously by default (no run_in_background flag
// is sent), and Workflow always runs in the background. The turn then ends with
// that work unfinished, so under the background guard every subagent launch is
// denied, whatever its arguments say.
if (policy.guards.background_shell && ['Agent', 'Task', 'Workflow'].includes(tool)) {
  deny('subagent')
}
if (policy.guards.write_scope && ['Write', 'Edit', 'NotebookEdit', 'apply_patch'].includes(tool)) {
  const paths = tool === 'apply_patch'
    ? patchPaths(command)
    : [args.file_path, args.path, args.notebook_path].filter(Boolean).map(String)
  if (paths.length === 0 || paths.some((path) => !policy.writableRoots.some((root) => inside(path, root)))) {
    deny('outside-writable-folders')
  }
}
${policy.refusedPlaces === undefined ? '' : REFUSED_PLACES_HOOK_SCRIPT}${policy.trial === undefined ? '' : TRIAL_HOOK_SCRIPT}
judged(null)
`
}

/**
 * What a role can effectively do on one vendor, from its resolved grants, in
 * vendor-neutral terms. Both vendors' adapters write this as
 * `effective-capabilities.json`, and the parity test requires the two to be
 * equal for every role.
 * - `read_files`: Claude's Read; Codex's shell (Codex reads through it).
 * - `run_commands`: Claude's Bash; Codex's shell beyond the reading-only commands.
 * - `write_files`: Claude's Write and Edit with a writable root; Codex's
 *   apply_patch under a workspace-write sandbox with a writable root.
 */
export function normalizedCapabilities(grants: RoleGrants, vendor: 'claude' | 'codex'): Record<string, Decision> {
  const yes = (value: boolean): Decision => (value ? 'allow' : 'deny')
  const writable = grants.writable_roots.length > 0
  if (vendor === 'claude') {
    const c = grants.tools.claude
    return {
      read_files: c.Read,
      run_commands: c.Bash,
      write_files: yes(c.Write === 'allow' && c.Edit === 'allow' && writable),
      plan: c.TodoWrite,
      view_image: c.Read,
      web_fetch: c.WebFetch,
      web_search: c.WebSearch,
      spawn_agent: c.Agent,
      send_input: c.SendMessage,
      resume_agent: c.Agent,
      wait_agent: c.TaskOutput,
      close_agent: c.TaskStop
    }
  }
  const x = grants.tools.codex
  const shell = x.exec_command === 'allow'
  const readOnlyCommands = new Set<string>(CODEX_READ_ONLY_COMMANDS.map(claudeShellRule))
  const runsBeyondReading =
    grants.shell.default === 'allow' || grants.shell.allow.some((rule) => !readOnlyCommands.has(rule))
  return {
    read_files: yes(shell),
    run_commands: yes(shell && runsBeyondReading),
    write_files: yes(x.apply_patch === 'allow' && grants.sandbox.codex === 'workspace-write' && writable),
    plan: x.update_plan,
    view_image: x.view_image,
    web_fetch: x.web_fetch,
    web_search: x.web_search,
    spawn_agent: x.spawn_agent,
    send_input: x.send_input,
    resume_agent: x.resume_agent,
    wait_agent: x.wait_agent,
    close_agent: x.close_agent
  }
}

/**
 * The launch environment that keeps package-manager and build-tool caches inside the role's own writable scratch
 * directory. A sandboxed agent may not write `~/.npm`, so an `npx` it runs (an adopter's doctrine command is one)
 * would fail on its cache. Turbo keeps the cache of a linked worktree in the main checkout, which no role may write,
 * and fails when that folder cannot be created; its usage data goes to a host the sandbox blocks. Only a role that
 * may write its scratch directory gets these settings.
 */
export function scratchCacheEnv(
  writableRoots: readonly string[],
  variables: Readonly<Record<string, string>> | undefined
): Record<string, string> {
  const scratch = variables?.SCRATCH
  if (scratch === undefined || !writableRoots.includes(scratch)) return {}
  return {
    npm_config_cache: `${scratch}/npm-cache`,
    TURBO_CACHE_DIR: `${scratch}/turbo-cache`,
    TURBO_TELEMETRY_DISABLED: '1'
  }
}

/**
 * The launch environment that keeps what `pip`, Maven and Gradle download inside the role's writable scratch
 * directory: their own places are under the home folder, which no role may write. Given only to a launch that adds
 * package servers. `MAVEN_USER_HOME` is the Maven wrapper's folder; `maven.repo.local` is Maven's repository.
 */
export function packageCacheEnv(
  writableRoots: readonly string[],
  variables: Readonly<Record<string, string>> | undefined
): Record<string, string> {
  const scratch = variables?.SCRATCH
  if (scratch === undefined || !writableRoots.includes(scratch)) return {}
  return {
    PIP_CACHE_DIR: `${scratch}/pip-cache`,
    MAVEN_USER_HOME: `${scratch}/maven-home`,
    MAVEN_OPTS: `-Dmaven.repo.local=${scratch}/maven-repo`,
    GRADLE_USER_HOME: `${scratch}/gradle-home`
  }
}
