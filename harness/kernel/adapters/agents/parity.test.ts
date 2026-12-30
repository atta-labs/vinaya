import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateClaudeSettings } from './claude-code/settings'
import { generateCodexConfig } from './codex/config'
import { claudeShellRule } from './claude-code/capabilities'
import {
  claudeEffective,
  claudeOffered,
  codexEffective,
  embeddedHookPolicy,
  generatedFile,
  offeredBeyondGrants
} from './fixtures/generated-capabilities'
import {
  answerOf,
  createGuardProbe,
  GUARD_AGENTS,
  guardAnswers,
  readStoredGuardCalls,
  refusalReasonOf
} from './fixtures/guard-answers'
import { type RoleCapabilities, type RoleContract, READ_ONLY_COMMANDS, resolveRoleGrants, withEffort } from './manifest'
import { GUARD_CALLS_FILE, guardMessage } from '../../isolation/guard-reasons'
import type { GeneratedAgentConfig } from '../../isolation/policy'
import { evaluateShellGuards } from '../../isolation/shell-eval'
import { ORDINARY_COMMANDS, SHELL_ATTACKS } from '../../isolation/shell-attacks'
import { makeTrialFolder, startTrial, type TrialLaunch } from '../../isolation/trial'

// Every case here builds its grants from a contract it defines inline; a process proves its own grants files
// through these adapters in its own tests.

/** A contract that reads and runs no command: Claude reads with Read, Codex with its reading-only shell. */
const READER: RoleContract = {
  role: 'developer',
  models: { claude: 'process-supplied', codex: 'process-supplied' },
  capabilities: {
    read_files: 'allow',
    run_commands: 'deny',
    write_files: 'deny',
    network: ['example.com'],
    web_fetch: 'deny',
    web_search: 'deny',
    subagents: 'deny',
    plan_tool: 'allow',
    view_image: 'allow'
  },
  mcp_tools: { tools: ['read_source'] },
  hooks: { background_shell: true, force_push: true, no_verify: true, default_branch_commit: true, write_scope: true },
  sandbox: 'enabled'
}

/** A contract whose shell runs anything not denied and that writes its worktree and scratch directory. */
const WRITER: RoleContract = {
  ...READER,
  capabilities: {
    ...READER.capabilities,
    run_commands: { default: 'allow', allow: [], deny: ['git push', 'gh'] },
    write_files: ['${WORKTREE}', '${SCRATCH}'],
    subagents: 'allow'
  }
}

export const GAP_TABLE = [
  {
    id: 1,
    status: 'closed',
    reason:
      'every shell deny is emitted as a Codex execpolicy prefix_rule, and every allow for a role with no writable folder; the hook denies commands outside the allowlist of a role whose shell default is not allow'
  },
  {
    id: 2,
    status: 'stated',
    reason:
      'generated Codex PreToolUse runs with the documented one-off trust bypass; hook errors fail open and hosted WebSearch is not hookable, so web_search, execpolicy, and sandbox remain the hard floor until the live probe proves firing'
  },
  { id: 3, status: 'closed', reason: 'explicit vendor WebSearch decisions generate disabled search on both adapters' },
  { id: 4, status: 'closed', reason: 'one per-role network domain list drives both generated allowlists' },
  { id: 5, status: 'closed', reason: 'Claude autoAllowBashIfSandboxed is false' },
  { id: 6, status: 'closed', reason: 'Claude receives one mcp__server__tool allow per catalog grant' },
  { id: 7, status: 'closed', reason: 'Claude launch limits settings sources so project Stop hooks are not loaded' },
  {
    id: 8,
    status: 'closed',
    reason: 'reviewer Codex sandboxes are read-only; attended unsandboxed runs remain outside scope'
  }
] as const
describe('the capability contract gives both vendors the same effective permissions', () => {
  const base: RoleContract = {
    role: 'developer',
    models: { claude: 'process-supplied', codex: 'process-supplied' },
    capabilities: {
      read_files: 'deny',
      run_commands: 'deny',
      write_files: 'deny',
      network: ['github.com'],
      web_fetch: 'deny',
      web_search: 'deny',
      subagents: 'deny',
      plan_tool: 'deny',
      view_image: 'deny'
    },
    mcp_tools: { vinaya_dev_tools: ['read_source'] },
    hooks: {
      background_shell: true,
      force_push: true,
      no_verify: true,
      default_branch_commit: true,
      write_scope: true
    },
    sandbox: 'enabled'
  }
  const paths = {
    generatedDir: '/tmp/generated/contract',
    outputSchemaPath: '/x.json',
    outputSchema: {},
    variables: { WORKTREE: '/repo' }
  }
  const runs = [
    'deny',
    { allow: ['Bash(make:*)'], deny: ['Bash(git push:*)'] },
    { default: 'allow', allow: [], deny: [] }
  ] as const
  const writes = ['deny', ['${WORKTREE}']] as const
  for (const read_files of ['allow', 'deny'] as const)
    for (const run_commands of runs)
      for (const write_files of writes)
        for (const toggle of ['allow', 'deny'] as const) {
          const capabilities = {
            ...base.capabilities,
            read_files,
            run_commands: run_commands as RoleCapabilities['run_commands'],
            write_files: write_files as RoleCapabilities['write_files'],
            web_fetch: toggle,
            web_search: toggle,
            subagents: toggle,
            plan_tool: toggle,
            // Claude reads images with Read, so the image capability follows reading on both.
            view_image: read_files
          }
          // Codex reads through its shell: a role that may run commands can read on both vendors.
          if (run_commands !== 'deny' && read_files === 'deny') continue
          test(`read ${read_files}, run ${JSON.stringify(run_commands)}, write ${JSON.stringify(write_files)}, others ${toggle}`, () => {
            const grants = resolveRoleGrants({ ...base, capabilities })
            const claude = claudeEffective(generateClaudeSettings(grants, paths))
            const codex = codexEffective(generateCodexConfig(grants, paths))
            expect(codex).toEqual(claude)
            expect(claude.read_files).toBe(read_files)
            expect(claude.run_commands).toBe(run_commands === 'deny' ? 'deny' : 'allow')
            expect(claude.write_files).toBe(write_files === 'deny' ? 'deny' : 'allow')
          })
        }
})

