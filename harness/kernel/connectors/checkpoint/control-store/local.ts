/**
 * The one supported local storage implementation for the control-store. Two
 * properties, demonstrated by the fault fixtures in `local.test.ts` rather
 * than asserted in prose:
 *
 * **Atomic transitions, synced content and name.** Every write — an ordinary
 * overwrite via `atomicWriteFile`, or an exclusive claim via
 * `exclusiveCreateFile` — lands fully-formed content on a private temp file in
 * the same directory, `fsync`ed, before that content is ever published under
 * its real name via `renameSync` (an overwrite) or `linkSync` (an exclusive
 * claim). The directory holding the real name is then `fsync`ed too, so the
 * name itself is synced and not only the bytes; a directory this store
 * creates inside its own root has its parent synced the same way. POSIX
 * guarantees both publish operations are atomic on a shared filesystem, so
 * a reader never observes a partial file, and a crash before the publish
 * step simply leaves the prior state (or none) untouched. This is the
 * "atomic files" half of the traps-to-avoid decision, recorded in
 * the review-loop specification — a transactional database was rejected because
 * this store's own concurrency need (one exclusive owner at a time, on one
 * machine) is fully met by a filesystem's own `link(2)`/`rename(2)`
 * guarantees, and pulling in a DB engine would be the "distributed
 * coordination" the brief says not to introduce for a single-machine guard.
 *
 * **Exclusive ownership epochs, fenced at the mutation boundary.** Ownership
 * is not "the recorded pid answers a liveness probe" (`isDriverPidAlive`'s
 * old role, the trap this task exists to retire: liveness alone never
 * proved ownership, only that some process with that pid still runs).
 * Instead each attempted epoch is its own immutable file, published with
 * `linkSync` from a private, fully-written temp file: two racing callers
 * computing the same next epoch from the same observed current epoch
 * contend for the same final name, and the filesystem — not a timestamp,
 * not a liveness probe — decides the single winner, with no window in
 * which either can observe the other's claim as an empty or torn file.
 * Creating the final name directly with `O_CREAT|O_EXCL` and writing its
 * content in a separate step would reopen exactly that window: a second
 * claimant could open the name mid-write, read it as corrupt, and reclaim
 * it out from under the first writer, whose own call would go on to finish
 * successfully against its now-orphaned inode and report itself the winner
 * regardless — two processes each believing they held the same epoch.
 * Publishing via `linkSync` from an already-complete, already-`fsync`ed
 * temp file closes that window: the final name transitions directly from
 * absent to fully-formed, never through a visible partial state. A caller
 * that already lost synchronously discovers it (the loser's `linkSync`
 * throws `EEXIST`); every later write against a stale epoch is refused
 * inside `assertCurrentEpoch`, never left to the caller to remember to
 * check.
 *
 * **One lock per task joins each ownership check to the write it guards.**
 * An epoch check alone is a read followed by a separate write: a second
 * process could claim a newer epoch after the check passed and before the
 * write landed, and a superseded owner's record would land after the
 * takeover. So every ownership claim, every fenced write (its
 * `assertCurrentEpoch` check and its write together), and the read and
 * write of `markEffectUncertain` run under one per-task lock
 * (`withTaskLock`): a lock file in the task's control folder, created
 * exclusively and naming its holder's process id and host. Once a claim of
 * a newer epoch has returned, no write made under an older one can land:
 * that write either finished before the claim took the lock, or its check
 * runs after the claim and refuses it. The lock fails closed and never
 * strands a task: a lock whose holder no longer runs on this host (no
 * process has its pid, or the process at its pid started at another time
 * than the holder recorded) is taken over by exactly one waiter (`removeDeadTaskLock`), and a lock a live
 * process holds past `TASK_LOCK_WAIT_MS` makes the waiting call throw
 * `TaskLockTimeoutError` with nothing written. Unfenced writes (the
 * manifest, the loop state, the execution-round mirror) and every read take
 * no lock.
 */

import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { createHash } from 'node:crypto'
import { hostname as osHostname } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import {
  type EffectRecord,
  type EscalationRecord,
  type ExecutionRoundMirrorRecord,
  type InputRecord,
  type LoopStateRecord,
  type ManifestRecord,
  type OwnershipRecord,
  parseEffectRecord,
  parseEscalationRecord,
  parseExecutionRoundMirrorRecord,
  parseInputRecord,
  parseLoopStateRecord,
  parseManifestRecord,
  parseOwnershipRecord,
  parseResolutionRecord,
  parseRunRecord,
  parseTransitionRecord,
  type ParsedRecord,
  type ResolutionRecord,
  type RunRecord,
  type TransitionRecord
} from './records'

export type ControlStoreDeps = {
  root: () => string
  now: () => Date
  pid: () => number
  hostname: () => string
}

export function defaultControlStoreDeps(root: () => string): ControlStoreDeps {
  return {
    root,
    now: () => new Date(),
    pid: () => process.pid,
    hostname: () => osHostname()
  }
}

/**
 * Thrown by every write function when the epoch the caller presents is no longer current — the caller lost ownership
 * (or never had it) and must not have its write honored. `currentEpoch` is the number of the newest ownership slot,
 * whether or not that slot's record can be read (`currentUnreadable`).
 */
export class StaleEpochWriteError extends Error {
  constructor(
    readonly task: number,
    readonly attemptedEpoch: number,
    readonly currentEpoch: number,
    readonly currentUnreadable = false
  ) {
    super(
      `control-store: refusing a write for task ${task} at epoch ${attemptedEpoch} — the current epoch is ${currentEpoch}` +
        (currentUnreadable ? ', whose ownership slot cannot be read' : '')
    )
    this.name = 'StaleEpochWriteError'
  }
}

/**
 * Thrown when a task's lock stays held by a live process (or by a holder this host cannot probe, or cannot tell apart
 * from the process now at its pid) past `TASK_LOCK_WAIT_MS`: the waiting call writes nothing. The message names the
 * lock file and how to recover by hand when its holder is in fact gone.
 */
export class TaskLockTimeoutError extends Error {
  constructor(
    readonly task: number,
    readonly holder: { pid: number; host: string } | null,
    readonly waitedMs: number,
    readonly lockPath: string
  ) {
    const who = holder ? `process ${holder.pid} on ${holder.host}` : 'an unreadable holder'
    super(
      `control-store: task ${task}'s lock ${lockPath} is still held by ${who} after waiting ${waitedMs}ms — nothing was written. ` +
        `To recover by hand: confirm that ${who} is not a Vinaya process of task ${task}, then remove ${lockPath}.`
    )
    this.name = 'TaskLockTimeoutError'
  }
}

function isErrnoException(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === code
}

function readIfExists(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch (err) {
    if (isErrnoException(err, 'ENOENT')) return undefined
    // A real read failure (permissions, an unreadable special file) is not
    // "nothing was ever written" — surface it as a corrupt read rather than
    // silently reporting absence. Rethrown here, never swallowed — `readRecord`
    // below is what turns this into the `'corrupt'` a caller actually reads;
    // this function's own contract stays "the raw bytes, undefined, or throw".
    throw err
  }
}

/**
 * Every direct `parse<X>Record(readIfExists(path))` read in this file goes
 * through here instead: `readIfExists` rethrows a real filesystem fault
 * (permission denied, an unreadable special file, an EIO) raw, and every one
 * of `parseWith`'s callers sits upstream of a caller that reads that record
 * BEFORE its own try/catch is in scope (`recoverLoopState` in
 * the driver, most concretely). Left raw, such a fault escapes
 * uncaught instead of becoming a decided pause — the same failure malformed
 * JSON would cause, through a different trigger. A real read failure is
 * "something is there but untrustworthy," the same fact `parseWith` already
 * reports as `'corrupt'` for torn JSON or a schema violation — never
 * `'absent'`, and never left to erupt uncaught out
 * of every caller of every record kind this store has.
 */
function readRecord<T>(path: string, parse: (raw: string | undefined) => ParsedRecord<T>): ParsedRecord<T> {
  try {
    return parse(readIfExists(path))
  } catch (err) {
    return { status: 'corrupt', reason: `filesystem read failed: ${err instanceof Error ? err.message : String(err)}` }
  }
}

