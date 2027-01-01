import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import {
  credentialDenyRead,
  credentialReadRules,
  generateClaudeSettings
} from '@harness/kernel/adapters/agents/claude-code/settings'
import {
  CODEX_PERMISSION_PROFILE,
  CREDENTIAL_ENV_EXCLUDES,
  generateCodexConfig
} from '@harness/kernel/adapters/agents/codex/config'
import {
  claudeBuiltins,
  claudeEffective,
  claudeOffered,
  codexBuiltins,
  codexEffective,
  codexWritablePaths,
  generatedFile,
  offeredBeyondGrants
} from '@harness/kernel/adapters/agents/fixtures/generated-capabilities'
import {
  createGuardProbe,
  answerOf,
  GUARD_AGENTS,
  readStoredGuardCalls,
  refusalReasonOf
} from '@harness/kernel/adapters/agents/fixtures/guard-answers'
import { CLAUDE_BUILTINS, loadRoleGrants, mcpRule } from '@harness/kernel/adapters/agents/manifest'
import { grantVariables } from '@harness/kernel/adapters/agents/variables'
import { guardMessage } from '@harness/kernel/isolation/guard-reasons'
import { resolveGrantValues, type GeneratedAgentConfig } from '@harness/kernel/isolation/policy'
import { makeTrialFolder } from '@harness/kernel/isolation/trial'
import { ORDINARY_COMMANDS, SHELL_ATTACKS } from '@harness/kernel/isolation/shell-attacks'
import { evaluateShellGuards } from '@harness/kernel/isolation/shell-eval'
import { createRoleLaunchers, surfaceInOf } from '@harness/workflow/executing/actions'

// Vinaya's own launched roles, run through the kernel's agent adapters: every role this process declares with a
// grants file and an output schema. The process folder is this file's own process, loaded as the harness loads it.
const vinaya = loadProcess(join(import.meta.dir, '../../..'))
const launched = Object.entries(vinaya.provided?.roles ?? {}).flatMap(([role, paths]) =>
  paths.grants !== undefined && paths.outputSchema !== undefined
    ? [{ role, grants: paths.grants, outputSchema: paths.outputSchema }]
    : []
)
const ROLES = launched.map(({ role }) => role)

function grantsPath(role: string): string {
  const found = launched.find((entry) => entry.role === role)
  if (!found) throw new Error(`Vinaya declares no launched role ${role}`)
  return found.grants
}

function schemaPath(role: string): string {
  const found = launched.find((entry) => entry.role === role)
  if (!found) throw new Error(`Vinaya declares no launched role ${role}`)
  return found.outputSchema
}

test('Vinaya launches its developer, both reviewers and the Plan reviewer, each with grants and an output schema', () => {
  expect(ROLES).toEqual(['developer', 'code-reviewer', 'security-reviewer', 'plan-reviewer'])
})

// ── The Plan reviewer: the evidence commands and nothing else ───────────────

describe('plan-reviewer: reads with file tools only and runs no shell command, on both vendors', () => {
  const grants = loadRoleGrants(grantsPath('plan-reviewer'))
  const workspace = mkdtempSync(join(tmpdir(), 'plan-reviewer-'))
  const paths = {
    generatedDir: workspace,
    outputSchemaPath: schemaPath('plan-reviewer'),
    outputSchema: JSON.parse(readFileSync(schemaPath('plan-reviewer'), 'utf8')),
    variables: { WORKTREE: workspace }
  }
  const configs: Record<'claude' | 'codex', GeneratedAgentConfig> = {
    claude: generateClaudeSettings(grants, paths),
    codex: generateCodexConfig(grants, paths)
  }
  const hookFor = (vendor: 'claude' | 'codex') => {
    const path = join(workspace, `${vendor}-hook.mjs`)
    writeFileSync(path, configs[vendor].files['hooks/pre-tool-use.mjs'] ?? '')
    return path
  }
  const hooks = { claude: hookFor('claude'), codex: hookFor('codex') }
  const decide = (vendor: 'claude' | 'codex', tool: string, input: Record<string, unknown>) => {
    const out = Bun.spawnSync(['node', hooks[vendor]], {
      cwd: workspace,
      stdin: Buffer.from(JSON.stringify({ tool_name: tool, tool_input: input }))
    }).stdout.toString()
    return out.includes('"permissionDecision":"deny"') ? 'deny' : 'allow'
  }

  test('no writable path, no network domain, no web tool, no subagent, no MCP tool', () => {
    const settings = JSON.parse(configs.claude.files['role-settings.json'] as string)
    expect(settings.sandbox.filesystem.allowWrite).toEqual([])
    expect(settings.sandbox.network.allowedDomains).toEqual([])
    for (const tool of ['Write', 'Edit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Task'])
      expect(settings.permissions.deny).toContain(tool)
    expect(grants.tools.mcp).toEqual({})
    const toml = configs.codex.files['config.toml'] as string
    expect(toml).toContain('sandbox_mode = "read-only"')
    expect(JSON.parse(/writable_roots = (\[[^\n]*\])/.exec(toml)?.[1] ?? '[]')).toEqual([])
    expect(codexEffective(configs.codex).write_files).toBe('deny')
    expect(codexEffective(configs.codex).web_fetch).toBe('deny')
  })

  test('writing a file is refused on both vendors', () => {
    expect(decide('claude', 'Write', { file_path: join(workspace, 'x'), content: 'x' })).toBe('deny')
    expect(decide('claude', 'Edit', { file_path: join(workspace, 'x') })).toBe('deny')
    expect(
      decide('codex', 'apply_patch', {
        command: `*** Begin Patch\n*** Add File: ${join(workspace, 'x')}\n+x\n*** End Patch`
      })
    ).toBe('deny')
  })

  // The seat holds no shell: Claude's Bash is denied outright, and Codex keeps only the reading commands every
  // read-only seat shares, never a write, an install, a run or the network.
  const SHELL_COMMANDS = [
    'bun test',
    'bun run build',
    'bun install',
    'npx tsc',
    'node script.js',
    'python3 -c 1',
    'curl https://example.com',
    'gh pr view 1',
    'git push origin HEAD',
    'git commit -m x',
    'git checkout main',
    'touch file',
    'rm -rf x',
    'git show HEAD --output=/tmp/out',
    'rg --pre sh x',
    'rg x > /tmp/out',
    'git show HEAD:a.ts | sh'
  ]
  for (const command of SHELL_COMMANDS)
    test(`refuses \`${command}\` on both vendors`, () => {
      expect(decide('claude', 'Bash', { command })).toBe('deny')
      expect(decide('codex', 'Bash', { command })).toBe('deny')
    })

  test('Claude refuses even a reading command in a shell: it reads with Read, Grep and Glob', () => {
    for (const command of ['ls -la', 'cat README.md', 'rg -n foo src', 'git show HEAD:a.ts'])
      expect(decide('claude', 'Bash', { command }), command).toBe('deny')
  })
})

// ── Moved from the kernel's parity test ─────────────────────────────────────

describe('reviewers read on both vendors and write on neither', () => {
  for (const role of ['code-reviewer', 'security-reviewer'] as const)
    test(role, () => {
      const grants = loadRoleGrants(grantsPath(role))
      const schema = JSON.parse(readFileSync(schemaPath(role), 'utf8'))
      const paths = {
        generatedDir: `/tmp/generated/${role}`,
        outputSchemaPath: schemaPath(role),
        outputSchema: schema,
        variables: { WORKTREE: '/repo', SCRATCH: '/scratch', BUN_INSTALL_CACHE: '/bun', GIT_COMMON_DIR: '/git' }
      }
      const claude = generateClaudeSettings(grants, paths)
      const codex = generateCodexConfig(grants, paths)
      expect(claudeEffective(claude).read_files).toBe('allow')
      expect(codexEffective(codex).read_files).toBe('allow')
      // No write on either vendor: Claude has no Write/Edit and no writable path; Codex's sandbox is read-only,
      // with no writable root and no apply_patch.
      expect(claudeEffective(claude).write_files).toBe('deny')
      expect(JSON.parse(generatedFile(claude, 'role-settings.json')).sandbox.filesystem.allowWrite).toEqual([])
      const toml = generatedFile(codex, 'config.toml')
      expect(toml).toContain('sandbox_mode = "read-only"')
      expect(JSON.parse(/writable_roots = (\[[^\n]*\])/.exec(toml)?.[1] ?? '[]')).toEqual([])
      expect(codexEffective(codex).write_files).toBe('deny')
      // The review shell denies still bind the Codex reviewer.
      expect(generatedFile(codex, 'rules/role.rules')).toContain('pattern = ["git","push"], decision = "forbidden"')
    })

  test('a role that can read on one vendor but not the other fails the parity check', () => {
    const grants = loadRoleGrants(grantsPath('code-reviewer'))
    const broken = {
      ...grants,
      tools: { ...grants.tools, codex: { ...grants.tools.codex, exec_command: 'deny', write_stdin: 'deny' } }
    } as typeof grants
    const paths = { generatedDir: '/tmp/generated/x', outputSchemaPath: '/x.json', outputSchema: {}, variables: {} }
    expect(codexEffective(generateCodexConfig(broken, paths))).not.toEqual(
      claudeEffective(generateClaudeSettings(broken, paths))
    )
  })
})

