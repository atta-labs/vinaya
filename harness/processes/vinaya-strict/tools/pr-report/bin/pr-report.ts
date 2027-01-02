import { isEntryPoint } from '@harness/kernel/gates/checks/entry-point.js'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import {
  anyGateFailed,
  buildReport,
  DeferredEvidenceError,
  type GateRunner,
  FreshBaseUnavailableError,
  gh,
  GitCommandError,
  ghEditBody,
  groupCFailed,
  obtainFreshReportBase,
  prReportExitCode,
  replaceEvidenceBlock,
  type ReportResult,
  runReportForOpenPr,
  spliceIntoLiveBody,
  UnresolvableMergeBaseError
} from '../pr-report-engine.js'
import { runBodyChecks } from '../../task-contract/forge/forge-write'
import { completeForWriting } from '../../pull-request/linked-body'
import { isEarlierLayout } from '@harness/workflow/loops/dev-review/v2/pull-request-summary'

// Re-exported so every existing import of this command file's own path
// (`harness/processes/vinaya-strict/checks/bin/check-evidence-fresh.ts`'s `agentCommandText`/
// `extractAgentCommandLines`, `harness/processes/vinaya-strict/tools/pr-report/bin/pr-verify-evidence.ts`'s
// `buildReport`, this command's own test suite) keeps resolving unchanged —
// see `harness/processes/vinaya-strict/tools/pr-report/pr-report-engine.ts`'s own module doc.
export {
  agentCommandText,
  anyGateFailed,
  bodiesAgreeOutsideRegions,
  buildReport,
  bunTestFileArgs,
  computeGroupA,
  computeGroupC,
  DEFAULT_COMMAND_TIMEOUT_MS,
  defaultTestRunCache,
  DeferredEvidenceError,
  DivergentEvidenceAnchorError,
  extractAgentCommandLines,
  fileBackedTestRunCache,
  recordGreenTestRun,
  type GateOutcome,
  type GateRunner,
  type GateRunResult,
  GitCommandError,
  groupCFailed,
  type GroupCCommandResult,
  MissingEvidenceAnchorError,
  prReportExitCode,
  renderGroupC,
  replaceEvidenceBlock,
  type ReportResult,
  resolveCommandTimeoutMs,
  runAgentCommand,
  spliceIntoLiveBody,
  type TestRunCache,
  type TestRunCacheRecord,
  testRunCacheKey,
  testRunStateKey,
  UnresolvableMergeBaseError
} from '../pr-report-engine.js'

/**
 * `vinaya pr report` — the CLI surface over the `VINAYA:EVIDENCE` engine
 * (`harness/processes/vinaya-strict/tools/pr-report/pr-report-engine.ts`): argv
 * parsing, console I/O, and `process.exit` only. Every computation lives in
 * the engine, which the Engine's version 2 flow (`harness/processes/vinaya-strict/loops/dev-review/v2/v2-actions.ts`)
 * also calls directly, in-process — a command never calls a command
 * (`apps/cli/specs/surface.md`'s "the rule"), so the loop never shells out to
 * this file. See the engine's own module doc for the Group A/B/C model, why
 * gate running is injectable, and why `cwd` is threaded explicitly rather
 * than relying on `process.chdir()`.
 *
 * `--push <pr>` is the post-open sibling of `--write`: it fetches the PR's
 * LIVE body from the forge, splices the freshly-built block into it through
 * the same anchor resolver `--write` uses, pushes the result via `gh pr edit`,
 * then re-reads the live body and refuses (restoring the pre-edit body)
 * unless the two bodies agree outside the `VINAYA:EVIDENCE` region. The local
 * body file a Developer might still be holding is never the input — the live
 * body always is. The non-`--body-file` half of this
 * sequence is `runReportForOpenPr` (the engine), called below exactly the
 * way the driver calls it, translating its `EvidenceReportOutcome` back into
 * the same console messages and exit code this command always printed.
 *
 * `--push <n> --body-file <path>` is a narrower, separate mode, not the
 * routine one: `--body-file` names a local file that IS the whole body —
 * `VINAYA:EVIDENCE` is regenerated fresh against it (never trusting a stale copy
 * the file itself carries) and the file's own content is written to the forge
 * verbatim, replacing the live body outright, rather than fetching-and-splicing
 * into whatever the forge currently holds. This exists for the one legitimate
 * case a routine splice cannot cover: a section outside the generated block (a
 * Decisions bullet, most often) that only ever existed in a local draft, never
 * yet posted.
 *
 * Token use is no longer a pull-request concern at all: a dispatched turn's
 * usage is recorded as the Vinaya log's own `usage` event, and this command
 * neither collects figures nor writes a table.
 */

