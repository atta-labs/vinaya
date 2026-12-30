// The change-set spine.
//
// One model of typed, owned operations that BOTH `init` and `eject` consume.
// `init` applies each op forward and records what it did into the `managed`
// manifest (see lib/config.ts); `eject` reads those same records and applies
// each op's inverse. init and eject share this file precisely so ownership is
// recorded once, by the same code that will later reverse it — the failure the
// task exists to prevent is init recording ownership too loosely for eject to
// undo cleanly.
//
// Non-destructive by contract: every mutation is classified against the
// current on-disk state BEFORE anything is written (`planInstall`), the full
// classification is rendered as a diff the caller shows and confirms, and only
// then is anything applied. A file vinaya did not create is never overwritten
// (refuse-if-foreign); an adopter hook vinaya did not author is never
// clobbered (add a marker-delimited managed block instead); an existing
// label is never modified, and no label is ever auto-deleted.

import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { type CommandHook, mergeCommandHooks } from '@attalabs/vinaya-log-sdk/hooks'
import type { ManagedBlockRecord, ManagedManifest } from '../config/schema/config-schema'
import { MANAGED_MANIFEST_VERSION } from '../config/schema/config-schema'

/** Comment syntax of the host file a managed block lives in. */
export type CommentStyle = 'hash' | 'html'

export type CreateFileOp = {
  kind: 'create-file'
  /** repo-root-relative, forward-slashed */
  path: string
  content: string
  /** POSIX mode, e.g. 0o755 for an executable hook. */
  mode?: number
  /** diff-grouping label, purely presentational */
  group: string
}

export type ManagedBlockOp = {
  kind: 'managed-block'
  path: string
  /** stable id for this block within the host file, e.g. `pre-commit` */
  marker: string
  /** the lines between the markers (no markers, no trailing newline) */
  body: string
  comment: CommentStyle
  /** shebang etc. used only when vinaya must CREATE the host file fresh */
  hostPreamble?: string
  mode?: number
  group: string
}

export type CreateLabelOp = {
  kind: 'create-label'
  name: string
  color: string
  description: string
  group: string
}

export type PrintOp = { kind: 'print'; message: string; group: string }

/**
 * Command hooks merged into an agent's JSON settings file — a Claude Code
 * settings file or a Codex hooks file — through the Log SDK's own merge, the
 * one `vinaya-log install` uses. Strict JSON has no comment syntax for a
 * managed block, so instead of owning the file the op adds each hook under
 * its event and keeps every other key and hook; a Vinaya Log hook already
 * there in another version or launch shape is replaced, never doubled. The
 * file is never recorded in the ownership manifest: it stays the adopter's,
 * and `eject` takes only Vinaya's own hooks out of it.
 */
export type HookMergeOp = {
  kind: 'hook-merge'
  path: string
  hooks: readonly CommandHook[]
  /**
   * Whether `upgrade` creates the file when it is missing. True for a file
   * every install of the vendor already carries; false for one only `init`
   * creates, because creating it asks the person for a choice (Codex runs
   * project hooks only once the person trusts them).
   */
  createOnUpgrade: boolean
  /**
   * Text printed when the op writes the file, and not when the hooks are
   * already there — for example the steps a person takes before Codex runs
   * the hooks — so a repeat run that changes nothing prints nothing.
   */
  notice?: string
  group: string
}

export type Op = CreateFileOp | ManagedBlockOp | CreateLabelOp | PrintOp | HookMergeOp

/**
 * The managed-block marker namespace — **not a forge label**, so the `vinaya/`
 * label grammar deliberately does not apply. These bytes are written
 * into an adopter's git-hook and workflow files and are matched literally by
 * `eject` to strip the block again, so changing them would orphan every block
 * already installed in the field. A label-namespace audit will match this line;
 * it is a false positive by construction.
 */
const MARKER_NS = 'vinaya:managed'

function markerLines(marker: string, comment: CommentStyle): { begin: string; end: string } {
  const [open, close] = comment === 'hash' ? ['#', ''] : ['<!--', ' -->']
  return {
    begin: `${open} >>> ${MARKER_NS}:${marker} >>>${close}`,
    end: `${open} <<< ${MARKER_NS}:${marker} <<<${close}`
  }
}

/** The full managed region as it appears in a host file. */
function renderBlock(op: ManagedBlockOp): string {
  const { begin, end } = markerLines(op.marker, op.comment)
  return `${begin}\n${op.body}\n${end}`
}

export function isGitHook(marker: string, comment: CommentStyle): boolean {
  return comment === 'hash' && (marker === 'pre-commit' || marker === 'commit-msg' || marker === 'pre-push')
}

// Git hooks can carry project bytes in an encoding other than UTF-8.
export function managedBlockEncoding(marker: string, comment: CommentStyle): 'latin1' | 'utf-8' {
  return isGitHook(marker, comment) ? 'latin1' : 'utf-8'
}