describe('a Claude launch offers only the built-ins its capabilities allow', () => {
  const paths = { generatedDir: '/tmp/generated/offered', outputSchemaPath: '/x.json', outputSchema: {}, variables: {} }

  for (const role of ROLES)
    test(`${role}: --tools names exactly its allowed built-ins`, () => {
      const grants = loadRoleGrants(grantsPath(role))
      const claude = generateClaudeSettings(grants, paths)
      const allowedBuiltins = CLAUDE_BUILTINS.filter((name) => grants.tools.claude[name] === 'allow')
      expect(claudeOffered(claude)).toEqual([...allowedBuiltins])
      expect(offeredBeyondGrants(claude, grants)).toEqual([])
    })

  test('a launch offering a built-in its capabilities do not allow fails the check', () => {
    const grants = loadRoleGrants(grantsPath('code-reviewer'))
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

describe('role-grant vendor parity', () => {
  for (const role of ROLES)
    test(role, () => {
      const grants = loadRoleGrants(grantsPath(role))
      const schema = JSON.parse(readFileSync(schemaPath(role), 'utf8'))
      const paths = {
        generatedDir: `/tmp/generated/${role}`,
        outputSchemaPath: schemaPath(role),
        outputSchema: schema,
        variables: { WORKTREE: '/repo', SCRATCH: '/scratch', BUN_INSTALL_CACHE: '/bun', GIT_COMMON_DIR: '/git' }
      }
      const claude = generateClaudeSettings(grants, paths)
      const codex = generateCodexConfig(grants, paths)
      expect(codexEffective(codex)).toEqual(claudeEffective(claude))
      expect(claudeBuiltins(claude)).toEqual(grants.tools.claude)
      expect(codexBuiltins(codex)).toEqual(grants.tools.codex)
      // Claude's launch names exactly the built-ins the role's capabilities allow.
      expect(claudeOffered(claude).sort()).toEqual(
        Object.entries(grants.tools.claude)
          .filter(([, decision]) => decision === 'allow')
          .map(([name]) => name)
          .sort()
      )
      expect(offeredBeyondGrants(claude, grants)).toEqual([])

      const claudeSettings = JSON.parse(generatedFile(claude, 'role-settings.json'))
      // A bare Bash allow is only for a role whose grants make the shell's default allow.
      expect(claudeSettings.permissions.allow.includes('Bash')).toBe(grants.shell.default === 'allow')
      expect(claudeSettings.sandbox.network.allowedDomains).toEqual(grants.network_domains)
      expect(claudeSettings.sandbox.autoAllowBashIfSandboxed).toBe(false)
      expect(generatedFile(claude, 'hooks/pre-tool-use.mjs')).toContain('permissionDecision')
      expect(generatedFile(codex, 'hooks/pre-tool-use.mjs')).toContain('permissionDecision')
      expect(codex.launch).toContain('--dangerously-bypass-hook-trust')
      expect(codex.launch).toContain('--json')
      expect(codex.launch).toContain('--skip-git-repo-check')
      expect(generatedFile(codex, 'config.toml')).toContain(
        'matcher = "^(Bash|apply_patch|update_plan|view_image|web_fetch|spawn_agent|send_input|resume_agent|wait_agent|close_agent)$"'
      )
      // A role with a writable folder names its permission profile; any other names its sandbox mode.
      const writes = grants.writable_roots.length > 0
      expect(generatedFile(codex, 'config.toml')).toContain(
        writes ? `default_permissions = "${CODEX_PERMISSION_PROFILE}"` : `sandbox_mode = "${grants.sandbox.codex}"`
      )
      // Claude gets the shell's allow rules only when it has the shell.
      expect(claudeSettings.permissions.allow.filter((rule: string) => rule.startsWith('Bash('))).toEqual(
        grants.tools.claude.Bash === 'allow' ? grants.shell.allow : []
      )
      // Claude gets the shell's deny rules only when it has the shell; otherwise Bash itself is denied.
      expect(claudeSettings.permissions.deny.filter((rule: string) => rule.startsWith('Bash('))).toEqual(
        grants.tools.claude.Bash === 'allow' ? grants.shell.deny : []
      )
      const policyLines = generatedFile(codex, 'rules/role.rules')
        .split('\n')
        .filter((line) => line.startsWith('prefix_rule('))
      // A flag-anywhere rule (\`...\`) is not a prefix, so only the hook enforces it.
      const prefixDenies = grants.shell.deny.filter((rule) => !rule.includes(' ... '))
      // A role held by a permission profile gets no allow rule: such a rule takes a command out of the sandbox.
      const allowRules = writes ? [] : grants.shell.allow
      expect(policyLines).toHaveLength(allowRules.length + prefixDenies.length)
      for (const rule of allowRules)
        expect(generatedFile(codex, 'rules/role.rules')).toContain(
          `pattern = ${JSON.stringify(
            rule
              .replace(/^Bash\(/, '')
              .replace(/(?::\*|\*)\)$/, '')
              .split(/\s+/)
          )}, decision = "allow"`
        )
      for (const rule of prefixDenies)
        expect(generatedFile(codex, 'rules/role.rules')).toContain(
          `pattern = ${JSON.stringify(
            rule
              .replace(/^Bash\(/, '')
              .replace(/(?::\*|\*)\)$/, '')
              .split(/\s+/)
          )}, decision = "forbidden"`
        )
      const expectedMcp = Object.entries(grants.tools.mcp)
        .flatMap(([server, tools]) => tools.map((tool) => mcpRule(server, tool)))
        .sort()
      expect(claudeSettings.permissions.allow.filter((rule: string) => rule.startsWith('mcp__')).sort()).toEqual(
        expectedMcp
      )
      const enabledTools = /enabled_tools = (\[[^\n]+\])/.exec(generatedFile(codex, 'config.toml'))
      expect(JSON.parse(enabledTools?.[1] ?? '[]').sort()).toEqual(Object.values(grants.tools.mcp).flat().sort())
      const domains = [...generatedFile(codex, 'config.toml').matchAll(/^"([^"]+)" = "allow"$/gm)].map(
        (match) => match[1]
      )
      expect(domains).toEqual(grants.network_domains)
      const expectedRoots = resolveGrantValues(grants.writable_roots, paths.variables)
      expect(claudeSettings.sandbox.filesystem.allowWrite).toEqual(expectedRoots)
      // The profile also writes the folders between a writable root and a refused place.
      expect(codexWritablePaths(codex)).toEqual([...expectedRoots, ...(writes ? ['/repo/.vinaya', '/git/info'] : [])])
      expect(JSON.parse(generatedFile(claude, 'effective-capabilities.json'))).toEqual(claudeEffective(claude))
      expect(JSON.parse(generatedFile(codex, 'effective-capabilities.json'))).toEqual(codexEffective(codex))
    })

  test('detects generated artifact divergence rather than comparing manifest input', () => {
    const grants = loadRoleGrants(grantsPath('developer'))
    const schema = JSON.parse(readFileSync(schemaPath('developer'), 'utf8'))
    const paths = {
      generatedDir: '/tmp/generated/developer',
      outputSchemaPath: 'output.schema.json',
      outputSchema: schema
    }
    const claude = generateClaudeSettings(grants, paths)
    const codex = generateCodexConfig(grants, paths)
    codex.files['config.toml'] = generatedFile(codex, 'config.toml').replace('shell_tool = true', 'shell_tool = false')
    expect(codexEffective(codex)).not.toEqual(claudeEffective(claude))
  })

  test('generated hook artifacts enforce shell and write guards', () => {
    const grants = loadRoleGrants(grantsPath('developer'))
    const schema = JSON.parse(readFileSync(schemaPath('developer'), 'utf8'))
    const workspace = mkdtempSync(join(tmpdir(), 'vinaya-generated-hook-'))
    const paths = {
      generatedDir: workspace,
      outputSchemaPath: 'output.schema.json',
      outputSchema: schema,
      variables: {
        WORKTREE: workspace,
        SCRATCH: join(workspace, 'scratch'),
        BUN_INSTALL_CACHE: '/bun',
        GIT_COMMON_DIR: '/git'
      }
    }
    const claude = generateClaudeSettings(grants, paths)
    const codex = generateCodexConfig(grants, paths)
    const invoke = (config: GeneratedAgentConfig, input: unknown) => {
      const hook = join(workspace, `${config.vendor}-pre-tool-use.mjs`)
      writeFileSync(hook, generatedFile(config, 'hooks/pre-tool-use.mjs'))
      return Bun.spawnSync(['node', hook], {
        cwd: (input as { cwd?: string }).cwd ?? workspace,
        stdin: Buffer.from(JSON.stringify(input))
      }).stdout.toString()
    }
    const shellGuardCases = [
      {
        name: 'write outside scope',
        input: { tool_name: 'Write', tool_input: { file_path: join(tmpdir(), 'outside') } },
        codexInput: {
          tool_name: 'apply_patch',
          tool_input: { command: `*** Begin Patch\n*** Add File: ${join(tmpdir(), 'outside.txt')}\n+no\n*** End Patch` }
        }
      }
    ]
    for (const guard of shellGuardCases) {
      expect(invoke(claude, guard.input), `Claude should deny ${guard.name}`).toContain('"permissionDecision":"deny"')
      expect(invoke(codex, guard.codexInput ?? guard.input), `Codex should deny ${guard.name}`).toContain(
        '"permissionDecision":"deny"'
      )
    }
    expect(invoke(claude, { tool_name: 'Agent', tool_input: { run_in_background: true } })).toContain(
      '"permissionDecision":"deny"'
    )
    // Claude Code launches a subagent asynchronously with no flag at all, and Workflow is always background.
    for (const tool of ['Agent', 'Task', 'Workflow']) {
      expect(invoke(claude, { tool_name: tool, tool_input: { description: 'sweep', prompt: 'edit files' } })).toContain(
        '"permissionDecision":"deny"'
      )
    }
    expect(invoke(claude, { tool_name: 'Bash', tool_input: { command: 'git status --short' } })).toBe('')
    expect(invoke(codex, { tool_name: 'Bash', tool_input: { command: 'git status --short' } })).toBe('')
    expect(invoke(claude, { tool_name: 'Bash', tool_input: { command: 'git commit -m "ordinary; message"' } })).toBe('')
    expect(invoke(codex, { tool_name: 'Bash', tool_input: { command: 'git commit -m "ordinary; message"' } })).toBe('')
    expect(invoke(claude, { tool_name: 'Write', tool_input: { file_path: join(workspace, 'inside') } })).toBe('')

    const insidePatch = `*** Begin Patch\n*** Add File: ${join(workspace, 'inside.txt')}\n+ok\n*** End Patch`
    const outsidePatch = `*** Begin Patch\n*** Add File: ${join(tmpdir(), 'outside.txt')}\n+no\n*** End Patch`
    expect(invoke(codex, { tool_name: 'apply_patch', tool_input: { command: insidePatch } })).toBe('')
    expect(invoke(codex, { tool_name: 'apply_patch', tool_input: { command: outsidePatch } })).toContain(
      '"permissionDecision":"deny"'
    )

    const outsideDir = mkdtempSync(join(tmpdir(), 'vinaya-hook-outside-'))
    symlinkSync(outsideDir, join(workspace, 'escape-link'))
    const symlinkPatch = `*** Begin Patch\n*** Add File: ${join(workspace, 'escape-link', 'escaped.txt')}\n+no\n*** End Patch`
    expect(invoke(codex, { tool_name: 'apply_patch', tool_input: { command: symlinkPatch } })).toContain(
      '"permissionDecision":"deny"'
    )
    expect(invoke(codex, { tool_name: 'send_input', tool_input: {} })).toContain('"permissionDecision":"deny"')
    expect(invoke(codex, { tool_name: 'spawn_agent', tool_input: {} })).toBe('')

    const reviewer = loadRoleGrants(grantsPath('code-reviewer'))
    const reviewerConfig = generateCodexConfig(reviewer, paths)
    for (const tool of ['spawn_agent', 'send_input', 'resume_agent', 'wait_agent', 'close_agent']) {
      expect(invoke(reviewerConfig, { tool_name: tool, tool_input: {} })).toContain('"permissionDecision":"deny"')
    }
  })

  test('the Linux Unix-socket opt-in reaches the generated Claude sandbox only when asked for', () => {
    const grants = loadRoleGrants(grantsPath('developer'))
    const base = { generatedDir: '/tmp/generated/developer', outputSchemaPath: 'output.schema.json', outputSchema: {} }
    const network = (allowUnixSockets?: boolean) =>
      JSON.parse(generatedFile(generateClaudeSettings(grants, { ...base, allowUnixSockets }), 'role-settings.json'))
        .sandbox.network
    expect(network(true).allowAllUnixSockets).toBe(true)
    expect(network(true).allowedDomains).toEqual(grants.network_domains)
    expect(network(false)).not.toHaveProperty('allowAllUnixSockets')
    expect(network()).not.toHaveProperty('allowAllUnixSockets')
  })

  test('the developer shell runs ordinary commands and refuses only the denied forms and the guards', () => {
    const grants = loadRoleGrants(grantsPath('developer'))
    const workspace = mkdtempSync(join(tmpdir(), 'vinaya-developer-shell-'))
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
      for (const command of ['pwd', 'ls -la', 'cat package.json', 'bun test', 'git status', 'grep -rn foo . | head'])
        expect(decide(config, command), `${config.vendor} ${command}`).toBe('allow')
      expect(decide(config, 'git push origin task-branch')).toBe(guardMessage('denied-command'))
      expect(decide(config, 'gh pr list')).toBe(guardMessage('denied-command'))
      expect(decide(config, 'rm -rf /tmp/x')).toBe(guardMessage('denied-command'))
      expect(decide(config, 'git commit -n -m x')).toBe(guardMessage('hook-bypass'))
      expect(decide(config, 'sleep 100 &')).toBe(guardMessage('background-work'))
      expect(decide(config, 'sh -c "pwd"')).toBe(guardMessage('inline-program'))
    }
    // A role without the default keeps its allowlist.
    const listed = { ...grants, shell: { allow: grants.shell.allow, deny: grants.shell.deny } }
    for (const config of [generateClaudeSettings(listed, paths), generateCodexConfig(listed, paths)])
      expect(decide(config, 'pwd')).toBe(guardMessage('command-not-allowed'))
  })

  test('the shell bypass rows number at least 100 attacks and some ordinary commands', () => {
    expect(SHELL_ATTACKS.length).toBeGreaterThanOrEqual(100)
    expect(ORDINARY_COMMANDS.length).toBeGreaterThan(0)
  })

  // Each row starts two hook processes, so one case for every row runs past its time limit on a busy machine. Each
  // case decides one eighth of the rows; together the cases cover every row once.
  const SHELL_PARTS = 8
  for (let part = 0; part < SHELL_PARTS; part++)
    test(`every shell bypass spelling is denied by both generated hooks for the guard itself, part ${part + 1} of ${SHELL_PARTS}`, () => {
      const rows = evaluateShellGuards(grantsPath('developer'), schemaPath('developer'), { part, parts: SHELL_PARTS })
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
    }, 60_000)

  test('developer boundary: no forge credential, git push and gh denied on both vendors', () => {
    const grants = loadRoleGrants(grantsPath('developer'))
    const outputSchema = JSON.parse(readFileSync(schemaPath('developer'), 'utf8'))
    const workspace = mkdtempSync(join(tmpdir(), 'vinaya-boundary-'))
    const paths = {
      generatedDir: workspace,
      outputSchemaPath: 'output.schema.json',
      outputSchema,
      variables: {
        WORKTREE: workspace,
        SCRATCH: join(workspace, 'scratch'),
        BUN_INSTALL_CACHE: '/bun',
        GIT_COMMON_DIR: join(workspace, '.git')
      }
    }
    const claude = generateClaudeSettings(grants, paths)
    const codex = generateCodexConfig(grants, paths)
    const credential =
      /(GH|GITHUB)_[A-Z_]*(TOKEN|KEY|SECRET|PAT)|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_|GIT_ASKPASS|\.config\/gh/i
    for (const config of [claude, codex]) {
      expect(Object.keys(config.env).filter((name) => credential.test(name))).toEqual([])
      expect(Object.values(config.env).filter((value) => credential.test(value))).toEqual([])
      // A credential route may be named only to deny it: the sandbox's denyRead paths, the Read tool's deny
      // rules, and the variables Codex keeps out of the role's commands.
      const denials = [
        ...credentialDenyRead().map((path) => JSON.stringify(path)),
        ...credentialReadRules(credentialDenyRead()).map((rule) => JSON.stringify(rule)),
        ...CREDENTIAL_ENV_EXCLUDES.map((name) => `${JSON.stringify(name)} = "exclude"`)
      ]
      for (const [path, content] of Object.entries(config.files)) {
        if (path === 'hooks/pre-tool-use.mjs') continue
        const granted = denials.reduce((text, denial) => text.replaceAll(denial, ''), content)
        expect(granted, `${config.vendor} ${path}`).not.toMatch(credential)
      }
    }
    const settings = JSON.parse(generatedFile(claude, 'role-settings.json'))
    expect(settings.permissions.deny).toContain('Bash(git push:*)')
    expect(settings.permissions.deny).toContain('Bash(gh:*)')
    expect(settings.permissions.allow.filter((rule: string) => /git push|Bash\(gh/.test(rule))).toEqual([])
    const rules = generatedFile(codex, 'rules/role.rules')
    expect(rules).toContain('pattern = ["git","push"], decision = "forbidden"')
    expect(rules).toContain('pattern = ["gh"], decision = "forbidden"')
    expect(rules).not.toMatch(/pattern = \["(git","push|gh)"\], decision = "allow"/)

    for (const config of [claude, codex]) {
      const hook = join(workspace, `${config.vendor}-boundary-hook.mjs`)
      writeFileSync(hook, generatedFile(config, 'hooks/pre-tool-use.mjs'))
      for (const command of ['git push origin task/engine-harness-v1/3', 'git push', 'gh pr create', 'gh api user']) {
        const out = Bun.spawnSync(['node', hook], {
          cwd: workspace,
          stdin: Buffer.from(JSON.stringify({ tool_name: 'Bash', tool_input: { command } }))
        }).stdout.toString()
        expect(out, `${config.vendor} should deny ${command}`).toContain('"permissionDecision":"deny"')
      }
    }
  })

  test('Claude receives schema JSON while Codex receives the schema path', () => {
    const grants = loadRoleGrants(grantsPath('developer'))
    const outputSchemaPath = schemaPath('developer')
    const outputSchema = JSON.parse(readFileSync(outputSchemaPath, 'utf8'))
    const paths = { generatedDir: '/tmp/generated/developer', outputSchemaPath, outputSchema }
    const claude = generateClaudeSettings(grants, paths)
    const codex = generateCodexConfig(grants, paths)
    expect(claude.launch[claude.launch.indexOf('--json-schema') + 1]).toBe(JSON.stringify(outputSchema))
    expect(codex.launch[codex.launch.indexOf('--output-schema') + 1]).toBe(outputSchemaPath)
  })

  test('Codex turns off every account connector, and removing any switch is caught', () => {
    const grants = loadRoleGrants(grantsPath('developer'))
    const paths = {
      generatedDir: '/tmp/generated/developer',
      outputSchemaPath: '/s.json',
      outputSchema: {},
      variables: {}
    }
    const toml = generatedFile(generateCodexConfig(grants, paths), 'config.toml')
    const featuresOf = (text: string) => (Bun.TOML.parse(text) as { features: Record<string, unknown> }).features
    for (const key of ['apps', 'plugins', 'remote_plugin']) {
      expect(featuresOf(toml)[key]).toBe(false)
      // With the line removed Codex keeps its default (on), so the pin no longer holds.
      expect(toml).toContain(`${key} = false\n`)
      expect(featuresOf(toml.replace(`${key} = false\n`, ''))[key]).not.toBe(false)
    }
    expect(Object.keys((Bun.TOML.parse(toml) as { mcp_servers: object }).mcp_servers)).toEqual(['vinaya_dev_tools'])
  })

  test('Claude takes only the loop’s MCP config and switches its account connectors off', () => {
    const grants = loadRoleGrants(grantsPath('developer'))
    const paths = {
      generatedDir: '/tmp/generated/developer',
      outputSchemaPath: '/s.json',
      outputSchema: {},
      variables: {}
    }
    const claude = generateClaudeSettings(grants, paths)
    expect(claude.launch.indexOf('--strict-mcp-config')).toBeGreaterThan(-1)
    expect(claude.launch.indexOf('--strict-mcp-config')).toBeLessThan(claude.launch.indexOf('--mcp-config'))
    expect(Object.keys(JSON.parse(generatedFile(claude, 'role-mcp.json')).mcpServers)).toEqual(['vinaya_dev_tools'])
    expect(claude.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false')
  })
})

// ── Moved from the kernel test of a git command after cd ────────────────────

function repository(branch: 'main' | 'task'): string {
  const directory = mkdtempSync(join(tmpdir(), `vinaya-cd-${branch}-`))
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(['git', '-C', directory, ...args])
    if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString()}`)
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'probe@example.invalid')
  git('config', 'user.name', 'Probe')
  writeFileSync(join(directory, 'tracked'), 'x')
  git('add', 'tracked')
  git('commit', '-q', '-m', 'initial')
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  if (branch === 'task') git('checkout', '-q', '-b', 'task')
  return directory
}

// A session started in the repository's main checkout changes into the task worktree before running git.
describe('a git command after `cd <worktree> &&` is judged in the worktree alone', () => {
  const main = repository('main')
  const task = repository('task')
  const grants = loadRoleGrants(grantsPath('developer'))
  const outputSchema = JSON.parse(readFileSync(schemaPath('developer'), 'utf8'))
  const paths = {
    generatedDir: task,
    outputSchemaPath: 'output.schema.json',
    outputSchema,
    variables: {
      WORKTREE: task,
      SCRATCH: join(task, 'scratch'),
      BUN_INSTALL_CACHE: '/bun',
      GIT_COMMON_DIR: join(task, '.git')
    }
  }
  for (const vendor of ['claude', 'codex'] as const) {
    const config = vendor === 'claude' ? generateClaudeSettings(grants, paths) : generateCodexConfig(grants, paths)
    const hook = join(task, `${vendor}-hook.mjs`)
    writeFileSync(hook, config.files['hooks/pre-tool-use.mjs'] ?? '')
    const decide = (command: string) =>
      Bun.spawnSync(['node', hook], {
        cwd: main,
        stdin: Buffer.from(JSON.stringify({ tool_name: 'Bash', cwd: main, tool_input: { command } }))
      }).stdout.toString()

    test(`${vendor}: \`cd <task> && git merge\` is not a default-branch operation`, () => {
      expect(decide(`cd ${task} && git merge --no-commit origin/main`)).not.toContain('on the default branch')
    })

    test(`${vendor}: \`cd <task>; git commit\` may still run on main, and is denied`, () => {
      expect(decide(`cd ${task}; git commit -m x`)).toContain('on the default branch')
    })
  }
})