/**
 * Whether a directory segment already sitting on disk is safe to write
 * through — a pre-existing REAL directory (never a symlink; that is
 * `mkdirNoSymlinks`'s own `isDirectory()` check, applied before this one)
 * can still be a co-tenant's plant: owning it, or leaving it world-writable,
 * hands that co-tenant the same control over its contents a symlink would.
 * The type check alone never follows a symlink but says nothing about who
 * could still tamper with a directory of the right type.
 *
 * Two independent properties, both required:
 *
 * **Owner.** Trusted when it is this process's own effective user, or root
 * (uid `0`) — a root-owned ancestor (`/`, `/tmp` itself) predates this store
 * and sits outside any co-tenant's control, the same trust boundary every
 * process on the box already accepts by running at all. Any other owner
 * sitting exactly on this store's own path is the co-tenant-plant case this
 * check exists to catch. Skipped entirely on a platform reporting no uid at
 * all (e.g. Windows) — the same fallback `metering-io-guard.ts`'s
 * `isTrustedMeteringStat` already uses for the same reason.
 *
 * **Mode.** Refused when world-writable UNLESS the sticky bit is also set —
 * the exact shape `/tmp` itself relies on: shared write access, but only an
 * entry's own owner may remove or rename it, so the world-write bit alone
 * never lets another local account delete or replace a file this store
 * already wrote. Without that allowance, `/tmp`'s own standard `1777` would
 * fail this check the moment a test (or a real deployment) resolves a path
 * underneath it. Deliberately narrower than group-writable: this repo's own
 * fixtures routinely create ancestor directories with no explicit mode at
 * all, landing on whatever a shared-group development umask (e.g. `002`)
 * produces — group-writable-but-still-owned-by-us is that ordinary case, not
 * the co-tenant threat (a genuinely different account) this function exists
 * to catch, and group is not the bit `/tmp`'s own convention polices either.
 *
 * **Overflow owner.** `trustedOverflowUid`, when given, is one more trusted
 * owner — the kernel overflow uid, which every host uid a Linux user
 * namespace leaves unmapped reads as from inside it (root's `/`, `/tmp`
 * included). `mkdirNoSymlinks` passes it only for segments strictly above
 * its `trustedRoot`, and only when `processTrustedOverflowUid` found root
 * unmapped: at or below `trustedRoot` a co-tenant's directory reads as the
 * same overflow uid, so trusting it there would accept exactly the plant this
 * check exists to catch. The mode rule applies to it unchanged.
 *
 * Split out from `mkdirNoSymlinks` so the foreign-owner branch — not
 * constructible as a real fixture in CI without a second local user — stays
 * unit-testable against a faked stat, the same convention
 * `metering-io-guard.test.ts`'s `isTrustedMeteringStat` suite already uses;
 * the mode branch is a real, constructible fixture (`local.test.ts`).
 */
export function isTrustedDirStat(
  stat: { uid: number; mode: number },
  ownUid: number | undefined,
  trustedOverflowUid?: number
): boolean {
  if (typeof ownUid !== 'number') return true
  if (stat.uid !== ownUid && stat.uid !== 0 && stat.uid !== trustedOverflowUid) return false
  const worldWritable = (stat.mode & 0o002) !== 0
  const sticky = (stat.mode & 0o1000) !== 0
  return !worldWritable || sticky
}

function currentUid(): number | undefined {
  return typeof process.getuid === 'function' ? process.getuid() : undefined
}

/**
 * Whether a `/proc/self/uid_map` body leaves root unmapped: every line
 * (`inside outside count`) parses, at least one does, and no inside range
 * `[inside, inside + count)` contains `0`. The host's identity map
 * (`0 0 4294967295`) maps root, so it answers `false`; an empty or malformed
 * map answers `false` too — trusting the overflow uid needs a map that
 * positively shows root unmapped, never the absence of one.
 */
export function uidMapLeavesRootUnmapped(uidMap: string): boolean {
  const lines = uidMap
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (lines.length === 0) return false
  for (const line of lines) {
    const fields = line.split(/\s+/)
    if (fields.length !== 3 || !fields.every((field) => /^\d+$/.test(field))) return false
    const inside = Number(fields[0])
    const count = Number(fields[2])
    if (inside === 0 && count > 0) return false
  }
  return true
}

/**
 * The overflow uid `isTrustedDirStat` may trust above `trustedRoot`, read
 * through `readFile` from `/proc/self/uid_map` and
 * `/proc/sys/kernel/overflowuid` — or `undefined`, today's rule, whenever
 * root is mapped, either file cannot be read (no `/proc` at all on macOS),
 * or the overflow uid does not parse.
 */
export function readTrustedOverflowUid(readFile: (path: string) => string): number | undefined {
  try {
    if (!uidMapLeavesRootUnmapped(readFile('/proc/self/uid_map'))) return undefined
    const overflow = readFile('/proc/sys/kernel/overflowuid').trim()
    return /^\d+$/.test(overflow) ? Number(overflow) : undefined
  } catch {
    return undefined
  }
}

let cachedTrustedOverflowUid: { value: number | undefined } | undefined

/** `readTrustedOverflowUid` against the real `/proc`, read once per process — a process never changes user namespace mid-run. */
function processTrustedOverflowUid(): number | undefined {
  cachedTrustedOverflowUid ??= { value: readTrustedOverflowUid((path) => readFileSync(path, 'utf8')) }
  return cachedTrustedOverflowUid.value
}

/**
 * The walk's one zone split: segment `index` of the walked path sits at or
 * below `trustedRoot` (whose own index is `rootSegmentCount - 1`), or
 * strictly above it. Both the symlink rule and the overflow-owner rule in
 * `mkdirNoSymlinks` read it.
 */
export function isAtOrBelowTrustedRoot(index: number, rootSegmentCount: number): boolean {
  return index >= rootSegmentCount - 1
}

/** The overflow uid `mkdirNoSymlinks` hands `isTrustedDirStat` for one segment: never at or below `trustedRoot`. */
export function segmentTrustedOverflowUid(
  index: number,
  rootSegmentCount: number,
  trustedOverflowUid: number | undefined
): number | undefined {
  return isAtOrBelowTrustedRoot(index, rootSegmentCount) ? undefined : trustedOverflowUid
}

/**
 * Creates `dir` and every missing ancestor, refusing to traverse through a
 * pre-existing symlink — or a pre-existing real directory with an untrusted
 * owner or mode — at or below `trustedRoot`. Above it, an
 * operating-system-owned temp root is exempt, because an untouched
 * checkout's default temp root can already be such a symlink.
 * `mkdirSync(dir, { recursive: true })` treats an existing symlink-to-directory
 * as already present and silently follows it — every writer that reaches
 * this store's own `openSync`/`writeSync`/`renameSync`/`linkSync` next then
 * operates inside whatever real directory that symlink resolves to. Before
 * `runtimeDir` became a repo-configurable absolute path shared with other
 * local accounts (`harness/kernel/run-paths.ts`'s own doc comment names
 * `/var/lib/vinaya/runs`), this whole tree sat under a fixed, per-repository,
 * user-owned default and a co-tenant able to pre-plant a symlink was out of
 * scope; a shared, configurable tree makes that co-tenant a real adversary
 * for every path this store writes.
 *
 * `trustedRoot` names the boundary between two zones, both walked from the
 * filesystem root down to `dir`:
 *
 * - **Above `trustedRoot`** (its own ancestors) — never this store's own
 *   territory, and on the declared-supported host frequently an
 *   operating-system-owned symlink (macOS's default temp root: `/var` is
 *   itself a symlink to `/private/var`, and `os.tmpdir()` resolves through
 *   it). A symlink here is tolerated, but never blindly: its target is
 *   resolved (`statSync`, which follows the link) and that REAL directory is
 *   ownership/mode-checked exactly as a non-symlink ancestor already is —
 *   `isTrustedDirStat` never sees the symlink's own metadata, only what it
 *   points at.
 * - **At or below `trustedRoot`** — this store's own tree, whether
 *   `trustedRoot` itself still needs creating or already exists from a prior
 *   run. A symlink here is refused unconditionally, the original check,
 *   unweakened: a co-tenant on a shared `runtimeDir` who pre-plants a symlink
 *   below it must still be caught, whether or not that plant happens to look
 *   "pre-existing" from this call's own perspective.
 *
 * Each path segment is created with a plain, non-recursive `mkdirSync` —
 * one this call itself creates cannot be a pre-planted symlink, since it did
 * not exist a moment before — then `lstatSync`-verified without following
 * symlinks, the identical check applied to a segment that already existed.
 *
 * Exported (not just this module's own use) so `apps/cli`'s own run-file
 * writers — `run-paths.ts`'s `ensureRunDir`, the one chokepoint every other
 * run-file directory in that package already goes through — share this
 * exact check rather than a second, independently-maintained copy of it.
 */
