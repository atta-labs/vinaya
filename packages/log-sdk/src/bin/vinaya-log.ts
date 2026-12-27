#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkCustomEvent } from '../contract/custom.js'
import { followedDue, isSyncRunId, syncForge } from '../forge/sync.js'
import { type HookOutcome, name, recordClaudeCodeHook } from '../hooks/claude-code.js'
import { recordCodexHook } from '../hooks/codex.js'
import { hookRunId, hookStateFolder, liveRuns, markSessionRun, WORK_REF, WORKFLOW } from '../hooks/core.js'
import { installClaudeCode, installCodex } from '../hooks/install.js'
import { connect } from '../writer/connect.js'
import { resolveSettings } from '../writer/settings.js'
import { EMIT_USAGE, readFields, takeOption } from './args.js'
import { commands, invoke, MissingStart } from './commands.js'
import { follow, localFolder } from './follow.js'

function git(cwd: string, bounded: boolean, ...args: string[]): string | undefined {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    ...(bounded ? { timeout: 100, killSignal: 'SIGKILL' } : {})
  })
  return result.status === 0 ? result.stdout.trim() : undefined
}

/**
 * The folder `cwd` is, relative to the repository root, with `/` between its parts: `.` at the root. Absent when the
 * folder is not inside the root or cannot be resolved.
 */
function folderIn(repoRoot: string, cwd: string): string | undefined {
  let root: string
  let here: string
  try {
    root = realpathSync(repoRoot)
    here = realpathSync(cwd)
  } catch {
    return undefined
  }
  const path = relative(root, here)
  if (path === '') return '.'
  if (path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) return undefined
  return path.split(sep).join('/')
}

function locationFrom(cwd: string, bounded = false) {
  const repoRoot = git(cwd, bounded, 'rev-parse', '--show-toplevel') ?? cwd
  const url = process.env.VINAYA_REPO
    ? undefined
    : git(cwd, bounded, 'remote', 'get-url', 'origin')?.replace(/\.git$/, '')
  const repository = process.env.VINAYA_REPO || url?.match(/(?:\/\/[^/]+\/|^[^/]+:)([^/]+\/[^/]+)$/)?.[1]
  const folder = folderIn(repoRoot, cwd)
  return {
    repoRoot,
    ...(repository === undefined ? {} : { repository }),
    ...(folder === undefined ? {} : { folder })
  }
}

async function stdin(limit = Number.POSITIVE_INFINITY): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of process.stdin) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += bytes.length
    if (size > limit) return ''
    chunks.push(bytes)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

function usage(command?: string, message?: string): number {
  if (message !== undefined) console.error('vinaya log emit: %s', message)
  if (command === 'emit') {
    process.stderr.write(EMIT_USAGE)
  } else {
    console.error("Usage: vinaya-log <command> --run <id> --json '<json object>' (or use standard input)")
    console.error('       vinaya-log follow [--run <id> | --task <ref>]')
    console.error('       vinaya-log hook claude-code | codex (reads standard input)')
    console.error('       vinaya-log install claude-code | codex')
    console.error('       vinaya-log forge sync [--run <id>]')
    console.error('       vinaya-log mark --work <ref> --workflow <name>')
    console.error('Commands: %s', [...commands.keys()].join(', '))
  }
  return 2
}

/**
 * Starts `vinaya-log forge sync --run <id>` on its own, detached: the hook returns at once and the sync reads the
 * forge without holding up the coding agent.
 */
function startForgeSync(repoRoot: string, runId: string): void {
  const script = process.argv[1]
  if (script === undefined || process.env.VINAYA_LOG_FORGE_SYNC === 'off') return
  try {
    const child = spawn(process.execPath, [script, 'forge', 'sync', '--run', runId], {
      cwd: repoRoot,
      detached: true,
      stdio: 'ignore'
    })
    child.on('error', () => {})
    child.unref()
  } catch {
    // The sync is tried again at the next turn's end and by `vinaya-log forge sync`.
  }
}

/**
 * Whether a followed pull request waits to be asked about. The hook must return at once: this reads the settings and
 * the followed files and nothing else.
 */
async function followedWaiting(where: { repoRoot: string; repository?: string }): Promise<boolean> {
  if (where.repository === undefined) return false
  try {
    const resolved = resolveSettings(where)
    if (!resolved.ok || resolved.settings.logs === false) return false
    return followedDue(await localFolder(resolved.settings, where.repoRoot, where.repository))
  } catch {
    return false
  }
}

const MARK_USAGE = 'Usage: vinaya-log mark --work <ref> --workflow <name>'