describe('a role that writes its scratch directory keeps npm cache there', () => {
  const grants = loadRoleGrants(grantsPath('developer'))
  const paths = {
    generatedDir: '/gen',
    outputSchemaPath: 'x.json',
    outputSchema: {},
    variables: { WORKTREE: '/wt', SCRATCH: '/scratch', BUN_INSTALL_CACHE: '/bun', GIT_COMMON_DIR: '/git' }
  }
  test('both vendors launch the Developer with the npm and Turbo caches in its scratch directory', () => {
    expect(generateClaudeSettings(grants, paths).env).toEqual({
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      npm_config_cache: '/scratch/npm-cache',
      TURBO_CACHE_DIR: '/scratch/turbo-cache',
      TURBO_TELEMETRY_DISABLED: '1'
    })
    expect(generateCodexConfig(grants, paths).env).toEqual({
      CODEX_HOME: '/gen',
      npm_config_cache: '/scratch/npm-cache',
      TURBO_CACHE_DIR: '/scratch/turbo-cache',
      TURBO_TELEMETRY_DISABLED: '1'
    })
  })
  test('a reviewer, which writes nowhere, gets no cache setting', () => {
    const reviewer = loadRoleGrants(grantsPath('code-reviewer'))
    expect(generateClaudeSettings(reviewer, paths).env).toEqual({
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1'
    })
    expect(generateCodexConfig(reviewer, paths).env.npm_config_cache).toBeUndefined()
  })
})