function git(args: string[]): string {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: process.env }).trim()
  } catch {
    return ''
  }
}

/** The longest failure line, and the room the messages share with the names: the block holds every message in full. */
const FAILURE_LINE_LIMIT = 300
const FAILURE_TEXT_LIMIT = 4000

const cut = (text: string, limit: number): string => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text)

/**
 * Names each failed check, with its messages, and each failed Test Plan command; empty when nothing failed. Every name
 * is printed: only messages are cut, each check taking an equal share of the room the names leave.
 */
function failureAccount(result: ReportResult): string {
  const line = (text: string): string => cut(text, FAILURE_LINE_LIMIT)
  const checks = result.gateOutcomes
    .filter((outcome) => anyGateFailed([outcome]))
    .map((outcome) => ({
      name: line(`check failed: ${outcome.name}`),
      messages: outcome.errors.map((error) => line(`  ${error.message.replace(/\s+/g, ' ').trim()}`)).join('\n')
    }))
  const commands = result.groupC.commands
    .filter((command) => groupCFailed({ commands: [command] }))
    .map((command) => line(`Test plan command failed: ${command.command}`))
  const names = [...checks.map((check) => check.name), ...commands].join('\n')
  const share = Math.max(0, Math.floor((FAILURE_TEXT_LIMIT - names.length) / Math.max(1, checks.length)) - 1)
  const accounts = checks.flatMap(({ name, messages }) =>
    messages === '' || share === 0 ? [name] : [name, cut(messages, share)]
  )
  return [...accounts, ...commands].join('\n')
}

const USAGE = 'Usage: vinaya-pr-report [--write <body-file> | --push <pr> [--body-file <path>]]'

/** `body` completed for a write to pull request `pr`, or the command's refusal with nothing pushed. */
async function completedOrExit(body: string, pr: string): Promise<string> {
  let title: string
  try {
    title = await gh(['pr', 'view', pr, '--json', 'title', '-q', '.title'])
  } catch (err) {
    console.error(
      `vinaya pr report: refused — could not read PR ${pr}'s title: ${err instanceof Error ? err.message : String(err)}. Nothing was pushed.`
    )
    process.exit(1)
  }
  const completed = await completeForWriting(body, title.trim())
  if (completed.ok) return completed.body
  console.error(`vinaya pr report: refused — ${completed.reason} Nothing was pushed.`)
  process.exit(1)
}

/** Converts a body of the earlier layout with the new block already in it, and sends it as one checked whole write; a refusal leaves the live body untouched. */
async function convertAndPush(
  pr: string,
  live: string,
  blockInner: string
): Promise<{ kind: 'ok' } | { kind: 'splice-refused' | 'edit-failed'; message: string }> {
  let spliced: string
  try {
    spliced = spliceIntoLiveBody(live, blockInner)
  } catch (err) {
    return { kind: 'splice-refused', message: err instanceof Error ? err.message : String(err) }
  }
  const converted = await completedOrExit(spliced, pr)
  await runBodyChecks(converted, process.env.BRANCH ?? '', Number(pr), `vinaya-pr-report --push ${pr}`)
  try {
    await ghEditBody(pr, converted)
  } catch (err) {
    const cause = err instanceof Error ? err.message : String(err)
    return {
      kind: 'edit-failed',
      message: `vinaya pr report: refused — \`gh pr edit ${pr}\` failed: ${cause}. Nothing was pushed.`
    }
  }
  return { kind: 'ok' }
}

