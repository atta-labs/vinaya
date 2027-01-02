#!/usr/bin/env node

import './lib/quiet-sqlite-warning.js'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { printJson } from '@harness/kernel/effects/envelope.js'
import { ensureGhOnPath } from '@harness/kernel/adapters/code-host/github/gh-path.js'
import {
  assertCommandSettings,
  installServices,
  loadBunCheck,
  loadGateTrigger,
  newestProposals,
  planSettingChange,
  readBatchStatus,
  loadRulingRecord,
  readSettings,
  registerOperationRecord,
  runBatch,
  runBuild,
  runCouncil,
  runFindingsJudge,
  runLessons,
  runPause,
  runTaskContinue,
  runVibeCheck,
  runVibeReview,
  runVibeShip
} from '@harness/workflow/integration/cli-services.js'
import { preflight } from './lib/command-args.js'
import { printGroupHelp, printHelp } from './lib/output.js'
import { packageRoot } from './lib/package-root.js'
import { resolveAuthorRepoSourceEntry } from '@harness/workflow/tools/self-host.js'

// Each command's module loads only when that command runs, so a run, and a test that runs one command, reads
// no other command's code.
const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Inside the author repository the tree is the CLI: an installed `vinaya`
 * re-executes `<toplevel>/apps/cli/src/index.ts` under `bun`, with the same
 * argv/env/stdio, so the checkout's own doctrine and its own CLI are governed
 * by the same tree (mirrors `resolveDoctrineRoot()`'s tree-first resolution).
 * `resolveAuthorRepoSourceEntry` carries the detection
 * (including the self-guard against a re-executed process deferring to
 * itself); this function carries only the process concerns the detection
 * can't be unit-tested through: the escape hatch, the CI guard, the `bun`
 * PATH check, the one stderr line, and the re-exec itself.
 */
function maybeDeferToAuthorRepoSource(): void {
  if (process.env.VINAYA_NO_DEFER === '1') return
  if (process.env.GITHUB_ACTIONS) return

  const sourceEntry = resolveAuthorRepoSourceEntry(packageRoot(import.meta.url))
  if (!sourceEntry) return

  const bunCheck = spawnSync('bun', ['--version'], { stdio: 'ignore' })
  if (bunCheck.error || bunCheck.status !== 0) {
    process.stderr.write(
      `vinaya: author repo detected, but 'bun' is not on PATH — running the installed build instead of ${sourceEntry}\n`
    )
    return
  }

  process.stderr.write(`vinaya: deferring to source at ${sourceEntry}\n`)
  const result = spawnSync('bun', [sourceEntry, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: process.env
  })
  // A signal-terminated child reports `status: null` with `signal` set —
  // collapsing that to a fixed exit code would be a different exit than the
  // child actually had (a code-review finding). Re-raising the same
  // signal on this process is the closest a re-exec can get to reproducing
  // it without a real `execve`.
  if (result.signal) {
    process.kill(process.pid, result.signal)
    return
  }
  process.exit(result.status ?? 1)
}

// Before ANY command runs, and before the author-repo re-exec below (which
// passes `env: process.env` to its child), make `gh` reachable when the
// launching PATH lacked its install folder — so every `gh`-by-name call site,
// in this process and in every child it spawns, resolves it.
ensureGhOnPath()

maybeDeferToAuthorRepoSource()

function readVersion(): string {
  const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf-8'))
  return pkg.version
}

const [, , typed, ...typedArgs] = process.argv

// `--version`, `-v` and `help <command>` are the spellings people try first.
const command =
  typed === '--version' || typed === '-v' ? 'version' : typed === 'help' && typedArgs[0] ? typedArgs[0] : typed
const args = typed === 'help' && typedArgs[0] ? [...typedArgs.slice(1), '--help'] : typedArgs

// A taskless invocation's event lands in its own folder file, never the shared
// `none.ndjson`, so a test run's real-runtime guard can exempt it alone. The Log client loads here, once, and only
// when the process has a Log destination: a synchronous exit handler cannot await an import.
registerOperationRecord(command === undefined ? [] : [command, ...args])

if (!command || command === 'help' || command === '--help' || command === '-h') {
  printHelp()
  process.exit(0)
}

// Retired role operations remain explicit refusals, never advertised commands.
const roleTools: Record<string, string> = {
  issue: 'task_issue_create, task_issue_edit, task_issue_surface, task_objectives_edit, task_issue_validate',
  brief: 'brief_render',
  milestone: 'milestone_create, milestone_edit, milestone_adopt, milestone_close, milestone_status'
}
if (Object.hasOwn(roleTools, command)) {
  console.error(`vinaya ${command} is a role tool now; use ${roleTools[command]}.`)
  process.exit(2)
}

const checked = preflight(command, args)
if (checked.kind === 'help') {
  process.stdout.write(checked.text)
  process.exit(0)
}
if (checked.kind === 'group-help') {
  printGroupHelp(checked.group)
  process.exit(0)
}
if (checked.kind === 'refuse') {
  console.error(checked.message)
  process.exit(2)
}

if (checked.chdir !== undefined) process.chdir(checked.chdir)

if (command !== 'version') installServices()

// A broken settings file stops the command before it does anything.
try {
  assertCommandSettings(command, args)
} catch (error) {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`)
  // `task run` exits 2 for every start it refuses, and a broken file is one of those refusals.
  process.exit(command === 'task' && args[0] === 'run' ? 2 : 1)
}

try {
  switch (command) {
    case 'version': {
      const version = readVersion()
      if (args.includes('--json')) {
        printJson({ version })
      } else {
        process.stdout.write(`${version}\n`)
      }
      break
    }
    case 'init': {
      const [subcommand, ...rest] = args
      if (subcommand === 'product') {
        await (await import('./commands/init.js')).initProductCommand(rest)
      } else {
        await (await import('./commands/init.js')).initCommand(args, await loadBunCheck())
      }
      break
    }
    case 'eject': {
      await (await import('./commands/eject.js')).ejectCommand(args)
      break
    }
    case 'config': {
      const [subcommand, ...rest] = args
      if (subcommand === 'list') {
        await (await import('./commands/config.js')).configListCommand(rest, readSettings)
      } else if (subcommand === 'get') {
        await (await import('./commands/config.js')).configGetCommand(rest, readSettings)
      } else if (subcommand === 'set') {
        await (await import('./commands/config.js')).configSetCommand(rest, planSettingChange)
      } else if (subcommand === 'unset') {
        await (await import('./commands/config.js')).configUnsetCommand(rest, planSettingChange)
      } else if (subcommand === '--help' || subcommand === '-h') {
        printGroupHelp('config')
      } else {
        console.error(
          `Unknown 'config' subcommand: ${subcommand ?? '(none)'} (expected 'list', 'get', 'set' or 'unset')`
        )
        process.exit(2)
      }
      break
    }
    case 'doctor': {
      await (await import('./commands/doctor.js')).doctorCommand(args, await loadBunCheck())
      break
    }
    case 'stats': {
      await (await import('./commands/stats.js')).statsCommand(args)
      break
    }
    case 'findings': {
      const [subcommand, ...rest] = args
      if (subcommand === 'judge') {
        await (await import('./commands/findings.js')).findingsJudgeCommand(rest, runFindingsJudge)
      } else if (subcommand === 'plan') {
        await (await import('./commands/findings.js')).findingsPlanCommand(rest, runFindingsJudge)
      } else if (subcommand === 'dismiss') {
        await (await import('./commands/findings.js')).findingsDismissCommand(rest, runFindingsJudge)
      } else if (subcommand === 'reopen') {
        await (await import('./commands/findings.js')).findingsReopenCommand(rest, runFindingsJudge)
      } else {
        await (await import('./commands/findings.js')).findingsCommand(args, newestProposals)
      }
      break
    }
    case 'council': {
      const [subcommand, ...rest] = args
      if (subcommand === 'investigate') {
        await (await import('./commands/council.js')).councilInvestigateCommand(rest, runCouncil)
      } else if (subcommand === 'next') {
        await (await import('./commands/council.js')).councilNextCommand(rest, runCouncil)
      } else if (subcommand === 'list') {
        await (await import('./commands/council.js')).councilListCommand(rest, runCouncil)
      } else if (subcommand === 'show') {
        await (await import('./commands/council.js')).councilShowCommand(rest, runCouncil)
      } else if (subcommand === 'decide') {
        await (await import('./commands/council.js')).councilDecideCommand(rest, runCouncil)
      } else if (subcommand === 'send') {
        await (await import('./commands/council.js')).councilSendCommand(rest, runCouncil)
      } else if (subcommand === 'advise') {
        await (await import('./commands/council.js')).councilAdviseCommand(rest, runCouncil)
      } else if (subcommand === '--help' || subcommand === '-h') {
        printGroupHelp('council')
      } else {
        console.error(
          `Unknown 'council' subcommand: ${subcommand ?? '(none)'} (expected 'investigate', 'next', 'list', 'show', 'decide', 'send', or 'advise')`
        )
        process.exit(2)
      }
      break
    }
    case 'lessons': {
      const [subcommand, ...rest] = args
      if (subcommand === 'find') {
        await (await import('./commands/lessons.js')).lessonsFindCommand(rest, runLessons)
      } else if (subcommand === 'list') {
        await (await import('./commands/lessons.js')).lessonsListCommand(rest, runLessons)
      } else if (subcommand === 'show') {
        await (await import('./commands/lessons.js')).lessonsShowCommand(rest, runLessons)
      } else if (subcommand === 'decide') {
        await (await import('./commands/lessons.js')).lessonsDecideCommand(rest, runLessons)
      } else if (subcommand === '--help' || subcommand === '-h') {
        printGroupHelp('lessons')
      } else {
        console.error(
          `Unknown 'lessons' subcommand: ${subcommand ?? '(none)'} (expected 'find', 'list', 'show', or 'decide')`
        )
        process.exit(2)
      }
      break
    }
    case 'doctrine': {
      await (await import('./commands/doctrine.js')).doctrineCommand(args)
      break
    }
    case 'upgrade': {
      await (await import('./commands/upgrade.js')).upgradeCommand(args)
      break
    }
    case 'new': {
      const [subcommand, ...rest] = args
      if (subcommand === 'check') {
        ;(await import('./commands/new-check.js')).newCheckCommand(rest)
      } else if (subcommand === 'noop-check') {
        ;(await import('./commands/new-noop-check.js')).newNoopCheckCommand(rest)
      } else if (subcommand === 'role') {
        ;(await import('./commands/new-role.js')).newRoleCommand(rest)
      } else {
        console.error(`Unknown 'new' subcommand: ${subcommand ?? '(none)'} (expected 'check', 'noop-check', or 'role')`)
        process.exit(2)
      }
      break
    }
    case 'pr': {
      const [subcommand, ...rest] = args
      if (subcommand === 'rule') {
        await (await import('./commands/pr-rule.js')).prRuleCommand(rest, await loadRulingRecord())
      } else {
        console.error(`Unknown 'pr' subcommand: ${subcommand ?? '(none)'} (expected 'rule')`)
        process.exit(2)
      }
      break
    }
    case 'build': {
      const { buildCommand, warnWhenGateCannotStart } = await import('./commands/build.js')
      await buildCommand(args, runBuild, await loadBunCheck(), () => warnWhenGateCannotStart(loadGateTrigger))
      break
    }
    case 'pause': {
      await (await import('./commands/pause.js')).pauseCommand(args, runPause)
      break
    }
    case 'batch': {
      const [subcommand, ...rest] = args
      if (subcommand === 'run') {
        const { batchRunCommand } = await import('./commands/batch.js')
        const { warnWhenGateCannotStart } = await import('./commands/build.js')
        await batchRunCommand(rest, runBatch, await loadBunCheck(), () => warnWhenGateCannotStart(loadGateTrigger))
      } else if (subcommand === 'status') {
        await (await import('./commands/batch.js')).batchStatusCommand(rest, readBatchStatus)
      } else if (subcommand === '--help' || subcommand === '-h') {
        printGroupHelp('batch')
      } else {
        console.error(`Unknown 'batch' subcommand: ${subcommand ?? '(none)'} (expected 'run' or 'status')`)
        process.exit(2)
      }
      break
    }
    case 'task': {
      const [subcommand, ...rest] = args
      if (subcommand === 'rule') {
        await (await import('./commands/pr-rule.js')).issueRuleCommand(rest, await loadRulingRecord())
      } else if (subcommand === 'run') {
        await (await import('./commands/task-run.js')).taskRunCommand(rest)
      } else if (subcommand === 'continue') {
        await (await import('./commands/task-continue.js')).taskContinueCommand(
          rest,
          runTaskContinue,
          await loadBunCheck()
        )
      } else if (subcommand === 'switch') {
        await (await import('./commands/task-switch.js')).taskSwitchCommand(rest, await loadBunCheck())
      } else if (subcommand === 'status') {
        await (await import('./commands/task-status.js')).taskStatusCommand(rest)
      } else if (subcommand === '--help' || subcommand === '-h') {
        printGroupHelp('task')
      } else {
        console.error(
          `Unknown 'task' subcommand: ${subcommand ?? '(none)'} (expected 'continue', 'rule', 'run', 'switch', or 'status')`
        )
        process.exit(2)
      }
      break
    }
    case 'vibe': {
      const [subcommand, ...rest] = args
      if (subcommand === 'check') {
        await (await import('./commands/vibe-check.js')).vibeCheckCommand(rest, runVibeCheck, await loadBunCheck())
      } else if (subcommand === 'review') {
        await (await import('./commands/vibe-review.js')).vibeReviewCommand(rest, runVibeReview)
      } else if (subcommand === 'ship') {
        await (await import('./commands/vibe-ship.js')).vibeShipCommand(rest, runVibeShip, await loadBunCheck())
      } else if (subcommand === '--help' || subcommand === '-h') {
        printGroupHelp('vibe')
      } else {
        console.error(`Unknown 'vibe' subcommand: ${subcommand ?? '(none)'} (expected 'check', 'review' or 'ship')`)
        process.exit(2)
      }
      break
    }
    case 'brain': {
      await (await import('./commands/brain.js')).brainCommand(args)
      break
    }
    default:
      console.error(`Unknown command: ${command}`)
      printHelp()
      process.exit(2)
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`Error: ${message}`)
  process.exit(1)
}
