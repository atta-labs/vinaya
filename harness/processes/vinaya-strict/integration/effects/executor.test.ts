/**
 * `EffectExecutor` (Issue #552) — the Test Plan's five named behaviors:
 * intent persisted before the write, a confirmed marker found on a rerun
 * posts nothing twice, a changed payload under the same key is a new
 * identity rather than a retry, a lost acknowledgement reconciles against
 * the remote (confirmed / absent / ambiguous) instead of blindly retrying,
 * and a stale owner is refused.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  acquireOwnership,
  type ControlStoreDeps,
  defaultControlStoreDeps,
  readEffect,
  StaleEpochWriteError,
  writeEffect
} from '@harness/kernel/connectors/checkpoint/control-store/index'
import {
  createEffectExecutor,
  EffectExecutor,
  EffectRetryRefusedError,
  type EffectReconcileResult,
  sha256Hex
} from '@harness/kernel/effects/effects'
import type { ActionRecord } from '@harness/kernel/log/outside-log'
import { isolatedLocalCopy } from '../log/client/local-copy-fixture'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import { postTaskComment, reconcileTaskComment } from '@harness/workflow/tools/task-contract/forge/task-tracker'

let dir: string
let deps: ControlStoreDeps

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'effects-executor-test-'))
  deps = defaultControlStoreDeps(() => dir)
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const neverReconcile = (): EffectReconcileResult => {
  throw new Error('reconcile should not be called for a fresh key')
}

function executorFor(task: number, ownerId = 'owner-a'): EffectExecutor {
  const acquired = acquireOwnership(deps, task, ownerId)
  if (!acquired.acquired) throw new Error('test setup: could not acquire a control-store epoch')
  return new EffectExecutor(deps, task, acquired.epoch)
}

describe('asynchronous task comment effects', () => {
  it('refuses a verified record that holds no url, without posting again', async () => {
    const identity = {
      operation: 'issue-comment',
      target: 'issue:1',
      inputVersion: 1,
      payloadDigest: sha256Hex('body')
    }
    const acquired = acquireOwnership(deps, 1, 'owner-a')
    if (!acquired.acquired) throw new Error('test setup: could not acquire a control-store epoch')
    writeEffect(deps, 1, acquired.epoch, 'pause', {
      ...identity,
      status: 'verified',
      recordedAt: new Date().toISOString()
    })
    await expect(
      new EffectExecutor(deps, 1, acquired.epoch).executeAsync({
        key: 'pause',
        identity,
        poster: async () => {
          throw new Error('must not post again')
        },
        reconcile: async () => ({ outcome: 'absent' })
      })
    ).rejects.toThrow('with no url')
  })

  it('records intent, then recovers a lost response after restart without reposting', async () => {
    const tracker = createMemoryTracker({ user: 'ada' })
    const { ref } = await tracker.createTask({ title: 'A task' })
    const source = async () => tracker
    const bytes = '<!-- marker -->\nbody\r\n\n'
    const identity = { operation: 'issue-comment', target: ref, inputVersion: 1, payloadDigest: sha256Hex(bytes) }
    const executor = executorFor(1)
    const reconcile = reconcileTaskComment(ref, async () => ['Ada'], source)
    const key = 'comment'
    await expect(
      executor.executeAsync({
        key,
        identity,
        reconcile,
        poster: async () => {
          expect(readEffect(deps, 1, key)).toMatchObject({ status: 'ok', value: { status: 'started' } })
          await postTaskComment(ref, '<!-- marker -->', 'body\r\n', source)
          throw new Error('response lost')
        }
      })
    ).rejects.toThrow('response lost')
    const comments = await tracker.listComments(ref)
    expect(comments.map((comment) => comment.body)).toEqual([bytes])
    const recovered = await executorFor(1, 'restarted').executeAsync({
      key,
      identity,
      reconcile,
      poster: async () => {
        throw new Error('must not post again')
      }
    })
    expect(comments[0]?.url).toBe(recovered)
    expect(await tracker.listComments(ref)).toEqual(comments)
  })

  it('lets another writer acquire the task store while a post waits and fences the stale completion', async () => {
    const identity = {
      operation: 'issue-comment',
      target: 'issue:1',
      inputVersion: 1,
      payloadDigest: sha256Hex('body')
    }
    let finish!: (url: string) => void
    const post = new Promise<string>((resolve) => {
      finish = resolve
    })
    const pending = executorFor(1).executeAsync({
      key: 'pause',
      identity,
      poster: () => post,
      reconcile: async () => ({ outcome: 'absent' })
    })
    executorFor(1, 'other-writer').execute({
      key: 'independent',
      identity: { ...identity, operation: 'pr-comment', target: 'pr:2' },
      poster: () => 'other URL',
      reconcile: neverReconcile
    })
    finish('pause URL')
    await expect(pending).rejects.toBeInstanceOf(StaleEpochWriteError)
    expect(readEffect(deps, 1, 'pause')).toMatchObject({ status: 'ok', value: { status: 'started' } })
  })
})

describe('EffectExecutor', () => {
  it('persists the effect intent through the control store before the poster is ever called (O1)', () => {
    const executor = createEffectExecutor(deps, 1, 'owner-a')
    let sawStartedBeforePost = false
    const url = executor.execute({
      key: 'k1',
      identity: { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') },
      poster: () => {
        const mid = readEffect(deps, 1, 'k1')
        sawStartedBeforePost = mid.status === 'ok' && mid.value.status === 'started'
        return 'https://example.com/comment/1'
      },
      reconcile: neverReconcile
    })
    expect(sawStartedBeforePost).toBe(true)
    expect(url).toBe('https://example.com/comment/1')
    expect(readEffect(deps, 1, 'k1')).toMatchObject({ status: 'ok', value: { status: 'verified', url } })
  })

  it('a marker already verified is found on a rerun and returns without reposting (marker found → no repeat)', () => {
    const executor = createEffectExecutor(deps, 1, 'owner-a')
    let posts = 0
    const identity = { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') }
    const run = () =>
      executor.execute({
        key: 'k1',
        identity,
        poster: () => {
          posts++
          return 'https://example.com/comment/1'
        },
        reconcile: neverReconcile
      })

    const first = run()
    const second = run()
    expect(posts).toBe(1)
    expect(second).toBe(first)
  })

  it('a changed payload under the same key is treated as a new identity, not a retry of the old one (changed payload → new identity)', () => {
    const executor = createEffectExecutor(deps, 1, 'owner-a')
    let posts = 0
    const poster = () => {
      posts++
      return `https://example.com/comment/${posts}`
    }
    const first = executor.execute({
      key: 'k1',
      identity: { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body v1') },
      poster,
      reconcile: neverReconcile
    })
    const second = executor.execute({
      key: 'k1',
      identity: { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body v2') },
      poster,
      reconcile: neverReconcile
    })
    expect(posts).toBe(2)
    expect(second).not.toBe(first)
    expect(readEffect(deps, 1, 'k1')).toMatchObject({
      status: 'ok',
      value: { status: 'verified', url: second, payloadDigest: sha256Hex('body v2') }
    })
  })

  it('a wrong target under the same key, operation, inputVersion and payloadDigest is treated as a new identity, not a retry of the old one (O3: wrong-target)', () => {
    // Every OTHER field held fixed — only `target` differs — proves the
    // executor's own `sameIdentity` compares `target` too, not only
    // `payloadDigest`: a marker recorded against one PR/Issue must never be
    // read as evidence for a different one (`reconcileGhComment`'s own
    // `ref` binding depends on this never happening — see its unit tests in
    // `forge-write.test.ts`).
    const executor = createEffectExecutor(deps, 1, 'owner-a')
    let posts = 0
    const poster = () => {
      posts++
      return `https://example.com/comment/${posts}`
    }
    const first = executor.execute({
      key: 'k1',
      identity: { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') },
      poster,
      reconcile: neverReconcile
    })
    const second = executor.execute({
      key: 'k1',
      identity: { operation: 'pr-comment', target: 'pr:2', inputVersion: 1, payloadDigest: sha256Hex('body') },
      poster,
      reconcile: neverReconcile
    })
    expect(posts).toBe(2)
    expect(second).not.toBe(first)
    expect(readEffect(deps, 1, 'k1')).toMatchObject({
      status: 'ok',
      value: { status: 'verified', url: second, target: 'pr:2' }
    })
  })

  it('a lost acknowledgement whose remote read is ambiguous stays uncertain and refuses every later retry (lost ack → uncertain)', () => {
    const task = 1
    const key = 'k1'
    const identity = { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') }
    const executor = executorFor(task)

    // Simulate a crash between the forge accepting the write and the local
    // confirmation landing: the poster itself throws, so `postAndRecord`
    // persisted the 'started' intent but never reached the 'verified' write.
    expect(() =>
      executor.execute({
        key,
        identity,
        poster: () => {
          throw new Error('simulated crash after the forge accepted the write')
        },
        reconcile: neverReconcile
      })
    ).toThrow('simulated crash')
    expect(readEffect(deps, task, key)).toMatchObject({ status: 'ok', value: { status: 'started' } })

    // Recovery reconciles — the remote read itself failed, so the outcome
    // cannot be told apart from a genuine post: stays uncertain, refused.
    expect(() =>
      executor.execute({
        key,
        identity,
        poster: () => {
          throw new Error('poster must not be called while reconciling')
        },
        reconcile: () => ({ outcome: 'ambiguous', reason: 'gh unreachable' })
      })
    ).toThrow(EffectRetryRefusedError)
    expect(readEffect(deps, task, key)).toMatchObject({ status: 'ok', value: { status: 'uncertain' } })

    // Once uncertain, a later attempt is refused again without ever
    // consulting `reconcile` a second time — never blindly replayed.
    expect(() =>
      executor.execute({
        key,
        identity,
        poster: () => {
          throw new Error('poster must not be called')
        },
        reconcile: () => {
          throw new Error('reconcile must not be called once uncertain')
        }
      })
    ).toThrow(EffectRetryRefusedError)
  })

  it('reconcileRetry (round 2/round 4 review, MAJOR): an ambiguous reconcile is retried with backoff before the record is marked uncertain, never on the first read alone', () => {
    const task = 1
    const key = 'k1'
    const identity = { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') }
    const executor = executorFor(task)

    // Crash mid-post — the SAME setup the pre-fix "lost ack → uncertain"
    // test above uses.
    expect(() =>
      executor.execute({
        key,
        identity,
        poster: () => {
          throw new Error('simulated crash')
        },
        reconcile: neverReconcile
      })
    ).toThrow('simulated crash')

    // Resume attempted while the remote is STILL unreachable — every
    // reconcile read comes back ambiguous. Without `reconcileRetry` this
    // used to refuse on the very first read; with it, the read is retried
    // up to `attempts` times (a real backoff duration would be `attempts-1`
    // sleeps — asserted via the injected `sleep`, never actually waited).
    let reconcileCalls = 0
    const sleeps: number[] = []
    let reportedAttempts = 0
    expect(() =>
      executor.execute({
        key,
        identity,
        poster: () => {
          throw new Error('poster must not be called while reconciling')
        },
        reconcile: () => {
          reconcileCalls++
          return { outcome: 'ambiguous', reason: 'gh still unreachable' }
        },
        reconcileRetry: {
          attempts: 3,
          backoffMs: 1000,
          sleep: (ms) => sleeps.push(ms),
          onAttempts: (n) => {
            reportedAttempts = n
          }
        }
      })
    ).toThrow(EffectRetryRefusedError)
    expect(reconcileCalls).toBe(3)
    expect(sleeps).toEqual([1000, 2000])
    expect(reportedAttempts).toBe(3)
    expect(readEffect(deps, task, key)).toMatchObject({ status: 'ok', value: { status: 'uncertain' } })
  })

  it('reconcileRetry: the remote recovering on a later attempt completes the interrupted post without exhausting the bound', () => {
    const task = 1
    const key = 'k1'
    const identity = { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') }
    const executor = executorFor(task)

    expect(() =>
      executor.execute({
        key,
        identity,
        poster: () => {
          throw new Error('crash')
        },
        reconcile: neverReconcile
      })
    ).toThrow('crash')

    let reconcileCalls = 0
    let posts = 0
    let reportedAttempts = 0
    const url = executor.execute({
      key,
      identity,
      poster: () => {
        posts++
        return 'https://example.com/comment/recovered'
      },
      reconcile: () => {
        reconcileCalls++
        // Ambiguous the first two reads (network still recovering), absent
        // on the third — genuinely gone, safe to complete the post.
        return reconcileCalls < 3 ? { outcome: 'ambiguous', reason: 'still unreachable' } : { outcome: 'absent' }
      },
      reconcileRetry: {
        attempts: 5,
        backoffMs: 1000,
        sleep: () => {},
        onAttempts: (n) => {
          reportedAttempts = n
        }
      }
    })
    expect(reconcileCalls).toBe(3)
    expect(posts).toBe(1)
    expect(url).toBe('https://example.com/comment/recovered')
    // Stops retrying the instant the outcome resolves — never rides out the
    // full bound once the remote answers.
    expect(reportedAttempts).toBe(3)
  })

  it('a lost acknowledgement whose remote read confirms genuine absence completes the interrupted post', () => {
    const task = 1
    const key = 'k1'
    const identity = { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') }
    const executor = executorFor(task)

    expect(() =>
      executor.execute({
        key,
        identity,
        poster: () => {
          throw new Error('crash')
        },
        reconcile: neverReconcile
      })
    ).toThrow('crash')

    let posts = 0
    const url = executor.execute({
      key,
      identity,
      poster: () => {
        posts++
        return 'https://example.com/comment/recovered'
      },
      reconcile: () => ({ outcome: 'absent' })
    })
    expect(posts).toBe(1)
    expect(url).toBe('https://example.com/comment/recovered')
  })

  it('a lost acknowledgement whose remote read confirms the write already landed returns its url, never reposting', () => {
    const task = 1
    const key = 'k1'
    const identity = { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') }
    const executor = executorFor(task)

    expect(() =>
      executor.execute({
        key,
        identity,
        poster: () => {
          throw new Error('crash')
        },
        reconcile: neverReconcile
      })
    ).toThrow('crash')

    let posts = 0
    const url = executor.execute({
      key,
      identity,
      poster: () => {
        posts++
        return 'should-not-be-called'
      },
      reconcile: () => ({ outcome: 'confirmed', url: 'https://example.com/comment/already-there' })
    })
    expect(posts).toBe(0)
    expect(url).toBe('https://example.com/comment/already-there')
  })

  it("refuses a write once the caller no longer holds the task's current control-store epoch (stale owner refused)", () => {
    const task = 1
    const stale = executorFor(task, 'owner-a')

    // A second owner takes over — the first executor's own epoch is now stale.
    const second = acquireOwnership(deps, task, 'owner-b')
    expect(second.acquired).toBe(true)

    expect(() =>
      stale.execute({
        key: 'k1',
        identity: { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') },
        poster: () => 'https://example.com/comment/1',
        reconcile: neverReconcile
      })
    ).toThrow(StaleEpochWriteError)
  })

  it('refuses rather than guesses when the existing record is corrupt, never silently treating it as absent', () => {
    const task = 1
    const executor = executorFor(task)
    // Write directly through the store's own write path, then corrupt it —
    // this executor never produces malformed JSON itself; a corrupt record
    // models external tampering or a torn write from something else.
    executor.execute({
      key: 'k1',
      identity: { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') },
      poster: () => 'https://example.com/comment/1',
      reconcile: neverReconcile
    })
    writeFileSync(join(dir, '1', 'control', 'effect', 'k1.json'), 'not json', 'utf8')

    expect(() =>
      executor.execute({
        key: 'k1',
        identity: { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') },
        poster: () => {
          throw new Error('poster must not be called over a corrupt record')
        },
        reconcile: neverReconcile
      })
    ).toThrow(EffectRetryRefusedError)
  })
})

/**
 * task-log-v1 task 6 (O1): the `effect` log family's write outcome: ONE
 * `verified` event per execute call, carrying its final outcome (`success`,
 * `failure` or `uncertain`) — never a separate `attempted` or `observed`
 * line, and a replay that performed no new write records its own one. `effect_id` is the control-store
 * `key` itself, held fixed across every event in one test (O3: idempotent
 * observation identities).
 */