export function mkdirNoSymlinks(dir: string, mode: number, trustedRoot: string, syncAllCreatedParents = false): void {
  const absolute = resolve(dir)
  const rootSegments = resolve(trustedRoot)
    .split(sep)
    .filter((s) => s.length > 0)
  const segments = absolute.split(sep).filter((s) => s.length > 0)
  const ownUid = currentUid()
  const trustedOverflowUid = typeof ownUid === 'number' ? processTrustedOverflowUid() : undefined
  let current = absolute.startsWith(sep) ? sep : ''
  const trustedRootPrefix = rootSegments.length === 0 ? sep : `${sep}${rootSegments.join(sep)}${sep}`
  segments.forEach((segment, index) => {
    current = current === '' || current === sep ? `${current}${segment}` : `${current}${sep}${segment}`
    // `trustedRoot` itself sits at index `rootSegments.length - 1` — at or
    // below it, refusal is unconditional; strictly above it, a symlink is
    // resolved and its real target trust-checked instead of refused outright.
    const atOrBelowTrustedRoot = isAtOrBelowTrustedRoot(index, rootSegments.length)
    const overflowUid = segmentTrustedOverflowUid(index, rootSegments.length, trustedOverflowUid)
    if (syncAllCreatedParents && !existsSync(current)) {
      // Refuse before creating an entry if its parent cannot commit the name.
      syncDirectory(dirname(current))
    }
    let created = false
    try {
      mkdirSync(current, { mode })
      created = true
    } catch (err) {
      if (!isErrnoException(err, 'EEXIST')) throw err
    }
    // Batch creation also persists a newly created runtime root and any
    // ancestors it needed to create. Existing ancestors need only traversal.
    if (created && (syncAllCreatedParents || current.startsWith(trustedRootPrefix))) syncDirectory(dirname(current))
    const stat = lstatSync(current)
    if (stat.isSymbolicLink()) {
      if (atOrBelowTrustedRoot) {
        throw new Error(
          `control-store: refusing to create a run directory through ${current} — it already exists and is not a real directory (a symlink or a file)`
        )
      }
      let real: ReturnType<typeof statSync>
      try {
        real = statSync(current)
      } catch (err) {
        throw new Error(
          `control-store: refusing to create a run directory through ${current} — it is a symlink whose target could not be resolved: ${err instanceof Error ? err.message : String(err)}`
        )
      }
      if (!real.isDirectory()) {
        throw new Error(
          `control-store: refusing to create a run directory through ${current} — it is a symlink that does not resolve to a real directory`
        )
      }
      if (!isTrustedDirStat(real, ownUid, overflowUid)) {
        throw new Error(
          `control-store: refusing to create a run directory through ${current} — its symlink target is owned by uid ${real.uid} with mode ${(real.mode & 0o7777).toString(8)}, neither this process's own user nor a safe shared mode`
        )
      }
      return
    }
    if (!stat.isDirectory()) {
      throw new Error(
        `control-store: refusing to create a run directory through ${current} — it already exists and is not a real directory (a symlink or a file)`
      )
    }
    if (!isTrustedDirStat(stat, ownUid, overflowUid)) {
      throw new Error(
        `control-store: refusing to create a run directory through ${current} — it already exists, owned by uid ${stat.uid} with mode ${(stat.mode & 0o7777).toString(8)}, neither this process's own user nor a safe shared mode`
      )
    }
  })
}

