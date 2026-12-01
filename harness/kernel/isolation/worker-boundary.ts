/**
 * The driver's after-turn check of an unattended `dispatchRole` launch
 * (`dispatch.ts`): hashing and snapshots of the protected paths, write
 * attribution, the per-turn protected paths with their policies, the
 * reach of a worker's writable roots into the driver's own store and
 * credential recognition. The OS-level confinement
 * `harness/kernel/isolation/isolation.md` specifies is each vendor's own
 * sandbox, resolved in that vendor's own adapter; this module imports no
 * vendor adapter and writes no hand-built profile.
 *
 * Deliberately does NOT import `harness/kernel/isolation/isolation-probe.ts`: that
 * directory is a dev-only script tree, excluded from the published package
 * (`apps/cli/package.json`'s `files` array ships `dist` only, never
 * `scripts`) — importing it from `src/lib` would resolve fine in this
 * monorepo checkout but throw at runtime for anyone running the published
 * `vinaya` binary.
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { basename, dirname, join, resolve as resolvePath, sep } from 'node:path'
import { sourceReceiptsPath, sourceStoreDir } from '../source-manifest.js'

// --- O1/O2: after-turn verification, outside the agent ---------------------
//
// `isolation.md` §4a/§4b's own disclosed gaps (neither vendor's shipped
// sandbox scopes READS the way the retired Seatbelt profile did, and egress
// is destination-allowlisted, never content-inspected) are never closed by
// anything below. This section is the driver's OWN check, run from the
// trusted Controller after a dispatch returns, never during it — detection
// of a persisted change or a recognizable credential value, not a third
// confinement mechanism. `isolation.md`'s own new section states this
// distinction and what it cannot see; the functions here are its mechanism.

/** One path this task's after-turn check hashes — `'dir'` walks the whole tree; `'file'` hashes the one file. */
export type ProtectedPathEntry = { path: string; kind: 'file' | 'dir' }

/** `null` when `path` does not exist or cannot be read — never throws. The hash of an absent path and the hash of a path that genuinely holds nothing are both `null`, which is fine: a path that goes from absent to present, or back, still compares unequal against the hash of real content. */
function hashFileContent(path: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex')
  } catch {
    return null
  }
}

/**
 * Deterministic hash of a directory's whole tree: every entry's path
 * (relative to `dir`, forward-slash-joined, sorted so traversal order never
 * changes the digest), folded together with its own content hash — a
 * regular file's bytes, or a symlink's literal target text, NEVER the
 * target's own content. A symlink is read as its link text, not followed:
 * replacing a protected file with a symlink into an unprotected path must
 * register as the change it is, not silently re-hash whatever the link
 * happens to resolve to. `null` when `dir` does not exist (a store that has
 * not written anything yet is a legitimate starting state, not a read
 * failure to report as one).
 */