export async function prReportCommand(args: string[], testOverrides?: { gateRunner?: GateRunner }): Promise<void> {
  const writeIdx = args.indexOf('--write')
  const writePath = writeIdx !== -1 ? args[writeIdx + 1] : undefined
  const pushIdx = args.indexOf('--push')
  const pushPr = pushIdx !== -1 ? args[pushIdx + 1] : undefined
  // `--body-file <path>` names the
  // local file that IS the whole body source for this push — every byte of
  // it, not only the freshly regenerated VINAYA:EVIDENCE block, reaches the
  // forge (`replaceEvidenceBlock`, the SAME composer `--write` alone already
  // uses). Valid only alongside `--push`: it names what to push, and
  // `--write` alone has no forge target for it to reach.
  const bodyFileIdx = args.indexOf('--body-file')
  const bodyFilePath = bodyFileIdx !== -1 ? args[bodyFileIdx + 1] : undefined
  if (writeIdx !== -1 && !writePath) {
    console.error(USAGE)
    process.exit(2)
  }
  if (pushIdx !== -1 && !pushPr) {
    console.error(USAGE)
    process.exit(2)
  }
  if (pushPr && !/^\d+$/.test(pushPr)) {
    // Catches a flag value swallowed as the PR number (e.g. a stray
    // `--body-file` with no path) before it ever reaches `gh pr view`,
    // which would otherwise surface as an opaque forge error instead of a
    // clean usage refusal.
    console.error(`vinaya pr report: refused — \`--push ${pushPr}\` is not a PR number.\n${USAGE}`)
    process.exit(2)
  }
  if (writePath && pushPr) {
    console.error(`vinaya pr report: refused — --write and --push are mutually exclusive.\n${USAGE}`)
    process.exit(2)
  }
  if (bodyFileIdx !== -1 && !bodyFilePath) {
    console.error(USAGE)
    process.exit(2)
  }
  if (bodyFilePath && !pushPr) {
    console.error(`vinaya pr report: refused — --body-file only applies alongside --push.\n${USAGE}`)
    process.exit(2)
  }
  if (bodyFilePath && !existsSync(bodyFilePath)) {
    console.error(`vinaya pr report: refused — --body-file ${bodyFilePath} does not exist.\n${USAGE}`)
    process.exit(2)
  }

  // `--push` fetches the LIVE body up front — it is the input the splice
  // targets, never a local file — and exports it (with PR_NUMBER and BRANCH)
  // before the gate run below, so Group B's own `evidence-fresh` check
  // actually compares against this PR's real state instead of silently
  // skipping for want of `PR_NUMBER` (the gap the manual sequence this
  // command replaces left open — see `harness/processes/vinaya-strict/executing/developer/doctrine.md`).
  let preEditBody: string | undefined
  if (pushPr) {
    try {
      preEditBody = await gh(['pr', 'view', pushPr, '--json', 'body', '-q', '.body'])
    } catch (err) {
      console.error(
        `vinaya pr report: refused — could not fetch PR ${pushPr}'s live body: ${err instanceof Error ? err.message : String(err)}`
      )
      process.exit(1)
    }
    process.env.PR_BODY = preEditBody
    process.env.PR_NUMBER = pushPr
    process.env.BRANCH = git(['rev-parse', '--abbrev-ref', 'HEAD'])
  }

  // `--body-file` names the actual source this push grades and
  // sends — never the stale live body fetched just above, which exists
  // here only so the live-splice branch (no `--body-file`) has something to
  // splice into.
  let bodyFileSource = bodyFilePath !== undefined ? readFileSync(bodyFilePath, 'utf8') : undefined
  // A whole body pushed from a file is completed like any other write, before a gate grades it or `gh` receives it.
  if (pushPr && bodyFileSource !== undefined) bodyFileSource = await completedOrExit(bodyFileSource, pushPr)
  if (bodyFileSource !== undefined) {
    process.env.PR_BODY = bodyFileSource
  }

  // Read BEFORE `buildReport()`, not after: Group C extracts its command
  // list from the body it is given, and the `--write` local draft is the
  // one body this command can read for that purpose before its own write
  // happens. `--push` already has `preEditBody`; the stdout-only path (no
  // flag) falls back to `buildReport`'s own `PR_BODY` env default.
  const existingForWrite =
    writePath === undefined ? undefined : existsSync(writePath) ? readFileSync(writePath, 'utf8') : ''

  // `--write` forwards the drafted body and branch to Group B the same way
  // `--push` does above — set right before the gate run, so `runRealGates`'s
  // `env: { ...process.env }` spread (read at call time, not construction
  // time) picks these up. No `PR_NUMBER`: there is no pull request yet, and
  // a `requiresOpenPr` check must keep skipping honestly rather than reading
  // a fake number.
  if (writePath !== undefined) {
    process.env.PR_BODY = existingForWrite
    process.env.BRANCH = git(['rev-parse', '--abbrev-ref', 'HEAD'])
  }

  const gradedBodySource =
    bodyFileSource !== undefined ? 'push-from-file' : pushPr ? 'push' : writePath !== undefined ? 'write' : 'ambient'

  let result: ReportResult
  try {
    // One freshly verified comparison for the whole report, read once here and passed down explicitly.
    const base = await obtainFreshReportBase()
    result = await buildReport({
      body: bodyFileSource ?? preEditBody ?? existingForWrite,
      gradedBodySource,
      gateRunner: testOverrides?.gateRunner,
      ...(base ? { base } : {})
    })
  } catch (err) {
    if (
      err instanceof UnresolvableMergeBaseError ||
      err instanceof FreshBaseUnavailableError ||
      err instanceof GitCommandError ||
      err instanceof DeferredEvidenceError
    ) {
      // Refuse — write nothing, print nothing that looks like a block.
      // See that class's doc comment: an unresolvable base is an
      // infrastructure failure, and writing an empty Group A here would
      // silently claim "verified: no changes" for "never verified anything."
      console.error(`vinaya pr report: refused — ${err.message}`)
      process.exit(1)
    }
    throw err
  }

  // `harness/processes/vinaya-strict/executing/developer/doctrine.md` makes this command's exit code the
  // Developer's pre-open verification run, and states that a red gate still
  // writes the block and exits non-zero — the failure is reported, never
  // papered over by withholding evidence.
  if (pushPr && bodyFileSource !== undefined) {
    // The whole local body — every byte of it, never only the
    // regenerated block — replaces the live body outright. `replaceEvidenceBlock`
    // is the SAME composer `--write` alone already uses (source + a freshly
    // regenerated Evidence block); the only difference here is the
    // destination (the forge, via `gh pr edit`) rather than a local file.
    const composed = replaceEvidenceBlock(bodyFileSource, result.blockInner)

    await runBodyChecks(
      composed,
      process.env.BRANCH ?? '',
      Number(pushPr),
      `vinaya-pr-report --push ${pushPr} --body-file ${bodyFilePath}`
    )

    try {
      await ghEditBody(pushPr, composed)
    } catch (err) {
      console.error(
        `vinaya pr report: refused — \`gh pr edit ${pushPr}\` failed: ${err instanceof Error ? err.message : String(err)}. Nothing was pushed.`
      )
      process.exit(1)
    }

    let postEditBody: string
    try {
      postEditBody = await gh(['pr', 'view', pushPr, '--json', 'body', '-q', '.body'])
    } catch (err) {
      console.error(
        `vinaya pr report: pushed to PR ${pushPr} but could not re-read its live body to self-verify: ${err instanceof Error ? err.message : String(err)}. Inspect PR ${pushPr} by hand — this command could not confirm the push landed cleanly.`
      )
      process.exit(1)
    }
    if (postEditBody !== composed) {
      console.error(
        `vinaya pr report: PR ${pushPr}'s live body, re-read after the push, does not byte-match what was sent — inspect it by hand (a forge-side normalisation, or a concurrent edit, may be the cause).`
      )
    }

    process.stdout.write(`Pushed the whole body from ${bodyFilePath} to PR ${pushPr}\n`)
  } else if (pushPr) {
    // A region-only write never converts a body of the earlier layout: such a body goes as one whole write.
    const outcome = isEarlierLayout(preEditBody as string)
      ? await convertAndPush(pushPr, preEditBody as string, result.blockInner)
      : await runReportForOpenPr(pushPr, preEditBody as string, result)
    switch (outcome.kind) {
      case 'splice-refused':
        console.error(`vinaya pr report: refused — ${outcome.message}`)
        process.exit(1)
        break
      case 'body-checks-refused':
      case 'edit-failed':
      case 'reread-failed':
      case 'drift-restore-failed':
      case 'drift-restored':
        console.error(outcome.message)
        process.exit(1)
        break
      case 'ok':
        process.stdout.write(`Pushed VINAYA:EVIDENCE block to PR ${pushPr}\n`)
        break
    }
  } else if (writePath) {
    const existing = existingForWrite ?? ''
    writeFileSync(writePath, replaceEvidenceBlock(existing, result.blockInner))
    process.stdout.write(`Wrote VINAYA:EVIDENCE block to ${writePath}\n`)
  } else {
    process.stdout.write(`${result.block}\n`)
  }

  // Standard error, and only on a failure: a caller that stops on the exit code can say what stopped it.
  if (result.gatesFailed) console.error(failureAccount(result))
  process.exit(prReportExitCode({ gatesFailed: result.gatesFailed }))
}

// Run as a program (`vinaya-pr-report`): started through the shared program entry.
if (isEntryPoint(import.meta.url, 'pr-report')) {
  const { runProgram } = await import('../../program-entry.js')
  await runProgram('pr-report', async (argv: string[]) => {
    await prReportCommand(argv)
  })
}
