import { join } from 'node:path'
import { DEV_TOOLS_TOOL_TIMEOUT_SEC } from '@harness/kernel/tools/host/dev-tools'
import type { RoleGrants } from '../manifest'
import {
  normalizedCapabilities,
  preToolUseScript,
  RESUME_SESSION_PLACEHOLDER,
  resolveGrantValues,
  shellTokens,
  type GeneratedAgentConfig,
  type GeneratorPaths,
  type HookPolicy,
  scratchCacheEnv
} from '@harness/kernel/isolation/policy'

const quote = (value: string): string => JSON.stringify(value)

/**
 * The environment variables that carry a credential route, which no role's commands inherit: the SSH agent's
 * socket, the forge tokens and git's credential prompts, the session bus a Linux keyring answers on, and any
 * API key, token or secret. Codex's legacy sandbox settings name no read denial for a file, so the
 * environment is the route these settings can close; Codex's own default excludes stay on beside them.
 */
export const CREDENTIAL_ENV_EXCLUDES = [
  'SSH_AUTH_SOCK',
  'SSH_AGENT_PID',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  'DBUS_SESSION_BUS_ADDRESS',
  'AWS_*',
  '*_API_KEY',
  '*_TOKEN',
  '*_SECRET'
] as const

export function generateCodexConfig(grants: RoleGrants, paths: GeneratorPaths): GeneratedAgentConfig {
  const hookPath = join(paths.generatedDir, 'hooks', 'pre-tool-use.mjs')
  const domainLines = grants.network_domains.map((domain) => `${quote(domain)} = "allow"`)
  const writableRoots = resolveGrantValues(grants.writable_roots, paths.variables)
  const writable = writableRoots.map(quote).join(', ')
  const mcpTools = Object.values(grants.tools.mcp).flat()
  const shellEnabled = grants.tools.codex.exec_command === 'allow' || grants.tools.codex.write_stdin === 'allow'
  // "A shell of its own" is the role contract's `run_commands`, which Claude's Bash decision states for either agent.
  // `shellEnabled` is not it: a launch that runs no commands holds Codex's shell to read files.
  const localPorts = grants.tools.claude.Bash === 'allow' && paths.allowLocalPorts === true
  const hookTools = {
    Bash: grants.tools.codex.exec_command,
    apply_patch: grants.tools.codex.apply_patch,
    update_plan: grants.tools.codex.update_plan,
    view_image: grants.tools.codex.view_image,
    web_fetch: grants.tools.codex.web_fetch,
    spawn_agent: grants.tools.codex.spawn_agent,
    send_input: grants.tools.codex.send_input,
    resume_agent: grants.tools.codex.resume_agent,
    wait_agent: grants.tools.codex.wait_agent,
    close_agent: grants.tools.codex.close_agent
  }
  const multiAgentEnabled = [
    grants.tools.codex.spawn_agent,
    grants.tools.codex.send_input,
    grants.tools.codex.resume_agent,
    grants.tools.codex.wait_agent,
    grants.tools.codex.close_agent
  ].some((decision) => decision === 'allow')
  const hookPolicy: HookPolicy = {
    tools: hookTools,
    shellAllow: grants.shell.allow,
    shellDeny: grants.shell.deny,
    shellDefaultAllow: grants.shell.default === 'allow',
    writableRoots,
    guards: grants.hooks
  }
  const configToml = [
    ...(grants.vendor.codex.model === 'process-supplied' ? [] : [`model = ${quote(grants.vendor.codex.model)}`]),
    `sandbox_mode = ${quote(grants.sandbox.codex)}`,
    `web_search = ${quote(grants.tools.codex.web_search === 'allow' ? 'live' : 'disabled')}`,
    '',
    '[features]',
    `shell_tool = ${shellEnabled}`,
    `multi_agent = ${multiAgentEnabled}`,
    'hooks = true',
    // The ChatGPT account's connectors (GitHub among them) are no tool of the role: its only MCP server is the loop's own.
    'apps = false',
    'plugins = false',
    'remote_plugin = false',
    '',
    // Codex lists the skills under the person's `$HOME/.agents/skills` whatever `CODEX_HOME` says: no skill is listed.
    '[skills]',
    'include_instructions = false',
    '',
    '[tools]',
    `web_search = ${grants.tools.codex.web_search === 'allow'}`,
    `view_image = ${grants.tools.codex.view_image === 'allow'}`,
    '',
    '[sandbox_workspace_write]',
    `writable_roots = [${writable}]`,
    // workspace-write also opens /tmp and $TMPDIR by default; the role's own scratch is a named root above,
    // so closing both leaves no write outside the grants (a sibling worktree or a bare remote under /tmp).
    'exclude_slash_tmp = true',
    'exclude_tmpdir_env_var = true',
    'network_access = true',
    '',
    '[shell_environment_policy.filters]',
    ...CREDENTIAL_ENV_EXCLUDES.map((name) => `${quote(name)} = "exclude"`),
    '',
    '[features.network_proxy]',
    'enabled = true',
    ...(localPorts ? ['allow_local_binding = true'] : []),
    '',
    '[features.network_proxy.domains]',
    ...domainLines,
    '',
    // A role granted none of the driver-run tools has no server to reach: its required server would fail the launch.
    ...(mcpTools.length === 0
      ? []
      : [
          '[mcp_servers.vinaya_dev_tools]',
          'enabled = true',
          'required = true',
          `command = ${quote(paths.mcpCommand ?? 'vinaya-dev-bridge')}`,
          'args = []',
          `tool_timeout_sec = ${Math.max(DEV_TOOLS_TOOL_TIMEOUT_SEC, paths.devToolsTimeoutSec ?? 0)}`,
          `enabled_tools = ${JSON.stringify(mcpTools)}`,
          'default_tools_approval_mode = "approve"',
          ''
        ]),
    '[[hooks.PreToolUse]]',
    'matcher = "^(Bash|apply_patch|update_plan|view_image|web_fetch|spawn_agent|send_input|resume_agent|wait_agent|close_agent)$"',
    '',
    '[[hooks.PreToolUse.hooks]]',
    'type = "command"',
    `command = ${quote(`node ${JSON.stringify(hookPath)}`)}`,
    'timeout = 30',
    ''
  ].join('\n')
  const execpolicy = [
    ...grants.shell.allow.map(
      (rule) =>
        `prefix_rule(pattern = ${JSON.stringify(shellTokens(rule))}, decision = "allow", justification = "role grants allow")`
    ),
    // A rule with a flag anywhere after its prefix (`...`) is not a prefix; only the hook enforces it.
    ...grants.shell.deny
      .filter((rule) => !shellTokens(rule).includes('...'))
      .map(
        (rule) =>
          `prefix_rule(pattern = ${JSON.stringify(shellTokens(rule))}, decision = "forbidden", justification = "role grants deny")`
      ),
    ''
  ].join('\n')
  const launch = [
    'codex',
    'exec',
    '--dangerously-bypass-hook-trust',
    // A reviewer reads a staged copy that is not a git repository; Codex refuses such a directory without this.
    '--skip-git-repo-check',
    '--config',
    'approval_policy="never"',
    // JSONL events on stdout: the executor frames stdout as one JSON record per line, and Codex's plain
    // final message is not that. The structured final message is the last `agent_message` item
    // (`structuredResult` recovers it), as the CLI's own Codex dispatch reads it.
    '--json',
    '--output-schema',
    paths.outputSchemaPath,
    ...(grants.vendor.codex.model === 'process-supplied' ? [] : ['--model', grants.vendor.codex.model]),
    // The effort is a per-run `-c` override, before the final `-`, so the resume launch (which reuses these
    // arguments) keeps it; it is never written into the generated config file.
    ...(grants.effort === undefined ? [] : ['-c', `model_reasoning_effort="${grants.effort}"`]),
    '-'
  ]
  return {
    vendor: 'codex',
    launch,
    // `codex exec resume <id> …` continues that thread, as the CLI's own Codex dispatch resumes its Developer.
    resumeLaunch: [launch[0] as string, launch[1] as string, 'resume', RESUME_SESSION_PLACEHOLDER, ...launch.slice(2)],
    env: { CODEX_HOME: paths.generatedDir, ...scratchCacheEnv(writableRoots, paths.variables) },
    files: {
      'config.toml': configToml,
      'rules/role.rules': execpolicy,
      'hooks/pre-tool-use.mjs': preToolUseScript(hookPolicy),
      'effective-capabilities.json': JSON.stringify(normalizedCapabilities(grants, 'codex'), null, 2) + '\n'
    },
    executableFiles: ['hooks/pre-tool-use.mjs']
  }
}