/** Syncs a directory's entries to disk: opens it read-only and `fsync`s that descriptor, since a file's own sync does not cover the directory entry naming it. */
export function syncDirectory(dir: string): void {
  const fd = openSync(dir, fsConstants.O_RDONLY)
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Whole-file write via temp-then-rename: the temp file is `fsync`ed before the rename, and the directory holding the real name is `fsync`ed after it, so both the bytes and the name are synced. A failing directory sync throws and leaves the published record in place. `trustedRoot` is this store's own root (`deps.root()`) — see `mkdirNoSymlinks`. */
function atomicWriteFile(path: string, contents: string, trustedRoot: string): void {
  mkdirNoSymlinks(dirname(path), 0o700, trustedRoot)
  const tmp = `${path}.tmp-${process.pid}-${randomUUID()}`
  const fd = openSync(tmp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC, 0o600)
  try {
    writeSync(fd, contents, null, 'utf8')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, path)
  syncDirectory(dirname(path))
}

/**
 * Creates `path` with `contents` exclusively and atomically — `contents` is
 * fully written and `fsync`ed to a private temp file first, then published
 * with a single `linkSync`, which either fully succeeds (`path` now holds
 * complete content) or fails `EEXIST` (someone else published first) with
 * no intermediate state in which a reader can observe `path` partially
 * written. Used for every "only one writer may ever occupy this exact
 * name" file: an ownership epoch, a transition sequence slot. See this
 * file's own module doc for why `O_CREAT|O_EXCL` directly at `path` is not
 * used here. `trustedRoot` is this store's own root (`deps.root()`) — see
 * `mkdirNoSymlinks`.
 */
export function exclusiveCreateFile(
  path: string,
  contents: string,
  trustedRoot: string
): { created: true } | { created: false } {
  mkdirNoSymlinks(dirname(path), 0o700, trustedRoot)
  const tmp = `${path}.claim-${process.pid}-${randomUUID()}`
  const fd = openSync(tmp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600)
  try {
    try {
      writeFileSync(fd, contents, 'utf8')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    try {
      linkSync(tmp, path)
    } catch (err) {
      if (!isErrnoException(err, 'EEXIST')) throw err
      return { created: false }
    }
    // Published; a failing directory sync throws and leaves the record in place.
    syncDirectory(dirname(path))
    return { created: true }
  } finally {
    // Runs on every exit from the try above — both returns AND a rethrown
    // non-EEXIST error alike (a full disk, a permissions fault) — so the
    // private temp file is never left behind regardless of how `linkSync`
    // failed. The temp file already did its job by this point (its content
    // is published at `path` and its bytes synced, or it wasn't needed because someone
    // else published first, or publishing itself failed and there is
    // nothing left to keep it for); a failure removing it is not this
    // call's own concern to surface, so it's swallowed here rather than
    // thrown, and never overrides the real return/throw decided above.
    try {
      unlinkSync(tmp)
    } catch {
      // leftover temp file, harmless — never thrown from here
    }
  }
}

// `runId` reaches `runPath`/`inputPath` from a caller-supplied value
// (`RunInput.runId`/`InputInput.runId`) rather than a store-generated one —
// unlike an epoch or a transition seq, which this module always derives
// itself. A `runId` carrying a path segment (`../../etc/passwd`, an
// absolute path) must not be spliced unchecked into a filesystem path; the
// same discipline `log-sink.ts`'s `isSafeRepoSegment` applies to an
// environment-sourced repo name, applied here to a run identifier instead.
const SAFE_ID_SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/

export class InvalidRunIdError extends Error {
  constructor(readonly runId: string) {
    super(`control-store: refusing an unsafe runId (must be a single path-safe segment): ${JSON.stringify(runId)}`)
    this.name = 'InvalidRunIdError'
  }
}

function assertSafeRunId(runId: string): void {
  if (!SAFE_ID_SEGMENT.test(runId) || runId.includes('..')) {
    throw new InvalidRunIdError(runId)
  }
}

/** An effect's `key` reaches `effectPath` from a caller (`EffectExecutor`'s own caller, ultimately a forge-write call site) the same way `runId` does — the identical path-safety discipline, under its own error type so a caller can tell which id was rejected. */
export class InvalidEffectKeyError extends Error {
  constructor(readonly key: string) {
    super(`control-store: refusing an unsafe effect key (must be a single path-safe segment): ${JSON.stringify(key)}`)
    this.name = 'InvalidEffectKeyError'
  }
}

function assertSafeEffectKey(key: string): void {
  if (!SAFE_ID_SEGMENT.test(key) || key.includes('..')) {
    throw new InvalidEffectKeyError(key)
  }
}

/** An escalation/resolution's `escalationId` reaches its path from a caller (`pause-resume.ts`'s `escalationIdFor`, `<task>-<round>-<head>`) the same way an effect's `key` does — the identical path-safety discipline, under its own error type so a caller can tell which id was rejected. */
export class InvalidEscalationIdError extends Error {
  constructor(readonly escalationId: string) {
    super(
      `control-store: refusing an unsafe escalationId (must be a single path-safe segment): ${JSON.stringify(escalationId)}`
    )
    this.name = 'InvalidEscalationIdError'
  }
}

function assertSafeEscalationId(escalationId: string): void {
  if (!SAFE_ID_SEGMENT.test(escalationId) || escalationId.includes('..')) {
    throw new InvalidEscalationIdError(escalationId)
  }
}

/**
 * A task's own control records: `<root>/<task>/control/`.
 *
 * `root` is the directory holding one folder per task — the CLI passes
 * `<runtimeDir>/tasks-execution` (`harness/kernel/run-paths.ts`), so a
 * task's control records sit in the `control/` subdirectory of the same
 * folder that holds its session records, its raw output and its per-round
 * reviewer files. The `control/` segment is what keeps those four classes
 * from sharing one flat directory, and is why a caller passes the tasks
 * root rather than a control-store root of its own: there is no longer a
 * separate control-store tree to point at. No record's own filename,
 * content or version changes — only which directory holds it.
 */
/**
 * The subdirectory of a task's folder that holds its control records. Named
 * and exported so the CLI's own layout constant
 * (`harness/kernel/run-paths.ts`'s `RUN_AREA_DIRNAMES.control`) can be
 * derived from this one rather than repeating the literal across a package
 * boundary, where nothing would catch the two drifting apart.
 */
export const CONTROL_AREA_DIRNAME = 'control'

function taskRoot(root: string, task: number): string {
  return join(root, String(task), CONTROL_AREA_DIRNAME)
}

function ownershipDir(root: string, task: number): string {
  return join(taskRoot(root, task), 'ownership')
}

const EPOCH_FILENAME = /^epoch-(\d+)\.json$/

function ownershipEpochPath(root: string, task: number, epoch: number): string {
  return join(ownershipDir(root, task), `epoch-${String(epoch).padStart(6, '0')}.json`)
}

function runPath(root: string, task: number, runId: string): string {
  assertSafeRunId(runId)
  return join(taskRoot(root, task), 'run', `${runId}.json`)
}

function inputPath(root: string, task: number, runId: string): string {
  assertSafeRunId(runId)
  return join(taskRoot(root, task), 'input', `${runId}.json`)
}

function manifestPath(root: string, task: number, round: number): string {
  return join(taskRoot(root, task), 'manifest', `round-${String(round).padStart(6, '0')}.json`)
}

function loopStatePath(root: string, task: number): string {
  return join(taskRoot(root, task), 'loop-state.json')
}

function effectPath(root: string, task: number, key: string): string {
  assertSafeEffectKey(key)
  return join(taskRoot(root, task), 'effect', `${key}.json`)
}

function effectDir(root: string, task: number): string {
  return join(taskRoot(root, task), 'effect')
}

/** A checkpoint thread id names its executor's own scheme (`<kind>:<run>`), so its file is named by its digest. */
function executionRoundPath(root: string, task: number, threadId: string): string {
  const digest = createHash('sha256').update(threadId).digest('hex')
  return join(taskRoot(root, task), 'execution-round', `${digest}.json`)
}

function escalationPath(root: string, task: number, escalationId: string): string {
  assertSafeEscalationId(escalationId)
  return join(taskRoot(root, task), 'escalation', `${escalationId}.json`)
}

function resolutionPath(root: string, task: number, escalationId: string): string {
  assertSafeEscalationId(escalationId)
  return join(taskRoot(root, task), 'resolution', `${escalationId}.json`)
}

function transitionsDir(root: string, task: number, epoch: number): string {
  return join(taskRoot(root, task), 'transitions', `epoch-${String(epoch).padStart(6, '0')}`)
}

function transitionPath(root: string, task: number, epoch: number, seq: number): string {
  return join(transitionsDir(root, task, epoch), `${String(seq).padStart(6, '0')}.json`)
}

function taskLockPath(root: string, task: number): string {
  return join(taskRoot(root, task), 'task.lock')
}

/** How long a call waits for a task's lock held by a live process before it throws `TaskLockTimeoutError`. A holder keeps the lock only across one check and one write, so a wait this long means the holder is stuck, not busy. */
export const TASK_LOCK_WAIT_MS = 10_000

/** The slice a waiting call sleeps between two attempts at the lock. */
const TASK_LOCK_SLICE_MS = 5

/** Bounds the nesting of dead-holder take-overs: each level exists only because a previous taker died mid-take-over. */
const MAX_TAKEOVER_DEPTH = 8

/**
 * Who holds a task's lock (or a take-over of one): `token` names this one hold, so a take-over can tell the dead hold
 * it found from a newer one at the same name. `processStart` is the holder process's start as
 * `readLiveProcessStart` read it, so a waiter can tell the holder from a later process the system gave the same pid;
 * it is absent on a holder written before it existed, and `null` when the holder could not read its own start.
 */
export type TaskLockHolder = {
  pid: number
  host: string
  token: string
  acquiredAt: string
  processStart?: string | null
}

/** Reads the start of the process at `pid`, or `null` when it cannot be read. */
export type ProcessStartReader = (pid: number) => string | null

/** What one call to `acquireTaskLock` may set: how long it waits on a live holder, and how it reads a holder's process start. */
export type TaskLockOptions = { waitMs?: number; readProcessStart?: ProcessStartReader }

/** A hold of a task's lock. `tookOverFrom` names the dead holder this acquisition removed while waiting, or is `null` when it found the lock free or released. */
export type TaskLockHold = { readonly tookOverFrom: TaskLockHolder | null; release(): void }

function parseTaskLockHolder(raw: string | undefined): ParsedRecord<TaskLockHolder> {
  if (raw === undefined) return { status: 'absent' }
  try {
    const value = JSON.parse(raw) as Partial<TaskLockHolder>
    if (
      typeof value.pid === 'number' &&
      typeof value.host === 'string' &&
      typeof value.token === 'string' &&
      typeof value.acquiredAt === 'string'
    ) {
      const holder: TaskLockHolder = {
        pid: value.pid,
        host: value.host,
        token: value.token,
        acquiredAt: value.acquiredAt
      }
      if (typeof value.processStart === 'string' || value.processStart === null)
        holder.processStart = value.processStart
      return { status: 'ok', value: holder }
    }
    return { status: 'corrupt', reason: 'a lock holder lacks its pid, host, token or acquiredAt' }
  } catch (err) {
    return { status: 'corrupt', reason: err instanceof Error ? err.message : String(err) }
  }
}

function readTaskLockHolder(path: string): ParsedRecord<TaskLockHolder> {
  return readRecord(path, parseTaskLockHolder)
}

/**
 * Publishes `holder` at `path` only if nothing is there: its content is
 * complete on a private temp file before one `linkSync` names it, so a
 * waiter never reads a partial holder. Unlike `exclusiveCreateFile` nothing
 * is `fsync`ed: a lock matters only while its holder runs, and a crash that
 * loses it loses its holder too.
 */
function createLockFile(path: string, holder: TaskLockHolder, trustedRoot: string): boolean {
  mkdirNoSymlinks(dirname(path), 0o700, trustedRoot)
  const tmp = `${path}.claim-${process.pid}-${randomUUID()}`
  const fd = openSync(tmp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600)
  try {
    writeSync(fd, JSON.stringify(holder), null, 'utf8')
  } finally {
    closeSync(fd)
  }
  try {
    linkSync(tmp, path)
    return true
  } catch (err) {
    if (!isErrnoException(err, 'EEXIST')) throw err
    return false
  } finally {
    try {
      unlinkSync(tmp)
    } catch {
      // leftover temp file, harmless — never thrown from here
    }
  }
}

/** Signal 0 probes a process without touching it: `ESRCH` means no such process; any other answer, `EPERM` included, means one runs. */
function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return !isErrnoException(err, 'ESRCH')
  }
}

/**
 * The start of the process at `pid`, fixed for that process's life. Where `/proc` has it (Linux) this is field 22 of
 * `/proc/<pid>/stat`, in clock ticks since boot; Linux `ps` derives `lstart` from the current time minus the uptime,
 * so two reads of one process can differ by a second, and `ps` is never read there. Elsewhere (macOS) `ps -o lstart=`
 * reports a fixed start. `null` when neither can be read. The two sources carry different prefixes, so a value from
 * one is never compared with a value from the other.
 */
export const readLiveProcessStart: ProcessStartReader = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return null
  let stat: string | null = null
  try {
    stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
  } catch {
    if (process.platform === 'linux') return null
  }
  if (stat !== null) {
    // The fields after the parenthesised command name, which may itself hold spaces: state is field 3.
    const ticks = stat
      .slice(stat.lastIndexOf(')') + 2)
      .split(' ')
      .at(22 - 3)
    return ticks === undefined || ticks === '' ? null : `ticks:${ticks}`
  }
  try {
    // `lstart` is local time formatted by locale: a fixed TZ and locale make every process read the same string for
    // the same process, and an absolute path keeps a `ps` earlier on PATH from answering instead.
    const ps = spawnSync(existsSync('/bin/ps') ? '/bin/ps' : '/usr/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      timeout: 2_000,
      // `LC_ALL` overrides every inherited `LC_*` and `LANG`, and `TZ` the inherited zone.
      env: { ...process.env, PATH: '/bin:/usr/bin', LC_ALL: 'C', TZ: 'UTC' }
    })
    const lstart = ps.status === 0 && typeof ps.stdout === 'string' ? ps.stdout.trim().replace(/\s+/g, ' ') : ''
    return lstart === '' ? null : `lstart:${lstart}`
  } catch {
    return null
  }
}

