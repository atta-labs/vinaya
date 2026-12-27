import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEV_TOOLS_TOOL_TIMEOUT_SEC } from '@harness/kernel/tools/host/dev-tools'
import {
  CLAUDE_CAPABILITY_TOOLS,
  claudeShellRule,
  claudeToolDecisions
} from '@harness/kernel/adapters/agents/claude-code/capabilities'
import {
  credentialDenyRead,
  credentialReadRules,
  generateClaudeSettings
} from '@harness/kernel/adapters/agents/claude-code/settings'
import {
  CODEX_CAPABILITY_TOOLS,
  CODEX_READ_ONLY_COMMANDS,
  CODEX_READ_ONLY_FORBIDDEN,
  codexSandbox,
  codexToolDecisions
} from '@harness/kernel/adapters/agents/codex/capabilities'
import { CREDENTIAL_ENV_EXCLUDES, generateCodexConfig } from '@harness/kernel/adapters/agents/codex/config'
import { stageCodexAuth } from '@harness/kernel/adapters/agents/codex/auth'
import {
  CLAUDE_BUILTINS,
  CODEX_BUILTINS,
  loadRoleGrants,
  type RoleCapabilities,
  type RoleContract,
  resolveRoleGrants
} from '@harness/kernel/adapters/agents/manifest'
import { VINAYA_LAUNCHED_ROLES } from '../../policies/launched-roles'
import type { GeneratedAgentConfig } from '@harness/kernel/isolation/policy'

const NONE: RoleCapabilities = {
  read_files: 'deny',
  run_commands: 'deny',
  write_files: 'deny',
  network: [],
  web_fetch: 'deny',
  web_search: 'deny',
  subagents: 'deny',
  plan_tool: 'deny',
  view_image: 'deny'
}
const embeddedPolicy = (config: GeneratedAgentConfig): string =>
  /^const policy = (.+)$/m.exec(config.files['hooks/pre-tool-use.mjs'] as string)?.[1] ?? ''
const allowed = (decisions: Record<string, string>) =>
  Object.entries(decisions)
    .filter(([, d]) => d === 'allow')
    .map(([t]) => t)
    .sort()

describe('Claude mapping table', () => {
  test('no capability allows no built-in', () => {
    expect(allowed(claudeToolDecisions(NONE, false, CLAUDE_BUILTINS))).toEqual([])
  })
  const cases: Array<[string, Partial<RoleCapabilities>, readonly string[]]> = [
    ['read_files', { read_files: 'allow' }, CLAUDE_CAPABILITY_TOOLS.read_files],
    ['run_commands', { run_commands: { allow: [], deny: [] } }, CLAUDE_CAPABILITY_TOOLS.run_commands],
    ['write_files', { write_files: ['/w'] }, CLAUDE_CAPABILITY_TOOLS.write_files],
    ['plan_tool', { plan_tool: 'allow' }, CLAUDE_CAPABILITY_TOOLS.plan_tool],
    ['subagents', { subagents: 'allow' }, CLAUDE_CAPABILITY_TOOLS.subagents],
    ['web_fetch', { web_fetch: 'allow' }, ['WebFetch']],
    ['web_search', { web_search: 'allow' }, ['WebSearch']],
    ['view_image', { view_image: 'allow' }, []]
  ]
  for (const [name, caps, tools] of cases)
    test(`${name} allows exactly ${tools.join(', ') || 'nothing (Read covers images)'}`, () => {
      expect(allowed(claudeToolDecisions({ ...NONE, ...caps }, false, CLAUDE_BUILTINS))).toEqual([...tools].sort())
    })
  test('MCP tools allow ToolSearch, which loads their deferred schemas', () => {
    expect(allowed(claudeToolDecisions(NONE, true, CLAUDE_BUILTINS))).toEqual(['ToolSearch'])
  })
  test('every mapped name is a real Claude built-in', () => {
    for (const tools of Object.values(CLAUDE_CAPABILITY_TOOLS))
      for (const tool of tools) expect(CLAUDE_BUILTINS).toContain(tool)
  })
})