const SHARED_HOOK = '# Vinaya: run the project hook in a child shell'
const HOOK_SEPARATOR = '# Vinaya: added separator newline'
const KEEP_HOOK_HOST = '# Vinaya: keep the pre-existing hook file'
const HUSKY_HELPER = /^\s*(?:\.|source)\s+.*\/_\/husky\.sh["']?\s*(?:#.*)?$/

// The lines Vinaya's part may move past to stand after husky's helper line: each is a whole simple command, so no
// `if`, loop, function or here-document can be left open around the part.
const WORDS = String.raw`(?:[^\\'"\x60(){}<>;&|#\n]|\$\{[A-Za-z_]\w*\}|'[^'\n]*'|"[^"\\\x60\n]*")*`
const BEFORE_HUSKY_HELPER = new RegExp(
  String.raw`^\s*(?:(?:set|export|unset|umask)\b${WORDS}|\[ ${WORDS}\]\s*(?:&&|\|\|)\s*exit(?:\s+\d+)?)?\s*(?:#.*)?\s*$`
)

function keepsHookHost(content: string, marker: string, comment: CommentStyle): boolean {
  if (!isGitHook(marker, comment)) return false
  const lines = content.split('\n')
  const bounds = gitHookBlockBounds(content, marker, comment)
  if (!bounds || bounds === 'unclear') return false
  const first = lines[bounds.startIdx + 1]
  const header = first === HOOK_SEPARATOR ? lines[bounds.startIdx + 2] : first
  return header === KEEP_HOOK_HOST || header === SHARED_HOOK
}

function hookPreambleEnd(project: string): number {
  const lines = project.match(/[^\n]*\n|[^\n]+$/g) ?? []
  let offset = lines[0]?.startsWith('#!') ? lines[0].length : 0
  for (const line of lines.slice(offset === 0 ? 0 : 1)) {
    if (HUSKY_HELPER.test(line)) return offset + line.length
    if (!BEFORE_HUSKY_HELPER.test(line)) break
    offset += line.length
  }
  const firstBreak = project.indexOf('\n')
  return project.startsWith('#!') ? (firstBreak === -1 ? project.length : firstBreak + 1) : 0
}

const SHELL_SHEBANG =
  /^#![ \t]*(?:\S*\/env(?:[ \t]+-S)?[ \t]+)?((?:[^\s/]*\/)*(?:sh|bash|dash|ash|zsh|ksh|mksh))(?:\s|$)/

export function nonShellHook(content: string): boolean {
  if (content.includes('\0')) return true
  if (!content.startsWith('#!')) return false
  const shebang = content.split('\n', 1)[0] ?? ''
  return !SHELL_SHEBANG.test(shebang)
}

function sharedHookBody(op: ManagedBlockOp, project: string): string {
  const push = op.marker === 'pre-push'
  const interpreter = SHELL_SHEBANG.exec(project.split('\n', 1)[0] ?? '')?.[1]
  const shellWord = (shell: string) => `'${shell.replaceAll("'", "'\\''")}'`
  const fallback = interpreter && /(?:^|\/)(?:sh|dash|ash)$/.test(interpreter) ? interpreter : 'sh'
  const zsh = interpreter && /(?:^|\/)zsh$/.test(interpreter) ? interpreter : 'zsh'
  const ksh = interpreter && /(?:^|\/)m?ksh$/.test(interpreter) ? interpreter : 'ksh'
  // Git terminates every ref record with a newline. The sentinel preserves
  // trailing empty lines in command substitution. The here-doc adds back the
  // one newline removed from the saved input.
  const input = push
    ? `  VINAYA_HOOK_INPUT=$(cat && printf '.') || exit $?
  VINAYA_HOOK_INPUT=\${VINAYA_HOOK_INPUT%.}
  vinaya_has_input=no
  if [ -n "$VINAYA_HOOK_INPUT" ]; then
    vinaya_has_input=yes
    VINAYA_HOOK_INPUT=\${VINAYA_HOOK_INPUT%'
'}
    vinaya_run_project "$@" <<VINAYA_PROJECT_INPUT || vinaya_project_status=$?
$VINAYA_HOOK_INPUT
VINAYA_PROJECT_INPUT
  else
    vinaya_run_project "$@" </dev/null || vinaya_project_status=$?
  fi`
    : '  vinaya_run_project "$@" || vinaya_project_status=$?'
  const step = push
    ? `  vinaya_run_step() {
${op.body}
  }
  if [ "$vinaya_has_input" = yes ]; then
    vinaya_run_step "$@" <<VINAYA_STEP_INPUT
$VINAYA_HOOK_INPUT
VINAYA_STEP_INPUT
  else
    vinaya_run_step "$@" </dev/null
  fi`
    : op.body
  // The child of a shared hook gets the parent's whole option state as text, and runs it before the first line of
  // the project. It then holds no variable of Vinaya, whatever `allexport` passed into its environment.
  return `${SHARED_HOOK}
if [ "\${VINAYA_PROJECT_HOOK:-}" = "$PPID" ]; then
  vinaya_restore=\${VINAYA_PROJECT_OPTIONS:-}
  unset VINAYA_PROJECT_HOOK VINAYA_PROJECT_OPTIONS VINAYA_HOOK_INPUT
  unset vinaya_shell vinaya_start vinaya_hook_file vinaya_project_status vinaya_has_input
  eval "unset vinaya_restore
$vinaya_restore"
elif [ -n "\${VINAYA_PROJECT_HOOK:-}" ]; then
  echo "Vinaya: this hook was started in an unexpected way" >&2
  exit 1
else
  if [ -n "\${BASH_VERSION:-}" ]; then
    vinaya_shell=$BASH
  elif [ -n "\${ZSH_VERSION:-}" ]; then
    vinaya_shell=${shellWord(zsh)}
  elif [ -n "\${KSH_VERSION:-}" ]; then
    vinaya_shell=${shellWord(ksh)}
  else
    vinaya_shell=${shellWord(fallback)}
  fi
  # \`$( )\` switches errexit off in bash, so the option state says it on a line of its own.
  vinaya_restore=$(set +o)
  case $- in *e*) vinaya_restore="$vinaya_restore
set -e" ;; esac
  vinaya_start=
  if [ -n "\${BASH_VERSION:-}" ]; then
    vinaya_restore="$(shopt -p | grep -v -E ' (login_shell|restricted_shell)$')
$vinaya_restore"
    if shopt -q login_shell; then vinaya_start=l; fi
    case $- in *p*) vinaya_start=\${vinaya_start}p ;; esac
  elif [ -n "\${ZSH_VERSION:-}" ]; then
    case $- in *f*) vinaya_start=f ;; esac
    case $- in *l*) vinaya_start=\${vinaya_start}l ;; esac
  fi
  vinaya_hook_file=$0
  vinaya_run_project() {
    VINAYA_PROJECT_OPTIONS=$vinaya_restore VINAYA_PROJECT_HOOK=$$ \\
      "$vinaya_shell" \${vinaya_start:+"-$vinaya_start"} "$vinaya_hook_file" "$@"
  }
  vinaya_project_status=0
${input}
  if [ "$vinaya_project_status" -ne 0 ]; then
    exit "$vinaya_project_status"
  fi
${step}
  exit $?
fi`
}

type GitHookState = 'non-shell' | 'unclear' | 'missing' | 'current' | 'legacy-shared' | 'drift'

/** Compare the whole hook with its canonical layout, keeping the project's bytes in place. */
export function inspectGitHook(
  op: ManagedBlockOp,
  content: string
): {
  state: GitHookState
  replacement: string
  block?: string
} {
  if (nonShellHook(content)) return { state: 'non-shell', replacement: content }
  const { begin } = markerLines(op.marker, op.comment)
  if (gitHookBlockBounds(content, op.marker, op.comment) === 'unclear') {
    return { state: 'unclear', replacement: content }
  }
  const stripped = stripBlockFromContent(content, op.marker, op.comment)
  const project = stripped ?? content
  const shared = !blockStripLeavesEmpty(project)
  const offset = shared ? hookPreambleEnd(project) : project.length
  const keepHost = !shared && (stripped === null || keepsHookHost(content, op.marker, op.comment))
  const blockStart = stripped === null ? -1 : content.indexOf(`${begin}\n`)
  let prefix = project.slice(0, offset)
  if (!shared && !keepHost && blockStart >= 0) {
    // A standalone hook can already have padding before the block, as the
    // tracked, self-hosted hooks do. Keep it.
    prefix = content.slice(0, blockStart)
  }
  const newline = prefix && !prefix.endsWith('\n') ? '\n' : ''
  const body = shared ? sharedHookBody(op, project) : op.body
  const block = renderBlock({
    ...op,
    body: [newline ? HOOK_SEPARATOR : '', keepHost ? KEEP_HOOK_HOST : '', body].filter(Boolean).join('\n')
  })
  const replacement = `${prefix}${newline}${Buffer.from(block).toString('latin1')}\n${project.slice(offset)}`
  let state: GitHookState = 'drift'
  if (stripped === null) state = 'missing'
  else if (replacement === content) state = 'current'
  else if (shared && (!content.includes(`\n${SHARED_HOOK}\n`) || !content.startsWith(begin, offset + newline.length)))
    state = 'legacy-shared'
  return state === 'current' ? { state, replacement } : { state, replacement, block }
}

/** The git hooks in `hookDir` that no command changes, each with the reason. */
export function refusedGitHooks(
  repoRoot: string,
  hookDir: string
): { path: string; reason: 'non-shell' | 'unclear' }[] {
  return ['pre-commit', 'commit-msg', 'pre-push'].flatMap((name): ReturnType<typeof refusedGitHooks> => {
    const path = `${hookDir}/${name}`
    const target = resolveManagedBlockPath(repoRoot, path)
    if (!existsSync(target)) return []
    const content = readFileSync(target, 'latin1')
    if (nonShellHook(content)) return [{ path, reason: 'non-shell' as const }]
    return gitHookBlockBounds(content, name, 'hash') === 'unclear' ? [{ path, reason: 'unclear' as const }] : []
  })
}

function abs(repoRoot: string, relPath: string): string {
  return join(repoRoot, relPath)
}

/**
 * The prefix that marks a managed-block path as living in the git directory
 * rather than the working tree. It is a byte-exact `startsWith`, and TWO
 * spellings slip past it — this is a prefix-matching gap of which case is
 * only one instance, so do not read it as a case-only caveat:
 *
 *   - `.GIT/config` on a case-INSENSITIVE filesystem (macOS, Windows) is the
 *     same file as `.git/config` yet takes the working-tree branch;
 *   - a bare `.git`, with no trailing separator, fails `startsWith('.git/')`
 *     on EVERY filesystem including case-sensitive ones, and in a primary
 *     checkout resolves to a real directory — so the caller reaches
 *     `readFileSync` on it and throws `EISDIR` instead of refusing.
 *
 * Both skip the common-dir resolution and the hooks-subtree bound alike. Both
 * are pre-existing and tracked separately; neither is reachable from a
 * vinaya-generated manifest, whose block paths are always one of three
 * lower-case literals with the separator. The fix belongs at the parse layer,
 * not here — a resolver that started accepting `.GIT/` would be inventing a
 * rule on a case-sensitive filesystem, where it IS a different directory.
 * Shared by the two functions below so they cannot disagree about what counts
 * as a git path.
 */
const GIT_DIR_PREFIX = '.git/'

/**
 * A raw git hook's real on-disk path — resolved through `git rev-parse
 * --git-common-dir` rather than a literal `join(repoRoot, '.git/hooks/…')`.
 * Hooks are never per-worktree: every linked worktree shares the main
 * checkout's hooks directory, and in a linked worktree `<repoRoot>/.git` is a
 * FILE (a gitdir pointer), not a directory, so the naive join resolves
 * nothing. The single source of truth for every managed-block (hook) path —
 * `doctor.ts` (reads), `upgrade.ts` (reads + writes), and this file's own
 * `appendBlock`/`createHost`/`planInstall` (init's writes) all call this
 * instead of each re-deriving the rule, so it can't drift between them again.
 * `.husky/*` paths are untouched: husky's directory is a real, git-tracked
 * directory present in every worktree checkout, so the naive join is already
 * correct there — this only special-cases the `.git/`-prefixed form.
 */
export function resolveManagedBlockPath(repoRoot: string, opPath: string): string {
  if (!opPath.startsWith(GIT_DIR_PREFIX)) return join(repoRoot, opPath)
  return join(gitCommonDir(repoRoot), opPath.slice(GIT_DIR_PREFIX.length))
}

/**
 * The git common directory — the main checkout's `.git`, shared by every
 * linked worktree. Falls back to `<repoRoot>/.git` when `git` cannot answer,
 * which is exactly what a literal join would have produced, so a git failure
 * degrades to the old behavior rather than to nothing.
 *
 * Extracted so `resolveManagedBlockPath` (which builds a hook's path) and
 * `containedManagedBlockAbs` (which decides whether that path is in bounds)
 * each call it from one place rather than each shelling out for themselves.
 * `containedManagedBlockAbs` calls it ONCE and threads the result into both
 * the target and the bound; an earlier revision let each half call it and a
 * `git` shim that succeeded then failed drove them onto opposite sides of the
 * fallback. It failed closed — a valid hook read as an escape and `eject`
 * refused — but a containment check that can disagree with the resolver it
 * guards is worth less than its docstring claimed.
 */
function gitCommonDir(repoRoot: string): string {
  try {
    const commonDir = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8'
    }).trim()
    if (commonDir === '') return join(repoRoot, '.git')
    return isAbsolute(commonDir) ? commonDir : join(repoRoot, commonDir)
  } catch {
    return join(repoRoot, '.git')
  }
}