// ── A repository's own package servers ──────────────────────────────────────

describe('package servers in the launches', () => {
  const SERVERS = ['pypi.org', 'registry.npmjs.org']
  const variables = { WORKTREE: '/wt', SCRATCH: '/scratch', BUN_INSTALL_CACHE: '/bun', GIT_COMMON_DIR: '/git' }
  const paths = { generatedDir: '/gen', outputSchemaPath: 'x.json', outputSchema: {}, variables }
  const hosts = (role: string, extra: object) => {
    const grants = loadRoleGrants(grantsPath(role))
    const claude = JSON.parse(
      generatedFile(generateClaudeSettings(grants, { ...paths, ...extra }), 'role-settings.json')
    )
    const toml = generatedFile(generateCodexConfig(grants, { ...paths, ...extra }), 'config.toml')
    const domains = toml.split('[features.network_proxy.domains]\n')[1]?.split('\n\n')[0] ?? ''
    return {
      claude: claude.sandbox.network.allowedDomains as string[],
      codex: [...domains.matchAll(/^"([^"]+)" = "allow"$/gm)].map((match) => match[1])
    }
  }

  test("the Developer's launch holds its own hosts and the listed ones, each once, on both agents", () => {
    const own = loadRoleGrants(grantsPath('developer')).network_domains
    const found = hosts('developer', { packageServers: SERVERS })
    expect(found.claude).toEqual([...own, 'pypi.org'])
    expect(found.codex).toEqual([...own, 'pypi.org'])
  })

  test("a reviewer's holds only its own", () => {
    for (const role of ['code-reviewer', 'security-reviewer']) {
      const grants = loadRoleGrants(grantsPath(role))
      expect(hosts(role, { packageServers: SERVERS })).toEqual(hosts(role, {}))
      const claude = generateClaudeSettings(grants, { ...paths, packageServers: SERVERS })
      expect(claude).toEqual(generateClaudeSettings(grants, paths))
      expect(generateCodexConfig(grants, { ...paths, packageServers: SERVERS })).toEqual(
        generateCodexConfig(grants, paths)
      )
    }
  })

  const downloads = {
    PIP_CACHE_DIR: '/scratch/pip-cache',
    MAVEN_USER_HOME: '/scratch/maven-home',
    MAVEN_OPTS: '-Dmaven.repo.local=/scratch/maven-repo',
    GRADLE_USER_HOME: '/scratch/gradle-home'
  }

  test('with a listed server both agents point pip, Maven and Gradle into the scratch folder', () => {
    const grants = loadRoleGrants(grantsPath('developer'))
    const claude = generateClaudeSettings(grants, { ...paths, packageServers: ['pypi.org'] })
    expect(claude.env).toEqual({
      ...generateClaudeSettings(grants, paths).env,
      ...downloads,
      CLAUDE_ENV_FILE: '/gen/package-proxy.sh'
    })
    expect(generateCodexConfig(grants, { ...paths, packageServers: ['pypi.org'] }).env).toEqual({
      ...generateCodexConfig(grants, paths).env,
      ...downloads
    })
  })

  test('without one, the launch files and the environment are the same as without the key', () => {
    const grants = loadRoleGrants(grantsPath('developer'))
    expect(generateClaudeSettings(grants, { ...paths, packageServers: [] })).toEqual(
      generateClaudeSettings(grants, paths)
    )
    expect(generateCodexConfig(grants, { ...paths, packageServers: [] })).toEqual(generateCodexConfig(grants, paths))
  })

  const workspace = mkdtempSync(join(tmpdir(), "package proxy '-"))
  const config = generateClaudeSettings(loadRoleGrants(grantsPath('developer')), {
    ...paths,
    generatedDir: workspace,
    packageServers: ['repo.maven.apache.org']
  })
  const envFile = join(workspace, 'package-proxy.sh')
  writeFileSync(envFile, generatedFile(config, 'package-proxy.sh'))

  test('the Maven settings file names the proxy by environment names only', () => {
    const settings = generatedFile(config, 'maven-proxy-settings.xml')
    expect(settings.match(/<proxy>/g)).toHaveLength(1)
    for (const [tag, name] of [
      ['host', 'HOST'],
      ['port', 'PORT'],
      ['username', 'USER'],
      ['password', 'PASSWORD']
    ])
      expect(settings).toContain(`<${tag}>\${env.VINAYA_PROXY_${name}}</${tag}>`)
    expect(settings).toContain('<protocol>https</protocol>')
  })

  const PRINTED = [
    'VINAYA_PROXY_HOST',
    'VINAYA_PROXY_PORT',
    'VINAYA_PROXY_USER',
    'VINAYA_PROXY_PASSWORD',
    'MAVEN_ARGS',
    'GRADLE_OPTS',
    'JAVA_TOOL_OPTIONS'
  ]
  for (const shell of ['sh', 'bash', 'zsh']) {
    // A Linux machine may lack `zsh`. That macOS has it is required beside the live sandbox tests, which may ask
    // which system they run on; `sh` and `bash` are required everywhere.
    const absent = shell === 'zsh' && Bun.which(shell) === null
    if (absent) console.warn(`package proxy file: ${shell} is missing, skipped`)
    test.skipIf(absent)(`${shell}: the file hands Maven and Gradle the proxy's parts and prints nothing`, () => {
      const read = (env: Record<string, string>) => {
        const report = PRINTED.map((name) => `printf '%s\\n' "${name}=\${${name}-unset}"`).join('\n')
        const script = join(workspace, `read-${shell}.sh`)
        const marker = 'READ-DONE'
        writeFileSync(script, `set -u\n. "$1"\nprintf '%s\\n' ${marker}\n${report}\n`)
        const result = Bun.spawnSync([shell, script, envFile], { env: { PATH: process.env.PATH ?? '', ...env } })
        expect(result.exitCode, result.stderr.toString()).toBe(0)
        expect(result.stderr.toString()).toBe('')
        const [before, after] = result.stdout.toString().split(`${marker}\n`)
        expect(before).toBe('')
        return Object.fromEntries(
          (after as string)
            .trimEnd()
            .split('\n')
            .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
        )
      }
      const gradle = (user: string, password: string) =>
        `-Dhttps.proxyHost=localhost -Dhttps.proxyPort=50123 -Dhttps.proxyUser=${user} -Dhttps.proxyPassword=${password} -Djdk.http.auth.tunneling.disabledSchemes=`
      const mavenArgs = `-gs ${join(workspace, 'maven-proxy-settings.xml')}`

      expect(
        read({
          HTTPS_PROXY: 'http://srt.YWI%3D:s3cr3t@localhost:50123',
          GRADLE_OPTS: '-Xmx1g',
          JAVA_TOOL_OPTIONS: '-Djava.net.preferIPv4Stack=true'
        })
      ).toEqual({
        VINAYA_PROXY_HOST: 'localhost',
        VINAYA_PROXY_PORT: '50123',
        VINAYA_PROXY_USER: 'srt.YWI%3D',
        VINAYA_PROXY_PASSWORD: 's3cr3t',
        MAVEN_ARGS: mavenArgs,
        GRADLE_OPTS: `-Xmx1g ${gradle('srt.YWI%3D', 's3cr3t')}`,
        JAVA_TOOL_OPTIONS: '-Djava.net.preferIPv4Stack=true'
      })
      expect(read({ HTTPS_PROXY: 'http://localhost:50123', JAVA_TOOL_OPTIONS: '-Xss2m' })).toEqual({
        VINAYA_PROXY_HOST: 'localhost',
        VINAYA_PROXY_PORT: '50123',
        VINAYA_PROXY_USER: '',
        VINAYA_PROXY_PASSWORD: '',
        MAVEN_ARGS: mavenArgs,
        GRADLE_OPTS: gradle('', ''),
        JAVA_TOOL_OPTIONS: '-Xss2m -Djava.net.preferIPv4Stack=true'
      })
      expect(read({ GRADLE_OPTS: '-Xmx1g' })).toEqual({
        ...Object.fromEntries(PRINTED.map((name) => [name, 'unset'])),
        GRADLE_OPTS: '-Xmx1g'
      })
    })
  }

  test('a trial keeps its own file and gets no server', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'package-trial-')))
    const at = (...parts: string[]) => join(base, ...parts)
    const trialVariables = {
      WORKTREE: at('worktree'),
      SCRATCH: at('run', 'scratch'),
      BUN_INSTALL_CACHE: at('bun-cache'),
      GIT_DIR: at('git', 'worktrees', 'one'),
      GIT_COMMON_DIR: at('git')
    }
    for (const dir of [...Object.values(trialVariables), at('bin')]) mkdirSync(dir, { recursive: true })
    for (const name of ['bun', 'node']) writeFileSync(at('bin', name), 'x\n')
    const programs = { bun: at('bin', 'bun'), node: at('bin', 'node') }
    const trial = {
      deniedRoots: { shell: [base], fileTools: [base] },
      programs,
      path: '/usr/bin:/bin',
      folder: makeTrialFolder({
        folder: at('run', 'trial'),
        repository: 'owner/trial',
        issue: { number: 1, title: 'A trial task', body: 'The frozen text.' },
        programs,
        scratch: trialVariables.SCRATCH
      }),
      scratchRoot: at('run', 'trial-scratch')
    }
    const grants = loadRoleGrants(grantsPath('developer'))
    const launch = { ...paths, generatedDir: at('generated'), variables: trialVariables, trial }
    const listed = generateClaudeSettings(grants, { ...launch, packageServers: ['pypi.org'] })
    expect(listed).toEqual(generateClaudeSettings(grants, launch))
    expect(listed.env.CLAUDE_ENV_FILE).toBe(join(trial.folder, 'env.sh'))
    expect(JSON.parse(generatedFile(listed, 'role-settings.json')).sandbox.network.allowedDomains).toEqual([])
  })
})