/** This process's own start, read once on its first lock and kept: a lock acquisition never starts a process. */
let ownProcessStart: string | null | undefined

function readOwnProcessStart(): string | null {
  if (ownProcessStart === undefined) ownProcessStart = readLiveProcessStart(process.pid)
  return ownProcessStart
}

/** The source prefix of a process start (`ticks:`, `lstart:`), so two starts read two different ways are never compared. */
function startSource(start: string): string {
  return start.slice(0, start.indexOf(':') + 1)
}

/** Decides whether a lock's holder is dead; see `holderLiveness`. */
type HolderLiveness = { isDead(holder: TaskLockHolder): boolean }

/**
 * A holder is dead when it names this host and either no process has its pid, or the process now at its pid started
 * at another time than the holder recorded: the holder died and the system gave its pid to another process. That
 * includes this process's own pid, which a restarted container often hands out again under the same host name: a
 * holder that recorded another start than this process's is a dead one, while a hold of this process's own records the
 * start this process keeps and so always matches it. That kept value answers for this process's pid unless the caller
 * passed a reader, which then answers for every pid. Whenever the holder cannot be told apart from the process at its
 * pid it counts as live: a holder on another host, a holder with no recorded start, a start that cannot be read now,
 * or two starts read two different ways. The start at a live holder's pid is read at most once per hold (per `token`)
 * for the life of one checker, so a wait reads it once for each hold it meets, never on every slice.
 */
function holderLiveness(readProcessStart?: ProcessStartReader): HolderLiveness {
  const startAt: ProcessStartReader =
    readProcessStart ?? ((pid) => (pid === process.pid ? readOwnProcessStart() : readLiveProcessStart(pid)))
  const startsRead = new Map<string, string | null>()
  return {
    isDead(holder) {
      if (holder.host !== osHostname()) return false
      if (!isPidAlive(holder.pid)) return true
      const recorded = holder.processStart
      if (typeof recorded !== 'string') return false
      if (!startsRead.has(holder.token)) startsRead.set(holder.token, startAt(holder.pid))
      const now = startsRead.get(holder.token)
      if (typeof now !== 'string' || startSource(now) !== startSource(recorded)) return false
      return now !== recorded
    }
  }
}

/** A lock names the real process and host that hold it, never the injected `deps.pid`/`deps.hostname` an ownership record carries: only the real ones can be probed for liveness. */
function newHolder(deps: ControlStoreDeps): TaskLockHolder {
  return {
    pid: process.pid,
    host: osHostname(),
    token: randomUUID(),
    acquiredAt: deps.now().toISOString(),
    processStart: readOwnProcessStart()
  }
}

/**
 * Removes the lock at `path` if it still holds `dead`, and reports whether
 * this call removed it. The removal itself is exclusive: the remover first
 * creates `<path>.takeover-<dead token>`, so of two waiters that both found
 * the same dead hold only one removes it, and a waiter that found it late
 * sees a different token (or none) at `path` and removes nothing. A
 * take-over marker whose own creator died is itself taken over the same
 * way. The marker is deleted once the removal is done.
 */
function removeDeadTaskLock(
  deps: ControlStoreDeps,
  path: string,
  dead: TaskLockHolder,
  depth: number,
  liveness: HolderLiveness
): boolean {
  if (depth > MAX_TAKEOVER_DEPTH) {
    throw new Error(`control-store: refusing to nest more than ${MAX_TAKEOVER_DEPTH} take-overs of ${path}`)
  }
  const marker = `${path}.takeover-${dead.token}`
  if (!createLockFile(marker, newHolder(deps), deps.root())) {
    const taker = readTaskLockHolder(marker)
    if (taker.status === 'ok' && liveness.isDead(taker.value)) {
      removeDeadTaskLock(deps, marker, taker.value, depth + 1, liveness)
    }
    return false
  }
  try {
    const now = readTaskLockHolder(path)
    if (now.status !== 'ok' || now.value.token !== dead.token) return false
    unlinkSync(path)
    return true
  } finally {
    try {
      unlinkSync(marker)
    } catch {
      // a marker left behind names a token no later hold reuses — harmless
    }
  }
}

function sleepSyncMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * Takes `task`'s lock, waiting in `TASK_LOCK_SLICE_MS` slices while another
 * process holds it. A dead holder's lock is removed (`removeDeadTaskLock`)
 * and the wait goes on; a live holder is never displaced, and once
 * `TASK_LOCK_WAIT_MS` has passed the call throws `TaskLockTimeoutError`.
 * The caller must `release()` the hold on every path; `withTaskLock` does.
 * Not re-entrant: a call already holding the lock that asks for it again
 * waits on itself until the bound and throws. `options` sets the wait bound
 * (default `TASK_LOCK_WAIT_MS`) and the reader of a holder's process start
 * (default `readLiveProcessStart`).
 */
export function acquireTaskLock(deps: ControlStoreDeps, task: number, options: TaskLockOptions = {}): TaskLockHold {
  const waitMs = options.waitMs ?? TASK_LOCK_WAIT_MS
  const liveness = holderLiveness(options.readProcessStart)
  const path = taskLockPath(deps.root(), task)
  const mine = newHolder(deps)
  const started = Date.now()
  let tookOverFrom: TaskLockHolder | null = null
  for (;;) {
    if (createLockFile(path, mine, deps.root())) {
      return {
        tookOverFrom,
        release: () => {
          const there = readTaskLockHolder(path)
          if (there.status !== 'ok' || there.value.token !== mine.token) return
          try {
            unlinkSync(path)
          } catch (err) {
            if (!isErrnoException(err, 'ENOENT')) throw err
          }
        }
      }
    }
    const holder = readTaskLockHolder(path)
    if (holder.status === 'absent') continue
    if (holder.status === 'ok' && liveness.isDead(holder.value)) {
      if (removeDeadTaskLock(deps, path, holder.value, 0, liveness)) {
        tookOverFrom = holder.value
        continue
      }
      // Another waiter is removing this dead hold: wait like any other.
    }
    const waited = Date.now() - started
    if (waited >= waitMs) {
      throw new TaskLockTimeoutError(
        task,
        holder.status === 'ok' ? { pid: holder.value.pid, host: holder.value.host } : null,
        waited,
        path
      )
    }
    sleepSyncMs(TASK_LOCK_SLICE_MS)
  }
}

/** Runs `body` under `task`'s lock and releases it on every path; a release failure never hides an error `body` threw. */
function withTaskLock<T>(deps: ControlStoreDeps, task: number, body: () => T): T {
  const hold = acquireTaskLock(deps, task)
  let result: T
  try {
    result = body()
  } catch (err) {
    try {
      hold.release()
    } catch {
      // the error body threw is the one the caller needs
    }
    throw err
  }
  hold.release()
  return result
}

/** The highest validly-parsing ownership epoch on disk, and every epoch number that exists but fails to parse (a corrupt or torn epoch file) — surfaced so a caller can tell "no owner yet" apart from "an owner's record is unreadable". */
export function readCurrentOwnership(
  deps: Pick<ControlStoreDeps, 'root'>,
  task: number
): { epoch: number; record: OwnershipRecord | null; corruptEpochs: number[] } {
  const dir = ownershipDir(deps.root(), task)
  if (!existsSync(dir)) return { epoch: 0, record: null, corruptEpochs: [] }
  let bestEpoch = 0
  let best: OwnershipRecord | null = null
  const corruptEpochs: number[] = []
  for (const entry of readdirSync(dir)) {
    const match = EPOCH_FILENAME.exec(entry)
    if (!match) continue
    const epoch = Number.parseInt(match[1] as string, 10)
    const parsed = parseOwnershipRecord(readIfExists(join(dir, entry)))
    if (parsed.status === 'ok') {
      if (epoch > bestEpoch) {
        bestEpoch = epoch
        best = parsed.value
      }
    } else if (parsed.status === 'corrupt') {
      corruptEpochs.push(epoch)
    }
  }
  return { epoch: best ? bestEpoch : 0, record: best, corruptEpochs }
}