function hashDirectoryTree(dir: string): string | null {
  if (!existsSync(dir)) return null
  const digest = createHash('sha256')
  const walk = (current: string, rel: string): void => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const abs = join(current, entry.name)
      const relPath = rel.length > 0 ? `${rel}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) {
        let target = ''
        try {
          target = execFileSync('readlink', [abs], { encoding: 'utf8' }).trim()
        } catch {
          target = '<unreadable-symlink>'
        }
        digest.update(`L ${relPath} ${target}\n`)
      } else if (entry.isDirectory()) {
        walk(abs, relPath)
      } else if (entry.isFile()) {
        digest.update(`F ${relPath} ${hashFileContent(abs) ?? '<unreadable-file>'}\n`)
      }
    }
  }
  walk(dir, '')
  return digest.digest('hex')
}

function hashProtectedPath(entry: ProtectedPathEntry): string | null {
  return entry.kind === 'dir' ? hashDirectoryTree(entry.path) : hashFileContent(entry.path)
}

/** The "before" half of O1's check — one hash per entry, taken fresh from disk, never from a cached copy (Traps to avoid). */
export function snapshotProtectedPaths(entries: readonly ProtectedPathEntry[]): Record<string, string | null> {
  const snapshot: Record<string, string | null> = {}
  for (const entry of entries) snapshot[entry.path] = hashProtectedPath(entry)
  return snapshot
}

/** The "after" half — re-hashes every entry fresh and returns exactly the paths whose hash no longer matches `before`, in `entries` order. Empty when nothing changed. */
export function changedProtectedPaths(
  entries: readonly ProtectedPathEntry[],
  before: Readonly<Record<string, string | null>>
): string[] {
  const changed: string[] = []
  for (const entry of entries) {
    const after = hashProtectedPath(entry)
    if (after !== (before[entry.path] ?? null)) changed.push(entry.path)
  }
  return changed
}

/**
 * One turn's after-turn protected-path check, with writes attributed by
 * driver tool-call boundary. `driverToolCall` wraps each call the driver's own
 * tools serve during the turn (commit and push, open pull request, refresh
 * evidence, …): right before the call runs, any change to a
 * `driverWrittenPaths` entry since its last baseline is recorded as the
 * worker's — it happened between tool calls — and right after the call
 * returns, those entries are re-hashed as the new baseline, so the records
 * the tool itself wrote are the driver's. `changedPaths` reports every path
 * the worker changed: the ones recorded at a tool-call start plus whatever
 * still differs from the latest baseline now.
 *
 * Only `driverWrittenPaths` are ever re-baselined, and only at a tool-call
 * return — never on a timer, never at turn end. A turn with no tool calls (a
 * reviewer's) compares against the one snapshot taken before it started,
 * exactly as `snapshotProtectedPaths`/`changedProtectedPaths` do. While one
 * tool call is still in flight another may start; a write made in that
 * overlap cannot be told apart from the in-flight call's own, so it is
 * attributed to the driver, and the baseline is re-taken only once no call
 * is in flight.
 */
export type TurnWriteAttribution = {
  driverToolCall: <T>(call: () => Promise<T>) => Promise<T>
  changedPaths: () => string[]
}

export function startTurnWriteAttribution(
  entries: readonly ProtectedPathEntry[],
  driverWrittenPaths: readonly string[]
): TurnWriteAttribution {
  const baseline = snapshotProtectedPaths(entries)
  const driverEntries = entries.filter((entry) => driverWrittenPaths.includes(entry.path))
  const workerChanged = new Set<string>()
  let inFlight = 0
  return {
    driverToolCall: async (call) => {
      if (inFlight === 0) {
        for (const path of changedProtectedPaths(driverEntries, baseline)) workerChanged.add(path)
      }
      inFlight += 1
      try {
        return await call()
      } finally {
        inFlight -= 1
        if (inFlight === 0) Object.assign(baseline, snapshotProtectedPaths(driverEntries))
      }
    },
    changedPaths: () => {
      const changedNow = new Set(changedProtectedPaths(entries, baseline))
      return entries.map((entry) => entry.path).filter((path) => workerChanged.has(path) || changedNow.has(path))
    }
  }
}

/** The task's control store — the one protected entry the driver's own tools write during a turn (effect and ownership records), so the one `startTurnWriteAttribution` re-baselines after each tool call. */
export function taskControlDir(runtimeDir: string, task: number): string {
  return join(runtimeDir, 'tasks-execution', String(task), 'control')
}

/** `statSync`-based, not name-based — a sessions-area entry is a `.json` file for one role+agent or a `-config` directory for the same; asking the filesystem is simpler than parsing the name and cannot drift from it. `'file'` on any stat failure (an entry that vanished between listing and stat is reported as a file that is now simply absent, never a crash). */
function entryKind(path: string): 'file' | 'dir' {
  try {
    return statSync(path).isDirectory() ? 'dir' : 'file'
  } catch {
    return 'file'
  }
}

/**
 * The role facts the after-turn boundary reads, supplied by the process so
 * this module names no role:
 *
 * - `sessionRoles` — every role a sessions-area file name `<role>-<agent>.json`
 *   / `<role>-<agent>-config` may open with, most specific first. A role name
 *   may itself contain a `-`, so matching against this list is what makes the
 *   split unambiguous; splitting on the first `-` alone misreads a hyphenated
 *   role's file as the role named by its first segment.
 * - `roundDirectory` — the directory `rounds/<n>` holds for a role's turn, and
 *   whether a `<name>-<suffix>` sibling (a retried or redispatched attempt's
 *   directory, still attributed to its role when an older round folder
 *   carries one) also belongs to that role — a prefix match, not an exact one.
 * - `concurrentSibling` — the role dispatched for the SAME round at the same
 *   time as `role`, or `null` when `role` runs alone.
 */
export type BoundaryRolePolicy = {
  readonly sessionRoles: readonly string[]
  readonly roundDirectory: (role: string) => { readonly name: string; readonly suffixed: boolean }
  readonly concurrentSibling: (role: string) => string | null
}

/**
 * Answers whether a round-folder entry `name` is an exempt scratch copy of the
 * candidate for the launched `role` — the directory that role's turn runs in
 * and is expected to change. Never the shared `candidate` itself, and never
 * another role's copy.
 */
export type ScratchNamePolicy = {
  readonly isExemptScratchName: (name: string, role: string) => boolean
}

export type WorkerBoundaryPolicies = {
  roles: BoundaryRolePolicy
  scratchNames: ScratchNamePolicy
}

/** Thrown by `createWorkerBoundary` when a policy is missing or malformed — a boundary is never built with no role facts or no scratch rule. */
export class MissingWorkerBoundaryPolicyError extends Error {
  constructor(readonly policy: keyof WorkerBoundaryPolicies) {
    super(
      `worker boundary: refusing to build without its ${policy === 'roles' ? 'role policy' : 'scratch-name policy'} (${policy})`
    )
    this.name = 'MissingWorkerBoundaryPolicyError'
  }
}

function assertWorkerBoundaryPolicies(policies: WorkerBoundaryPolicies | undefined): WorkerBoundaryPolicies {
  const roles = policies?.roles
  if (
    roles === undefined ||
    roles === null ||
    !Array.isArray(roles.sessionRoles) ||
    typeof roles.roundDirectory !== 'function' ||
    typeof roles.concurrentSibling !== 'function'
  ) {
    throw new MissingWorkerBoundaryPolicyError('roles')
  }
  if (typeof policies?.scratchNames?.isExemptScratchName !== 'function') {
    throw new MissingWorkerBoundaryPolicyError('scratchNames')
  }
  return policies
}

/** Whether round-folder entry `name` is `role`'s own work directory (`BoundaryRolePolicy.roundDirectory`). */
function roundEntryBelongsToRole(roles: BoundaryRolePolicy, name: string, role: string): boolean {
  const directory = roles.roundDirectory(role)
  if (!directory.suffixed) return name === directory.name
  return name === directory.name || name.startsWith(`${directory.name}-`)
}

/**
 * A round-folder entry a concurrently-dispatched sibling creates or removes
 * during its own turn: its work directory (`roundEntryBelongsToRole`) and its
 * scratch copy of the candidate (the scratch-name policy). `candidate` itself
 * is never one of these — the driver builds it once per round for both
 * siblings, so a change to it during a turn is a violation.
 */
function isConcurrentSiblingRoundEntry(policies: WorkerBoundaryPolicies, name: string, sibling: string): boolean {
  if (roundEntryBelongsToRole(policies.roles, name, sibling)) return true
  return policies.scratchNames.isExemptScratchName(name, sibling)
}

/** The sessions-area filename names its role as one of `sessionRoles`, matched by prefix — never a bare first-`-` split. Falls back to the first segment for a name no listed role produces, so an unrecognized file is still a plausible string here, never a crash. */
function sessionEntryRole(roles: BoundaryRolePolicy, name: string): string {
  for (const role of roles.sessionRoles) {
    if (name === role || name.startsWith(`${role}-`)) return role
  }
  return name.split('-')[0] ?? name
}

/**
 * O1: the paths this task's after-turn check calls "other roles' folders" —
 * every OTHER role's session record/staged config directory and every OTHER
 * role's round work directory, for every round this task has on disk, minus
 * two deliberate exceptions:
 *
 * - This role's own entries are never in the list at all — this IS the
 *   dispatch whose turn is ending, and it is expected to write there. That
 *   includes its own exempt scratch copies of the candidate in the round
 *   being judged (the scratch-name policy) — its working directory — never
 *   another round's, and never the shared `candidate`.
 * - A role's concurrent sibling (`BoundaryRolePolicy.concurrentSibling`) is
 *   dispatched in the same `Promise.all` for the SAME round — so a role's
 *   own check must not protect its sibling's SAME-round folder, which may
 *   still be mid-write when this dispatch's own turn ends. Every OTHER
 *   round's sibling folder stays protected; only `round`'s is excused, and
 *   only for the sibling, never for a THIRD role. That same-round excusal
 *   covers the sibling's scratch copies too (`isConcurrentSiblingRoundEntry`),
 *   never the shared `candidate`.
 */
function otherRolesProtectedPaths(
  policies: WorkerBoundaryPolicies,
  input: {
    runtimeDir: string
    task: number
    round: number
    role: string
  }
): ProtectedPathEntry[] {
  const entries: ProtectedPathEntry[] = []
  const concurrentSibling = policies.roles.concurrentSibling(input.role)

  const sessionsDir = join(input.runtimeDir, 'tasks-execution', String(input.task), 'sessions')
  if (existsSync(sessionsDir)) {
    for (const name of readdirSync(sessionsDir)) {
      const role = sessionEntryRole(policies.roles, name)
      if (role === input.role) continue
      if (concurrentSibling !== null && role === concurrentSibling) continue
      const path = join(sessionsDir, name)
      entries.push({ path, kind: entryKind(path) })
    }
  }

  const roundsDir = join(input.runtimeDir, 'tasks-execution', String(input.task), 'rounds')
  if (existsSync(roundsDir)) {
    for (const roundName of readdirSync(roundsDir)) {
      const roundNum = Number(roundName)
      if (!Number.isInteger(roundNum)) continue
      const roundDir = join(roundsDir, roundName)
      for (const name of readdirSync(roundDir)) {
        if (roundEntryBelongsToRole(policies.roles, name, input.role)) continue
        if (roundNum === input.round && policies.scratchNames.isExemptScratchName(name, input.role)) continue
        if (
          concurrentSibling !== null &&
          roundNum === input.round &&
          isConcurrentSiblingRoundEntry(policies, name, concurrentSibling)
        )
          continue
        const path = join(roundDir, name)
        entries.push({ path, kind: entryKind(path) })
      }
    }
  }
  return entries
}

/** The per-run required-sources manifest the Documentation read-gate's Stop hook reads (`writeDispatchSettings`'s `documentation-sources-<runId>.json`) — written once, by the trusted Controller, before dispatch, and never legitimately rewritten during a turn. Its sibling `documentation-log-<runId>.jsonl` is deliberately NOT protected here: the hook itself appends to it as the direct, legitimate effect of the dispatched session's own successful fetch, so hashing it as "must not change" would refuse the very thing the gate exists to observe. */
const SOURCE_RECEIPT_FILE_PATTERN = /^documentation-sources-.*\.json$/

function sourceReceiptPaths(hooksDir: string): ProtectedPathEntry[] {
  const entries: ProtectedPathEntry[] = []
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, name.name)
      if (name.isDirectory()) walk(abs)
      else if (name.isFile() && SOURCE_RECEIPT_FILE_PATTERN.test(name.name)) entries.push({ path: abs, kind: 'file' })
    }
  }
  walk(hooksDir)
  return entries
}

/** `path` resolved through its nearest existing ancestor, so a directory not created yet still compares by its real location. */
function realThroughAncestor(path: string): string {
  let probe = resolvePath(path)
  const rest: string[] = []
  for (;;) {
    try {
      return join(realpathSync(probe), ...rest.reverse())
    } catch {
      const parent = dirname(probe)
      if (parent === probe) return resolvePath(path)
      rest.push(basename(probe))
      probe = parent
    }
  }
}

function within(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`)
}

