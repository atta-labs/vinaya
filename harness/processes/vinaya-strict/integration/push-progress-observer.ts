#!/usr/bin/env node
/**
 * The progress observer (`vinaya-push-progress-observer`): a separate process the version-2 driver starts before
 * each push, round of tests or explicit-command run, since the driver's own pushes run inside the broker's synchronous
 * effect poster and no timer of the driver's can run during them. It tails the reserved progress directory into the
 * task's driver log as ordinary loop lines (`push-progress.ts`'s `ProgressReader`), writes each test run's 60-second
 * line, records every one of those moments in the run's Log, and exits on TERM after a last read, or by itself once the
 * driver that started it is gone.
 *
 * Arguments: `<progress dir> <driver log path> <driver pid>`, all from the driver that spawned it. It only reads the
 * directory and appends narration to the driver log and to the run's Log.
 */
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { ChangePushProgress } from '@attalabs/vinaya-log-sdk/writer'

/** How often the directory is read. */
const POLL_MS = 200

/** A safety net: an observer never outlives this, whatever happened to its driver. */
const MAX_LIFETIME_MS = 3 * 60 * 60 * 1000

type RecordProgress = (progress: ChangePushProgress) => void

export async function observePushProgress(argv: readonly string[]): Promise<void> {
  const [dir, logPath, parentArg] = argv
  const parent = Number(parentArg)
  if (!dir || !logPath || !Number.isInteger(parent) || parent <= 0) return

  // A signal during imports still gets a final read.
  let terminated = false
  let finishNow: (() => void) | undefined
  const onSignal = () => {
    terminated = true
    finishNow?.()
  }
  process.on('SIGTERM', onSignal)
  process.on('SIGINT', onSignal)
  process.on('SIGHUP', onSignal)

  const { installProcess } = await import('@harness/kernel/dev-process-socket/contract/install-process.js')
  const { vinayaProcessIntegration } = await import('./process/process-integration.js')
  const { appendLoopLogLine } = await import('@harness/kernel/log/client/loop-log-append.js')
  const { ProgressReader } = await import('@harness/kernel/gates/ring0-hooks/pre-push/push-progress.js')
  installProcess(vinayaProcessIntegration, ['config'])

  // The observer inherits the Engine's run id and local-copy settings. Without a run id it only narrates.
  let openRecorder: (() => RecordProgress | undefined) | undefined
  if (process.env.VINAYA_RUN_ID) {
    try {
      const { runRecorder } = await import('@harness/kernel/log/run-recorder.js')
      openRecorder = () => runRecorder().handle()?.change.pushProgress
    } catch {
      // The driver-log copy is available even when the recorder cannot load.
    }
  }
  const pushId = randomUUID()
  let record: RecordProgress | undefined
  let unrecorded: ChangePushProgress[] = []
  // Each pass writes its driver-log lines first and its records after, so opening the Log never holds a line back.
  function recordPass(): void {
    const moments = unrecorded
    unrecorded = []
    if (moments.length === 0) return
    record ??= openRecorder?.()
    if (record === undefined) openRecorder = undefined
    for (const moment of moments) record?.({ ...moment, pushId })
  }
  const reader = new ProgressReader(
    dir,
    (line, at) => appendLoopLogLine(logPath, `${new Date(at).toISOString()}  ${line}`),
    Date.now,
    (moment) => {
      if (openRecorder !== undefined) unrecorded.push(moment)
    }
  )
  const started = Date.now()

  function finish(): void {
    try {
      reader.close()
      recordPass()
    } catch {
      // The last read is best-effort.
    }
    process.exit(0)
  }

  const parentAlive = (): boolean => {
    if (process.ppid !== parent) return false
    try {
      process.kill(parent, 0)
      return true
    } catch {
      return false
    }
  }

  function poll(): void {
    try {
      reader.scan()
      reader.tick()
      recordPass()
    } catch {
      // A read that fails is retried on the next poll.
    }
    if (!parentAlive() || Date.now() - started > MAX_LIFETIME_MS) finish()
    setTimeout(poll, POLL_MS)
  }

  finishNow = finish
  if (terminated) finish()
  poll()
}

// The packed program also runs on Node versions without import.meta.main.
if (import.meta.main || (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))) {
  await observePushProgress(process.argv.slice(2))
}