/**
 * The EARLIEST ownership epoch validly recorded for `task`, and when it was
 * acquired — `null` for a task nothing has ever claimed.
 *
 * Every epoch file is created with `O_EXCL` and never overwritten
 * (`attemptEpochClaim`), so epoch 1's `acquiredAt` is the oldest durable
 * timestamp the control store holds for a task and survives every driver
 * restart, re-exec and takeover. That makes it the floor a caller measuring a
 * task's total wall-clock time falls back to when nothing better was recorded:
 * an epoch is claimed the first time the task writes anything durable, so the
 * real start is at or before it, never after — the safe direction for a
 * budget, which then fires no earlier than it should.
 *
 * A corrupt epoch file is skipped rather than reported: this read exists to
 * find the oldest timestamp available, and a torn file carries none. Callers
 * that need to know about corruption read `readCurrentOwnership`, which
 * reports it.
 */
export function readEarliestOwnership(deps: Pick<ControlStoreDeps, 'root'>, task: number): OwnershipRecord | null {
  const dir = ownershipDir(deps.root(), task)
  if (!existsSync(dir)) return null
  let best: OwnershipRecord | null = null
  for (const entry of readdirSync(dir)) {
    if (!EPOCH_FILENAME.exec(entry)) continue
    const parsed = parseOwnershipRecord(readIfExists(join(dir, entry)))
    if (parsed.status !== 'ok') continue
    if (best === null || parsed.value.epoch < best.epoch) best = parsed.value
  }
  return best
}

export type AcquireResult =
  | { acquired: true; epoch: number; record: OwnershipRecord }
  | { acquired: false; currentEpoch: number; currentOwnerId: string | null }

/** Bounds the reclaim-a-corrupt-slot retry loop below — real contention never approaches this; it exists so a pathological repeated-corruption case fails loudly rather than spinning forever. */
const MAX_ACQUIRE_ATTEMPTS = 8

type ClaimOutcome =
  | { outcome: 'won'; record: OwnershipRecord }
  | { outcome: 'lost'; record: OwnershipRecord }
  | { outcome: 'reclaim' }

/**
 * The single-epoch claim primitive `acquireOwnership` loops on. Exposed on
 * its own because it is what makes the race provable without real OS-level
 * concurrency: two callers that independently observed the same current
 * epoch (`readCurrentOwnership` returning the same value to both, which is
 * exactly what "racing" means here) go on to compute the SAME next epoch
 * and therefore reduce to two calls of THIS function with the identical
 * `epoch` argument — `local.test.ts` calls it directly, twice, with one
 * fixed epoch, to prove `O_EXCL` admits exactly one winner rather than
 * trusting the guarantee unverified. Takes the task's lock, as every claim
 * does; `acquireOwnership`, which already holds it, calls `claimEpoch`.
 */
export function attemptEpochClaim(deps: ControlStoreDeps, task: number, epoch: number, ownerId: string): ClaimOutcome {
  return withTaskLock(deps, task, () => claimEpoch(deps, task, epoch, ownerId))
}

/** `attemptEpochClaim`'s body, run by a caller that already holds the task's lock. */
function claimEpoch(deps: ControlStoreDeps, task: number, epoch: number, ownerId: string): ClaimOutcome {
  const path = ownershipEpochPath(deps.root(), task, epoch)
  const record: OwnershipRecord = {
    version: 1,
    kind: 'ownership',
    task,
    epoch,
    ownerId,
    pid: deps.pid(),
    host: deps.hostname(),
    acquiredAt: deps.now().toISOString()
  }
  const result = exclusiveCreateFile(path, JSON.stringify(record), deps.root())
  if (result.created) return { outcome: 'won', record }

  // Lost the race, or found a corpse of a crashed claim — tell them apart
  // by re-parsing the exact file we collided on.
  const parsed = parseOwnershipRecord(readIfExists(path))
  if (parsed.status === 'ok') return { outcome: 'lost', record: parsed.value }
  // 'absent' can't happen here (we just observed EEXIST); 'corrupt' means a
  // crashed writer never completed this epoch's claim — reclaim it so the
  // caller can retry the same epoch number.
  try {
    unlinkSync(path)
  } catch (err) {
    if (!isErrnoException(err, 'ENOENT')) throw err
  }
  return { outcome: 'reclaim' }
}

/**
 * Acquires the next epoch for `task`. A caller that finds a contested slot
 * already validly held reports the real winner truthfully rather than
 * retrying past it (see `attemptEpochClaim`'s own doc for how that race
 * resolves); a corrupt, crash-orphaned claim is reclaimed and the same
 * epoch retried, bounded by `MAX_ACQUIRE_ATTEMPTS`. The claim never ends
 * below an unreadable slot: the ownership check counts that slot, so a lower
 * claim would be refused at its first write. The whole claim runs
 * under the task's lock, so it never lands between another process's
 * ownership check and the write that check guards.
 */
export function acquireOwnership(deps: ControlStoreDeps, task: number, ownerId: string): AcquireResult {
  return withTaskLock(deps, task, () => {
    // Kept across attempts: reclaiming the highest unreadable slot removes it from the next read, and the retry
    // must still claim that number.
    let highestUnreadable = 0
    for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt++) {
      const current = readCurrentOwnership(deps, task)
      highestUnreadable = Math.max(highestUnreadable, ...current.corruptEpochs)
      const nextEpoch = Math.max(current.epoch + 1, highestUnreadable)
      const claim = claimEpoch(deps, task, nextEpoch, ownerId)
      if (claim.outcome === 'won') return { acquired: true, epoch: nextEpoch, record: claim.record }
      if (claim.outcome === 'lost') {
        return { acquired: false, currentEpoch: claim.record.epoch, currentOwnerId: claim.record.ownerId }
      }
      // 'reclaim' — the slot is now clear; loop retries the same nextEpoch.
    }
    throw new Error(`control-store: could not acquire an epoch for task ${task} after ${MAX_ACQUIRE_ATTEMPTS} attempts`)
  })
}

/** The ownership check every fenced write makes first. Its caller holds the task's lock from this check through its write, so no newer claim lands between the two. */
function assertCurrentEpoch(deps: ControlStoreDeps, task: number, epoch: number): void {
  const current = readCurrentOwnership(deps, task)
  // A slot that cannot be read was still claimed: its owner supersedes every lower number.
  const newest = Math.max(current.epoch, ...current.corruptEpochs)
  if (current.record === null || current.epoch !== epoch || newest > epoch) {
    throw new StaleEpochWriteError(task, epoch, newest, current.corruptEpochs.includes(newest))
  }
}

export type RunInput = Omit<RunRecord, 'version' | 'kind' | 'task'>

/** Refuses (`StaleEpochWriteError`) unless `epoch` is still the task's current epoch — a run record can only be written by whoever currently owns the task. */
export function writeRun(deps: ControlStoreDeps, task: number, epoch: number, input: RunInput): RunRecord {
  return withTaskLock(deps, task, () => {
    assertCurrentEpoch(deps, task, epoch)
    const record: RunRecord = { version: 1, kind: 'run', task, ...input }
    atomicWriteFile(runPath(deps.root(), task, input.runId), JSON.stringify(record), deps.root())
    return record
  })
}

export function readRun(deps: Pick<ControlStoreDeps, 'root'>, task: number, runId: string): ParsedRecord<RunRecord> {
  return readRecord(runPath(deps.root(), task, runId), parseRunRecord)
}

export type InputInput = Omit<InputRecord, 'version' | 'kind' | 'task'>

export function writeInput(deps: ControlStoreDeps, task: number, epoch: number, input: InputInput): InputRecord {
  return withTaskLock(deps, task, () => {
    assertCurrentEpoch(deps, task, epoch)
    const record: InputRecord = { version: 1, kind: 'input', task, ...input }
    atomicWriteFile(inputPath(deps.root(), task, input.runId), JSON.stringify(record), deps.root())
    return record
  })
}

export function readInput(
  deps: Pick<ControlStoreDeps, 'root'>,
  task: number,
  runId: string
): ParsedRecord<InputRecord> {
  return readRecord(inputPath(deps.root(), task, runId), parseInputRecord)
}

export type ManifestInput = Omit<ManifestRecord, 'version' | 'kind' | 'task'>

/**
 * Writes the review-input manifest snapshot for `(task, round)` (O1).
 * Deliberately NOT epoch-fenced, unlike `writeRun`/`writeInput`: this record
 * is an IMMUTABLE per-round snapshot the parent stamps once before dispatching
 * reviewers, not a mutable state transition two owners could race on, and the
 * driver's own cutover to acquired-epoch ownership is separate, later adoption
 * work (`loop.md`, "The control store … built, not yet adopted"). The atomic
 * temp-then-rename write below still gives it the same torn-write-free
 * durability every other record here has; what it does not require is that the
 * caller already hold the task's current epoch, which the parent does not yet
 * acquire. A rerun of the same round overwrites with identical content.
 */
