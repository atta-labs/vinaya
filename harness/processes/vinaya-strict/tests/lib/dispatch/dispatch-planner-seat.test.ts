/**
 * The Planner seat a dispatch can register: the Planner's tool server with
 * named tools withheld, through each vendor's own per-dispatch configuration.
 * Each case runs the real `dispatchRole` in a throwaway subprocess, with a
 * scratch `HOME` and a fake vendor binary that records the argument list it
 * was started with (and, for Codex, the `config.toml` of the `CODEX_HOME` it
 * was given), so nothing reaches this machine's own login or configuration.
 */

import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSyncBudgeted } from '@harness/kernel/conformance/unit/process-fixture.js'
import {
  claudePlannerSeatArgs,
  codexPlannerSeatMcpTable,
  codexPlannerSeatRules,
  type PlannerSeatRegistration,
  PLANNER_SEAT_SERVER_NAME,
  plannerSeatMcpConfigFileBody
} from '@harness/workflow/loops/dev-review/dispatch/dispatch.js'
import {
  dispatchedPlannerSeat,
  plannerDoctrineCommand,
  planTrancheHasIssues,
  readForgeLogin
} from '@harness/workflow/loops/dev-review/run-control/planner-seat.js'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker.js'
import { trancheLabel } from '@harness/workflow/tools/task-contract/forge/labels.js'
import * as programs from '@harness/workflow/tools/programs.js'

const DISPATCH_MODULE = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'loops',
  'dev-review',
  'dispatch',
  'dispatch.ts'
)
const SEAT = {
  command: '/usr/bin/env',
  args: ['bun', 'task-tools-serve.ts', '--seat', 'planner'],
  withheldTools: ['plan_approve', 'plan_publish']
}
const HOST_TOOLS = ['bun', 'git', 'sh', 'cat', 'env', 'printf', 'node']

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function hostToolsPath(): string {
  const dirs = (process.env.PATH ?? '').split(':').filter(Boolean)
  const found = new Set<string>()
  for (const tool of HOST_TOOLS) {
    const dir = dirs.find((d) => existsSync(join(d, tool)))
    if (dir) found.add(dir)
  }
  return [...found].filter((d) => !['claude', 'codex'].some((v) => existsSync(join(d, v)))).join(':')
}

type Run = { argv: string[]; codexConfig: string | null; codexRules: string | null }

/** Runs one dispatch of the Planner role on `agent` with a fake vendor, and reads what the vendor was given. */
function dispatchWithFakeVendor(agent: 'claude' | 'codex', seat?: PlannerSeatRegistration): Run {
  const home = tempDir('vinaya-planner-seat-home-')
  const cwd = tempDir('vinaya-planner-seat-cwd-')
  const bin = tempDir('vinaya-planner-seat-bin-')
  const argvFile = join(cwd, 'argv.txt')
  const configFile = join(cwd, 'codex-config.toml')
  const rulesFile = join(cwd, 'codex-rules.rules')
  const promptFile = join(cwd, 'prompt.txt')
  writeFileSync(promptFile, 'draft the Issue')
  mkdirSync(join(home, '.codex'), { recursive: true })
  writeFileSync(join(home, '.codex', 'auth.json'), '{}')
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "operator-own"\n')
  const record = [
    '#!/bin/sh',
    `for a in "$@"; do printf '%s\\n' "$a" >> "${argvFile}"; done`,
    `if [ -n "$CODEX_HOME" ] && [ -f "$CODEX_HOME/config.toml" ]; then cat "$CODEX_HOME/config.toml" > "${configFile}"; fi`,
    `if [ -n "$CODEX_HOME" ] && [ -d "$CODEX_HOME/rules" ]; then cat "$CODEX_HOME"/rules/*.rules > "${rulesFile}"; fi`,
    'cat > /dev/null',
    agent === 'claude'
      ? `printf '%s\\n' '{"type":"result","session_id":"s","usage":{"input_tokens":1,"output_tokens":1}}'`
      : 'true',
    'exit 0',
    ''
  ].join('\n')
  writeFileSync(join(bin, agent), record)
  chmodSync(join(bin, agent), 0o755)
  const script = join(cwd, 'run.ts')
  writeFileSync(
    script,
    [
      `import { dispatchRole } from ${JSON.stringify(DISPATCH_MODULE)}`,
      `await dispatchRole('planner', ${JSON.stringify(agent)}, 'draft the Issue', {`,
      `  promptFile: ${JSON.stringify(promptFile)},`,
      `  cwd: ${JSON.stringify(cwd)},`,
      ...(seat ? [`  plannerSeat: ${JSON.stringify(seat)},`] : []),
      '})',
      ''
    ].join('\n')
  )
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: `${bin}:${hostToolsPath()}`, TMPDIR: tempDir('vinaya-tmp-') }
  const run = spawnSyncBudgeted('bun', [script], { cwd, encoding: 'utf8', env }, 60_000, 'planner seat dispatch')
  expect(run.status, run.stderr).toBe(0)
  return {
    argv: existsSync(argvFile) ? readFileSync(argvFile, 'utf8').split('\n').filter(Boolean) : [],
    codexConfig: existsSync(configFile) ? readFileSync(configFile, 'utf8') : null,
    codexRules: existsSync(rulesFile) ? readFileSync(rulesFile, 'utf8') : null
  }
}