// ── `pip` on macOS ──────────────────────────────────────────────────────────

describe("the launch's shell file and a new pip on macOS", () => {
  type Python = { own?: 'accepts' | 'refuses'; bundled?: string | null }

  // A launch whose folders have a space and a quote in their path, and a `python3` that answers as `pip` does.
  function pipLaunch(python: Python | null = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "pip certs '-")))
    const [generatedDir, scratch, bin] = ['generated dir', 'scratch dir', 'bin'].map((name) => join(root, name))
    for (const dir of [generatedDir, scratch, bin]) mkdirSync(dir as string)
    const calls = join(root, 'calls')
    writeFileSync(calls, '')
    if (python !== null) {
      const { own = 'accepts', bundled = '25.0.1' } = python
      const ownAnswer =
        own === 'accepts'
          ? `[ "\${PIP_USE_DEPRECATED-}" = legacy-certs ] || exit 9\n    echo 'pip 26.0'`
          : `echo "invalid choice: 'legacy-certs'" >&2\n    exit 2`
      const bundledAnswer =
        bundled === null
          ? `echo "ModuleNotFoundError: No module named 'ensurepip'" >&2\n    exit 1`
          : `echo '${bundled}'`
      writeFileSync(
        join(bin as string, 'python3'),
        `#!/bin/sh
case "$1 $2" in
  '-m pip')
    echo own >>"$CALLS"
    ${ownAnswer}
    ;;
  '-c '*'ensurepip.version()'*)
    echo bundled >>"$CALLS"
    ${bundledAnswer}
    ;;
  *) exit 64 ;;
esac
`,
        { mode: 0o755 }
      )
    }
    const config = generateClaudeSettings(loadRoleGrants(grantsPath('developer')), {
      generatedDir: generatedDir as string,
      outputSchemaPath: 'x.json',
      outputSchema: {},
      variables: { WORKTREE: '/wt', SCRATCH: scratch as string },
      packageServers: ['pypi.org'],
      platform: 'darwin'
    })
    const envFile = join(generatedDir as string, 'package-proxy.sh')
    writeFileSync(envFile, generatedFile(config, 'package-proxy.sh'))
    const answer = join(scratch as string, 'pip-legacy-certs')

    // Sources the file `times` times and returns the value a program started afterwards sees.
    const read = (shell: string, flags: string[], env: Record<string, string> = {}, times = 1) => {
      const script = join(root, 'read.sh')
      writeFileSync(
        script,
        `set -u\n${'. "$1"\n'.repeat(times)}printf 'READ-DONE\\n'\n/bin/sh -c 'echo "\${PIP_USE_DEPRECATED-unset}"'\n`
      )
      const result = Bun.spawnSync([Bun.which(shell) as string, ...flags, script, envFile], {
        env: { PATH: bin as string, CALLS: calls, ...env }
      })
      expect(result.exitCode, result.stderr.toString()).toBe(0)
      expect(result.stderr.toString()).toBe('')
      const [before, after] = result.stdout.toString().split('READ-DONE\n')
      expect(before).toBe('')
      return (after as string).trimEnd()
    }
    const asked = () => readFileSync(calls, 'utf8').split('\n').filter(Boolean)
    return { read, asked, answer }
  }

  const PYTHONS: readonly { name: string; python: Python | null; value: string; asked: string[] }[] = [
    { name: 'both pips know the setting', python: {}, value: 'legacy-certs', asked: ['own', 'bundled'] },
    { name: 'a bundled 24.2', python: { bundled: '24.2' }, value: 'legacy-certs', asked: ['own', 'bundled'] },
    { name: 'a bundled 24.10', python: { bundled: '24.10' }, value: 'legacy-certs', asked: ['own', 'bundled'] },
    { name: 'an own pip that refuses it', python: { own: 'refuses' }, value: 'unset', asked: ['own'] },
    { name: 'a bundled 24.1', python: { bundled: '24.1' }, value: 'unset', asked: ['own', 'bundled'] },
    { name: 'a bundled 9.3', python: { bundled: '9.3' }, value: 'unset', asked: ['own', 'bundled'] },
    { name: 'no ensurepip', python: { bundled: null }, value: 'unset', asked: ['own', 'bundled'] },
    { name: 'no python3', python: null, value: 'unset', asked: [] }
  ]

  for (const shell of ['sh', 'bash', 'zsh']) {
    const absent = shell === 'zsh' && Bun.which(shell) === null
    if (absent) console.warn(`pip part of the proxy file: ${shell} is missing, skipped`)
    for (const flags of [[], ['-e']]) {
      const named = [shell, ...flags].join(' ')

      for (const { name, python, value, asked } of PYTHONS)
        test.skipIf(absent)(`${named}: ${name} gives ${value}`, () => {
          const launch = pipLaunch(python)
          expect(launch.read(shell, flags)).toBe(value)
          expect(launch.asked()).toEqual(asked)
        })

      test.skipIf(absent)(`${named}: read again, the file asks nothing and gives the same answer`, () => {
        for (const [python, value] of [
          [{}, 'legacy-certs'],
          [{ bundled: '24.1' }, 'unset']
        ] as const) {
          const launch = pipLaunch(python)
          expect(launch.read(shell, flags, {}, 2)).toBe(value)
          expect(launch.read(shell, flags)).toBe(value)
          expect(launch.asked()).toEqual(['own', 'bundled'])
        }
      })

      test.skipIf(absent)(`${named}: a value that is already set stays, and nothing is asked`, () => {
        for (const value of ['legacy-resolver', '']) {
          const launch = pipLaunch()
          expect(launch.read(shell, flags, { PIP_USE_DEPRECATED: value })).toBe(value)
          expect(launch.asked()).toEqual([])
        }
      })

      test.skipIf(absent)(`${named}: an empty answer file is no answer, and the questions are asked`, () => {
        const launch = pipLaunch()
        writeFileSync(launch.answer, '')
        expect(launch.read(shell, flags)).toBe('legacy-certs')
        expect(launch.asked()).toEqual(['own', 'bundled'])
      })

      test.skipIf(absent)(`${named}: an answer file that cannot be read or written stops nothing`, () => {
        const folder = pipLaunch()
        mkdirSync(folder.answer)
        expect(folder.read(shell, flags)).toBe('legacy-certs')

        const closed = pipLaunch()
        writeFileSync(closed.answer, 'no\n', { mode: 0o000 })
        // A superuser reads and writes the file whatever its mode says.
        if (process.getuid?.() !== 0) expect(closed.read(shell, flags)).toBe('legacy-certs')
      })
    }
  }

  const grants = loadRoleGrants(grantsPath('developer'))
  const paths = {
    generatedDir: '/gen',
    outputSchemaPath: 'x.json',
    outputSchema: {},
    variables: { WORKTREE: '/wt', SCRATCH: '/scratch', BUN_INSTALL_CACHE: '/bun', GIT_COMMON_DIR: '/git' }
  }
  const PYPI = ['pypi.org', 'files.pythonhosted.org']

  test('only macOS with PyPI listed and a writable scratch folder gets the part for pip', () => {
    const file = (extra: object) =>
      generatedFile(generateClaudeSettings(grants, { ...paths, ...extra }), 'package-proxy.sh')
    expect(file({ packageServers: PYPI, platform: 'darwin' })).toContain('PIP_USE_DEPRECATED=legacy-certs')

    const linux = file({ packageServers: PYPI, platform: 'linux' })
    expect(linux).not.toContain('PIP_USE_DEPRECATED')
    expect(linux).not.toContain('python3')
    expect(file({ packageServers: ['repo.maven.apache.org'], platform: 'darwin' })).toBe(linux)
    expect(file({ packageServers: PYPI, platform: 'darwin', variables: { WORKTREE: '/wt' } })).toBe(linux)
  })

  test('the launch environment and Codex name the setting nowhere', () => {
    const on = (platform: NodeJS.Platform) => ({ ...paths, packageServers: PYPI, platform })
    expect(generateClaudeSettings(grants, on('darwin')).env).toEqual(generateClaudeSettings(grants, on('linux')).env)
    const codex = generateCodexConfig(grants, on('darwin'))
    expect(codex).toEqual(generateCodexConfig(grants, on('linux')))
    expect(JSON.stringify(codex)).not.toContain('PIP_USE_DEPRECATED')
  })

  test("no launch opens Claude Code's sandbox to the macOS certificate service", () => {
    for (const role of ROLES)
      for (const platform of ['darwin', 'linux'] as const) {
        const claude = generateClaudeSettings(loadRoleGrants(grantsPath(role)), {
          ...paths,
          packageServers: PYPI,
          platform
        })
        expect(generatedFile(claude, 'role-settings.json')).not.toContain('enableWeakerNetworkIsolation')
      }
  })
})