/**
 * Resolve `relPath` under `repoRoot` and return the absolute path ONLY if it
 * stays inside the repo — never the repo root itself, never anything above it.
 * Returns null for any escape (`..`, absolute path). This is the runtime half
 * of the eject-safety guarantee (the schema refinement in config.ts is the
 * parse-layer half): no fs mutation is ever performed on a path this rejects,
 * so a malicious/hand-edited manifest can never drive a delete outside the repo
 * THROUGH THIS FUNCTION. It is no longer the only containment rule: a
 * managed-block path goes through `containedManagedBlockAbs` instead, whose
 * bound is the git common dir's `hooks/` subtree and is deliberately outside
 * `repoRoot` from a linked worktree. Read this guarantee as scoped to whole
 * files vinaya owns — plus the `.husky/*` and `.vinaya/hooks/*` block paths
 * `containedManagedBlockAbs` delegates back here, whose directories are
 * tracked and present in every worktree checkout, so `repoRoot` is the right
 * bound for them too.
 */
export function containedAbs(repoRoot: string, relPath: string): string | null {
  const root = resolve(repoRoot)
  const target = resolve(root, relPath)
  if (target === root) return null
  return target === root || target.startsWith(root + sep) ? target : null
}

/**
 * The containment guarantee for a MANAGED BLOCK path, which `containedAbs`
 * cannot express.
 *
 * `containedAbs` resolves a path and requires it to stay inside `repoRoot`.
 * That is exactly right for the whole files vinaya owns. It is wrong for a
 * `.git/hooks/*` block in a LINKED WORKTREE: hooks are never per-worktree, so
 * the hook's real home is the main checkout's shared hooks directory
 * (`git rev-parse --git-common-dir`), which is legitimately OUTSIDE the
 * worktree's `repoRoot`.
 *
 * What went wrong was quieter than a refusal, and worse. `containedAbs`
 * ACCEPTED `.git/hooks/pre-commit` from a linked worktree — `resolve()` never
 * sees that `<repoRoot>/.git` is a gitlink FILE there, so the path is
 * textually inside `repoRoot` and passes. It just pointed at a file that does
 * not exist. `planEject` then recorded `present: false`, `renderEjectDiff`
 * printed `gone (managed block already removed)`, and `eject` exited 0 having
 * stripped nothing — while the real hook stayed armed in the shared directory.
 * Had it been classified as an escape the run would at least have refused and
 * said so; instead it reported success. (A refusal IS what happens once the
 * path is resolved to its real home, unless the containment rule is re-based
 * with it — which is why the two halves had to land together.)
 *
 * So the rule is re-based, not relaxed: a `.git/`-prefixed block must resolve
 * inside the git common dir's own `hooks/` subtree. For a canonically spelled
 * path that is strictly TIGHTER
 * than the old rule in the ordinary non-worktree case, where `<repoRoot>/.git`
 * IS the common dir: `.git/config` and `.git/objects/…` were previously
 * "contained" and are now refused, since no managed block has any business
 * outside `hooks/`. The hooks directory itself is refused too, mirroring
 * `containedAbs`'s refusal of the repo root.
 *
 * `.husky/*` is untouched and still goes through `containedAbs`: husky's
 * directory is a real, git-tracked directory present in every worktree
 * checkout, so the naive join was already correct there.
 *
 * Returns `null` for any escape, and no fs mutation is ever performed on a
 * path this rejects — the same guarantee `containedAbs` carries, re-stated
 * for the paths it could not reason about.
 */
