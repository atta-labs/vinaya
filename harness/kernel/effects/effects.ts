/**
 * The shared effect executor — replaces
 * `dev-review-loop/publication.ts`'s `postForgeEffectOnce`'s own local
 * `ForgeEffectRecord` file for the two writers migrated onto it
 * (`publication.ts`'s `publishRound`, `pause-resume.ts`'s pause posts).
 * `postForgeEffectOnce`'s bug: it trusts a local `'posted'` flag alone: a
 * process that dies between the forge accepting a write and that flag
 * landing leaves the record at `'started'`, and the next attempt reposts —
 * remote success followed by a lost local acknowledgement duplicates the
 * write.
 *
 * `EffectExecutor` closes this by persisting an effect's identity —
 * `operation`, `target`, `inputVersion`, `payloadDigest` — through
 * the checkpoint connector's control store BEFORE ever calling the poster
 * (O1), and, on finding a prior `'started'` record at the SAME identity,
 * reconciling against the remote before doing anything else (O2): a
 * caller-supplied `reconcile` either confirms the write already landed (no
 * repost), confirms it is genuinely absent (safe to post now, completing
 * the interrupted attempt), or cannot tell — recorded `'uncertain'` and
 * refused, never blindly retried. A DIFFERENT identity found under the same
 * `key` is a changed intent, not a retry of the old one, and is posted
 * fresh with no reconciliation at all (O3's "changed payload → new
 * identity" — a marker alone is insufficient once its target or content
 * differs). Every write is fenced by the caller's control-store epoch —
 * `StaleEpochWriteError` propagates unchanged from a caller who no longer
 * holds it (O3's "stale ownership rejected").
 *
 * This is a distinct mechanism from the Log's action record
 * (`harness/kernel/log/log.md`): that record is fail-open telemetry — one
 * `log.action.verified` OBSERVATION of a write's final outcome that never
 * blocks anything — while this is the fail-closed durable control store this
 * module is built on. Neither replaces the other.
 */

import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import {
  acquireOwnership,
  type ControlStoreDeps,
  readEffect,
  writeEffect
} from '../connectors/checkpoint/control-store/index'
import { type ActionRecord, writeAction } from '../log/outside-log.js'
import { runtimeDirForThisRepo, tasksExecutionRoot } from '../run-paths.js'

/**
 * The control store's one root: the directory holding one folder per task
 * (`run-paths.ts`'s `tasksExecutionRoot`). The store appends the task and
 * its own `control/` segment itself, so a task's records land beside its
 * session records, its raw output and its per-round reviewer files rather
 * than in a tree of their own.
 *
 * There used to be TWO roots — this one, and a second that
 * `dev-review-loop/reviewer-dispatch.ts` derived from the telemetry outbox
 * — so a manifest record and an ownership epoch for the same task could sit
 * in different places on disk. They are one root now; no record's own
 * filename, content or version changed in the process.
 */