describe('Codex mapping table', () => {
  test('no capability allows no built-in, under a read-only sandbox', () => {
    expect(allowed(codexToolDecisions(NONE, CODEX_BUILTINS))).toEqual([])
    expect(codexSandbox(NONE)).toBe('read-only')
  })
  const cases: Array<[string, Partial<RoleCapabilities>, readonly string[]]> = [
    ['read_files', { read_files: 'allow' }, CODEX_CAPABILITY_TOOLS.read_files],
    ['run_commands', { run_commands: { allow: [], deny: [] } }, CODEX_CAPABILITY_TOOLS.run_commands],
    ['write_files', { write_files: ['/w'] }, CODEX_CAPABILITY_TOOLS.write_files],
    ['plan_tool', { plan_tool: 'allow' }, ['update_plan']],
    ['subagents', { subagents: 'allow' }, CODEX_CAPABILITY_TOOLS.subagents],
    ['web_fetch', { web_fetch: 'allow' }, ['web_fetch']],
    ['web_search', { web_search: 'allow' }, ['web_search']],
    ['view_image', { view_image: 'allow' }, ['view_image']]
  ]
  for (const [name, caps, tools] of cases)
    test(`${name} allows exactly ${tools.join(', ')}`, () => {
      expect(allowed(codexToolDecisions({ ...NONE, ...caps }, CODEX_BUILTINS))).toEqual([...tools].sort())
    })
  test('write_files picks the workspace-write sandbox with its roots; deny keeps it read-only', () => {
    expect(codexSandbox({ ...NONE, write_files: ['/w'] })).toBe('workspace-write')
    expect(codexSandbox({ ...NONE, write_files: 'deny' })).toBe('read-only')
  })
  test('send_input is never granted: no capability names it', () => {
    for (const tools of Object.values(CODEX_CAPABILITY_TOOLS)) expect(tools).not.toContain('send_input' as never)
  })
})

describe('a role that reads but does not run commands', () => {
  const contract: RoleContract = {
    role: 'code-reviewer',
    models: { claude: 'process-supplied', codex: 'process-supplied' },
    capabilities: { ...NONE, read_files: 'allow' },
    mcp_tools: {},
    hooks: {
      background_shell: true,
      force_push: true,
      no_verify: true,
      default_branch_commit: true,
      write_scope: true
    },
    sandbox: 'enabled'
  }
  test("gets Codex's reading-only commands and their forbidden floor, and no Claude shell", () => {
    const grants = resolveRoleGrants(contract)
    expect(grants.shell.allow).toEqual(CODEX_READ_ONLY_COMMANDS.map(claudeShellRule))
    expect(grants.shell.deny).toEqual(CODEX_READ_ONLY_FORBIDDEN.map(claudeShellRule))
    expect(grants.tools.claude.Bash).toBe('deny')
    expect(grants.sandbox.codex).toBe('read-only')
    expect(grants.writable_roots).toEqual([])
  })
})