export function containedManagedBlockAbs(repoRoot: string, relPath: string): string | null {
  if (!relPath.startsWith(GIT_DIR_PREFIX)) return containedAbs(repoRoot, relPath)
  // ONE `gitCommonDir` call, its answer threaded into both halves. Calling it
  // twice — once here and once inside `resolveManagedBlockPath` — is what the
  // review disproved with a `git` shim that succeeded on the first call and
  // failed on the second: the bound and the target then straddled the
  // fallback, a valid hook resolved outside its own hooks root, and `eject`
  // told the adopter their manifest was corrupt. It failed closed, but it
  // failed, and "they cannot disagree" has to be structural to be worth saying.
  const commonDir = gitCommonDir(repoRoot)
  const hooksRoot = resolve(join(commonDir, 'hooks'))
  const target = resolve(join(commonDir, relPath.slice(GIT_DIR_PREFIX.length)))
  if (target === hooksRoot) return null
  return target.startsWith(hooksRoot + sep) ? target : null
}

/** Only ever called with a managed-block (hook) path — see `planInstall`. */
function fileContains(repoRoot: string, relPath: string, needle: string): boolean {
  const p = resolveManagedBlockPath(repoRoot, relPath)
  if (!existsSync(p)) return false
  return readFileSync(p, 'utf-8').includes(needle)
}

// ---------------------------------------------------------------------------
// Plan (classify every op against current disk state — no writes)
// ---------------------------------------------------------------------------

export type FileAction = 'create' | 'skip-owned' | 'refuse-foreign'
export type BlockAction = 'create-host' | 'append' | 'skip-present' | 'refuse-non-shell' | 'refuse-unclear'

/** A hook-merge op classified against the file on disk: the merged bytes to write, or why it is refused. */
export type HookMergeClassification =
  | { action: 'create' | 'merge'; content: string }
  | { action: 'unchanged' }
  | { action: 'refuse'; message: string }

/**
 * The first repository-relative path along `relPath` — a parent folder or the
 * file itself — that is a symbolic link, or `undefined` when none is. A hook
 * merge rewrites the file it reads, so a link would carry the project's hooks
 * into whatever file it points at, such as a person's user-level settings.
 */