export function writeManifest(
  deps: ControlStoreDeps,
  task: number,
  round: number,
  input: ManifestInput
): ManifestRecord {
  const record: ManifestRecord = { version: 1, kind: 'manifest', task, ...input }
  atomicWriteFile(manifestPath(deps.root(), task, round), JSON.stringify(record), deps.root())
  return record
}

/** The manifest snapshot recorded for `(task, round)`, or `'absent'`/`'corrupt'` — the same three-way read every other record uses, never a nullable read that conflates the two. */
export function readManifest(
  deps: Pick<ControlStoreDeps, 'root'>,
  task: number,
  round: number
): ParsedRecord<ManifestRecord> {
  return readRecord(manifestPath(deps.root(), task, round), parseManifestRecord)
}

export type LoopStateInput = Omit<LoopStateRecord, 'version' | 'kind' | 'task'>

/**
 * Writes the dev-review-loop's authoritative recovery snapshot for `task` —
 * phase, round, budgets, held-result and delivered-findings identity.
 * Deliberately NOT epoch-fenced, the same
 * precedent `writeManifest` sets: see `LoopStateRecordSchema`'s own doc
 * comment. Overwritten in place on every transition, unlike
 * `writeRun`/`writeInput`.
 */
export function writeLoopState(deps: ControlStoreDeps, task: number, input: LoopStateInput): LoopStateRecord {
  const record: LoopStateRecord = { version: 1, kind: 'loop_state', task, ...input }
  atomicWriteFile(loopStatePath(deps.root(), task), JSON.stringify(record), deps.root())
  return record
}

/** The loop-state snapshot recorded for `task`, or `'absent'`/`'corrupt'` — the same three-way read every other record uses, never a nullable read that conflates the two (O3: a caller must be able to tell "nothing recovered yet" apart from "something recorded but untrustworthy," since the latter must never be read as license to reset budgets). */
export function readLoopState(deps: Pick<ControlStoreDeps, 'root'>, task: number): ParsedRecord<LoopStateRecord> {
  return readRecord(loopStatePath(deps.root(), task), parseLoopStateRecord)
}

export type TransitionInput = Omit<TransitionRecord, 'version' | 'kind' | 'task' | 'epoch' | 'seq'>

/**
 * Appends the next transition for `epoch` — refused (`StaleEpochWriteError`)
 * unless `epoch` is still current. The sequence number is itself claimed
 * with `O_EXCL`, incrementing past any slot already taken, rather than
 * trusted from a count the caller computed — two writers (which should
 * never both hold the current epoch, since `assertCurrentEpoch` gates
 * entry, but a crash-and-resume can still leave a partial sequence) never
 * collide on one seq number.
 */
export function appendTransition(
  deps: ControlStoreDeps,
  task: number,
  epoch: number,
  input: TransitionInput
): TransitionRecord {
  return withTaskLock(deps, task, () => {
    assertCurrentEpoch(deps, task, epoch)
    const root = deps.root()
    const dir = transitionsDir(root, task, epoch)
    let seq = existsSync(dir) ? readdirSync(dir).length : 0
    for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt++) {
      const record: TransitionRecord = { version: 1, kind: 'transition', task, epoch, seq, ...input }
      const result = exclusiveCreateFile(transitionPath(root, task, epoch, seq), JSON.stringify(record), root)
      if (result.created) return record
      seq++
    }
    throw new Error(`control-store: could not claim a transition seq for task ${task} epoch ${epoch}`)
  })
}

/** Every transition recorded for `epoch`, in `seq` order — a corrupt entry is surfaced as its own `'corrupt'` element, never dropped and never conflated with "no more transitions". */
export function readTransitions(
  deps: Pick<ControlStoreDeps, 'root'>,
  task: number,
  epoch: number
): ParsedRecord<TransitionRecord>[] {
  const dir = transitionsDir(deps.root(), task, epoch)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => /^\d+\.json$/.test(name))
    .sort()
    .map((name) => readRecord(join(dir, name), parseTransitionRecord))
}

export type EffectInput = Omit<EffectRecord, 'version' | 'kind' | 'task' | 'key'>

/**
 * Writes (or overwrites — unlike `writeRun`/`writeInput`, an effect record
 * advances through `'started'` → `'verified'`/`'uncertain'` in place, one
 * file per `key`) an effect record, fenced by `epoch` the same as every
 * other write here: refused (`StaleEpochWriteError`) the instant the caller
 * no longer holds `task`'s current epoch.
 */
export function writeEffect(
  deps: ControlStoreDeps,
  task: number,
  epoch: number,
  key: string,
  input: EffectInput
): EffectRecord {
  return withTaskLock(deps, task, () => writeEffectHeld(deps, task, epoch, key, input))
}

/** `writeEffect`'s body, run by a caller that already holds the task's lock. */
function writeEffectHeld(
  deps: ControlStoreDeps,
  task: number,
  epoch: number,
  key: string,
  input: EffectInput
): EffectRecord {
  assertCurrentEpoch(deps, task, epoch)
  const record: EffectRecord = { version: 1, kind: 'effect', task, key, ...input }
  atomicWriteFile(effectPath(deps.root(), task, key), JSON.stringify(record), deps.root())
  return record
}

export function readEffect(
  deps: Pick<ControlStoreDeps, 'root'>,
  task: number,
  key: string
): ParsedRecord<EffectRecord> {
  return readRecord(effectPath(deps.root(), task, key), parseEffectRecord)
}

/**
 * Every effect key currently on disk for `task`, `'started'` records only —
 * O3's "unresolved effects remain explicitly uncertain" starting point: a
 * cancellation calls this, then `markEffectUncertain` on each key returned,
 * so an in-flight-but-never-confirmed write is never left silently
 * ambiguous. A corrupt effect record is skipped here (nothing safe to say
 * about its status) rather than thrown — cancellation must not itself fail
 * because one unrelated effect record is unreadable.
 */
export function listStartedEffectKeys(deps: Pick<ControlStoreDeps, 'root'>, task: number): string[] {
  const dir = effectDir(deps.root(), task)
  if (!existsSync(dir)) return []
  const keys: string[] = []
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith('.json')) continue
    const key = entry.slice(0, -'.json'.length)
    const parsed = parseEffectRecord(readIfExists(join(dir, entry)))
    if (parsed.status === 'ok' && parsed.value.status === 'started') keys.push(key)
  }
  return keys
}

/**
 * Advances one effect record from `'started'` to `'uncertain'` — the same
 * transition `EffectExecutor`'s own `reconcileExisting` writes when a
 * reconciliation comes back ambiguous, applied here unconditionally rather
 * than after a remote read: a cancellation does not attempt to reconcile a
 * late-in-flight write against the forge, it simply refuses to let it read
 * as either confirmed or safely retryable. Epoch-fenced like every other
 * write here — a caller must hold the CURRENT epoch (the one cancellation
 * itself just acquired) for this to succeed. A key that no longer parses as
 * `'started'` (already advanced, or corrupt) is left untouched and simply
 * omitted from the return value. The read and the write run under one hold
 * of the task's lock, so a record another owner advances to `'verified'` is
 * never overwritten as `'uncertain'`.
 */
export function markEffectUncertain(
  deps: ControlStoreDeps,
  task: number,
  epoch: number,
  key: string
): EffectRecord | null {
  return withTaskLock(deps, task, () => {
    const existing = readEffect(deps, task, key)
    if (existing.status !== 'ok' || existing.value.status !== 'started') return null
    return writeEffectHeld(deps, task, epoch, key, {
      operation: existing.value.operation,
      target: existing.value.target,
      inputVersion: existing.value.inputVersion,
      payloadDigest: existing.value.payloadDigest,
      status: 'uncertain',
      recordedAt: deps.now().toISOString()
    })
  })
}

/**
 * Every effect record on disk for `task`, each as its own three-way read: what a resume cross-checks its restored
 * execution round against before any dispatch. A corrupt record is returned as `'corrupt'`, never dropped.
 */
export function readEffects(deps: Pick<ControlStoreDeps, 'root'>, task: number): ParsedRecord<EffectRecord>[] {
  const dir = effectDir(deps.root(), task)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((entry) => entry.endsWith('.json'))
    .sort()
    .map((entry) => readRecord(join(dir, entry), parseEffectRecord))
}

export type ExecutionRoundMirrorInput = Omit<ExecutionRoundMirrorRecord, 'version' | 'kind' | 'task'>

