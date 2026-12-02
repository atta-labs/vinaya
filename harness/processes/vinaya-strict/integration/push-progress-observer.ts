#!/usr/bin/env node
/**
 * The progress observer (`vinaya-push-progress-observer`): a separate process the version-2 driver starts before
 * each push or explicit-command run, since the driver's own pushes run inside the broker's synchronous effect poster
 * and no timer of the driver's can run during them. It tails the reserved progress directory into the task's driver
 * log as ordinary loop lines (`push-progress.ts`'s `ProgressReader`), writes each test run's 60-second line, and
 * exits on TERM after a last read, or by itself once the driver that started it is gone.
 *
 * Arguments: `<progress dir> <driver log path> <driver pid>`, all from the driver that spawned it. It only reads the
 * directory and appends narration to the driver log and selected-test moments to the run's Log.
 */
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { ChangePushProgress } from '@attalabs/vinaya-log-sdk'
import type { TestRunMoment } from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress.js'

/** How often the directory is read. */
const POLL_MS = 200

/** A safety net: an observer never outlives this, whatever happened to its driver. */
const MAX_LIFETIME_MS = 3 * 60 * 60 * 1000

const PROGRESS_STEPS = 10
const NAMED_FAILURE_LIMIT = 8

type RecordProgress = (progress: ChangePushProgress) => void

/** One observer follows one push. Keep its start and end, up to ten progress updates and eight named failures. */
function selectMoments(pushId: string, record: RecordProgress): RecordProgress {
  let step = 0
  let failures = 0
  return (event) => {
    if (event.moment === 'progress') {
      if (!event.total || event.total < 1) return
      const next = Math.min(PROGRESS_STEPS, Math.floor(((event.done ?? 0) * PROGRESS_STEPS) / event.total))
      if (next <= step) return
      step = next
    } else if (event.moment === 'file_failed') {
      if (failures >= NAMED_FAILURE_LIMIT) return
      failures += 1
    }
    record({ ...event, pushId })
  }
}

export async function observePushProgress(argv: readonly string[], recordProgress?: RecordProgress): Promise<void> {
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
  if (recordProgress) openRecorder = () => recordProgress
  else if (process.env.VINAYA_RUN_ID) {
    try {
      const { runRecorder } = await import('@harness/kernel/log/run-recorder.js')
      openRecorder = () => runRecorder().handle()?.change.pushProgress
    } catch {
      // The driver-log copy is available even when the recorder cannot load.
    }
  }
  const pushId = randomUUID()
  let selectedStream: string | undefined
  let record: RecordProgress | undefined
  const observe = ({ stream, selectedPush, ...event }: TestRunMoment): void => {
    if (!selectedPush) return
    if (event.moment === 'started' && selectedStream === undefined) {
      selectedStream = stream
      const write = openRecorder?.()
      if (write) record = selectMoments(pushId, write)
    }
    if (stream === selectedStream) record?.(event)
  }
  const reader = new ProgressReader(
    dir,
    (line, pushStream) => {
      // The driver log keeps its text. The timestamp's metadata identifies the push for the follow view.
      const meta = record && pushStream === selectedStream ? ` [push=${pushId}]` : ''
      appendLoopLogLine(logPath, `${new Date().toISOString()}${meta}  ${line}`)
    },
    Date.now,
    openRecorder ? observe : undefined
  )
  const started = Date.now()

  function finish(): void {
    try {
      reader.close()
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