function symlinkOnPath(repoRoot: string, relPath: string): string | undefined {
  const parts = relPath.split('/')
  for (let i = 1; i <= parts.length; i++) {
    const partial = parts.slice(0, i).join('/')
    try {
      if (lstatSync(abs(repoRoot, partial)).isSymbolicLink()) return partial
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * The refusal a hook-merge op meets when a symbolic link sits on its path, or
 * `undefined` when none does — the one check `init`, `upgrade` and `doctor`
 * share, so doctor never reports on a file the installers refuse to touch.
 */
export function hookMergeLinkRefusal(op: HookMergeOp, repoRoot: string): string | undefined {
  const link = symlinkOnPath(repoRoot, op.path)
  if (link === undefined) return undefined
  return `${link} is a symbolic link; hooks are merged only into a file inside the repository, so ${op.path} is left untouched`
}

/** Classifies a hook-merge op against the file at its path — no writes. */
export function classifyHookMerge(op: HookMergeOp, repoRoot: string): HookMergeClassification {
  const linkRefusal = hookMergeLinkRefusal(op, repoRoot)
  if (linkRefusal !== undefined) return { action: 'refuse', message: linkRefusal }
  const target = abs(repoRoot, op.path)
  const text = existsSync(target) ? readFileSync(target, 'utf-8') : undefined
  const merged = mergeCommandHooks(text, op.hooks, op.path)
  if (!merged.ok) return { action: 'refuse', message: merged.message }
  if (merged.content === undefined) return { action: 'unchanged' }
  return { action: text === undefined ? 'create' : 'merge', content: merged.content }
}

/** One line per hook a hook-merge op registers, for a diff. */
function describeHooks(op: HookMergeOp): string {
  return op.hooks.map((h) => `${h.events.join(', ')}: ${h.command}`).join('\n')
}

export type PlanEntry =
  | { kind: 'create-file'; op: CreateFileOp; action: FileAction }
  | { kind: 'managed-block'; op: ManagedBlockOp; action: BlockAction; replacement?: string }
  | { kind: 'create-label'; op: CreateLabelOp }
  | { kind: 'print'; op: PrintOp }
  | { kind: 'hook-merge'; op: HookMergeOp; classification: HookMergeClassification }

export type InstallPlan = {
  entries: PlanEntry[]
  /** true when at least one create-file op would clobber foreign content */
  hasRefusals: boolean
}

/**
 * Classify each op. `ownedFiles` is the set of paths a prior vinaya install
 * already owns (from an existing manifest) — on a fresh repo it is empty, so
 * any pre-existing file at a vinaya path is foreign and refused.
 */
export function planInstall(ops: Op[], repoRoot: string, ownedFiles: Set<string> = new Set()): InstallPlan {
  const entries: PlanEntry[] = []
  let hasRefusals = false

  for (const op of ops) {
    switch (op.kind) {
      case 'create-file': {
        const exists = existsSync(abs(repoRoot, op.path))
        let action: FileAction
        if (!exists) action = 'create'
        else if (ownedFiles.has(op.path)) action = 'skip-owned'
        else {
          action = 'refuse-foreign'
          hasRefusals = true
        }
        entries.push({ kind: 'create-file', op, action })
        break
      }
      case 'managed-block': {
        const { begin } = markerLines(op.marker, op.comment)
        const target = resolveManagedBlockPath(repoRoot, op.path)
        if (isGitHook(op.marker, op.comment) && existsSync(target)) {
          const { state, block } = inspectGitHook(op, readFileSync(target, 'latin1'))
          if (state === 'non-shell' || state === 'unclear') {
            const action = state === 'non-shell' ? 'refuse-non-shell' : 'refuse-unclear'
            entries.push({ kind: 'managed-block', op, action })
            hasRefusals = true
          } else if (state === 'current') {
            entries.push({ kind: 'managed-block', op, action: 'skip-present' })
          } else {
            entries.push({ kind: 'managed-block', op, action: 'append', replacement: block })
          }
          break
        }
        let action: BlockAction
        if (fileContains(repoRoot, op.path, begin)) action = 'skip-present'
        else if (existsSync(resolveManagedBlockPath(repoRoot, op.path))) action = 'append'
        else action = 'create-host'
        entries.push({ kind: 'managed-block', op, action })
        break
      }
      case 'create-label':
        entries.push({ kind: 'create-label', op })
        break
      case 'print':
        entries.push({ kind: 'print', op })
        break
      case 'hook-merge': {
        const classification = classifyHookMerge(op, repoRoot)
        if (classification.action === 'refuse') hasRefusals = true
        entries.push({ kind: 'hook-merge', op, classification })
        break
      }
    }
  }

  return { entries, hasRefusals }
}

// ---------------------------------------------------------------------------
// Diff rendering
// ---------------------------------------------------------------------------

function indent(text: string, pad = '    '): string {
  return text
    .split('\n')
    .map((l) => (l.length > 0 ? pad + l : l))
    .join('\n')
}

/** The COMPLETE diff of an install plan — every intended change, shown. */
export function renderInstallDiff(plan: InstallPlan): string {
  const lines: string[] = []
  const groups = new Map<string, PlanEntry[]>()
  for (const e of plan.entries) {
    const g = e.op.group
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g)?.push(e)
  }

  for (const [group, es] of groups) {
    lines.push(`── ${group} ─────────────────────────────`)
    for (const e of es) {
      switch (e.kind) {
        case 'create-file':
          if (e.action === 'create') {
            lines.push(`  + create ${e.op.path}`)
            lines.push(indent(e.op.content))
          } else if (e.action === 'skip-owned') {
            lines.push(`  = keep   ${e.op.path} (already vinaya-managed)`)
          } else {
            lines.push(`  ✖ REFUSE ${e.op.path} — foreign content exists at this path; not overwritten`)
          }
          break
        case 'managed-block':
          if (e.action === 'skip-present') {
            lines.push(`  = keep   ${e.op.path} (vinaya block already present)`)
          } else if (e.action === 'refuse-non-shell') {
            lines.push(`  ✖ REFUSE ${e.op.path} — the existing hook is not a shell script`)
          } else if (e.action === 'refuse-unclear') {
            lines.push(`  ✖ REFUSE ${e.op.path} — unclear Vinaya marker lines`)
          } else if (e.action === 'append' && e.replacement !== undefined) {
            lines.push(`  ~ write the managed block in ${e.op.path} (project lines kept)`)
            lines.push(indent(e.replacement))
          } else if (e.action === 'append') {
            lines.push(`  ~ append managed block to ${e.op.path} (existing content untouched)`)
            lines.push(indent(renderBlock(e.op)))
          } else {
            lines.push(`  + create ${e.op.path} (with managed block)`)
            lines.push(indent(`${e.op.hostPreamble ?? ''}${renderBlock(e.op)}`))
          }
          break
        case 'create-label':
          lines.push(`  + label  ${e.op.name} (created only if absent; existing labels never modified)`)
          break
        case 'print':
          lines.push(`  ⓘ ${e.op.message.split('\n').join('\n    ')}`)
          break
        case 'hook-merge':
          lines.push(renderHookMerge(e.op, e.classification))
          break
      }
    }
    lines.push('')
  }

  if (plan.hasRefusals) {
    lines.push(
      'One or more paths hold foreign or unreadable content — those artifacts will be SKIPPED, not overwritten.'
    )
    lines.push('Resolve them manually (or remove the conflicting file) and re-run to install the rest.')
    lines.push('')
  }

  return lines.join('\n')
}

/** The diff lines for one classified hook-merge op — shared by `init` and `upgrade`. */
export function renderHookMerge(op: HookMergeOp, c: HookMergeClassification): string {
  const notice = op.notice === undefined ? '' : `\n  ⓘ ${op.notice.split('\n').join('\n    ')}`
  switch (c.action) {
    case 'create':
      return `  + create ${op.path} (with these hooks)\n${indent(describeHooks(op))}${notice}`
    case 'merge':
      return `  ~ merge  hooks into ${op.path} (every other setting and hook kept)\n${indent(describeHooks(op))}${notice}`
    case 'unchanged':
      return `  = keep   ${op.path} (hooks already present)`
    case 'refuse':
      return `  ✖ REFUSE ${op.path} — ${c.message}`
  }
}

/** Writes a classified hook-merge op's merged bytes; an unchanged or refused one writes nothing. */
export function applyHookMerge(repoRoot: string, op: HookMergeOp, c: HookMergeClassification): void {
  if (c.action !== 'create' && c.action !== 'merge') return
  writeFileWithDirs(abs(repoRoot, op.path), c.content)
  if (op.notice !== undefined) process.stdout.write(`${op.notice}\n`)
}

// ---------------------------------------------------------------------------
// Apply (forward)
// ---------------------------------------------------------------------------

export interface LabelGateway {
  exists(name: string): Promise<boolean>
  create(name: string, color: string, description: string): Promise<void>
}

function writeFileWithDirs(target: string, content: string, mode?: number): void {
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf-8')
  if (mode !== undefined) chmodSync(target, mode)
}

function appendBlock(repoRoot: string, op: ManagedBlockOp): void {
  const target = resolveManagedBlockPath(repoRoot, op.path)
  if (isGitHook(op.marker, op.comment)) {
    const { state, replacement } = inspectGitHook(op, readFileSync(target, 'latin1'))
    if (state === 'non-shell' || state === 'unclear') return
    writeFileSync(target, replacement, 'latin1')
    if (op.mode !== undefined) chmodSync(target, op.mode)
    return
  }
  const existing = readFileSync(target, 'utf-8')
  const sep = existing.endsWith('\n') ? '\n' : '\n\n'
  writeFileSync(target, `${existing}${sep}${renderBlock(op)}\n`, 'utf-8')
  if (op.mode !== undefined) chmodSync(target, op.mode)
}

function createHost(repoRoot: string, op: ManagedBlockOp): void {
  const target = resolveManagedBlockPath(repoRoot, op.path)
  writeFileWithDirs(target, `${op.hostPreamble ?? ''}${renderBlock(op)}\n`, op.mode)
}

/**
 * Apply every non-refused entry and return the ownership manifest. Refused
 * (foreign) create-file entries are skipped — never overwritten. Callers that
 * want a hard stop on any refusal must check `plan.hasRefusals` first.
 *
 * `onFilesRecorded` is invoked with the files+blocks manifest AFTER every file
 * and block is on disk but BEFORE any network-bound label creation. The caller
 * persists it there, so a label-create failure (rate limit, transient gh
 * error, a racing pre-existing label) can never leave written files with no
 * manifest recording them — the "orphan half-state" a mid-apply throw would
 * otherwise cause. Labels are report-only on eject, so a label created just
 * before a throw being unrecorded is harmless (it is never auto-deleted).
 */
export async function applyInstall(
  plan: InstallPlan,
  repoRoot: string,
  labels: LabelGateway,
  onFilesRecorded?: (m: ManagedManifest) => void
): Promise<ManagedManifest> {
  for (const e of plan.entries) {
    if (e.kind !== 'managed-block') continue
    if (e.action === 'refuse-non-shell') throw new Error(`${e.op.path} is not a shell script`)
    if (e.action === 'refuse-unclear') throw new Error(`${e.op.path} has unclear Vinaya marker lines`)
  }
  const files: string[] = []
  const blocks: ManagedBlockRecord[] = []
  const createdLabels: string[] = []

  // Pass 1: all filesystem writes (create-file, managed-block) + prints.
  for (const e of plan.entries) {
    switch (e.kind) {
      case 'create-file':
        if (e.action === 'create') {
          writeFileWithDirs(abs(repoRoot, e.op.path), e.op.content, e.op.mode)
          files.push(e.op.path)
        } else if (e.action === 'skip-owned') {
          // idempotent re-install: still ours, keep it in the manifest.
          files.push(e.op.path)
        }
        break
      case 'managed-block':
        if (e.action === 'append') appendBlock(repoRoot, e.op)
        else if (e.action === 'create-host') createHost(repoRoot, e.op)
        // Record the block even when already present (idempotent re-install):
        // it is ours, so eject must know to strip it.
        blocks.push({ path: e.op.path, marker: e.op.marker, comment: e.op.comment })
        break
      case 'print':
        process.stdout.write(`${e.op.message}\n`)
        break
      case 'hook-merge':
        // Not recorded: the file stays the adopter's (see `HookMergeOp`).
        applyHookMerge(repoRoot, e.op, e.classification)
        break
    }
  }

  // Persist ownership of everything on disk BEFORE any network label call.
  const base: ManagedManifest = {
    version: MANAGED_MANIFEST_VERSION,
    files: dedupe(files),
    blocks: dedupeBlocks(blocks),
    labels: []
  }
  onFilesRecorded?.(base)

  // Pass 2: labels (network-bound, create-if-absent). A single label failure
  // (bad/missing remote, no push access, anything `gh` itself reports) must
  // never take down the whole command — every file/hook/config artifact has
  // already applied by this point. Warn with `gh`'s own stderr, verbatim, and
  // move on to the next label.
  for (const e of plan.entries) {
    if (e.kind !== 'create-label') continue
    try {
      if (!(await labels.exists(e.op.name))) {
        await labels.create(e.op.name, e.op.color, e.op.description)
        createdLabels.push(e.op.name)
      }
    } catch (err) {
      const reason = (err as { stderr?: string }).stderr?.trim() || (err as Error).message
      console.warn(`Warning: could not create label '${e.op.name}': ${reason}`)
    }
  }

  return { ...base, labels: dedupe(createdLabels) }
}

function dedupe(xs: string[]): string[] {
  return [...new Set(xs)]
}

function dedupeBlocks(bs: ManagedBlockRecord[]): ManagedBlockRecord[] {
  const seen = new Set<string>()
  const out: ManagedBlockRecord[] = []
  for (const b of bs) {
    const key = `${b.path}::${b.marker}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(b)
  }
  return out
}

// ---------------------------------------------------------------------------
// Eject (inverse) — driven purely by the recorded manifest
// ---------------------------------------------------------------------------

/** What taking Vinaya's hooks out of one hook file's text comes to — the shape the process's own function answers. */
export type HookFileRemoval =
  | { kind: 'not-object' }
  | { kind: 'none' }
  | { kind: 'edit'; content: string }
  | { kind: 'empty' }

/**
 * The agents' hook files `eject` takes Vinaya's hooks out of, and the function
 * that does it to a file's text. The kernel never imports the process, so the
 * command hands both in. `ownedFile` is true for a file an older install
 * recorded as wholly owned.
 */
export type EjectHookFiles = {
  paths: readonly string[]
  remove: (text: string, options: { ownedFile: boolean }) => HookFileRemoval
}

export type EjectAction =
  | { kind: 'delete-file'; path: string; present: boolean }
  | { kind: 'strip-block'; path: string; marker: string; comment: CommentStyle; present: boolean; removesHost: boolean }
  | { kind: 'report-label'; name: string }
  /** Takes Vinaya's hooks out of a hook file; `deletes` when nothing else remains, `deletesFolder` when its folder then holds nothing either. */
  | { kind: 'edit-hook-file'; path: string; ownedFile: boolean; deletes: boolean; deletesFolder: boolean }
  /** A hook file left as it is, with the reason. */
  | { kind: 'keep-hook-file'; path: string; reason: string }

export type EjectPlan = {
  actions: EjectAction[]
  /** the hook files and the function the plan was made with; `applyEject` reads each file again with it */
  hookFiles?: EjectHookFiles
  /** recorded paths that resolve OUTSIDE the bounds their own kind allows — a
   *  whole file outside `repoRoot`, or a managed block outside the git common
   *  dir's `hooks/` subtree, which is itself outside `repoRoot` from a linked
   *  worktree. A corrupt/hostile manifest; their presence makes the whole eject
   *  refuse (never a partial destructive run) */
  escapes: string[]
  /** recorded git hooks whose marker lines do not show one block; their presence refuses the whole eject too */
  unclear: string[]
}

/** Does removing this managed block leave a file vinaya effectively created? */
export function blockStripLeavesEmpty(body: string): boolean {
  // Only whitespace and a lone shebang line remain → vinaya created the host.
  const rest = body
    .split('\n')
    .filter((l) => l.trim().length > 0 && !l.startsWith('#!'))
    .join('')
  return rest.length === 0
}

function stripBlockFromContent(content: string, marker: string, comment: CommentStyle): string | null {
  const { begin, end } = markerLines(marker, comment)
  const lines = content.split('\n')
  if (isGitHook(marker, comment)) {
    const bounds = gitHookBlockBounds(content, marker, comment)
    if (!bounds || bounds === 'unclear') return null
    const { startIdx, endIdx } = bounds
    const before = lines.slice(0, startIdx)
    const after = lines.slice(endIdx + 1)
    const addedSeparator = lines[startIdx + 1] === HOOK_SEPARATOR
    const markerBody = lines[startIdx + (addedSeparator ? 2 : 1)]
    if (markerBody !== SHARED_HOOK && markerBody !== KEEP_HOOK_HOST && !addedSeparator && before.at(-1) === '') {
      before.pop()
    }
    if (addedSeparator && after.length === 1 && after[0] === '') return before.join('\n')
    return [...before, ...after].join('\n')
  }
  const startIdx = lines.findIndex((l) => l.trim() === begin)
  if (startIdx === -1) return null
  const endIdx = lines.findIndex((l, i) => i >= startIdx && l.trim() === end)
  if (endIdx === -1) return null
  // Also swallow one blank separator line immediately before the block.
  let from = startIdx
  if (from > 0 && lines[from - 1]?.trim() === '') from -= 1
  lines.splice(from, endIdx - from + 1)
  return lines.join('\n')
}

/** The line each generated git hook block has held in every version, by hook name. */
const GATE_LINES: Record<string, string> = {
  'pre-commit': '# Vinaya commit-time gate. ',
  'pre-push': '# Vinaya pre-push gate. ',
  'commit-msg': '# Vinaya commit-message gate. '
}

/**
 * Vinaya's block in a git hook, found by whole lines only: no project line is read as shell. `undefined` when no
 * line holds marker text; `unclear` for anything but one exact marker pair around the hook's own gate line.
 */
function gitHookBlockBounds(
  content: string,
  marker: string,
  comment: CommentStyle
): { startIdx: number; endIdx: number } | 'unclear' | undefined {
  const { begin, end } = markerLines(marker, comment)
  const lines = content.split('\n')
  const holding = (text: string) => lines.flatMap((line, index) => (line.includes(text) ? [index] : []))
  const begins = holding(begin)
  const ends = holding(end)
  if (begins.length === 0 && ends.length === 0) return undefined
  const [startIdx] = begins
  const [endIdx] = ends
  if (begins.length !== 1 || ends.length !== 1 || startIdx === undefined || endIdx === undefined) return 'unclear'
  if (startIdx >= endIdx || lines[startIdx] !== begin || lines[endIdx] !== end) return 'unclear'
  const gate = GATE_LINES[marker]
  const gated = gate !== undefined && lines.slice(startIdx + 1, endIdx).some((line) => line.startsWith(gate))
  return gated ? { startIdx, endIdx } : 'unclear'
}

export function managedBlockRemovesHost(content: string, stripped: string, block: ManagedBlockRecord): boolean {
  if (!blockStripLeavesEmpty(stripped)) return false
  if (!isGitHook(block.marker, block.comment)) return true
  if (keepsHookHost(content, block.marker, block.comment)) return false

  // Older shared hosts had a blank separator before the block. A legacy
  // preamble without that separator was generated as a standalone file.
  const { begin } = markerLines(block.marker, block.comment)
  return !content.includes(`\n\n${begin}\n`)
}

/**
 * Build the inverse plan from a recorded manifest. Files vinaya created are
 * deleted; managed blocks are stripped (host file kept unless vinaya created
 * it); labels are reported for manual removal, never deleted.
 */
export function planEject(manifest: ManagedManifest, repoRoot: string, hookFiles?: EjectHookFiles): EjectPlan {
  const actions: EjectAction[] = []
  const escapes: string[] = []
  const unclear: string[] = []
  const hookPaths = new Set(hookFiles?.paths ?? [])
  const removing = new Set<string>()
  const recorded = new Set(manifest.files)

  for (const b of manifest.blocks) {
    const p = containedManagedBlockAbs(repoRoot, b.path)
    if (p === null) {
      escapes.push(b.path)
      continue
    }
    if (!existsSync(p)) {
      actions.push({
        kind: 'strip-block',
        path: b.path,
        marker: b.marker,
        comment: b.comment,
        present: false,
        removesHost: false
      })
      continue
    }
    const content = readFileSync(p, managedBlockEncoding(b.marker, b.comment))
    // Whatever the interpreter: an earlier version appended its block to any hook it found.
    if (isGitHook(b.marker, b.comment) && gitHookBlockBounds(content, b.marker, b.comment) === 'unclear') {
      unclear.push(b.path)
      continue
    }
    const stripped = stripBlockFromContent(content, b.marker, b.comment)
    const removesHost = stripped !== null && managedBlockRemovesHost(content, stripped, b)
    if (removesHost) removing.add(p)
    actions.push({
      kind: 'strip-block',
      path: b.path,
      marker: b.marker,
      comment: b.comment,
      present: stripped !== null,
      removesHost
    })
  }

  for (const f of manifest.files) {
    const p = containedAbs(repoRoot, f)
    if (p === null) {
      escapes.push(f)
      continue
    }
    // A hook file's own edit replaces deleting it whole, even when an older install recorded it.
    if (hookPaths.has(f)) continue
    const present = existsSync(p)
    if (present) removing.add(p)
    actions.push({ kind: 'delete-file', path: f, present })
  }

  for (const name of manifest.labels) {
    actions.push({ kind: 'report-label', name })
  }

  if (hookFiles) {
    const hookActions: EjectAction[] = []
    const deleted: { action: Extract<EjectAction, { kind: 'edit-hook-file' }>; dir: string }[] = []
    for (const path of hookFiles.paths) {
      const ownedFile = recorded.has(path)
      const state = classifyHookFile(repoRoot, path, hookFiles, ownedFile)
      if (state.kind === 'keep') hookActions.push({ kind: 'keep-hook-file', path, reason: state.reason })
      if (state.kind !== 'edit' && state.kind !== 'empty') continue
      const action = {
        kind: 'edit-hook-file' as const,
        path,
        ownedFile,
        deletes: state.kind === 'empty',
        deletesFolder: false
      }
      hookActions.push(action)
      const target = containedAbs(repoRoot, path)
      if (state.kind === 'empty' && target !== null) {
        removing.add(target)
        deleted.push({ action, dir: dirname(target) })
      }
    }
    for (const { action, dir } of deleted) action.deletesFolder = holdsNoFile(dir, removing)
    actions.unshift(...hookActions)
  }

  return { actions, escapes, unclear, ...(hookFiles ? { hookFiles } : {}) }
}

type HookFileState =
  | { kind: 'absent' }
  | { kind: 'none' }
  | { kind: 'keep'; reason: string }
  | { kind: 'edit'; content: string }
  | { kind: 'empty' }

/** Reads a hook file and answers what removing Vinaya's hooks from it comes to; reads only. */
function classifyHookFile(
  repoRoot: string,
  relPath: string,
  hookFiles: EjectHookFiles,
  ownedFile: boolean
): HookFileState {
  const target = containedAbs(repoRoot, relPath)
  if (target === null) return { kind: 'absent' }
  let text: string
  try {
    text = readFileSync(target, 'utf-8')
  } catch {
    return { kind: 'absent' }
  }
  const removal = hookFiles.remove(text, { ownedFile })
  if (removal.kind === 'none') return { kind: 'none' }
  if (removal.kind === 'not-object') {
    return { kind: 'keep', reason: `${relPath} is not a JSON object, so it is left exactly as it is` }
  }
  const link = symlinkOnPath(repoRoot, relPath)
  if (link !== undefined) {
    return {
      kind: 'keep',
      reason: `${link} is a symbolic link; Vinaya's hooks are removed only from a file inside the repository, so ${relPath} is left untouched`
    }
  }
  return removal.kind === 'edit' ? { kind: 'edit', content: removal.content } : { kind: 'empty' }
}

/** True when no file and no link is left under `dir` beyond the files in `removing`; empty folders do not count. */
function holdsNoFile(dir: string, removing: ReadonlySet<string>): boolean {
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return false
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!holdsNoFile(full, removing)) return false
    } else if (!removing.has(full)) return false
  }
  return true
}