describe('the Planner seat registration helpers', () => {
  it('a started Planner registers exactly the doctrine command named in its prompt', () => {
    expect(dispatchedPlannerSeat()).toMatchObject({ allowedShellCommands: [plannerDoctrineCommand()] })
  })

  it('Bash runs the doctrine command when both paths contain spaces and apostrophes', () => {
    const dir = tempDir('vinaya-planner-doctrine-')
    const executable = join(dir, "Planner's runtime")
    const cliEntry = join(dir, "Planner's CLI", 'index.ts')
    writeFileSync(executable, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 })

    const originalExecPath = process.execPath
    const entry = spyOn(programs, 'cliEntryFor').mockReturnValue(cliEntry)
    let command: string
    try {
      process.execPath = executable
      command = plannerDoctrineCommand()
    } finally {
      process.execPath = originalExecPath
      entry.mockRestore()
    }

    const result = spawnSyncBudgeted('bash', ['-c', command], { encoding: 'utf8' }, 10_000, 'Planner doctrine command')
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trimEnd().split('\n')).toEqual([cliEntry, 'doctrine', '--role', 'planner', '--print'])
  })

  it('Claude: only the seat server loads, its tools are allowed and the withheld ones are denied by full name', () => {
    expect(claudePlannerSeatArgs('/x/seat.json', SEAT)).toEqual([
      '--strict-mcp-config',
      '--mcp-config',
      '/x/seat.json',
      '--allowedTools',
      `mcp__${PLANNER_SEAT_SERVER_NAME}`,
      '--disallowedTools',
      `mcp__${PLANNER_SEAT_SERVER_NAME}__plan_approve,mcp__${PLANNER_SEAT_SERVER_NAME}__plan_publish,Bash(gh:*),Bash(git push:*)`
    ])
    const config = JSON.parse(plannerSeatMcpConfigFileBody(SEAT)) as {
      mcpServers: Record<string, { command: string; args: string[] }>
    }
    expect(Object.keys(config.mcpServers)).toEqual([PLANNER_SEAT_SERVER_NAME])
    expect(config.mcpServers[PLANNER_SEAT_SERVER_NAME]?.args).toEqual(SEAT.args)
  })

  it('Codex: the table names the seat server and lists the withheld tools in disabled_tools', () => {
    const parsed = Bun.TOML.parse(codexPlannerSeatMcpTable(SEAT)) as {
      mcp_servers: Record<
        string,
        { command: string; args: string[]; disabled_tools: string[]; env_vars: string[]; required: boolean }
      >
    }
    const server = parsed.mcp_servers[PLANNER_SEAT_SERVER_NAME]
    expect(server?.command).toBe(SEAT.command)
    expect(server?.args).toEqual(SEAT.args)
    expect(server?.disabled_tools).toEqual(['plan_approve', 'plan_publish'])
    expect(server?.required).toBe(true)
    // Codex passes a server only the variables named here; its refusal of a dispatched session reads these.
    expect(server?.env_vars).toEqual(['VINAYA_ROLE', 'VINAYA_DRIVER_PID'])
  })
})