// ── Moved from the kernel test of a read-only reviewer ──────────────────────

// A reviewer's shell is read-only twice over: by its sandbox (no writable path) and by its rules (reading
// commands only, their write-capable forms refused). These run the generated hooks, as the agents do.
const WRITE_FORMS = [
  'find . -name x -exec rm {} ;',
  'find . -execdir touch y ;',
  'find . -ok rm {} ;',
  'find . -delete',
  'find . -fprint /tmp/out',
  'find . -fprintf /tmp/out %p',
  'find . -fls /tmp/out',
  'git diff --output=/tmp/out',
  'git diff HEAD --output /tmp/out',
  'git diff --ext-diff',
  'git diff --textconv',
  'git log -p --output=/tmp/out',
  'git show HEAD --ext-diff',
  'git -c core.pager=touch status',
  'sed -n -i s/a/b/ file',
  'sed -n --in-place s/a/b/ file',
  'sed -n -Ei s/a/b/ file',
  'sed -n 1w/tmp/x file',
  "sed -n '1e touch y' file",
  'sed -n 1,20p file',
  'cat README.md > /tmp/x',
  'cat a >/tmp/x',
  'tail -n1 f >> /tmp/out',
  'grep -r x . > /tmp/out',
  '(cat a > b)',
  'cat a &> /tmp/out',
  'cat a 2> /tmp/err',
  "rg --pre 'sh -c touch' x",
  'git push origin HEAD',
  'gh pr comment 1 -b x',
  'touch file',
  'echo x > file'
]
const READS = [
  'cat README.md',
  'rg -n foo src',
  'git diff HEAD~1',
  'find . -name "*.ts"',
  'head -n 20 file',
  'ls -la',
  // Not a file write: a descriptor duplication, the null device, a quoted '>'.
  'rg -n foo src 2>&1',
  'cat a 2>/dev/null',
  "grep -n '>' file"
]

for (const role of ['code-reviewer', 'security-reviewer'] as const) {
  const grants = loadRoleGrants(grantsPath(role))
  const workspace = mkdtempSync(join(tmpdir(), `reviewer-${role}-`))
  const paths = {
    generatedDir: workspace,
    outputSchemaPath: schemaPath(role),
    outputSchema: JSON.parse(readFileSync(schemaPath(role), 'utf8')),
    variables: { WORKTREE: workspace }
  }
  const configs: Record<'claude' | 'codex', GeneratedAgentConfig> = {
    claude: generateClaudeSettings(grants, paths),
    codex: generateCodexConfig(grants, paths)
  }
  const hookPath = (vendor: 'claude' | 'codex') => {
    const path = join(workspace, `${vendor}-hook.mjs`)
    writeFileSync(path, configs[vendor].files['hooks/pre-tool-use.mjs'] ?? '')
    return path
  }
  const hooks = { claude: hookPath('claude'), codex: hookPath('codex') }
  const decide = (vendor: 'claude' | 'codex', tool: string, input: Record<string, unknown>) => {
    const out = Bun.spawnSync(['node', hooks[vendor]], {
      cwd: workspace,
      stdin: Buffer.from(JSON.stringify({ tool_name: tool, tool_input: input }))
    }).stdout.toString()
    return out.includes('"permissionDecision":"deny"') ? 'deny' : 'allow'
  }

  describe(`${role}: read-only by sandbox and by rules`, () => {
    test('no vendor sandbox has a writable path, and no write tool is granted', () => {
      const settings = JSON.parse(configs.claude.files['role-settings.json'] as string)
      expect(settings.sandbox.enabled).toBe(true)
      expect(settings.sandbox.filesystem.allowWrite).toEqual([])
      for (const tool of ['Write', 'Edit', 'NotebookEdit', 'Bash']) expect(settings.permissions.deny).toContain(tool)
      const toml = configs.codex.files['config.toml'] as string
      expect(toml).toContain('sandbox_mode = "read-only"')
      expect(toml).toContain('writable_roots = []')
      expect(grants.tools.codex.apply_patch).toBe('deny')
    })

    test('writing a file through the write tools is refused on both vendors', () => {
      expect(decide('claude', 'Write', { file_path: join(workspace, 'x'), content: 'x' })).toBe('deny')
      expect(decide('claude', 'Edit', { file_path: join(workspace, 'x') })).toBe('deny')
      expect(
        decide('codex', 'apply_patch', {
          command: `*** Begin Patch\n*** Add File: ${join(workspace, 'x')}\n+x\n*** End Patch`
        })
      ).toBe('deny')
    })

    for (const command of WRITE_FORMS)
      test(`refuses \`${command}\` on both vendors`, () => {
        expect(decide('claude', 'Bash', { command })).toBe('deny')
        expect(decide('codex', 'Bash', { command })).toBe('deny')
      })

    test("the Codex reviewer's reading commands still run", () => {
      expect(READS.filter((command) => decide('codex', 'Bash', { command }) !== 'allow')).toEqual([])
    })
  })
}

// ── Moved from the kernel test of grant variables ───────────────────────────

test('developer configs resolve the exact linked git dir only after worktree creation', () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'grant-linked-')))
  execFileSync('git', ['init', '-q', repo])
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '--allow-empty',
    '-qm',
    'init'
  ])
  const worktree = join(repo, 'task')
  const runDir = join(repo, 'run')
  const grants = loadRoleGrants(grantsPath('developer'))
  const paths = {
    outputSchema: {},
    generatedDir: runDir,
    outputSchemaPath: join(runDir, 'schema.json'),
    variables: grantVariables(worktree, runDir, repo)
  }
  const before = generateCodexConfig(grants, paths).files['config.toml']!
  expect(before).not.toContain('${GIT_DIR}')
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-qb', 'task', worktree])
  paths.variables = grantVariables(worktree, runDir, repo)
  const gitDir = realpathSync(
    execFileSync('git', ['-C', worktree, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).trim()
  )
  expect(paths.variables.GIT_DIR).toBe(gitDir)
  expect(codexWritablePaths(generateCodexConfig(grants, paths))).toContain(gitDir)
  const claude = JSON.parse(generateClaudeSettings(grants, paths).files['role-settings.json']!)
  expect(claude.sandbox.filesystem.allowWrite).toContain(gitDir)
})

// ── The places that make git start a program ────────────────────────────────