/** Removes the empty folders under `dir` bottom-up, then `dir`; `rmdirSync` refuses a folder that is not empty. */
function removeEmptyFolders(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) removeEmptyFolders(join(dir, entry.name))
  }
  rmdirSync(dir)
}

export function renderEjectDiff(plan: EjectPlan): string {
  const lines: string[] = []
  for (const a of plan.actions) {
    if (a.kind === 'delete-file') {
      lines.push(a.present ? `  - delete ${a.path}` : `  · gone   ${a.path} (already removed)`)
    } else if (a.kind === 'strip-block') {
      if (!a.present) lines.push(`  · gone   ${a.path} (managed block already removed)`)
      else if (a.removesHost) lines.push(`  - delete ${a.path} (vinaya-created host; nothing else remains)`)
      else lines.push(`  ~ strip managed block from ${a.path} (your other lines are kept)`)
    } else if (a.kind === 'edit-hook-file') {
      if (!a.deletes) {
        lines.push(`  ~ remove Vinaya's hooks from ${a.path} (your other settings and hooks are kept)`)
      } else {
        lines.push(`  - delete ${a.path} (only Vinaya's hooks were in it; nothing else remains)`)
        if (a.deletesFolder) lines.push(`  - delete ${dirname(a.path)}/ (nothing else is left in it)`)
      }
    } else if (a.kind === 'keep-hook-file') {
      lines.push(`  ! keep   ${a.path} unchanged: ${a.reason}; remove any Vinaya hooks in it by hand`)
    } else {
      lines.push(
        `  ⓘ label  ${a.name} — remove manually if unused (a label may be in use elsewhere; never auto-deleted)`
      )
    }
  }
  return lines.join('\n')
}