describe('EffectExecutor — effect log events (task-log-v1 task 6, O1/O3)', () => {
  function loggingExecutor(task: number, ownerId = 'owner-a'): { executor: EffectExecutor; events: ActionRecord[] } {
    const events: ActionRecord[] = []
    const acquired = acquireOwnership(deps, task, ownerId)
    if (!acquired.acquired) throw new Error('test setup: could not acquire a control-store epoch')
    return { executor: new EffectExecutor(deps, task, acquired.epoch, (e) => events.push(e)), events }
  }

  it('emits one action record, success, for a fresh write, naming the operation and its target', () => {
    const { executor, events } = loggingExecutor(1)
    executor.execute({
      key: 'k1',
      identity: { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') },
      poster: () => 'https://example.com/comment/1',
      reconcile: neverReconcile
    })
    expect(events).toHaveLength(1)
    expect((events[0] as ActionRecord).action).toBe('pr-comment')
    expect((events[0] as ActionRecord).result).toBe('success')
  })

  it('an idempotent replay of an already-verified write emits one verified(success) observation of its own', () => {
    const { executor, events } = loggingExecutor(1)
    const identity = { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') }
    executor.execute({ key: 'k1', identity, poster: () => 'https://example.com/comment/1', reconcile: neverReconcile })
    events.length = 0
    executor.execute({
      key: 'k1',
      identity,
      poster: () => {
        throw new Error('poster must not be called on an idempotent replay')
      },
      reconcile: neverReconcile
    })
    expect(events).toHaveLength(1)
    expect((events[0] as ActionRecord).action).toBe('pr-comment')
  })

  it('a poster failure emits one verified(failure) event and rethrows', () => {
    const { executor, events } = loggingExecutor(1)
    expect(() =>
      executor.execute({
        key: 'k1',
        identity: { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') },
        poster: () => {
          throw new Error('simulated crash')
        },
        reconcile: neverReconcile
      })
    ).toThrow('simulated crash')
    expect(events).toHaveLength(1)
    expect((events[0] as ActionRecord).result).toBe('failure')
  })

  it('a lost acknowledgement that reconciles ambiguous emits verified(uncertain), visible rather than silently dropped (O3: visible gaps)', () => {
    const { executor, events } = loggingExecutor(1)
    const identity = { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') }
    expect(() =>
      executor.execute({
        key: 'k1',
        identity,
        poster: () => {
          throw new Error('crash')
        },
        reconcile: neverReconcile
      })
    ).toThrow('crash')
    events.length = 0
    expect(() =>
      executor.execute({
        key: 'k1',
        identity,
        poster: () => {
          throw new Error('poster must not be called while reconciling')
        },
        reconcile: () => ({ outcome: 'ambiguous', reason: 'gh unreachable' })
      })
    ).toThrow(EffectRetryRefusedError)
    expect(events).toHaveLength(1)
    expect((events[0] as ActionRecord).result).toBe('uncertain')
    expect((events[0] as ActionRecord).action).toBe('pr-comment')
  })

  it('a reconciliation confirming the write already landed emits one verified(success)', () => {
    const { executor, events } = loggingExecutor(1)
    const identity = { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') }
    expect(() =>
      executor.execute({
        key: 'k1',
        identity,
        poster: () => {
          throw new Error('crash')
        },
        reconcile: neverReconcile
      })
    ).toThrow('crash')
    events.length = 0
    executor.execute({
      key: 'k1',
      identity,
      poster: () => 'should-not-be-called',
      reconcile: () => ({ outcome: 'confirmed', url: 'https://example.com/comment/already-there' })
    })
    expect(events).toHaveLength(1)
    expect((events[0] as ActionRecord).result).toBe('success')
  })

  it('a corrupt existing record emits verified(uncertain), the SAME line the ambiguous-reconciliation branch emits, before refusing (round 2 review, MAJOR)', () => {
    const { executor, events } = loggingExecutor(1)
    executor.execute({
      key: 'k1',
      identity: { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') },
      poster: () => 'https://example.com/comment/1',
      reconcile: neverReconcile
    })
    writeFileSync(join(dir, '1', 'control', 'effect', 'k1.json'), 'not json', 'utf8')
    events.length = 0
    expect(() =>
      executor.execute({
        key: 'k1',
        identity: { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') },
        poster: () => {
          throw new Error('poster must not be called over a corrupt record')
        },
        reconcile: neverReconcile
      })
    ).toThrow(EffectRetryRefusedError)
    expect(events).toHaveLength(1)
    expect((events[0] as ActionRecord).result).toBe('uncertain')
    expect((events[0] as ActionRecord).action).toBe('pr-comment')
  })

  it("writes one action.verified to the run's local copy — and no earlier-format effect event (O1, O4)", () => {
    const copy = isolatedLocalCopy()
    try {
      const executor = createEffectExecutor(deps, 1, 'owner-copy')
      executor.execute({
        key: 'k-copy',
        identity: { operation: 'pr-comment', target: 'pr:1', inputVersion: 1, payloadDigest: sha256Hex('body') },
        poster: () => 'https://example.com/comment/1',
        reconcile: neverReconcile
      })
      const written = copy.events().filter((e) => e.name.startsWith('vinaya.action.'))
      expect(written.map((e) => e.name)).toEqual(['vinaya.action.verified'])
      expect(written[0]?.attributes).toMatchObject({
        'vinaya.outside.action': 'pr-comment',
        'vinaya.outside.target': 'pr:1',
        'vinaya.result': 'success'
      })
      expect(copy.earlierFormatFiles()).toEqual([])
    } finally {
      copy.restore()
    }
  })
})