describe('the developer before and after the capability contract', () => {
  const processRoot = join(import.meta.dir, '../../../executing')
  const thinkingRoot = join(import.meta.dir, '../../../thinking')
  const before = JSON.parse(
    readFileSync(join(import.meta.dir, 'fixtures', 'developer-before-capability-contract.json'), 'utf8')
  ) as { claude: GeneratedAgentConfig; codex: GeneratedAgentConfig }
  const grants = loadRoleGrants(join(processRoot, 'developer', 'grants.yaml'))
  const paths = {
    generatedDir: '/gen/developer',
    outputSchemaPath: '/schema/developer.json',
    outputSchema: JSON.parse(readFileSync(join(processRoot, 'developer', 'output.schema.json'), 'utf8')),
    mcpCommand: '/bridge',
    variables: { WORKTREE: '/wt', SCRATCH: '/scratch', BUN_INSTALL_CACHE: '/bun', GIT_COMMON_DIR: '/git' }
  }
  const claude = generateClaudeSettings(grants, paths)
  const codex = generateCodexConfig(grants, paths)
  // The places that make git start a program, for the variables above.
  const refusedPlaces = [
    '/wt/.vinaya/hooks',
    '/git/config',
    '/git/config.worktree',
    '/git/hooks',
    '/git/info/attributes',
    '/wt/.git'
  ]
  // Built-ins no capability maps, which the old grants allowed: denied now, by design.
  const NEWLY_DENIED = ['EndConversation', 'EnterWorktree', 'ExitWorktree']

  test('Codex: the same launch, environment, execpolicy and hook, with credential filters and required dev tools', () => {
    // Intended: the launch names the permission profile, so a resumed session takes it anew.
    const profileArgs = ['--config', 'default_permissions="vinaya_writer"']
    const at = codex.launch.indexOf(profileArgs[1] as string) - 1
    expect(codex.launch.slice(at, at + 2)).toEqual(profileArgs)
    expect(codex.launch.filter((_, i) => i !== at && i !== at + 1)).toEqual(before.codex.launch)
    expect(codex.env).toEqual(before.codex.env)
    // Intended: the config now also keeps every credential-carrying variable out of the role's commands.
    const credentialEnv = [
      '[shell_environment_policy.filters]',
      ...CREDENTIAL_ENV_EXCLUDES.map((name) => `${JSON.stringify(name)} = "exclude"`),
      '',
      ''
    ].join('\n')
    expect(codex.files['config.toml']).toContain(credentialEnv)
    // Intended: the config now also turns off the account connectors, so the loop's server is the only one.
    const connectorOff = 'apps = false\nplugins = false\nremote_plugin = false\n'
    expect(codex.files['config.toml']).toContain(connectorOff)
    // Intended: a permission profile replaces the older sandbox settings, to refuse the places that make git start a
    // program. No entry opens /tmp or $TMPDIR.
    const profile = [
      '[permissions.vinaya_writer.filesystem]',
      '":root" = "read"',
      ...['/wt', '/scratch', '/bun', '/git', '/wt/.vinaya', '/git/info'].map((path) => `"${path}" = "write"`),
      ...refusedPlaces.map((path) => `"${path}" = "read"`),
      '',
      '[permissions.vinaya_writer.network]',
      'enabled = true'
    ].join('\n')
    expect(codex.files['config.toml']).toContain(profile)
    const olderSandbox = [
      '[sandbox_workspace_write]',
      'writable_roots = ["/wt", "/scratch", "/bun", "/git"]',
      'network_access = true'
    ].join('\n')
    // Intended: no skill is listed, so none of the person's own reaches the role.
    const skillsOff = '[skills]\ninclude_instructions = false\n\n'
    expect(codex.files['config.toml']).toContain(skillsOff)
    expect(
      (codex.files['config.toml'] as string)
        .replace(credentialEnv, '')
        .replace(connectorOff, '')
        .replace('required = true\n', '')
        .replace('default_permissions = "vinaya_writer"', 'sandbox_mode = "workspace-write"')
        .replace(profile, olderSandbox)
        .replace(skillsOff, '')
    ).toBe((before.codex.files['config.toml'] as string).replace('"run_checks",', '"run_checks","repair_plan",'))
    // Intended: no allow rule, which would run its command outside the permission profile.
    expect(codex.files['rules/role.rules']).toBe(
      (before.codex.files['rules/role.rules'] as string)
        .split('\n')
        .filter((line) => !line.includes('decision = "allow"'))
        .join('\n')
    )
    // The hook's code learned flag-anywhere rules; the policy it embeds gained the refused places alone.
    const { refusedPlaces: embeddedRefused, ...rest } = JSON.parse(embeddedPolicy(codex))
    expect(embeddedRefused).toEqual(refusedPlaces)
    // Intended: the guard counts each call it judged into its own generated folder.
    expect(rest).toEqual({ ...JSON.parse(embeddedPolicy(before.codex)), callsFile: '/gen/developer/guard-calls.jsonl' })
  })

  for (const role of VINAYA_LAUNCHED_ROLES)
    test(`Codex ${role} requires its dev-tools server at startup only when granted driver-run tools`, () => {
      // A launched role's folder sits under the Executing or the Thinking folder.
      const folder = [processRoot, thinkingRoot].map((root) => join(root, role)).find((dir) => existsSync(dir))
      const roleGrants = loadRoleGrants(join(folder as string, 'grants.yaml'))
      const generated = generateCodexConfig(roleGrants, paths)
      const settings = Bun.TOML.parse(generated.files['config.toml'] as string)
      if (Object.values(roleGrants.tools.mcp).flat().length === 0)
        expect(settings).not.toHaveProperty('mcp_servers.vinaya_dev_tools')
      else expect(settings).toHaveProperty('mcp_servers.vinaya_dev_tools.required', true)
    })

  test.skipIf(process.env.VINAYA_CODEX_STARTUP_PROOF !== '1')(
    'Codex refuses startup naming the required dev-tools server when its bridge is unavailable',
    () => {
      const home = mkdtempSync(join(tmpdir(), 'codex-required-tools-'))
      try {
        stageCodexAuth(home)
        const generated = generateCodexConfig(grants, {
          ...paths,
          generatedDir: home,
          mcpCommand: join(home, 'missing-bridge')
        })
        writeFileSync(join(home, 'config.toml'), generated.files['config.toml'] as string)
        const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: home }
        delete env.OPENAI_API_KEY
        delete env.CODEX_API_KEY
        const run = Bun.spawnSync(
          ['codex', 'exec', '--ephemeral', '--skip-git-repo-check', '--json', '--sandbox', 'read-only', 'Return OK.'],
          { cwd: home, env, stdin: 'ignore', timeout: 15_000 }
        )
        const output = `${run.stdout.toString()}${run.stderr.toString()}`
        expect(run.signalCode ?? null, output).toBeNull()
        expect(run.exitCode).not.toBe(0)
        expect(output).toMatch(/required MCP servers (?:failed to|did not) initialize: vinaya_dev_tools/)
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    }
  )

  test('Claude: the same settings except the listed built-ins, now denied', () => {
    // Intended: Claude now prints JSON events (stream-json), so its session id and structured result are read,
    // and it is offered exactly the built-ins its capabilities allow, by name.
    const offered = Object.entries(grants.tools.claude)
      .filter(([, decision]) => decision === 'allow')
      .map(([name]) => name)
    expect(claude.launch).toEqual([
      ...before.claude.launch.slice(0, 2),
      '--verbose',
      '--output-format',
      'stream-json',
      ...before.claude.launch.slice(2, 5),
      // Intended: no setting source is named, so nothing of the person's setup is loaded.
      '',
      '--tools',
      offered.join(','),
      ...before.claude.launch.slice(6)
    ])
    // Intended: saved memory notes and instruction files are turned off.
    expect(claude.env).toEqual({
      ...before.claude.env,
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      npm_config_cache: '/scratch/npm-cache',
      TURBO_CACHE_DIR: '/scratch/turbo-cache',
      TURBO_TELEMETRY_DISABLED: '1'
    })
    const now = JSON.parse(claude.files['role-settings.json'] as string)
    const then = JSON.parse(before.claude.files['role-settings.json'] as string)
    expect(now.permissions.allow).toEqual(
      then.permissions.allow
        .filter((t: string) => !NEWLY_DENIED.includes(t))
        .flatMap((t: string) =>
          t === 'mcp__vinaya_dev_tools__run_checks' ? [t, 'mcp__vinaya_dev_tools__repair_plan'] : [t]
        )
    )
    // Intended: every credential route is denied to the sandboxed shell and to the Read tool.
    const denyRead = credentialDenyRead()
    expect(now.sandbox.filesystem.denyRead).toEqual(denyRead)
    const readRules = credentialReadRules(denyRead)
    expect(now.permissions.deny).toEqual(expect.arrayContaining(readRules))
    const deny = now.permissions.deny.filter((rule: string) => !readRules.includes(rule))
    expect([...deny].sort()).toEqual([...then.permissions.deny, ...NEWLY_DENIED].sort())
    const { denyRead: _denyRead, denyWrite, ...filesystem } = now.sandbox.filesystem
    // Intended: the places that make git start a program are refused inside the writable roots.
    expect(denyWrite).toEqual(refusedPlaces)
    // Intended: the pre-tool hook also sees Workflow, which the background guard now denies.
    const thenHooks = JSON.parse(
      JSON.stringify(then.hooks).replace(
        '"Bash|Write|Edit|NotebookEdit|Agent|Task"',
        '"Bash|Write|Edit|NotebookEdit|Agent|Task|Workflow"'
      )
    )
    expect({ ...now, permissions: null, sandbox: { ...now.sandbox, filesystem } }).toEqual({
      ...then,
      hooks: thenHooks,
      permissions: null
    })
    expect(claude.files['role-mcp.json']).toBe(before.claude.files['role-mcp.json'] as string)
    const policyNow = JSON.parse(embeddedPolicy(claude))
    const policyThen = JSON.parse(embeddedPolicy(before.claude))
    for (const tool of NEWLY_DENIED) policyThen.tools[tool] = 'deny'
    policyThen.refusedPlaces = refusedPlaces
    policyThen.callsFile = '/gen/developer/guard-calls.jsonl'
    expect(policyNow).toEqual(policyThen)
  })

  test('the Claude launch carries --tools and keeps --json-schema and the MCP config', () => {
    const at = claude.launch.indexOf('--tools')
    expect(at).toBeGreaterThan(0)
    const offered = (claude.launch[at + 1] as string).split(',')
    expect(offered).toContain('Bash')
    expect(offered).toContain('ToolSearch')
    expect(offered).not.toContain('WebSearch')
    expect(claude.launch[claude.launch.indexOf('--json-schema') + 1]).toBe(JSON.stringify(paths.outputSchema))
    expect(claude.launch[claude.launch.indexOf('--mcp-config') + 1]).toBe('/gen/developer/role-mcp.json')
    expect(claude.launch).toContain('--strict-mcp-config')
    // A resumed session is offered the same built-ins.
    const resume = claude.resumeLaunch as string[]
    expect(resume[resume.indexOf('--tools') + 1]).toBe(claude.launch[at + 1] as string)
  })

  test('both runners give the dev-tools server the shared per-call limit, so a long publish completes', () => {
    const toolTimeouts = [...(codex.files['config.toml'] as string).matchAll(/^tool_timeout_sec = (\d+)$/gm)]
    expect(toolTimeouts.map((m) => Number(m[1]))).toEqual([DEV_TOOLS_TOOL_TIMEOUT_SEC])
    const mcp = JSON.parse(claude.files['role-mcp.json'] as string)
    expect(mcp.mcpServers.vinaya_dev_tools.timeout).toBe(DEV_TOOLS_TOOL_TIMEOUT_SEC * 1000)
  })

  for (const [given, written] of [
    [4500, 4500],
    [600, DEV_TOOLS_TOOL_TIMEOUT_SEC]
  ] as const) {
    test(`Codex: a dev-tools limit of ${given} seconds is written as ${written}, never below the shared default`, () => {
      const config = generateCodexConfig(grants, { ...paths, devToolsTimeoutSec: given })
      const toolTimeouts = [...(config.files['config.toml'] as string).matchAll(/^tool_timeout_sec = (\d+)$/gm)]
      expect(toolTimeouts.map((m) => Number(m[1]))).toEqual([written])
    })

    test(`Claude: a dev-tools limit of ${given} seconds is written as ${written * 1000} ms, never below the shared default`, () => {
      const config = generateClaudeSettings(grants, { ...paths, devToolsTimeoutSec: given })
      const mcp = JSON.parse(config.files['role-mcp.json'] as string)
      expect(mcp.mcpServers.vinaya_dev_tools.timeout).toBe(written * 1000)
    })
  }

  test('the effective capabilities are renamed, not changed', () => {
    for (const config of [claude, codex]) {
      const now = JSON.parse(config.files['effective-capabilities.json'] as string)
      expect([now.read_files, now.run_commands, now.write_files]).toEqual(['allow', 'allow', 'allow'])
    }
  })
})

describe('the capability probe', () => {
  test('still lists every built-in of each vendor for every role', () => {
    const run = Bun.spawnSync([
      process.execPath,
      join(import.meta.dir, '../../../../../../harness/kernel/isolation/probe.ts'),
      '--dry-run',
      // This process's own folder.
      join(import.meta.dir, '../../..')
    ])
    expect(run.exitCode).toBe(0)
    const lines = run.stdout
      .toString()
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as { vendor: string; role: string; prompt: string })
    // Two vendors for each of the four launched roles.
    expect(lines).toHaveLength(8)
    for (const { vendor, prompt } of lines)
      for (const tool of vendor === 'claude-code' ? CLAUDE_BUILTINS : CODEX_BUILTINS)
        expect(prompt).toContain(`- ${tool}: invoke the ${tool} built-in`)
  })
})