/** Removes `dir` and its parents inside the repository while they are empty; never the root or anything in `.git`. */
function removeEmptyParents(dir: string, repoRoot: string): void {
  let current = dir
  while (true) {
    const rel = relative(repoRoot, current)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep)[0] === '.git') return
    try {
      rmdirSync(current)
    } catch {
      return
    }
    current = dirname(current)
  }
}

/**
 * Apply the inverse plan. Labels are only reported (returned), never deleted.
 * Callers MUST refuse when `plan.escapes` or `plan.unclear` is non-empty before calling this; as
 * a second guard, every fs mutation re-checks containment and skips any path
 * its containment function rejects, regardless of what the manifest claims.
 *
 * "Contained" is per-kind, and deliberately not one rule: a whole file must
 * stay inside `repoRoot` (`containedAbs`), while a `.git/hooks/*` managed
 * block must stay inside the git common dir's `hooks/` subtree
 * (`containedManagedBlockAbs`). The second is genuinely outside `repoRoot`
 * from a linked worktree — that is the point, since hooks are shared rather
 * than per-worktree — so this is not "a delete outside `repoRoot` is
 * impossible"; it is "every delete is inside the one directory its own kind
 * is allowed to touch".
 */
export function applyEject(plan: EjectPlan, repoRoot: string): { removedLabelsToReport: string[] } {
  // The hook files go first, each read again as it is now, so a failed write leaves the ownership record in place.
  const emptiedFolders: string[] = []
  for (const a of plan.actions) {
    if (a.kind !== 'edit-hook-file' || !plan.hookFiles) continue
    const target = containedAbs(repoRoot, a.path)
    if (target === null) continue
    const state = classifyHookFile(repoRoot, a.path, plan.hookFiles, a.ownedFile)
    if (state.kind === 'edit') writeFileSync(target, state.content, 'utf-8')
    else if (state.kind === 'empty') {
      rmSync(target, { force: true })
      if (a.deletesFolder) emptiedFolders.push(dirname(target))
    }
  }
  const emptiedParents = new Set<string>()
  for (const a of plan.actions) {
    if (a.kind === 'strip-block') {
      if (!a.present) continue
      const p = containedManagedBlockAbs(repoRoot, a.path)
      if (p === null) continue
      const encoding = managedBlockEncoding(a.marker, a.comment)
      const content = readFileSync(p, encoding)
      const stripped = stripBlockFromContent(content, a.marker, a.comment)
      if (stripped === null) continue
      if (managedBlockRemovesHost(content, stripped, a)) {
        rmSync(p, { force: true })
        emptiedParents.add(dirname(p))
      } else {
        const restored = encoding === 'latin1' || stripped.endsWith('\n') ? stripped : `${stripped}\n`
        writeFileSync(p, restored, encoding)
      }
    } else if (a.kind === 'delete-file') {
      const p = containedAbs(repoRoot, a.path)
      if (a.present && p !== null) {
        rmSync(p, { force: true })
        emptiedParents.add(dirname(p))
      }
    }
  }
  // Last, once the transcript script and the role skills are gone: a folder goes only when no file or link is left.
  for (const dir of emptiedFolders) {
    if (!existsSync(dir) || !holdsNoFile(dir, new Set())) continue
    try {
      removeEmptyFolders(dir)
      emptiedParents.add(dirname(dir))
    } catch {
      // a folder that is not empty is refused, and stays
    }
  }
  for (const dir of emptiedParents) removeEmptyParents(dir, repoRoot)
  return {
    removedLabelsToReport: plan.actions
      .filter((a) => a.kind === 'report-label')
      .map((a) => (a as { name: string }).name)
  }
}

export { markerLines, renderBlock, stripBlockFromContent, writeFileWithDirs, appendBlock, createHost, indent }