/**
 * Writes the mirror of one checkpoint thread's execution round. Not epoch-fenced, as `writeLoopState` is not: the
 * checkpoint is the authority and this record only mirrors it, so a resume rewrites it from the checkpoint whenever
 * the two disagree. The write is atomic and throws on failure: a caller treats it as a required write.
 */
export function writeExecutionRoundMirror(
  deps: ControlStoreDeps,
  task: number,
  input: ExecutionRoundMirrorInput
): ExecutionRoundMirrorRecord {
  const record: ExecutionRoundMirrorRecord = { version: 1, kind: 'execution_round', task, ...input }
  atomicWriteFile(executionRoundPath(deps.root(), task, input.threadId), JSON.stringify(record), deps.root())
  return record
}

/** The execution-round mirror recorded for `(task, threadId)`, or `'absent'`/`'corrupt'`. */
export function readExecutionRoundMirror(
  deps: Pick<ControlStoreDeps, 'root'>,
  task: number,
  threadId: string
): ParsedRecord<ExecutionRoundMirrorRecord> {
  const read = readRecord(executionRoundPath(deps.root(), task, threadId), parseExecutionRoundMirrorRecord)
  if (read.status === 'ok' && read.value.threadId !== threadId)
    return { status: 'corrupt', reason: `the record names thread ${read.value.threadId}, not ${threadId}` }
  return read
}

export type EscalationInput = Omit<EscalationRecord, 'version' | 'kind' | 'task'>

/**
 * True when two escalation inputs describe the SAME pause instance — every
 * field but `recordedAt` (which always differs on a rerun) and `evidence`
 * (best-effort, allowed to fill in on a later attempt where an earlier one
 * had none). Used only to tell "a rerun of the identical pause" apart from
 * "a genuinely different pause that happens to collide on the same
 * `(task, round, head)` key" — see `writeEscalation`'s own doc comment.
 */
function sameEscalationInstance(a: EscalationInput, b: EscalationInput): boolean {
  return (
    a.round === b.round &&
    a.head === b.head &&
    a.branch === b.branch &&
    a.pr === b.pr &&
    a.reason === b.reason &&
    (a.detail ?? null) === (b.detail ?? null)
  )
}

/** Bounds the disambiguating-suffix probe below — real collisions never approach this; exists so a pathological repeated-collision case fails loudly rather than spinning forever. */
const MAX_ESCALATION_COLLISION_ATTEMPTS = 32

/**
 * Refuses (`StaleEpochWriteError`) unless `epoch` is still the task's
 * current epoch — an escalation can only be recorded by whoever currently
 * owns the task's pause. Idempotent on a rerun of the SAME pause instance
 * (`sameEscalationInstance` — an ordinary overwrite, like `writeManifest`).
 *
 * A GENUINELY DIFFERENT escalation colliding on the same `escalationId`
 * (`<task>-<round>-<head>`) — a resumed run that hits a second, different
 * pause condition before the head moves, most plausibly one of the
 * self-resumed reasons (`objectives_changed`, `ruling_posted`,
 * `stale_driver`, `brief_superseded`, `policy_changed`), which dispatch no
 * developer and so never guarantee a new head — is never silently
 * overwritten: the earlier pause's own reason/detail/evidence would
 * otherwise become unrecoverable except through chat history, which a
 * recorded pause exists to make unnecessary. Instead it claims
 * the next free `<escalationId>-<n>` suffix via the same exclusive-create
 * discipline `attemptEpochClaim`/`appendTransition`'s own seq-slot claim
 * uses — never `atomicWriteFile` for this branch, so two colliding writers
 * can never both believe they won the same suffix. The record actually
 * written (never the caller's original `input.escalationId` once a suffix
 * was needed) is what the caller must key any later read against — see
 * `writeEscalationRecord` (`pause-resume.ts`), which persists the real id
 * back onto `PauseState` for exactly this reason.
 */
export function writeEscalation(
  deps: ControlStoreDeps,
  task: number,
  epoch: number,
  input: EscalationInput
): EscalationRecord {
  return withTaskLock(deps, task, () => writeEscalationHeld(deps, task, epoch, input))
}

/** `writeEscalation`'s body, run by a caller that already holds the task's lock. */
function writeEscalationHeld(
  deps: ControlStoreDeps,
  task: number,
  epoch: number,
  input: EscalationInput
): EscalationRecord {
  assertCurrentEpoch(deps, task, epoch)
  const canonicalId = input.escalationId
  const existing = readEscalation(deps, task, canonicalId)
  // A resolution already consumed for an id means the pause that id named is over: a pause raised again, even with
  // every field identical, is a new instance and never reuses an id whose decision is spent.
  const resolved = (id: string): boolean => readResolution(deps, task, id).status !== 'absent'
  if (!resolved(canonicalId) && (existing.status !== 'ok' || sameEscalationInstance(existing.value, input))) {
    // Absent, corrupt (healed by overwrite), or a genuine rerun of the
    // identical, still-unresolved instance — safe to (re)write at the canonical key.
    const record: EscalationRecord = { version: 1, kind: 'escalation', task, ...input }
    atomicWriteFile(escalationPath(deps.root(), task, canonicalId), JSON.stringify(record), deps.root())
    return record
  }
  for (let n = 2; n <= MAX_ESCALATION_COLLISION_ATTEMPTS; n++) {
    const candidateId = `${canonicalId}-${n}`
    const record: EscalationRecord = { version: 1, kind: 'escalation', task, ...input, escalationId: candidateId }
    const result = exclusiveCreateFile(
      escalationPath(deps.root(), task, candidateId),
      JSON.stringify(record),
      deps.root()
    )
    if (result.created) return record
    const there = readEscalation(deps, task, candidateId)
    if (there.status === 'ok' && sameEscalationInstance(there.value, input) && !resolved(candidateId)) {
      // A rerun that asks for something else is written over its slot, as a rerun at the canonical key is.
      if (there.value.requestedDecision === record.requestedDecision) return there.value
      atomicWriteFile(escalationPath(deps.root(), task, candidateId), JSON.stringify(record), deps.root())
      return record
    }
    // Slot taken by yet another distinct instance — try the next suffix.
  }
  throw new Error(
    `control-store: could not claim a disambiguating escalation slot for task ${task}, key '${canonicalId}', after ${MAX_ESCALATION_COLLISION_ATTEMPTS} attempts`
  )
}

export function readEscalation(
  deps: Pick<ControlStoreDeps, 'root'>,
  task: number,
  escalationId: string
): ParsedRecord<EscalationRecord> {
  return parseEscalationRecord(readIfExists(escalationPath(deps.root(), task, escalationId)))
}

export type ResolutionInput = Omit<ResolutionRecord, 'version' | 'kind' | 'task'>

export type ConsumeResolutionResult =
  | { outcome: 'consumed'; record: ResolutionRecord }
  | { outcome: 'already-consumed'; record: ResolutionRecord | null }

/**
 * Claims `escalationId`'s resolution EXCLUSIVELY — the same `linkSync`
 * discipline an ownership epoch claim uses (`exclusiveCreateFile`), never an
 * ordinary overwrite: a second call for the SAME `escalationId`, whether a
 * genuine replay of an already-consumed decision or a second decision
 * racing the first, collides on the identical final name and comes back
 * `'already-consumed'` rather than silently replacing what is already
 * there. This is what makes "a resolution is consumed once" a storage
 * guarantee rather than an application-level check the caller could forget.
 * Epoch-fenced like every other write here (`StaleEpochWriteError` on a
 * stale caller), on top of — not instead of — the exclusivity above.
 */
export function consumeResolutionOnce(
  deps: ControlStoreDeps,
  task: number,
  epoch: number,
  input: ResolutionInput
): ConsumeResolutionResult {
  return withTaskLock(deps, task, () => {
    assertCurrentEpoch(deps, task, epoch)
    const record: ResolutionRecord = { version: 1, kind: 'resolution', task, ...input }
    const path = resolutionPath(deps.root(), task, input.escalationId)
    const result = exclusiveCreateFile(path, JSON.stringify(record), deps.root())
    if (result.created) return { outcome: 'consumed', record }
    const existing = parseResolutionRecord(readIfExists(path))
    return { outcome: 'already-consumed', record: existing.status === 'ok' ? existing.value : null }
  })
}

export function readResolution(
  deps: Pick<ControlStoreDeps, 'root'>,
  task: number,
  escalationId: string
): ParsedRecord<ResolutionRecord> {
  return parseResolutionRecord(readIfExists(resolutionPath(deps.root(), task, escalationId)))
}