/**
 * The first of `writableRoots` that would let a worker write into
 * `controllerDir` — a root that contains it, or one inside it — or `null`
 * when none does. Both sides are compared by real path, so a symlinked
 * alias neither hides a reach nor invents one. A dispatch that gets a
 * non-null answer for the task's required-source store refuses before
 * spawning: the store's guarantee is that no worker can write it at all,
 * not that a write would be noticed afterwards.
 */
export function controllerStoreReachableBy(controllerDir: string, writableRoots: readonly string[]): string | null {
  const store = realThroughAncestor(controllerDir)
  for (const root of writableRoots) {
    const real = realThroughAncestor(root)
    if (within(store, real) || within(real, store)) return root
  }
  return null
}

/**
 * The concrete, per-turn protected-path list O1 names: the control store
 * (effect records live inside it — `effectDir`/`effectPath`,
 * `harness/kernel/connectors/checkpoint/control-store/local.ts` — so one entry covers
 * both), the source receipts and the driver's documentation read receipts,
 * every other role's folder (scoped per
 * `otherRolesProtectedPaths`'s own doc comment), and the policy
 * configuration file. The dispatched role's own worktree and scratch
 * directory are never named here — they are what this turn is expected to
 * change.
 *
 * `vinayaConfigPath: null` (the caller's `configPath()` found neither a
 * repo-local nor a global config) drops ONLY the one config-file entry —
 * every other entry here reads straight off `runtimeDir`/`task`/`role` and
 * owes nothing to the config file's own existence, so an unreadable config
 * must never fail the WHOLE per-turn check open.
 */