/**
 * `vinaya-log mark --work <ref> --workflow <name>`, run inside a Claude Code or Codex session, marks that session's
 * run: every record its hooks write after the mark carries the work reference and the workflow. The run is the
 * Claude Code session `CLAUDE_CODE_SESSION_ID` names when it is set, else the one session run the checkout's record
 * holds as live; with none, or more than one, the command refuses and says why.
 */
async function mark(argv: string[]): Promise<number> {
  const args = [...argv]
  const workRef = takeOption(args, '--work')
  const workflow = takeOption(args, '--workflow')
  if (args.length > 0 || typeof workRef !== 'string' || typeof workflow !== 'string') {
    console.error(MARK_USAGE)
    return 2
  }
  const refuse = (reason: string): number => {
    console.error(`vinaya-log mark: refused — ${reason}`)
    return 1
  }
  if (!WORK_REF.test(workRef)) return refuse('--work takes one line of printable text, at most 200 characters')
  if (!WORKFLOW.test(workflow))
    return refuse('--workflow takes a name of letters, digits, ".", "_" and "-", at most 64 characters')
  const claudeSession = process.env.CLAUDE_CODE_SESSION_ID || undefined
  if (claudeSession !== undefined && name(claudeSession) === undefined)
    return refuse('CLAUDE_CODE_SESSION_ID is not a session id')
  const projectDir = process.env.CLAUDE_PROJECT_DIR
  const location = locationFrom(
    claudeSession !== undefined && projectDir && isAbsolute(projectDir) ? projectDir : process.cwd()
  )
  let runId: string
  if (claudeSession !== undefined) {
    runId = hookRunId('claude-code', claudeSession)
  } else {
    const found = hookStateFolder(location)
    if (found === undefined) return refuse('the Log records nothing here (logs are off or the settings are invalid)')
    const live = liveRuns(found.directory, location.repoRoot)
    if (live.length === 0)
      return refuse(
        'no session run is live in this checkout: run it inside a Claude Code or Codex session whose hooks are installed'
      )
    if (live.length > 1)
      return refuse(
        `${live.length} session runs are live in this checkout (${live.join(', ')}): cannot tell which is current`
      )
    runId = live[0] as string
  }
  const refused = await markSessionRun(location, runId, { workRef, workflow })
  if (refused !== undefined) return refuse(refused.refused)
  console.log(`vinaya-log mark: ${runId} marked with ${workRef}, workflow ${workflow}`)
  return 0
}