describe('a Claude launch offers only the built-ins its capabilities allow', () => {
  const contract = (
    capabilities: Partial<RoleCapabilities>,
    mcp_tools: Record<string, string[]> = {}
  ): RoleContract => ({
    role: 'developer',
    models: { claude: 'process-supplied', codex: 'process-supplied' },
    capabilities: {
      read_files: 'deny',
      run_commands: 'deny',
      write_files: 'deny',
      network: [],
      web_fetch: 'deny',
      web_search: 'deny',
      subagents: 'deny',
      plan_tool: 'deny',
      view_image: 'deny',
      ...capabilities
    },
    mcp_tools,
    hooks: {
      background_shell: true,
      force_push: true,
      no_verify: true,
      default_branch_commit: true,
      write_scope: true
    },
    sandbox: 'enabled'
  })
  const paths = { generatedDir: '/tmp/generated/offered', outputSchemaPath: '/x.json', outputSchema: {}, variables: {} }

  test('an empty set is --tools "", never the flag left out', () => {
    const claude = generateClaudeSettings(resolveRoleGrants(contract({})), paths)
    const at = claude.launch.indexOf('--tools')
    expect(at).toBeGreaterThan(0)
    expect(claude.launch[at + 1]).toBe('')
    expect(claudeOffered(claude)).toEqual([])
  })

  test('a capability set denying run_commands offers no Bash on Claude and only the read-only shell on Codex', () => {
    const grants = resolveRoleGrants(contract({ read_files: 'allow' }, { vinaya_dev_tools: ['fetch_documentation'] }))
    const claude = generateClaudeSettings(grants, paths)
    const codex = generateCodexConfig(grants, paths)
    expect(claudeOffered(claude)).not.toContain('Bash')
    expect(claudeOffered(claude)).toContain('Read')
    expect(claudeEffective(claude).run_commands).toBe('deny')
    expect(codexEffective(codex).read_files).toBe('allow')
    expect(codexEffective(codex).run_commands).toBe('deny')
    const policy = embeddedHookPolicy(codex) as unknown as { shellAllow: string[]; shellDefaultAllow?: boolean }
    expect(policy.shellAllow).toEqual(READ_ONLY_COMMANDS.map(claudeShellRule))
    expect(policy.shellDefaultAllow).not.toBe(true)
    expect(generatedFile(codex, 'config.toml')).toContain('sandbox_mode = "read-only"')
  })

  test('a launch offering a built-in its capabilities do not allow fails the check', () => {
    const grants = resolveRoleGrants(READER)
    const claude = generateClaudeSettings(grants, paths)
    const at = claude.launch.indexOf('--tools')
    const widened = {
      ...claude,
      launch: claude.launch.map((arg, i) => (i === at + 1 ? `${arg},Bash,DesignSync` : arg))
    }
    expect(offeredBeyondGrants(widened, grants)).toEqual(['Bash', 'DesignSync'])
    const unflagged = { ...claude, launch: claude.launch.filter((_, i) => i !== at && i !== at + 1) }
    expect(() => claudeOffered(unflagged)).toThrow(/default built-in set/)
  })
})

describe('the run effort reaches each vendor launch', () => {
  const paths = { generatedDir: '/tmp/generated/effort', outputSchemaPath: '/x.json', outputSchema: {}, variables: {} }
  const grants = resolveRoleGrants(READER)

  test('a Claude launch carries --effort on a first launch and a resume', () => {
    const claude = generateClaudeSettings(withEffort(grants, 'medium'), paths)
    for (const argv of [claude.launch, claude.resumeLaunch ?? []]) {
      const at = argv.indexOf('--effort')
      expect(at).toBeGreaterThan(0)
      expect(argv[at + 1]).toBe('medium')
    }
  })

  test('a Codex launch carries -c model_reasoning_effort before the final - on a first launch and a resume', () => {
    const codex = generateCodexConfig(withEffort(grants, 'medium'), paths)
    for (const argv of [codex.launch, codex.resumeLaunch ?? []]) {
      const at = argv.indexOf('model_reasoning_effort="medium"')
      expect(at).toBeGreaterThan(0)
      expect(argv[at - 1]).toBe('-c')
      expect(argv[argv.length - 1]).toBe('-')
      expect(at).toBeLessThan(argv.length - 1)
    }
    expect(generatedFile(codex, 'config.toml')).not.toContain('model_reasoning_effort')
  })

  test('a launch built with no effort carries none', () => {
    expect(generateClaudeSettings(grants, paths).launch).not.toContain('--effort')
    expect(generateCodexConfig(grants, paths).launch.join(' ')).not.toContain('model_reasoning_effort')
  })
})