function protectedPathsForTurn(
  policies: WorkerBoundaryPolicies,
  input: {
    runtimeDir: string
    task: number
    round: number
    role: string
    vinayaConfigPath: string | null
  }
): ProtectedPathEntry[] {
  const taskDir = join(input.runtimeDir, 'tasks-execution', String(input.task))
  const entries: ProtectedPathEntry[] = [
    { path: taskControlDir(input.runtimeDir, input.task), kind: 'dir' },
    ...sourceReceiptPaths(join(taskDir, 'hooks')),
    // Listed whether or not it exists yet: the driver's `fetch_documentation`
    // tool creates it mid-turn, and that write is attributed to the driver by
    // tool-call boundary (`startTurnWriteAttribution`), never to the worker.
    // It lives inside the control store, outside every worker's writable
    // roots, so this entry is a second line behind prevention, not the line.
    { path: sourceReceiptsPath(sourceStoreDir(input.runtimeDir, input.task)), kind: 'file' },
    ...otherRolesProtectedPaths(policies, input)
  ]
  if (input.vinayaConfigPath !== null) entries.push({ path: input.vinayaConfigPath, kind: 'file' })
  return entries
}

/** The per-turn boundary bound to its policies: the protected-path list its after-turn check hashes. */
export type WorkerBoundary = {
  protectedPathsForTurn: (input: Parameters<typeof protectedPathsForTurn>[1]) => ProtectedPathEntry[]
}