export async function main(argv: string[]): Promise<number> {
  if (argv[0] === 'hook') {
    try {
      let where: { repoRoot: string; repository?: string; folder?: string } | undefined
      const located = (dir: string) => {
        where = locationFrom(dir, true)
        return where
      }
      let outcome: HookOutcome
      if (argv[1] === 'claude-code' && argv.length === 2) {
        outcome = await recordClaudeCodeHook(await stdin(8 * 1024 * 1024), () => {
          const projectDir = process.env.CLAUDE_PROJECT_DIR
          return located(projectDir && isAbsolute(projectDir) ? projectDir : process.cwd())
        })
      } else if (argv[1] === 'codex' && argv.length === 2) {
        outcome = await recordCodexHook(await stdin(8 * 1024 * 1024), () => located(process.cwd()))
      }
      // One run at most: the sync of a run also asks about the followed pull requests that are due.
      if (outcome !== undefined && where !== undefined && (outcome.onBranch || (await followedWaiting(where))))
        startForgeSync(where.repoRoot, outcome.turnEnded)
    } catch (error) {
      // Recording is optional and stdout is the coding agent's hook protocol, so the hook still succeeds;
      // one line on standard error says why nothing was recorded.
      // A JSON parse error can quote the input, which may hold private text, so it is named and not shown.
      const reason =
        error instanceof SyntaxError
          ? 'input is not valid JSON'
          : error instanceof Error
            ? error.message
            : 'unknown error'
      console.error(`vinaya-log hook: not recorded: ${reason}`.slice(0, 300))
    }
    return 0
  }
  if (argv[0] === 'install') {
    const host = argv[1]
    if ((host !== 'claude-code' && host !== 'codex') || argv.length !== 2) return usage()
    const projectDir = locationFrom(process.cwd()).repoRoot
    const result = host === 'codex' ? installCodex(projectDir) : installClaudeCode(projectDir)
    if (!result.ok) {
      console.error('vinaya-log install: %s', result.message)
      return 1
    }
    for (const file of result.written) console.log('vinaya-log install: wrote %s', file)
    for (const file of result.unchanged) console.log('vinaya-log install: unchanged %s', file)
    for (const note of result.notes) console.log(note)
    return 0
  }
  if (argv[0] === 'mark') return mark(argv.slice(1))
  if (argv[0] === 'forge') {
    const args = argv.slice(1)
    const runId = takeOption(args, '--run')
    if (args[0] !== 'sync' || args.length !== 1 || runId === null) {
      console.error('Usage: vinaya-log forge sync [--run <id>]')
      return 2
    }
    if (runId !== undefined && !isSyncRunId(runId)) {
      console.error('vinaya-log forge sync: --run takes a run id (letters, digits, ".", "_" and "-"), never a path')
      return 2
    }
    const location = locationFrom(process.cwd())
    const resolved = resolveSettings(location)
    if (!resolved.ok) {
      console.error('vinaya-log: invalid Log settings')
      return 1
    }
    if (resolved.settings.logs === false) return 0
    if (location.repository === undefined) {
      console.error('vinaya-log forge sync: no GitHub repository found for this folder')
      return 1
    }
    const folder = await localFolder(resolved.settings, location.repoRoot, location.repository)
    const synced = await syncForge({
      folder,
      repoRoot: location.repoRoot,
      repository: location.repository,
      ...(runId === undefined ? {} : { runId })
    })
    for (const run of synced) {
      console.log(
        `vinaya-log forge sync: ${run.runId} pull request ${run.pr}: ${run.wrote.join(', ') || 'nothing new'}`
      )
    }
    return 0
  }
  const args = [...argv]
  const runId = takeOption(args, '--run')
  const task = takeOption(args, '--task')
  const subject = args.shift()
  const command = subject === 'emit' || subject === 'follow' ? subject : subject + ' ' + args.shift()
  if (runId === null || task === null) return usage(command)
  if (
    runId !== undefined &&
    (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(runId) || runId.includes('..') || runId.length > 190)
  ) {
    return usage(command)
  }
  const location = locationFrom(process.cwd())
  const { repoRoot, repository } = location

  if (command === 'follow') {
    if (args.length > 0 || (runId !== undefined && task !== undefined)) return usage(command)
    const resolved = resolveSettings(location)
    if (!resolved.ok) return 1
    await follow(await localFolder(resolved.settings, repoRoot, repository), {
      ...(runId === undefined ? {} : { run: runId }),
      ...(task === undefined ? {} : { task })
    })
    return 0
  }

  if (!commands.has(command) || (runId === undefined && command !== 'emit')) return usage(command)
  const parsed = await readFields(command === 'emit' ? args : [command, ...args], stdin)
  if (!parsed.ok) return usage(command, parsed.message)

  const resolved = resolveSettings(location)
  if (!resolved.ok) {
    console.error('vinaya-log: invalid Log settings')
    return 1
  }
  const { settings, declarations } = resolved
  const checked = command === 'emit' ? checkCustomEvent(declarations, parsed.name, parsed.fields) : undefined
  if (checked !== undefined && !checked.ok) {
    const fields = checked.fieldNames.length === 0 ? '' : ' (fields: ' + checked.fieldNames.join(', ') + ')'
    console.error('vinaya log emit: refused — %s%s', checked.reason, fields)
  }

  let failed = false
  const workRef = task ?? (process.env.VINAYA_WORK_REF || undefined)
  const handle = connect({
    ...location,
    runId: runId ?? (process.env.VINAYA_RUN_ID || randomUUID()),
    ...(workRef === undefined ? {} : { workRef }),
    onError: () => {
      failed = true
    }
  })
  try {
    if (checked?.ok) {
      handle.custom.recorded(checked.name, checked.fields)
    } else if (checked !== undefined) {
      // The handle refuses the same event and records the refusal in the run's local copy.
      handle.custom.recorded(parsed.name, parsed.fields)
    } else {
      const folder = await localFolder(settings, repoRoot, repository)
      await invoke(command, handle, parsed.fields, folder)
    }
  } catch (error) {
    console.error(error instanceof MissingStart ? error.message : 'vinaya-log: command failed')
    return 1
  } finally {
    await handle.shutdown()
  }
  if (checked !== undefined && !checked.ok) return 1
  if (failed) {
    console.error('vinaya-log: could not record')
    return 1
  }
  if (checked?.ok) {
    const destination = !handle.enabled ? 'none' : settings.logs && settings.logs.url ? 'server' : 'folder'
    console.log('vinaya log emit: recorded %s → %s', checked.name, destination)
  }
  return 0
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch {
    console.error('vinaya-log: command failed')
    process.exitCode = 1
  }
}