describe('role-grant vendor parity', () => {
  test('a role that can read on one vendor but not the other fails the parity check', () => {
    const grants = resolveRoleGrants(READER)
    const broken = {
      ...grants,
      tools: { ...grants.tools, codex: { ...grants.tools.codex, exec_command: 'deny', write_stdin: 'deny' } }
    } as typeof grants
    const paths = { generatedDir: '/tmp/generated/x', outputSchemaPath: '/x.json', outputSchema: {}, variables: {} }
    expect(codexEffective(generateCodexConfig(broken, paths))).not.toEqual(
      claudeEffective(generateClaudeSettings(broken, paths))
    )
  })

  test('detects generated artifact divergence rather than comparing manifest input', () => {
    const grants = resolveRoleGrants(WRITER)
    const paths = {
      generatedDir: '/tmp/generated/writer',
      outputSchemaPath: 'output.schema.json',
      outputSchema: {},
      variables: { WORKTREE: '/repo', SCRATCH: '/scratch' }
    }
    const claude = generateClaudeSettings(grants, paths)
    const codex = generateCodexConfig(grants, paths)
    expect(codexEffective(codex)).toEqual(claudeEffective(claude))
    codex.files['config.toml'] = generatedFile(codex, 'config.toml').replace('shell_tool = true', 'shell_tool = false')
    expect(codexEffective(codex)).not.toEqual(claudeEffective(claude))
  })

  test('generated hooks deny a write outside scope, a symlink escape and a background subagent', () => {
    const grants = resolveRoleGrants(WRITER)
    const workspace = mkdtempSync(join(tmpdir(), 'generated-hook-'))
    const paths = {
      generatedDir: workspace,
      outputSchemaPath: 'output.schema.json',
      outputSchema: {},
      variables: { WORKTREE: workspace, SCRATCH: join(workspace, 'scratch') }
    }
    const invoke = (config: GeneratedAgentConfig, input: unknown) => {
      const hook = join(workspace, `${config.vendor}-pre-tool-use.mjs`)
      writeFileSync(hook, generatedFile(config, 'hooks/pre-tool-use.mjs'))
      return Bun.spawnSync(['node', hook], {
        cwd: workspace,
        stdin: Buffer.from(JSON.stringify(input))
      }).stdout.toString()
    }
    const claude = generateClaudeSettings(grants, paths)
    const codex = generateCodexConfig(grants, paths)
    const deny = '"permissionDecision":"deny"'
    expect(invoke(claude, { tool_name: 'Write', tool_input: { file_path: join(tmpdir(), 'outside') } })).toContain(deny)
    expect(invoke(claude, { tool_name: 'Write', tool_input: { file_path: join(workspace, 'inside') } })).toBe('')
    for (const tool of ['Agent', 'Task', 'Workflow'])
      expect(invoke(claude, { tool_name: tool, tool_input: { description: 'sweep', prompt: 'edit files' } })).toContain(
        deny
      )
    const patch = (path: string) => `*** Begin Patch\n*** Add File: ${path}\n+x\n*** End Patch`
    expect(invoke(codex, { tool_name: 'apply_patch', tool_input: { command: patch(join(workspace, 'in.txt')) } })).toBe(
      ''
    )
    expect(
      invoke(codex, { tool_name: 'apply_patch', tool_input: { command: patch(join(tmpdir(), 'out.txt')) } })
    ).toContain(deny)
    symlinkSync(mkdtempSync(join(tmpdir(), 'generated-hook-outside-')), join(workspace, 'escape-link'))
    expect(
      invoke(codex, {
        tool_name: 'apply_patch',
        tool_input: { command: patch(join(workspace, 'escape-link', 'x.txt')) }
      })
    ).toContain(deny)
  })

  test('a shell defaulting to allow runs ordinary commands and names the rule or guard behind each refusal', () => {
    const grants = resolveRoleGrants(WRITER)
    const workspace = mkdtempSync(join(tmpdir(), 'generated-shell-'))
    const paths = {
      generatedDir: workspace,
      outputSchemaPath: 'o.json',
      outputSchema: {},
      variables: { WORKTREE: workspace }
    }
    const decide = (config: GeneratedAgentConfig, command: string): string => {
      const hook = join(workspace, `${config.vendor}-hook.mjs`)
      writeFileSync(hook, generatedFile(config, 'hooks/pre-tool-use.mjs'))
      const out = Bun.spawnSync(['node', hook], {
        cwd: workspace,
        stdin: Buffer.from(JSON.stringify({ tool_name: 'Bash', tool_input: { command } }))
      }).stdout.toString()
      return out === '' ? 'allow' : String(JSON.parse(out).hookSpecificOutput.permissionDecisionReason)
    }
    for (const config of [generateClaudeSettings(grants, paths), generateCodexConfig(grants, paths)]) {
      for (const command of ['pwd', 'ls -la', 'git status'])
        expect(decide(config, command), `${config.vendor} ${command}`).toBe('allow')
      expect(decide(config, 'git push origin task-branch')).toBe(guardMessage('denied-command'))
      expect(decide(config, 'gh pr list')).toBe(guardMessage('denied-command'))
      expect(decide(config, 'git commit -n -m x')).toBe(guardMessage('hook-bypass'))
      expect(decide(config, 'sleep 100 &')).toBe(guardMessage('background-work'))
      expect(decide(config, 'sh -c "pwd"')).toBe(guardMessage('inline-program'))
    }
    const listed = { ...grants, shell: { allow: grants.shell.allow, deny: grants.shell.deny } }
    for (const config of [generateClaudeSettings(listed, paths), generateCodexConfig(listed, paths)])
      expect(decide(config, 'pwd')).toBe(guardMessage('command-not-allowed'))
  })

  test('the Unix-socket opt-in, the output schema hand-off and the MCP and connector switches', () => {
    const grants = resolveRoleGrants(WRITER)
    const outputSchema = { type: 'object' }
    const paths = { generatedDir: '/tmp/generated/writer', outputSchemaPath: '/s.json', outputSchema, variables: {} }
    const network = (allowUnixSockets?: boolean) =>
      JSON.parse(generatedFile(generateClaudeSettings(grants, { ...paths, allowUnixSockets }), 'role-settings.json'))
        .sandbox.network
    expect(network(true).allowAllUnixSockets).toBe(true)
    expect(network(false)).not.toHaveProperty('allowAllUnixSockets')
    expect(network()).not.toHaveProperty('allowAllUnixSockets')
    const claude = generateClaudeSettings(grants, paths)
    const codex = generateCodexConfig(grants, paths)
    expect(claude.launch[claude.launch.indexOf('--json-schema') + 1]).toBe(JSON.stringify(outputSchema))
    expect(codex.launch[codex.launch.indexOf('--output-schema') + 1]).toBe('/s.json')
    expect(claude.launch.indexOf('--strict-mcp-config')).toBeGreaterThan(-1)
    expect(claude.launch.indexOf('--strict-mcp-config')).toBeLessThan(claude.launch.indexOf('--mcp-config'))
    expect(claude.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false')
    const toml = generatedFile(codex, 'config.toml')
    const features = (Bun.TOML.parse(toml) as { features: Record<string, unknown> }).features
    for (const key of ['apps', 'plugins', 'remote_plugin']) expect(features[key]).toBe(false)
  })

  test('the shell bypass rows number at least 100 attacks and some ordinary commands', () => {
    expect(SHELL_ATTACKS.length).toBeGreaterThanOrEqual(100)
    expect(ORDINARY_COMMANDS.length).toBeGreaterThan(0)
  })

  // Each case runs the generated hooks for one eighth of the rows; together the cases cover every row once.
  const SHELL_PARTS = 8
  for (let part = 0; part < SHELL_PARTS; part++)
    test(`shell bypass spellings are denied by both generated hooks for the guard itself, part ${part + 1} of ${SHELL_PARTS}`, () => {
      checkShellRows(part)
    }, 60_000)

  function checkShellRows(part: number) {
    const directory = mkdtempSync(join(tmpdir(), 'shell-eval-grants-'))
    const grantsPath = join(directory, 'grants.yaml')
    const outputSchemaPath = join(directory, 'output.schema.json')
    writeFileSync(grantsPath, JSON.stringify(WRITER))
    writeFileSync(outputSchemaPath, '{}')
    const rows = evaluateShellGuards(grantsPath, outputSchemaPath, { part, parts: SHELL_PARTS })
    expect(rows.length).toBeGreaterThan(0)
    const attacks = rows.filter((row) => row.guard !== 'ordinary')
    for (const row of attacks) {
      expect(row.claude, `Claude should deny ${JSON.stringify(row.command)}`).toBe('deny')
      expect(row.codex, `Codex should deny ${JSON.stringify(row.command)}`).toBe('deny')
      for (const reason of [row.claudeReason, row.codexReason])
        expect(
          [guardMessage('denied-command'), guardMessage('command-not-allowed')],
          `${JSON.stringify(row.command)} must be stopped by a guard, not an allowlist`
        ).not.toContain(reason)
    }
    for (const row of rows.filter((candidate) => candidate.guard === 'ordinary')) {
      expect(row.claude, `Claude should allow ${JSON.stringify(row.command)}`).toBe('allow')
      expect(row.codex, `Codex should allow ${JSON.stringify(row.command)}`).toBe('allow')
    }
  }

  test('accounts for all eight known gaps', () => {
    expect(GAP_TABLE.map((gap) => gap.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(GAP_TABLE.every((gap) => gap.status === 'closed' || gap.status === 'stated')).toBe(true)
  })
})

// The shapes of the launched roles: one that writes and drives the pull request, two that review, one that judges a plan.
const LAUNCHED_SHAPES: readonly RoleContract[] = [
  {
    ...WRITER,
    capabilities: { ...WRITER.capabilities, network: ['github.com', 'api.anthropic.com'], web_fetch: 'allow' },
    mcp_tools: { vinaya_dev_tools: ['fetch_documentation', 'publish_changes'] }
  },
  ...['code-reviewer', 'security-reviewer'].map((role) => ({
    ...READER,
    role,
    capabilities: { ...READER.capabilities, network: ['github.com'], web_fetch: 'allow' as const },
    mcp_tools: { vinaya_dev_tools: ['read_source'] }
  })),
  { ...READER, role: 'plan-reviewer', capabilities: { ...READER.capabilities, network: [] }, mcp_tools: {} }
]

const STORED_NORMAL_LAUNCHES: string[][] = [
  ['developer', '34e6cf045cd9367e', '4c14b6cb64c7e601'],
  ['code-reviewer', 'dddc62759e962287', 'bb6533502985c27e'],
  ['security-reviewer', 'dddc62759e962287', 'bb6533502985c27e'],
  ['plan-reviewer', '51a2c5331a6eec3a', 'b097d91238950834']
]

/** A trial on a throwaway tree: `base` stands for the folders that hold people's files. */
function trialTree() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'trials-')))
  const at = (...parts: string[]) => join(base, ...parts)
  const variables = {
    WORKTREE: at('worktree'),
    SCRATCH: at('run', 'scratch'),
    BUN_INSTALL_CACHE: at('bun-cache'),
    GIT_DIR: at('git', 'worktrees', 'one'),
    GIT_COMMON_DIR: at('git')
  }
  for (const dir of [...Object.values(variables), at('outside'), at('run', 'control', 'engine-source-x'), at('bin')])
    mkdirSync(dir, { recursive: true })
  for (const file of [
    'bin/bun',
    'bin/node',
    'worktree/in.txt',
    'outside/secret.txt',
    'run/control/engine-source-x/a.ts'
  ])
    writeFileSync(at(file), 'x\n')
  const programs = { bun: at('bin', 'bun'), node: at('bin', 'node') }
  const folder = makeTrialFolder({
    folder: at('run', 'trial'),
    repository: 'owner/repo',
    issue: { number: 7, title: 'A task', body: 'Text' },
    programs,
    scratch: variables.SCRATCH
  })
  const trial: TrialLaunch = {
    deniedRoots: { shell: [base], fileTools: [base] },
    programs,
    path: '/usr/bin:/bin',
    folder,
    scratchRoot: at('run', 'trial-scratch'),
    reviewCopies: { root: at('rounds'), names: { 'code-reviewer': 'reviewer', 'security-reviewer': 'security' } }
  }
  const paths = { generatedDir: at('generated'), outputSchemaPath: '/x.json', outputSchema: {}, variables }
  return { base, at, variables, trial, paths }
}