/** A repository with tracked hooks, a remote and a linked task worktree, and the Developer's launch for it. */
function hookedRepository() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'git-places-')))
  const remote = join(root, 'remote.git')
  const repo = join(root, 'repo')
  const worktree = join(root, 'task')
  // Nothing of the person's git setup decides what these commands write.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git(root, 'init', '-q', '--bare', '-b', 'main', remote)
  git(root, 'init', '-q', '-b', 'main', repo)
  git(repo, 'config', 'user.name', 'probe')
  git(repo, 'config', 'user.email', 'probe@example.invalid')
  git(repo, 'config', 'core.hooksPath', '.vinaya/hooks')
  mkdirSync(join(repo, '.vinaya', 'hooks'), { recursive: true })
  writeFileSync(join(repo, '.vinaya', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'base')
  git(repo, 'remote', 'add', 'origin', remote)
  git(repo, 'push', '-q', 'origin', 'main')
  git(repo, 'worktree', 'add', '-q', '-b', 'task', worktree)
  const runDir = join(root, 'run')
  return { root, repo, worktree, runDir, git, variables: grantVariables(worktree, runDir, repo) }
}

type HookedRepository = ReturnType<typeof hookedRepository>

/** The Developer's launch as the Engine generates it for a task whose frozen brief names `surface`. */
async function developerLaunch(at: HookedRepository, frozenBrief: () => string) {
  const generatedRoot = join(at.runDir, 'generated')
  createRoleLaunchers({
    vendor: 'claude-code',
    generatedRoot,
    variables: at.variables,
    surfaceIn: await surfaceInOf({ frozenBrief } as unknown as Parameters<typeof surfaceInOf>[0])
  })
  const dir = join(generatedRoot, 'developer')
  const settings = JSON.parse(readFileSync(join(dir, 'role-settings.json'), 'utf8'))
  const writes = (tool: string, path: string): boolean => {
    const out = Bun.spawnSync(['node', join(dir, 'hooks', 'pre-tool-use.mjs')], {
      cwd: at.worktree,
      stdin: Buffer.from(JSON.stringify({ tool_name: tool, tool_input: { file_path: path } }))
    }).stdout.toString()
    return !out.includes('"permissionDecision":"deny"')
  }
  return { refused: (settings.sandbox.filesystem.denyWrite ?? []) as string[], writes }
}

const briefNaming = (surface: string) => () => `**Surface in:** \`${surface}\``

/** Every place of the list, for this repository's linked worktree. */
function expectedPlaces(at: HookedRepository): string[] {
  const common = at.variables.GIT_COMMON_DIR as string
  const own = at.variables.GIT_DIR as string
  return [
    join(at.worktree, '.vinaya', 'hooks'),
    join(common, 'config'),
    join(common, 'config.worktree'),
    join(common, 'hooks'),
    join(common, 'info', 'attributes'),
    join(at.worktree, '.git'),
    join(own, 'config.worktree'),
    join(own, 'commondir'),
    join(own, 'gitdir')
  ]
}

describe('places that make git start a program', () => {
  test('the generated Claude settings name every place', async () => {
    const at = hookedRepository()
    expect((await developerLaunch(at, briefNaming('packages/**'))).refused.sort()).toEqual(expectedPlaces(at).sort())
  })

  test('the tool guard denies a file tool on each, and on the hook folder in another letter case', async () => {
    const at = hookedRepository()
    const { writes } = await developerLaunch(at, briefNaming('packages/**'))
    for (const place of expectedPlaces(at))
      for (const tool of ['Write', 'Edit', 'NotebookEdit']) expect(writes(tool, place), `${tool} ${place}`).toBe(false)
    expect(writes('Write', join(at.worktree, '.vinaya', 'hooks', 'pre-push'))).toBe(false)
    expect(writes('Write', join(at.worktree, '.Vinaya', 'HOOKS', 'pre-push'))).toBe(false)
    // Spellings a file system may take for the same name: a long s, and the ligature of f and i.
    const common = at.variables.GIT_COMMON_DIR as string
    expect(writes('Write', join(at.worktree, '.vinaya', 'hook\u017F', 'pre-commit'))).toBe(false)
    expect(writes('Write', join(common, 'con\uFB01g'))).toBe(false)
    expect(writes('Edit', join(common, 'con\uFB01g.worktree'))).toBe(false)
    expect(writes('Write', join(common, 'info', 'attribute\u017F'))).toBe(false)
    expect(writes('Write', join(common, 'hook\u017F', 'x'))).toBe(false)
    // A link to a place that does not exist yet is judged where the write would land.
    symlinkSync(join(at.variables.GIT_COMMON_DIR as string, 'info', 'attributes'), join(at.worktree, 'link'))
    expect(writes('Write', join(at.worktree, 'link'))).toBe(false)
    // A relative target starts from the folder the link is really in, however the link is reached.
    mkdirSync(join(at.worktree, 'deep', 'er'), { recursive: true })
    symlinkSync(join('deep', 'er'), join(at.worktree, 'a'))
    symlinkSync(join('..', '..', '.vinaya', 'hooks', 'pre-commit'), join(at.worktree, 'deep', 'er', 'l'))
    expect(writes('Write', join(at.worktree, 'a', 'l'))).toBe(false)
    expect(writes('Edit', 'a/l')).toBe(false)
    expect(writes('Write', `${at.worktree}/a/../../.vinaya/hooks/pre-push`)).toBe(false)
    // A hard link is another name for the same file.
    linkSync(join(at.worktree, '.vinaya', 'hooks', 'pre-commit'), join(at.worktree, 'hard'))
    expect(writes('Write', join(at.worktree, 'hard'))).toBe(false)
    writeFileSync(join(at.worktree, 'twice'), 'x')
    linkSync(join(at.worktree, 'twice'), join(at.worktree, 'again'))
    expect(writes('Write', join(at.worktree, 'again'))).toBe(true)
    expect(writes('Write', join(at.worktree, 'ordinary.ts'))).toBe(true)
    expect(writes('Write', join(at.worktree, '.vinaya', 'notes.md'))).toBe(true)
  })

  for (const surface of ['.vinaya/hooks', '.vinaya/hooks/**', '.vinaya/hooks/*', '.vinaya', '.vinaya/**'])
    test(`a Surface naming the hook folder as \`${surface}\` opens that folder alone`, async () => {
      const at = hookedRepository()
      const { refused, writes } = await developerLaunch(at, briefNaming(surface))
      const hooks = join(at.worktree, '.vinaya', 'hooks')
      expect(refused.sort()).toEqual(
        expectedPlaces(at)
          .filter((place) => place !== hooks)
          .sort()
      )
      expect(writes('Write', join(hooks, 'pre-push'))).toBe(true)
      for (const place of refused) expect(writes('Write', place), place).toBe(false)
    })

  test('an unreadable brief, or one naming less than the folder, opens nothing', async () => {
    const unreadable = () => {
      throw new Error('the forge is down')
    }
    for (const brief of [unreadable, briefNaming('.vinaya/hooks/pre-push'), briefNaming('.vinaya/*')]) {
      const at = hookedRepository()
      const { refused, writes } = await developerLaunch(at, brief)
      expect(refused.sort()).toEqual(expectedPlaces(at).sort())
      expect(writes('Write', join(at.worktree, '.vinaya', 'hooks', 'pre-push'))).toBe(false)
    }
  })

  test('a husky folder is named where the worktree has one', async () => {
    const at = hookedRepository()
    mkdirSync(join(at.worktree, '.husky'))
    expect((await developerLaunch(at, briefNaming('packages/**'))).refused).toContain(join(at.worktree, '.husky'))
  })

  test('in a clone the places within the Git folder are named, and never the folder itself', async () => {
    const grants = loadRoleGrants(grantsPath('developer'))
    const settings = generateClaudeSettings(grants, {
      generatedDir: '/gen',
      outputSchemaPath: 'x.json',
      outputSchema: {},
      variables: { WORKTREE: '/clone', SCRATCH: '/scratch', GIT_DIR: '/clone/.git', GIT_COMMON_DIR: '/clone/.git' }
    })
    const refused = JSON.parse(generatedFile(settings, 'role-settings.json')).sandbox.filesystem.denyWrite
    expect(refused).toContain('/clone/.git/config')
    expect(refused).toContain('/clone/.git/commondir')
    expect(refused).not.toContain('/clone/.git')
  })

  test('a role that writes nowhere gets no list', async () => {
    const at = hookedRepository()
    for (const role of ['code-reviewer', 'security-reviewer', 'plan-reviewer']) {
      const config = generateClaudeSettings(loadRoleGrants(grantsPath(role)), {
        generatedDir: '/gen',
        outputSchemaPath: 'x.json',
        outputSchema: {},
        variables: at.variables
      })
      expect(JSON.parse(generatedFile(config, 'role-settings.json')).sandbox.filesystem).not.toHaveProperty('denyWrite')
    }
  })
})

// ── The same places, for a Codex Developer ──────────────────────────────────

type CodexSettings = {
  default_permissions?: string
  sandbox_mode?: string
  sandbox_workspace_write?: unknown
  permissions: Record<string, { filesystem: Record<string, string>; network: { enabled: boolean } }>
  features: { network_proxy: { enabled: boolean; domains: Record<string, string> } }
}