export function controlStoreRoot(): string {
  return tasksExecutionRoot(runtimeDirForThisRepo())
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** The bytes used for a marked comment and its effect identity. */
export function markedCommentBody(marker: string, body: string): string {
  return `${marker}\n${body}\n`
}

/** What one external effect is: the operation, its target, the input version it was derived from, and a digest of the exact payload — the four facts a retry must reconcile before it is allowed to repeat a write. */
export type EffectIdentity = {
  operation: string
  target: string
  inputVersion: number
  payloadDigest: string
}

/**
 * `'confirmed'` — the remote already carries this exact identity; the URL
 * it can be found at. `'absent'` — the remote was read successfully and
 * genuinely does not carry it; safe to post now. `'ambiguous'` — the remote
 * could not be read (or its content could not be trusted); the caller
 * cannot tell, so the effect stays `'uncertain'` rather than retrying
 * blind.
 */
export type EffectReconcileResult =
  | { outcome: 'confirmed'; url: string }
  | { outcome: 'absent' }
  | { outcome: 'ambiguous'; reason: string }

export type EffectReconciler = (identity: EffectIdentity) => EffectReconcileResult
export type AsyncEffectReconciler = (identity: EffectIdentity) => Promise<EffectReconcileResult>

/** Thrown when a prior attempt at this identity recorded (or a reconciliation just produced) an `'uncertain'` outcome — the effect is refused, not retried, until something outside this executor resolves it (a later reconciliation attempt, or a Principal's own read of the target). */
export class EffectRetryRefusedError extends Error {
  constructor(
    readonly task: number,
    readonly key: string,
    readonly reason: string
  ) {
    super(`effects: refusing to retry '${key}' for task ${task} — a prior attempt's outcome is uncertain: ${reason}`)
    this.name = 'EffectRetryRefusedError'
  }
}

/**
 * Opt-in, bounded retry-with-backoff around a `reconcile` call that comes
 * back `'ambiguous'`. Consulting a prior `'started'` record's reconciliation
 * EXACTLY ONCE means a crash mid-post followed by a still-unreachable remote
 * on the very next attempt marks the record `'uncertain'` and refuses
 * immediately — skipping `poster`'s own bounded retry loop entirely for
 * this one reachable double-failure combination, although a post is meant
 * to be retried with backoff for a bounded period. Absent by
 * default, preserving every OTHER `EffectExecutor` caller's existing
 * single-attempt-then-`'uncertain'` behavior unchanged (`publishRound`,
 * `broker.ts`) — only a caller that explicitly opts in (`pause-resume.ts`'s
 * pause/escalation posts) gets this widened retry window, so this fix
 * never silently changes what a verdict-post's own idempotency already
 * guarantees. `sleep` is injectable so a test can force zero-backoff
 * retries rather than actually waiting `attempts - 1` real backoff
 * intervals; defaults to the same blocking `Atomics.wait` idiom this file's
 * own callers already use elsewhere in this driver.
 */
export type ReconcileRetryPolicy = {
  attempts: number
  backoffMs: number
  /** Reports the real number of `reconcile` calls made once the loop stops — 1 on an ordinary first-try resolution, more once a retry actually ran. Mirrors `postWithRetry`'s own `onAttempts` convention so a caller can combine both into one accurate total. */
  onAttempts?: (n: number) => void
  sleep?: (ms: number) => void
}

export type EffectExecuteInput = {
  /** One control-store file per key — the same key on a rerun is what lets this executor find (and reconcile) a prior attempt at all. */
  key: string
  identity: EffectIdentity
  /** Performs the real external write and returns its URL. Called at most once per genuinely new identity. */
  poster: () => string
  /** Consulted only when a prior `'started'` record at the SAME identity is found — never on a fresh key, never on a changed identity. */
  reconcile: EffectReconciler
  /** See `ReconcileRetryPolicy`'s own doc comment — absent means the original, single-attempt behavior. */
  reconcileRetry?: ReconcileRetryPolicy
}

export type AsyncEffectExecuteInput = Omit<EffectExecuteInput, 'poster' | 'reconcile' | 'reconcileRetry'> & {
  poster: () => Promise<string>
  reconcile: AsyncEffectReconciler
  reconcileRetry?: Omit<ReconcileRetryPolicy, 'sleep'>
}

/** Blocking, in-process sleep — the same `Atomics.wait` idiom `dev-review-loop/pause-resume.ts`'s own `sleepSyncMs` (and `gate-reading.ts`'s, and `dispatch.ts`'s) already use, restated here rather than imported across a module boundary — this file has no dependency on the driver modules that call into it. */
function sleepSyncMs(ms: number): void {
  if (ms <= 0) return
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function sameIdentity(a: EffectIdentity, b: EffectIdentity): boolean {
  return (
    a.operation === b.operation &&
    a.target === b.target &&
    a.inputVersion === b.inputVersion &&
    a.payloadDigest === b.payloadDigest
  )
}

export class EffectExecutor {
  private readonly pending = new Set<string>()

  constructor(
    private readonly deps: ControlStoreDeps,
    private readonly task: number,
    private readonly epoch: number,
    /**
     * Injectable for a test that wants to assert on what is recorded —
     * defaults to the run's own Log handle, which every production call site
     * relies on implicitly. A log failure never fails the write it is only
     * observing.
     */
    private readonly recordAction: (record: ActionRecord) => void = writeAction
  ) {}

  execute(input: EffectExecuteInput): string {
    const { key, identity, poster, reconcile, reconcileRetry } = input
    const existing = readEffect(this.deps, this.task, key)

    if (existing.status === 'ok') {
      if (sameIdentity(existing.value, identity)) {
        return this.reconcileExisting(key, existing.value, poster, reconcile, reconcileRetry)
      }
      // A different operation/target/inputVersion/payloadDigest recorded
      // under this key: a changed intent, not a retry of the old one —
      // the old record is not evidence about THIS write, regardless of its
      // own status. Nothing to reconcile; post fresh.
      return this.postAndRecord(key, identity, poster)
    }

    if (existing.status === 'corrupt') {
      // Something is recorded but cannot be trusted — this is exactly the
      // "cannot tell" case O2 refuses to blindly replay past, so it is
      // treated the same as a reconciliation that came back ambiguous,
      // never silently as if nothing had ever been attempted — including
      // the SAME observed/uncertain log line that branch emits, so a real
      // refused-replay outcome is never invisible in the Vinaya Log.
      this.logFinal('uncertain', identity)
      throw new EffectRetryRefusedError(this.task, key, `existing effect record is corrupt: ${existing.reason}`)
    }

    // 'absent' — nothing was ever recorded for this key; safe to post fresh.
    return this.postAndRecord(key, identity, poster)
  }

  /** Each store write takes its own short lock. Network calls and backoff run outside it. */
  async executeAsync(input: AsyncEffectExecuteInput): Promise<string> {
    const { key, identity, poster, reconcile, reconcileRetry } = input
    if (this.pending.has(key)) throw new EffectRetryRefusedError(this.task, key, 'an attempt is still running')
    this.pending.add(key)
    try {
      const existing = readEffect(this.deps, this.task, key)
      if (existing.status === 'corrupt') {
        this.logFinal('uncertain', identity)
        throw new EffectRetryRefusedError(this.task, key, `existing effect record is corrupt: ${existing.reason}`)
      }
      if (existing.status === 'ok' && sameIdentity(existing.value, identity)) {
        const recorded = existing.value
        if (recorded.status === 'verified') {
          if (!recorded.url) {
            throw new Error(
              `effects: '${key}' for task ${this.task} is recorded 'verified' with no url — this executor never writes that shape`
            )
          }
          this.logFinal('success', identity)
          return recorded.url
        }
        if (recorded.status === 'uncertain') {
          this.logFinal('uncertain', identity)
          throw new EffectRetryRefusedError(
            this.task,
            key,
            'a prior attempt recorded an ambiguous outcome and was never confirmed'
          )
        }
        const attempts = reconcileRetry?.attempts ?? 1
        let result = await reconcile(identity)
        let attempt = 1
        while (result.outcome === 'ambiguous' && attempt < attempts) {
          const wait = (reconcileRetry?.backoffMs ?? 0) * attempt++
          if (wait > 0) await delay(wait)
          result = await reconcile(identity)
        }
        reconcileRetry?.onAttempts?.(attempt)
        const recordedAt = this.deps.now().toISOString()
        if (result.outcome === 'confirmed') {
          writeEffect(this.deps, this.task, this.epoch, key, {
            ...identity,
            status: 'verified',
            url: result.url,
            recordedAt
          })
          this.logFinal('success', identity)
          return result.url
        }
        if (result.outcome === 'ambiguous') {
          writeEffect(this.deps, this.task, this.epoch, key, { ...identity, status: 'uncertain', recordedAt })
          this.logFinal('uncertain', identity)
          throw new EffectRetryRefusedError(this.task, key, result.reason)
        }
      }
      writeEffect(this.deps, this.task, this.epoch, key, {
        ...identity,
        status: 'started',
        recordedAt: this.deps.now().toISOString()
      })
      let url: string
      try {
        url = await poster()
      } catch (error) {
        this.logFinal('failure', identity)
        throw error
      }
      writeEffect(this.deps, this.task, this.epoch, key, {
        ...identity,
        status: 'verified',
        url,
        recordedAt: this.deps.now().toISOString()
      })
      this.logFinal('success', identity)
      return url
    } finally {
      this.pending.delete(key)
    }
  }

  private reconcileExisting(
    key: string,
    recorded: {
      operation: string
      target: string
      inputVersion: number
      payloadDigest: string
      status: string
      url?: string
    },
    poster: () => string,
    reconcile: EffectReconciler,
    reconcileRetry?: ReconcileRetryPolicy
  ): string {
    if (recorded.status === 'verified') {
      if (!recorded.url) {
        throw new Error(
          `effects: '${key}' for task ${this.task} is recorded 'verified' with no url — this executor never writes that shape`
        )
      }
      // An idempotent replay of an already-completed write — no new
      // external effect happens, but O3 wants this observable too: a
      // second `log()` line at the SAME `effect_id`, reporting the SAME
      // true outcome, is what tells a reader "this ran twice and both
      // times agreed" apart from "this never ran a second time at all."
      this.logFinal('success', recorded)
      return recorded.url
    }
    if (recorded.status === 'uncertain') {
      this.logFinal('uncertain', recorded)
      throw new EffectRetryRefusedError(
        this.task,
        key,
        'a prior attempt recorded an ambiguous outcome and was never confirmed'
      )
    }

    // status === 'started' — an interrupted prior attempt at this SAME
    // identity: reconcile against the remote before doing anything.
    const identity: EffectIdentity = {
      operation: recorded.operation,
      target: recorded.target,
      inputVersion: recorded.inputVersion,
      payloadDigest: recorded.payloadDigest
    }
    // Consulting `reconcile` exactly once here would let a crash mid-post
    // (this branch) followed by a still-unreachable remote on the very next
    // attempt read 'ambiguous' and refuse immediately, never giving
    // `poster`'s own bounded retry loop a chance to run. When the caller opts in
    // (`reconcileRetry`), an 'ambiguous' outcome is retried with backoff up
    // to `attempts` times before falling through to the SAME
    // `'uncertain'`/refuse handling below — absent, this loop runs exactly
    // once, identical to the pre-fix behavior every other caller still gets.
    const retryAttempts = reconcileRetry?.attempts ?? 1
    const retryBackoffMs = reconcileRetry?.backoffMs ?? 0
    const sleep = reconcileRetry?.sleep ?? sleepSyncMs
    let result: EffectReconcileResult = { outcome: 'ambiguous', reason: 'reconcile never called' }
    for (let attempt = 1; attempt <= retryAttempts; attempt++) {
      result = reconcile(identity)
      if (result.outcome !== 'ambiguous') {
        reconcileRetry?.onAttempts?.(attempt)
        break
      }
      if (attempt < retryAttempts) sleep(retryBackoffMs * attempt)
      else reconcileRetry?.onAttempts?.(attempt)
    }
    const now = this.deps.now().toISOString()
    if (result.outcome === 'confirmed') {
      writeEffect(this.deps, this.task, this.epoch, key, {
        ...identity,
        status: 'verified',
        url: result.url,
        recordedAt: now
      })
      this.logFinal('success', identity)
      return result.url
    }
    if (result.outcome === 'ambiguous') {
      writeEffect(this.deps, this.task, this.epoch, key, { ...identity, status: 'uncertain', recordedAt: now })
      this.logFinal('uncertain', identity)
      throw new EffectRetryRefusedError(this.task, key, result.reason)
    }
    // 'absent' — the intent was recorded but nothing actually landed
    // remotely: safe to actually post now, completing the interrupted
    // attempt.
    return this.postAndRecord(key, identity, poster)
  }

  private postAndRecord(key: string, identity: EffectIdentity, poster: () => string): string {
    const startedAt = this.deps.now().toISOString()
    writeEffect(this.deps, this.task, this.epoch, key, { ...identity, status: 'started', recordedAt: startedAt })
    let url: string
    try {
      url = poster()
    } catch (err) {
      this.logFinal('failure', identity)
      throw err
    }
    const verifiedAt = this.deps.now().toISOString()
    writeEffect(this.deps, this.task, this.epoch, key, { ...identity, status: 'verified', url, recordedAt: verifiedAt })
    this.logFinal('success', identity)
    return url
  }

  /**
   * The write's ONE action record: its final outcome, written as
   * `log.action.verified` whatever that outcome is (`success`, `failure` or
   * `uncertain`), naming the operation and its target. The local
   * control-store record still advances through `started`/`verified`/
   * `uncertain` — that is what recovery reads — and this is only the
   * observation of where it ended.
   */
  private logFinal(result: 'success' | 'failure' | 'uncertain', identity: EffectIdentity): void {
    try {
      this.recordAction({ action: identity.operation, target: identity.target, result })
    } catch {
      // A record that cannot be written never fails the write it observes.
    }
  }
}

/** Acquires the task's next control-store epoch and returns an `EffectExecutor` bound to it — the convenience entry point every production call site uses; a unit test that wants to construct a stale epoch directly calls `acquireOwnership`/`new EffectExecutor` itself instead. */
export function createEffectExecutor(
  deps: ControlStoreDeps,
  task: number,
  ownerId: string,
  recordAction: (record: ActionRecord) => void = writeAction
): EffectExecutor {
  const acquired = acquireOwnership(deps, task, ownerId)
  if (!acquired.acquired) {
    throw new Error(
      `effects: could not acquire a control-store epoch for task ${task} — epoch ${acquired.currentEpoch} is currently held by ${acquired.currentOwnerId ?? 'unknown'}`
    )
  }
  return new EffectExecutor(deps, task, acquired.epoch, recordAction)
}