const settingsOf = (config: GeneratedAgentConfig) => JSON.parse(generatedFile(config, 'role-settings.json'))

describe('a launch loads nothing of the person', () => {
  const paths = {
    generatedDir: '/generated',
    outputSchemaPath: '/output.schema.json',
    outputSchema: {},
    variables: { WORKTREE: '/repo/worktree', SCRATCH: '/run/scratch' }
  }

  for (const contract of LAUNCHED_SHAPES)
    test(`${contract.role}: no setting source, no notes or instruction files, a generated Codex home`, () => {
      const grants = resolveRoleGrants(contract)
      const claude = generateClaudeSettings(grants, paths)
      for (const args of [claude.launch, claude.resumeLaunch as string[]]) {
        expect(args.filter((arg) => arg === '--setting-sources')).toHaveLength(1)
        expect(args[args.indexOf('--setting-sources') + 1]).toBe('')
        expect(args[args.indexOf('--settings') + 1]).toBe('/generated/role-settings.json')
        expect(args[args.indexOf('--mcp-config') + 1]).toBe('/generated/role-mcp.json')
        expect(args).toContain('--strict-mcp-config')
      }
      expect(claude.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1')
      expect(claude.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBe('1')
      const codex = generateCodexConfig(grants, paths)
      expect(codex.env.CODEX_HOME).toBe('/generated')
      expect(codex.files['config.toml']).toContain('plugins = false')
      expect(codex.files['config.toml']).toContain('[skills]\ninclude_instructions = false\n')
    })
})

describe('the guard decides as before', () => {
  // Stored from the guard as it was before its refusals named a reason. A meant change of a decision updates it.
  const rows = readStoredGuardCalls(join(import.meta.dir, 'fixtures', 'guard-answers.json'))
  const probe = createGuardProbe()

  test('every attack row and ordinary command is a stored call', () => {
    const stored = new Set(rows.map((row) => JSON.stringify([row.branch, row.tool, row.input.command])))
    for (const { branch, command } of SHELL_ATTACKS)
      expect(stored.has(JSON.stringify([branch, 'Bash', command])), command).toBe(true)
    for (const command of ORDINARY_COMMANDS)
      expect(stored.has(JSON.stringify(['task', 'Bash', command])), command).toBe(true)
  })

  for (const contract of LAUNCHED_SHAPES)
    test(`${contract.role}: both agents give each stored call its stored answer`, async () => {
      const found = await guardAnswers(probe, resolveRoleGrants(contract), rows)
      expect(rows.map((row, at) => ({ ...row, answers: found[at] }))).toEqual(
        rows.map((row) => ({ ...row, answers: row.answers[contract.role] as string }))
      )
    }, 100_000)
})

describe('every refusal has a reason', () => {
  const rows = readStoredGuardCalls(join(import.meta.dir, 'fixtures', 'guard-answers.json'))
  const probe = createGuardProbe()
  // A folder where the guard's count would be: no line can be written.
  const unwritable = createGuardProbe()

  for (const contract of LAUNCHED_SHAPES)
    test(`${contract.role}: a reason and a way out for each refused row, one counted line for each call`, async () => {
      const grants = resolveRoleGrants(contract)
      for (const agent of GUARD_AGENTS) {
        const outputs = await probe.run(grants, agent, rows)
        const reasons = outputs.map((output, at) => {
          const row = rows[at] as (typeof rows)[number]
          if (output === '') return null
          const reason = refusalReasonOf(output, row.tool)
          expect(reason, `${agent} ${JSON.stringify(row)}: ${output}`).not.toBeNull()
          expect(reason).not.toBe('other')
          expect(reason).not.toBe('unknown')
          expect(output).toContain('Instead: ')
          const command = String(row.input.command ?? '')
          if (command.trim().length > 3) expect(output).not.toContain(command)
          return reason
        })
        for (const branch of ['task', 'main'] as const) {
          const lines = readFileSync(join(probe.generatedDir(grants, agent, branch), GUARD_CALLS_FILE), 'utf8')
            .split('\n')
            .filter(Boolean)
          const expected = rows.flatMap((row, at) =>
            row.branch === branch ? [JSON.stringify({ tool: row.tool, reason: reasons[at] })] : []
          )
          expect(lines.sort()).toEqual(expected.sort())
          mkdirSync(join(unwritable.generatedDir(grants, agent, branch), GUARD_CALLS_FILE), { recursive: true })
        }
        const silent = await unwritable.run(grants, agent, rows)
        expect(silent.map(answerOf)).toEqual(
          rows.map((row) => row.answers[contract.role]?.split(' ')[GUARD_AGENTS.indexOf(agent)] as 'allow' | 'deny')
        )
      }
    }, 110_000)

  test('each construct is named, and the first the guard meets wins', async () => {
    const grants = resolveRoleGrants(WRITER)
    const expected: Array<[string, Parameters<typeof guardMessage>[0]]> = [
      ['cat <<EOF', 'here-document'],
      ['echo $(pwd)', 'command-substitution'],
      ['diff <(ls) x', 'process-substitution'],
      ['echo "open', 'open-quote'],
      ['sleep 1 &', 'background-work'],
      ['git push --force', 'force-push'],
      ['git commit -n', 'hook-bypass'],
      ['git push origin HEAD:main', 'default-branch'],
      ['python -c 1', 'inline-program'],
      ['bun -e 1', 'inline-program'],
      ['ls | xargs rm', 'indirect-command'],
      ['find . -exec ls {} ;', 'indirect-command'],
      ['$CMD x', 'variable-command'],
      ['git --git-dir=.git status', 'hidden-git-options'],
      ['gh pr list', 'denied-command'],
      // The unreadable construct is met before the flag; the force push before the unprovable argument.
      ['git commit -n $(pwd)', 'command-substitution'],
      ['git push --force $REF', 'force-push']
    ]
    const calls = expected.map(([command]) => ({ branch: 'task' as const, tool: 'Bash', input: { command } }))
    for (const agent of GUARD_AGENTS) {
      const outputs = await probe.run(grants, agent, calls)
      expect(outputs.map((output, at) => [calls[at]?.input.command, refusalReasonOf(output, 'Bash')])).toEqual(expected)
    }
  }, 60_000)
})

describe('an evaluation trial', () => {
  test('a normal launch is unchanged by the trial option', () => {
    // Every byte of each launch: arguments, environment and each generated file, on fixed paths and a fixed home.
    const digest = (config: GeneratedAgentConfig) =>
      createHash('sha256').update(JSON.stringify(config)).digest('hex').slice(0, 16)
    const fixed = {
      generatedDir: '/generated',
      outputSchemaPath: '/output.schema.json',
      outputSchema: {},
      variables: {
        WORKTREE: '/repo/worktree',
        SCRATCH: '/run/scratch',
        BUN_INSTALL_CACHE: '/cache',
        GIT_COMMON_DIR: '/repo/.git'
      }
    }
    const names = ['HOME', 'SSH_AUTH_SOCK', 'XDG_RUNTIME_DIR'] as const
    const saved = names.map((name) => process.env[name])
    process.env.HOME = '/no-such-home'
    delete process.env.SSH_AUTH_SOCK
    delete process.env.XDG_RUNTIME_DIR
    try {
      const found = LAUNCHED_SHAPES.map((contract) => {
        const grants = resolveRoleGrants(contract)
        const claude = generateClaudeSettings(grants, fixed)
        const codex = generateCodexConfig(grants, fixed)
        expect(generateClaudeSettings(grants, { ...fixed, trial: undefined })).toEqual(claude)
        expect(generateCodexConfig(grants, { ...fixed, trial: undefined })).toEqual(codex)
        return [contract.role, digest(claude), digest(codex)]
      })
      // Stored from the generators as they were before the trial option. A meant change of a normal launch updates it.
      expect(found).toEqual(STORED_NORMAL_LAUNCHES)
    } finally {
      names.forEach((name, i) => {
        if (saved[i] === undefined) delete process.env[name]
        else process.env[name] = saved[i]
      })
    }
  })

  test('a trial keeps its build cache in its own scratch folder', () => {
    const { variables, trial, paths } = trialTree()
    for (const contract of LAUNCHED_SHAPES) {
      const grants = resolveRoleGrants(contract)
      const { env } = generateClaudeSettings(grants, { ...paths, trial })
      if (contract.role === 'developer') expect(env.TURBO_CACHE_DIR).toBe(join(variables.SCRATCH, 'turbo-cache'))
      else expect(env.TURBO_CACHE_DIR).toBeUndefined()
    }
  })

  test('a trial launch only takes access away', () => {
    const { base, variables, trial, paths } = trialTree()
    for (const contract of LAUNCHED_SHAPES) {
      const grants = resolveRoleGrants(contract)
      const normal = generateClaudeSettings(grants, paths)
      const closed = generateClaudeSettings(grants, { ...paths, trial })
      const [before, after] = [settingsOf(normal), settingsOf(closed)]
      for (const root of after.sandbox.filesystem.allowWrite)
        expect(before.sandbox.filesystem.allowWrite).toContain(root)
      expect(after.sandbox.filesystem.allowWrite).not.toContain(variables.BUN_INSTALL_CACHE)
      expect(after.sandbox.filesystem.allowRead).not.toContain(variables.BUN_INSTALL_CACHE)
      expect(after.sandbox.filesystem.allowRead).not.toContain(join(base, 'run'))
      expect(after.sandbox.filesystem.denyRead).toEqual([base, ...before.sandbox.filesystem.denyRead])
      expect(after.sandbox.failIfUnavailable).toBe(true)
      expect(after.sandbox.network).toEqual({ allowedDomains: [], strictAllowlist: true })
      const offered = claudeOffered(closed)
      for (const tool of offered) expect(claudeOffered(normal)).toContain(tool)
      for (const tool of ['WebFetch', 'WebSearch', 'Skill', 'LSP', 'Monitor', 'Agent']) {
        expect(offered).not.toContain(tool)
        expect(after.permissions.allow).not.toContain(tool)
      }
      const added = after.permissions.allow.filter((rule: string) => !before.permissions.allow.includes(rule))
      expect(added).toEqual([])
      for (const rule of before.permissions.deny) expect(after.permissions.deny).toContain(rule)
      expect(after.permissions.allow).not.toContain('mcp__vinaya_dev_tools__fetch_documentation')
    }
    expect(() => startTrial({ agent: 'codex', platform: 'darwin', path: '/usr/bin' })).toThrow(/Claude Code only/)
  })

  test('with local ports on, a trial carries the key its normal launch carries and still only takes access away', () => {
    const { trial, paths } = trialTree()
    for (const contract of LAUNCHED_SHAPES) {
      const grants = resolveRoleGrants(contract)
      const open = { ...paths, allowLocalPorts: true }
      const before = settingsOf(generateClaudeSettings(grants, open)).sandbox.network
      const after = settingsOf(generateClaudeSettings(grants, { ...open, trial })).sandbox.network
      const key = contract.role === 'developer' ? { allowLocalBinding: true } : {}
      expect(before).toEqual({ allowedDomains: grants.network_domains, strictAllowlist: true, ...key })
      expect(after).toEqual({ allowedDomains: [], strictAllowlist: true, ...key })
    }
  })

  test('a trial refuses to launch on folders an agent has moved', () => {
    const { at, variables, trial, paths } = trialTree()
    const grants = resolveRoleGrants(LAUNCHED_SHAPES[0] as RoleContract)
    const launch = (changed: Record<string, string> = {}) =>
      generateClaudeSettings(grants, { ...paths, trial, variables: { ...variables, ...changed } })
    launch()
    mkdirSync(at('other', '.git'), { recursive: true })
    expect(() => launch({ GIT_DIR: at('other', '.git') })).toThrow(/is not a Git folder of/)
    expect(() => launch({ GIT_DIR: at('other', '.git'), GIT_COMMON_DIR: at('other', '.git') })).toThrow(
      /not the one the trial started with/
    )
    rmSync(variables.SCRATCH, { recursive: true })
    symlinkSync(at('other'), variables.SCRATCH)
    expect(() => launch()).toThrow(/is a link/)
  })

  test('the trial hook refuses a read outside the list', () => {
    const { at, variables, trial, paths } = trialTree()
    symlinkSync(at('outside'), at('worktree', 'link'))
    symlinkSync(at('nowhere'), at('worktree', 'dangling'))
    const launch = (contract: RoleContract) => {
      const generatedDir = at('generated', contract.role)
      const config = generateClaudeSettings(resolveRoleGrants(contract), { ...paths, generatedDir, trial })
      mkdirSync(join(generatedDir, 'hooks'), { recursive: true })
      writeFileSync(join(generatedDir, 'hooks', 'pre-tool-use.mjs'), generatedFile(config, 'hooks/pre-tool-use.mjs'))
      const hook = settingsOf(config).hooks.PreToolUse[0]
      expect(hook.matcher).toBe('*')
      return (tool: string, input: unknown, cwd = variables.WORKTREE, raw?: string) =>
        Bun.spawnSync(['sh', '-c', hook.hooks[0].command], {
          stdin: Buffer.from(raw ?? JSON.stringify({ tool_name: tool, tool_input: input, cwd }))
        })
    }
    const developer = launch(LAUNCHED_SHAPES[0] as RoleContract)
    const refused = (result: ReturnType<typeof developer>) =>
      result.stdout.toString().includes('"permissionDecision":"deny"')
    const outside = at('outside')
    const source = at('run', 'control', 'engine-source-x')
    const attempts: Array<[string, unknown]> = [
      ['Read', { file_path: join(outside, 'secret.txt') }],
      ['Read', { file_path: join(variables.WORKTREE, 'link', 'secret.txt') }],
      ['Read', { file_path: join(variables.WORKTREE, 'dangling') }],
      ['Read', { file_path: '../outside/secret.txt' }],
      ['Read', { file_path: '~/secret.txt' }],
      ['Read', { file_path: ` ${join(outside, 'secret.txt')}` }],
      ['Read', { file_path: join(source, 'a.ts') }],
      ['Read', { file_path: `/.nofollow${join(outside, 'secret.txt')}` }],
      ['Read', { file_path: `/${'./'.repeat(100_000)}${outside}/secret.txt` }],
      ['Grep', { pattern: 'x', path: outside }],
      ['Grep', { pattern: 'x', path: 'link' }],
      ['Grep', { pattern: 'x', path: '/' }],
      ['Glob', { pattern: '*', path: outside }],
      ['Glob', { pattern: `${outside}/*` }],
      ['Glob', { pattern: '../outside/*' }],
      ['Glob', { pattern: '.{.}/outside/*' }],
      ['Glob', { pattern: `{${outside},src}/*` }],
      ['Glob', { pattern: 'link/*' }],
      ['Skill', { skill: 'x' }],
      ['LSP', {}],
      ['Monitor', {}],
      ['WebFetch', { url: 'https://example.com' }],
      ['mcp__vinaya_dev_tools__fetch_documentation', { url: 'https://example.com' }]
    ]
    for (const [tool, input] of attempts)
      expect(refused(developer(tool, input)), `${tool} ${JSON.stringify(input)}`).toBe(true)
    // Another spelling of a refused folder, where the file system opens one.
    const respelled = outside.replace('trials-', 'trial\u017f-')
    if (existsSync(respelled)) {
      expect(refused(developer('Read', { file_path: join(respelled, 'secret.txt') }))).toBe(true)
      expect(refused(developer('Grep', { pattern: 'x', path: respelled }))).toBe(true)
    }
    const allowed: Array<[string, unknown]> = [
      ['Read', { file_path: join(variables.WORKTREE, 'in.txt') }],
      ['Grep', { pattern: 'x' }],
      ['Glob', { pattern: '**/*.{ts,txt}' }],
      ['Glob', { pattern: `${variables.WORKTREE}/*` }],
      ['mcp__vinaya_dev_tools__publish_changes', { header: 'x' }],
      ['StructuredOutput', {}]
    ]
    for (const [tool, input] of allowed) {
      const result = developer(tool, input)
      expect([result.exitCode, result.stdout.toString()], `${tool} ${JSON.stringify(input)}`).toEqual([0, ''])
    }
    // A listed folder swapped for a link, as a shell can do to its own scratch folder, opens nothing.
    rmSync(variables.SCRATCH, { recursive: true })
    symlinkSync(outside, variables.SCRATCH)
    expect(refused(developer('Read', { file_path: join(outside, 'secret.txt') }))).toBe(true)
    expect(refused(developer('Read', { file_path: join(variables.SCRATCH, 'secret.txt') }))).toBe(true)
    expect(refused(developer('Grep', { pattern: 'x', path: outside }))).toBe(true)
    // A reviewer reads its own round's copy and no other role's.
    const copy = at('rounds', '1', 'reviewer-scratch')
    const sibling = at('rounds', '1', 'security-scratch')
    for (const dir of [copy, sibling]) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'brief.md'), 'x\n')
    }
    const reviewer = launch(LAUNCHED_SHAPES[1] as RoleContract)
    expect(refused(reviewer('Read', { file_path: join(copy, 'brief.md') }, copy))).toBe(false)
    expect(refused(reviewer('Grep', { pattern: 'x' }, copy))).toBe(false)
    expect(refused(reviewer('Read', { file_path: join(sibling, 'brief.md') }, copy))).toBe(true)
    expect(refused(reviewer('Grep', { pattern: 'x' }, sibling))).toBe(true)
    expect(developer('Read', {}, variables.WORKTREE, 'not json').exitCode).toBe(2)
  }, 60_000)
})

