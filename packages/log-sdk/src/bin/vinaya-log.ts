#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkCustomEvent } from '../contract/custom.js'
import { recordClaudeCodeHook } from '../hooks/claude-code.js'
import { recordCodexHook } from '../hooks/codex.js'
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

function locationFrom(cwd: string, bounded = false) {
  const repoRoot = git(cwd, bounded, 'rev-parse', '--show-toplevel') ?? cwd
  const url = process.env.VINAYA_REPO
    ? undefined
    : git(cwd, bounded, 'remote', 'get-url', 'origin')?.replace(/\.git$/, '')
  const repository = process.env.VINAYA_REPO || url?.match(/(?:\/\/[^/]+\/|^[^/]+:)([^/]+\/[^/]+)$/)?.[1]
  return { repoRoot, ...(repository === undefined ? {} : { repository }) }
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
    console.error('Commands: %s', [...commands.keys()].join(', '))
  }
  return 2
}

export async function main(argv: string[]): Promise<number> {
  if (argv[0] === 'hook') {
    try {
      if (argv[1] === 'claude-code' && argv.length === 2) {
        await recordClaudeCodeHook(await stdin(8 * 1024 * 1024), () => {
          const projectDir = process.env.CLAUDE_PROJECT_DIR
          return locationFrom(projectDir && isAbsolute(projectDir) ? projectDir : process.cwd(), true)
        })
      } else if (argv[1] === 'codex' && argv.length === 2) {
        await recordCodexHook(await stdin(8 * 1024 * 1024), () => locationFrom(process.cwd(), true))
      }
    } catch {
      // Recording is optional and stdout is the coding agent's hook protocol.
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