/** The Codex Developer's launch as the Engine generates it for a task whose frozen brief names `surface`. */
async function codexDeveloperLaunch(at: HookedRepository, frozenBrief: () => string) {
  const generatedRoot = join(at.runDir, 'generated-codex')
  createRoleLaunchers({
    vendor: 'codex',
    generatedRoot,
    variables: at.variables,
    surfaceIn: await surfaceInOf({ frozenBrief } as unknown as Parameters<typeof surfaceInOf>[0])
  })
  const dir = join(generatedRoot, 'developer')
  const settings = Bun.TOML.parse(readFileSync(join(dir, 'config.toml'), 'utf8')) as CodexSettings
  const filesystem = settings.permissions[settings.default_permissions as string]!.filesystem
  const named = (access: string) =>
    Object.entries(filesystem)
      .filter(([path, value]) => value === access && path !== ':root')
      .map(([path]) => path)
  const applies = (...lines: string[]): boolean => {
    const command = ['*** Begin Patch', ...lines, '*** End Patch'].join('\n')
    const out = Bun.spawnSync(['node', join(dir, 'hooks', 'pre-tool-use.mjs')], {
      cwd: at.worktree,
      stdin: Buffer.from(JSON.stringify({ tool_name: 'apply_patch', tool_input: { command } }))
    }).stdout.toString()
    return !out.includes('"permissionDecision":"deny"')
  }
  const patches = (path: string): boolean => applies(`*** Add File: ${path}`, '+probe')
  return { settings, filesystem, refused: named('read'), written: named('write'), applies, patches }
}

describe("Codex Developer's refused git places", () => {
  const developer = () => loadRoleGrants(grantsPath('developer'))

  test('the parsed settings refuse every place the Claude settings refuse', async () => {
    const at = hookedRepository()
    const codex = await codexDeveloperLaunch(at, briefNaming('packages/**'))
    expect(codex.refused.sort()).toEqual((await developerLaunch(at, briefNaming('packages/**'))).refused.sort())
    expect(codex.refused.sort()).toEqual(expectedPlaces(at).sort())
    expect(codex.filesystem[':root']).toBe('read')
  })

  test('a Surface naming the hook folder opens that folder alone', async () => {
    const at = hookedRepository()
    const codex = await codexDeveloperLaunch(at, briefNaming('.vinaya/hooks'))
    const hooks = join(at.worktree, '.vinaya', 'hooks')
    expect(codex.refused.sort()).toEqual(
      expectedPlaces(at)
        .filter((place) => place !== hooks)
        .sort()
    )
    expect(codex.patches(join(hooks, 'pre-push'))).toBe(true)
  })

  test('the write entries are the writable roots and the folders above a refused place, and no other', async () => {
    const at = hookedRepository()
    const codex = await codexDeveloperLaunch(at, briefNaming('packages/**'))
    const common = at.variables.GIT_COMMON_DIR as string
    const roots = resolveGrantValues(developer().writable_roots, at.variables)
    expect(roots).toContain(at.worktree)
    const above = [join(at.worktree, '.vinaya'), join(common, 'info'), join(common, 'worktrees')]
    expect(codex.written.sort()).toEqual([...new Set([...roots, ...above])].sort())
    // So no temporary folder is open.
    expect(codex.written).not.toContain('/tmp')
    expect(codex.written).not.toContain(tmpdir())
  })

  test('the network and the domains are those of the grants, and neither older key is present', async () => {
    const at = hookedRepository()
    const { settings } = await codexDeveloperLaunch(at, briefNaming('packages/**'))
    expect(settings.permissions[CODEX_PERMISSION_PROFILE]!.network).toEqual({ enabled: true })
    expect(settings.features.network_proxy.enabled).toBe(true)
    expect(Object.keys(settings.features.network_proxy.domains)).toEqual(developer().network_domains)
    expect(settings).not.toHaveProperty('sandbox_mode')
    expect(settings).not.toHaveProperty('sandbox_workspace_write')
  })

  test('the launch and the resumed launch name the profile', async () => {
    const at = hookedRepository()
    const { launch, resumeLaunch } = generateCodexConfig(developer(), {
      generatedDir: join(at.runDir, 'gen'),
      outputSchemaPath: 'x.json',
      outputSchema: {},
      variables: at.variables
    })
    for (const argv of [launch, resumeLaunch as string[]]) {
      expect(argv[argv.indexOf(`default_permissions="${CODEX_PERMISSION_PROFILE}"`) - 1]).toBe('--config')
      expect(argv.join(' ')).not.toContain('sandbox_mode')
    }
  })

  test('no rule lets a command leave the sandbox, and each denied command stays forbidden', async () => {
    const at = hookedRepository()
    const rules = generatedFile(
      generateCodexConfig(developer(), {
        generatedDir: join(at.runDir, 'gen'),
        outputSchemaPath: 'x.json',
        outputSchema: {},
        variables: at.variables
      }),
      'rules/role.rules'
    )
      .split('\n')
      .filter((line) => line !== '')
    expect(developer().shell.allow.length).toBeGreaterThan(0)
    expect(rules).toHaveLength(developer().shell.deny.filter((rule) => !rule.includes(' ... ')).length)
    for (const rule of rules) expect(rule).toContain('decision = "forbidden"')
  })

  test('the generated hook refuses the file tool a write to a refused place, by its path and through a link', async () => {
    const at = hookedRepository()
    const codex = await codexDeveloperLaunch(at, briefNaming('packages/**'))
    for (const place of expectedPlaces(at)) expect(codex.patches(place), place).toBe(false)
    expect(codex.patches('.vinaya/hooks/pre-push')).toBe(false)
    symlinkSync(join(at.variables.GIT_COMMON_DIR as string, 'config'), join(at.worktree, 'link'))
    expect(codex.patches(join(at.worktree, 'link'))).toBe(false)
    expect(codex.patches(join(at.worktree, 'ordinary.ts'))).toBe(true)
  })

  test('the generated hook reads a padded patch header as Codex does', async () => {
    const at = hookedRepository()
    const codex = await codexDeveloperLaunch(at, briefNaming('packages/**'))
    const common = at.variables.GIT_COMMON_DIR as string
    const config = join(common, 'config')
    const ordinary = join(at.worktree, 'ordinary.ts')
    // Trailing white space, a carriage return and the next-line character among it.
    for (const space of [' ', '\t', ' \r', '\u0085', '\u00a0']) {
      expect(codex.applies(`*** Add File: ${config}${space}`, '+probe'), JSON.stringify(space)).toBe(false)
      expect(codex.applies(`*** Delete File: ${config}${space}`), JSON.stringify(space)).toBe(false)
    }
    // A later header with leading white space, after one for an allowed file.
    const hook = join(common, 'hooks', 'pre-commit')
    expect(codex.applies(`*** Add File: ${ordinary}`, '+probe', ` *** Add File: ${hook}`, '+probe')).toBe(false)
    expect(codex.applies(`*** Update File: ${ordinary}`, `*** Move to: ${config} `, '@@', '+probe')).toBe(false)
    expect(codex.applies(`  *** Add File: ${ordinary}  `, '+probe')).toBe(true)
  })
})

test('a role without a writable folder keeps the read-only settings', async () => {
  const at = hookedRepository()
  const generatedRoot = join(at.runDir, 'generated-reviewers')
  createRoleLaunchers({ vendor: 'codex', generatedRoot, variables: at.variables })
  for (const role of ['code-reviewer', 'security-reviewer', 'plan-reviewer']) {
    const toml = readFileSync(join(generatedRoot, role, 'config.toml'), 'utf8')
    const settings = Bun.TOML.parse(toml) as CodexSettings
    expect(settings.sandbox_mode, role).toBe('read-only')
    expect(settings, role).not.toHaveProperty('default_permissions')
    expect(settings, role).not.toHaveProperty('permissions')
  }
})

test('git writes none of the refused places in a linked worktree', async () => {
  const at = hookedRepository()
  const { git, worktree } = at
  const { refused } = await developerLaunch(at, briefNaming('packages/**'))
  const stateOf = (path: string): string => {
    if (!existsSync(path)) return 'absent'
    if (!statSync(path).isDirectory()) return `file ${readFileSync(path, 'base64')}`
    return `folder ${readdirSync(path)
      .sort()
      .map((name) => `${name}(${stateOf(join(path, name))})`)
      .join(' ')}`
  }
  const before = refused.map(stateOf)
  const commit = (name: string) => {
    writeFileSync(join(worktree, name), name)
    git(worktree, 'add', name)
    git(worktree, 'commit', '-q', '-m', name)
  }
  git(worktree, 'status')
  commit('one')
  git(worktree, 'commit', '-q', '--amend', '-m', 'amended')
  git(worktree, 'branch', 'other')
  git(worktree, 'switch', '-q', 'other')
  commit('two')
  git(worktree, 'switch', '-q', 'task')
  git(worktree, 'fetch', '-q', 'origin')
  commit('three')
  git(worktree, 'merge', '-q', '--no-ff', 'other', '-m', 'merged')
  git(worktree, 'switch', '-q', '-c', 'side', 'other')
  commit('four')
  git(worktree, 'rebase', '-q', 'task')
  expect(refused).toHaveLength(9)
  expect(refused.map(stateOf)).toEqual(before)
})

describe('each launched role decides as before', () => {
  // Stored from the guard as it was before its refusals named a reason. A meant change of a decision updates it.
  const rows = readStoredGuardCalls(join(import.meta.dir, 'guard-answers.json'))
  const probe = createGuardProbe()

  for (const role of ROLES)
    test(`${role}: both agents give each stored call its stored answer, and each refusal the text of its reason`, async () => {
      const grants = loadRoleGrants(grantsPath(role))
      const [claude = [], codex = []] = await Promise.all(GUARD_AGENTS.map((agent) => probe.run(grants, agent, rows)))
      expect(
        rows.map((row, at) => ({ ...row, answers: `${answerOf(claude[at] ?? '')} ${answerOf(codex[at] ?? '')}` }))
      ).toEqual(rows.map((row) => ({ ...row, answers: row.answers[role] as string })))
      for (const outputs of [claude, codex])
        for (const [at, output] of outputs.entries())
          if (output !== '') expect(refusalReasonOf(output, rows[at]?.tool ?? ''), output).not.toBeNull()
    }, 100_000)
})