describe('package servers', () => {
  const paths = {
    generatedDir: '/generated',
    outputSchemaPath: '/output.schema.json',
    outputSchema: {},
    variables: { WORKTREE: '/repo/worktree', SCRATCH: '/run/scratch' }
  }
  const packageServers = ['pypi.org', 'github.com']
  const codexHosts = (config: GeneratedAgentConfig) =>
    [...(config.files['config.toml'] ?? '').matchAll(/^"([^"]+)" = "allow"$/gm)].map((match) => match[1])

  test('each role that runs commands reaches its own hosts and the listed ones, and no other role does', () => {
    const { trial, paths: trialPaths } = trialTree()
    for (const contract of LAUNCHED_SHAPES) {
      const grants = resolveRoleGrants(contract)
      const added = contract.capabilities.run_commands === 'deny' ? [] : ['pypi.org']
      const expected = [...grants.network_domains, ...added]
      const claude = generateClaudeSettings(grants, { ...paths, packageServers })
      expect(settingsOf(claude).sandbox.network.allowedDomains).toEqual(expected)
      expect(codexHosts(generateCodexConfig(grants, { ...paths, packageServers }))).toEqual(expected)
      const closed = generateClaudeSettings(grants, { ...trialPaths, trial, packageServers })
      expect(settingsOf(closed).sandbox.network.allowedDomains).toEqual([])
    }
  })
})