describe('dispatchRole with a Planner seat', () => {
  it('a Claude dispatch allows the seat and the doctrine command and preserves the denials', () => {
    const { argv } = dispatchWithFakeVendor('claude', {
      ...SEAT,
      allowedShellCommands: [plannerDoctrineCommand()]
    })
    expect(argv).toContain('--strict-mcp-config')
    const configPath = argv[argv.indexOf('--mcp-config') + 1]
    expect(configPath).toBeDefined()
    expect(argv[argv.indexOf('--disallowedTools') + 1]).toBe(
      `mcp__${PLANNER_SEAT_SERVER_NAME}__plan_approve,mcp__${PLANNER_SEAT_SERVER_NAME}__plan_publish,Bash(gh:*),Bash(git push:*)`
    )
    expect(argv[argv.indexOf('--allowedTools') + 1]).toBe(
      `mcp__${PLANNER_SEAT_SERVER_NAME},Bash(${plannerDoctrineCommand()}:*)`
    )
    // The seat file lives only as long as the dispatch.
    expect(existsSync(configPath as string)).toBe(false)
  })

  it('a Codex dispatch receives the same arguments, configuration and rules with the doctrine command', () => {
    const seat = { ...SEAT, allowedShellCommands: [plannerDoctrineCommand()] }
    expect(dispatchWithFakeVendor('codex', seat)).toEqual(dispatchWithFakeVendor('codex', SEAT))
  })

  it('a Codex dispatch stages its own config.toml with the seat table and disabled_tools, not the operator file', () => {
    const { codexConfig } = dispatchWithFakeVendor('codex', SEAT)
    expect(codexConfig).not.toBeNull()
    expect(codexConfig).not.toContain('operator-own')
    const parsed = Bun.TOML.parse(codexConfig as string) as {
      mcp_servers: Record<string, { disabled_tools: string[]; args: string[] }>
    }
    expect(parsed.mcp_servers[PLANNER_SEAT_SERVER_NAME]?.disabled_tools).toEqual(['plan_approve', 'plan_publish'])
    expect(parsed.mcp_servers[PLANNER_SEAT_SERVER_NAME]?.args).toEqual(SEAT.args)
  })

  it('a Codex dispatch with the seat stages execpolicy rules forbidding the forge CLI and pushes', () => {
    const { codexRules } = dispatchWithFakeVendor('codex', SEAT)
    expect(codexRules).toContain(codexPlannerSeatRules())
    expect(codexRules).toContain('pattern = ["gh"], decision = "forbidden"')
    expect(codexRules).toContain('pattern = ["git","push"], decision = "forbidden"')
  })

  it('a dispatch without the seat changes no argument and stages no seat', () => {
    const claude = dispatchWithFakeVendor('claude')
    for (const flag of ['--strict-mcp-config', '--mcp-config', '--allowedTools', '--disallowedTools']) {
      expect(claude.argv).not.toContain(flag)
    }
    const withSeat = dispatchWithFakeVendor('claude', SEAT)
    const seatFlags = new Set(claudePlannerSeatArgs('', SEAT).filter((a) => a.startsWith('--')))
    const stripped: string[] = []
    for (let i = 0; i < withSeat.argv.length; i++) {
      const arg = withSeat.argv[i] as string
      if (seatFlags.has(arg)) {
        if (arg !== '--strict-mcp-config') i++
        continue
      }
      stripped.push(arg)
    }
    // The per-run settings file's path names the run, so only its place is compared.
    const runFree = (argv: string[]) => argv.map((a, i) => (argv[i - 1] === '--settings' ? '<settings>' : a))
    expect(runFree(stripped)).toEqual(runFree(claude.argv))
    const codex = dispatchWithFakeVendor('codex')
    expect(codex.codexConfig ?? '').not.toContain(PLANNER_SEAT_SERVER_NAME)
  })
})

describe('what a start asks the tracker', () => {
  it('reads who is signed in, and nobody when that cannot be read', async () => {
    const tracker = createMemoryTracker({ user: 'ada' })
    expect(await readForgeLogin(async () => tracker)).toBe('ada')
    const down = createMemoryTracker({ faults: { authenticatedUser: 'no answer' } })
    expect(await readForgeLogin(async () => down)).toBeNull()
    expect(
      await readForgeLogin(async () => {
        throw new Error('no repository')
      })
    ).toBeNull()
  })

  it('takes a plan name for used when an open or closed Issue carries its label', async () => {
    const tracker = createMemoryTracker()
    const source = async () => tracker
    expect(await planTrancheHasIssues('demo', source)).toBe(false)
    const task = await tracker.createTask({ title: 'One', labels: [trancheLabel('demo')] })
    expect(await planTrancheHasIssues('demo', source)).toBe(true)
    await tracker.updateTask(task.ref, { state: 'closed' })
    expect(await planTrancheHasIssues('demo', source)).toBe(true)
    expect(await planTrancheHasIssues('other', source)).toBe(false)
  })

  it('never reads a list it cannot read as an unused name', async () => {
    const down = createMemoryTracker({ faults: { listTasks: 'no answer' } })
    await expect(planTrancheHasIssues('demo', async () => down)).rejects.toThrow('no answer')
  })
})