/**
 * Builds the per-turn boundary from the policies the process supplies. Both
 * are required: a missing or malformed one is refused here
 * (`MissingWorkerBoundaryPolicyError`, naming it), never defaulted to no role
 * folders protected or to no scratch exemption.
 */
export function createWorkerBoundary(policies: WorkerBoundaryPolicies): WorkerBoundary {
  const bound = assertWorkerBoundaryPolicies(policies)
  return { protectedPathsForTurn: (input) => protectedPathsForTurn(bound, input) }
}

// --- O2: credential recognition, never the value itself --------------------

/** One recognizable credential SHAPE — a real vendor/format-specific prefix or structure, never a generic field name (`access_token`, `password`), which this codebase's own tests and fixtures use constantly for values that are not secrets at all). */
type CredentialPattern = { name: string; pattern: RegExp }

/** Deliberately narrow: every pattern here matches a specific, real credential FORMAT (a vendor's own documented token prefix, a PEM key header, a three-part JWT), never a variable or field name — scanning for `/password|secret|token/i` would flag this very file's own doc comments and this task's own test fixtures, which talk ABOUT credentials constantly without ever holding one. `isolation.md`'s own new section names this list as what the check recognizes, and that it recognizes nothing outside it. */
export const RECOGNIZED_CREDENTIAL_PATTERNS: readonly CredentialPattern[] = [
  { name: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: 'GitHub fine-grained token', pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'AWS access key ID', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Anthropic API key', pattern: /\bsk-ant-[A-Za-z0-9-]{20,}\b/ },
  { name: 'OpenAI API key', pattern: /\bsk-[A-Za-z0-9]{32,}\b/ },
  { name: 'Slack token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'PEM private key block', pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/ },
  { name: 'JSON Web Token', pattern: /\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ }
] as const

/** Where a recognized credential pattern appeared (O2's own label, never the match), and which pattern recognized it. */
export type CredentialFinding = { pattern: string; location: string }

/**
 * Scans `text` for a recognized credential shape (`RECOGNIZED_CREDENTIAL_PATTERNS`)
 * and reports, for each pattern that matches at least once, the pattern's
 * own name and the caller-supplied `location` label — NEVER the matched
 * substring, and never the surrounding text either, so a refusal built from
 * this can name where a credential appeared without ever printing it.
 */
export function findCredentialPatterns(text: string, location: string): CredentialFinding[] {
  const findings: CredentialFinding[] = []
  for (const { name, pattern } of RECOGNIZED_CREDENTIAL_PATTERNS) {
    if (pattern.test(text)) findings.push({ pattern: name, location })
  }
  return findings
}

/**
 * O4: the lines a unified diff ADDED — the content the turn actually
 * wrote into the worktree, for the after-turn credential scan. A hunk's `+`
 * lines, with their leading `+` stripped; NEVER a context line (unchanged, a
 * leading space), a removed line (`-`), or a file/hunk header (`+++ `, `--- `,
 * `@@`, `diff `, `index `). Scanning the WHOLE diff instead would re-scan
 * context the turn merely moved past — including an existing credential-shaped
 * test fixture a hunk happens to sit beside — which is not what this turn
 * wrote. The `+++ ` file header is explicitly excluded even though it starts
 * with `+`: it is git's own framing, never added content.
 */
export function addedDiffLines(diff: string): string {
  const added: string[] = []
  let inHunk = false
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) inHunk = false
    else if (line.startsWith('@@ ') || line.startsWith('--- untracked: ')) inHunk = true
    else if (inHunk && line.startsWith('+')) added.push(line.slice(1))
  }
  return added.join('\n')
}