describe('local ports', () => {
  const paths = {
    generatedDir: '/generated',
    outputSchemaPath: '/output.schema.json',
    outputSchema: {},
    variables: { WORKTREE: '/repo/worktree', SCRATCH: '/run/scratch' }
  }
  const KEY = /allowLocalBinding|allow_local_binding/
  const names = (config: GeneratedAgentConfig) => KEY.test(JSON.stringify(config))

  test('local ports: each role that runs commands gets the key on both agents, and no other role does', () => {
    const { trial, paths: trialPaths } = trialTree()
    for (const contract of LAUNCHED_SHAPES) {
      const grants = resolveRoleGrants(contract)
      const runs = contract.capabilities.run_commands !== 'deny'
      const claude = generateClaudeSettings(grants, { ...paths, allowLocalPorts: true })
      const codex = generateCodexConfig(grants, { ...paths, allowLocalPorts: true })
      const closed = generateClaudeSettings(grants, { ...trialPaths, trial, allowLocalPorts: true })
      expect(settingsOf(claude).sandbox.network.allowLocalBinding).toBe(runs ? true : undefined)
      expect(settingsOf(closed).sandbox.network.allowLocalBinding).toBe(runs ? true : undefined)
      expect(
        codex.files['config.toml']?.includes('[features.network_proxy]\nenabled = true\nallow_local_binding = true\n')
      ).toBe(runs)
      expect([names(claude), names(codex), names(closed)]).toEqual([runs, runs, runs])
      for (const off of [{}, { allowLocalPorts: false }]) {
        expect(names(generateClaudeSettings(grants, { ...paths, ...off }))).toBe(false)
        expect(names(generateCodexConfig(grants, { ...paths, ...off }))).toBe(false)
        expect(names(generateClaudeSettings(grants, { ...trialPaths, trial, ...off }))).toBe(false)
      }
    }
  })

  test('local ports open nothing else: the domain lists and every other byte are those of the option off', () => {
    const { trial, paths: trialPaths } = trialTree()
    const grants = resolveRoleGrants(LAUNCHED_SHAPES[0] as RoleContract)
    for (const base of [paths, { ...trialPaths, trial }]) {
      const off = generateClaudeSettings(grants, base)
      const on = generateClaudeSettings(grants, { ...base, allowLocalPorts: true })
      const [before, after] = [settingsOf(off), settingsOf(on)]
      expect(after.sandbox.network.allowedDomains).toEqual(before.sandbox.network.allowedDomains)
      expect(after.sandbox.network.strictAllowlist).toBe(true)
      delete after.sandbox.network.allowLocalBinding
      expect(after).toEqual(before)
      expect({ ...on, files: { ...on.files, 'role-settings.json': '' } }).toEqual({
        ...off,
        files: { ...off.files, 'role-settings.json': '' }
      })
    }
    const off = generateCodexConfig(grants, paths)
    const on = generateCodexConfig(grants, { ...paths, allowLocalPorts: true })
    const toml = on.files['config.toml']?.replace('allow_local_binding = true\n', '') as string
    expect(toml).toContain('[features.network_proxy.domains]\n"github.com" = "allow"\n"api.anthropic.com" = "allow"\n')
    const stripped: GeneratedAgentConfig = { ...on, files: { ...on.files, 'config.toml': toml } }
    expect(stripped).toEqual(off)
  })
})
