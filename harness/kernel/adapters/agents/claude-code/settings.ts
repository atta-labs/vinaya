import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DEV_TOOLS_TOOL_TIMEOUT_SEC } from '@harness/kernel/tools/host/dev-tools'
import { mcpRule, type RoleGrants } from '../manifest'
import {
  normalizedCapabilities,
  gitProgramPlaces,
  preToolUseScript,
  RESUME_SESSION_PLACEHOLDER,
  resolveGrantValues,
  type GeneratedAgentConfig,
  type GeneratorPaths,
  type HookPolicy,
  scratchCacheEnv,
  addedPackageServers,
  allowedHosts,
  packageCacheEnv
} from '@harness/kernel/isolation/policy'
import { GUARD_CALLS_FILE } from '@harness/kernel/isolation/guard-reasons'
import { trialGrants, trialRole } from '@harness/kernel/isolation/trial'

/**
 * The credential routes every role is denied, relative to the home directory: SSH keys, cloud and forge
 * tokens (the gh token store), the files a git `store` credential helper reads, the vendors' own logins, and
 * the system credential stores' files (the macOS Keychain directory, the Linux keyring).
 *
 * This is the file route only. On macOS the Keychain also answers through securityd's IPC, which a filesystem
 * read-deny of `Library/Keychains` does not close — a disclosed gap (`harness/kernel/isolation/isolation.md`, Claude's
 * own mechanism), not something these rules claim to hold. The SSH agent's authority comes from the agent
 * socket, reached through `SSH_AUTH_SOCK`; that variable never enters a role (the Engine's launch-env
 * allowlist, `agentEnvAllowlist`, names no such variable), so the agent is the allowlist's to close, with the
 * private-key file (`.ssh`) denied here as the file-route leg.
 */
export const CREDENTIAL_HOME_ROUTES = [
  '.ssh',
  '.aws',
  '.config/gh',
  '.git-credentials',
  '.config/git/credentials',
  '.netrc',
  '.gnupg',
  '.codex/auth.json',
  '.claude/.credentials.json',
  'Library/Keychains',
  '.local/share/keyrings'
] as const

/** Directories a credential socket may sit in that are shared with unrelated files; denying the whole directory would over-deny. */
const SHARED_SOCKET_DIRS = new Set(['/tmp', '/private/tmp', '/run', '/var/run', '/dev/shm'])

/**
 * The paths a role's sandbox may not read: each credential route under the launching environment's home, and
 * the SSH agent's socket itself when the environment names one. The socket's own path is denied, never its
 * parent directory — a socket placed directly in a shared directory such as `/tmp` or `$XDG_RUNTIME_DIR`
 * would otherwise deny reads of that whole directory to every role. Denying the socket read is a backstop;
 * the agent is primarily closed by the launch-env allowlist dropping `SSH_AUTH_SOCK`.
 */
export function credentialDenyRead(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  // The launching environment's HOME is the home the role's commands see; the OS record answers without one.
  let home = env.HOME !== undefined && env.HOME !== '' ? env.HOME : homedir()
  try {
    home = realpathSync(home)
  } catch {
    // A home that cannot be resolved is named as given.
  }
  const agentSocket = env.SSH_AUTH_SOCK
  const socketParent = agentSocket ? dirname(agentSocket) : undefined
  const runtimeDir = env.XDG_RUNTIME_DIR
  const socketDeny =
    agentSocket !== undefined && agentSocket !== '' && socketParent !== undefined
      ? // A private per-agent directory is safe to deny whole; a shared or runtime directory is not, so deny the socket file alone.
        SHARED_SOCKET_DIRS.has(socketParent) || socketParent === runtimeDir
        ? [agentSocket]
        : [socketParent]
      : []
  return [...CREDENTIAL_HOME_ROUTES.map((route) => join(home, route)), ...socketDeny]
}

/** The Read tool's own deny rules for the same paths: the path itself and everything under it. */
export function credentialReadRules(denyRead: readonly string[]): string[] {
  return denyRead.flatMap((path) => [`Read(/${path})`, `Read(/${path}/**)`])
}

/** The generated shell file `CLAUDE_ENV_FILE` names in a launch with added package servers. */
export const PACKAGE_PROXY_ENV_FILE = 'package-proxy.sh'
/** The generated Maven settings file that shell file hands to Maven. */
export const MAVEN_SETTINGS_FILE = 'maven-proxy-settings.xml'

// Maven fills each name from the environment when it reads the file, so no address or login is ever written here.
const MAVEN_PROXY_SETTINGS = `<?xml version="1.0" encoding="UTF-8"?>
<settings xmlns="http://maven.apache.org/SETTINGS/1.0.0">
  <proxies>
    <proxy>
      <id>vinaya-sandbox</id>
      <active>true</active>
      <protocol>https</protocol>
      <host>\${env.VINAYA_PROXY_HOST}</host>
      <port>\${env.VINAYA_PROXY_PORT}</port>
      <username>\${env.VINAYA_PROXY_USER}</username>
      <password>\${env.VINAYA_PROXY_PASSWORD}</password>
    </proxy>
  </proxies>
</settings>
`

const shellQuoted = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`

/**
 * The part of the shell file that lets a new `pip` download on macOS. Such a `pip` checks certificates through
 * macOS itself, which Claude Code's sandbox refuses; with `legacy-certs` it checks them against the list it brings.
 * A `pip` that does not know the setting stops on it, so the file first asks the `pip` of `python3`, then which
 * `pip` that Python puts into a new virtual environment (known from 24.2 on), and keeps `yes` or `no` in
 * `answerPath`. Anything else read there is no answer, and the questions are asked again.
 */
function pipCertsScript(answerPath: string): string {
  const answer = shellQuoted(answerPath)
  return `if [ -z "\${PIP_USE_DEPRECATED+set}" ]; then
  vinaya_pip=
  if [ -f ${answer} ] && [ -r ${answer} ]; then
    read -r vinaya_pip 2>/dev/null <${answer} || :
  fi
  case $vinaya_pip in
    yes | no) ;;
    *)
      if command -v python3 >/dev/null 2>&1; then
        vinaya_pip=no
        if PIP_USE_DEPRECATED=legacy-certs python3 -m pip --version >/dev/null 2>&1 </dev/null &&
          vinaya_bundled=$(python3 -c 'import ensurepip; print(ensurepip.version())' 2>/dev/null </dev/null); then
          vinaya_major=\${vinaya_bundled%%.*}
          vinaya_minor=\${vinaya_bundled#*.}
          vinaya_minor=\${vinaya_minor%%.*}
          case $vinaya_major.$vinaya_minor in
            *[!0-9.]* | .* | *.) ;;
            *)
              if [ "$vinaya_major" -gt 24 ] || { [ "$vinaya_major" -eq 24 ] && [ "$vinaya_minor" -ge 2 ]; }; then
                vinaya_pip=yes
              fi
              ;;
          esac
        fi
        unset vinaya_bundled vinaya_major vinaya_minor
        { printf '%s\\n' "$vinaya_pip" >|${answer}; } 2>/dev/null || :
      fi
      ;;
  esac
  if [ "$vinaya_pip" = yes ]; then
    export PIP_USE_DEPRECATED=legacy-certs
  fi
  unset vinaya_pip
fi
`
}

/**
 * The shell file Claude Code reads before each command. It splits `HTTPS_PROXY`, whose port and login change with
 * each command, and hands the parts to Maven and Gradle as they stand; with no proxy variable that part does
 * nothing. With `pipAnswerPath` it also carries the part for `pip`, which starts `python3`; the rest starts no
 * program. It reads the same in `sh`, `bash` and `zsh` and prints nothing.
 */
function packageProxyEnvScript(mavenSettingsPath: string, pipAnswerPath: string | undefined): string {
  const settings = shellQuoted(mavenSettingsPath)
  const pip = pipAnswerPath === undefined ? '' : pipCertsScript(pipAnswerPath)
  return `if [ -n "\${HTTPS_PROXY:-}" ]; then
  vinaya_proxy=\${HTTPS_PROXY#*://}
  vinaya_proxy=\${vinaya_proxy%%/*}
  VINAYA_PROXY_USER=
  VINAYA_PROXY_PASSWORD=
  case $vinaya_proxy in
    *@*)
      vinaya_login=\${vinaya_proxy%@*}
      vinaya_proxy=\${vinaya_proxy##*@}
      VINAYA_PROXY_USER=\${vinaya_login%%:*}
      case $vinaya_login in
        *:*) VINAYA_PROXY_PASSWORD=\${vinaya_login#*:} ;;
      esac
      unset vinaya_login
      ;;
  esac
  VINAYA_PROXY_HOST=\${vinaya_proxy%:*}
  VINAYA_PROXY_PORT=\${vinaya_proxy##*:}
  unset vinaya_proxy
  export VINAYA_PROXY_HOST VINAYA_PROXY_PORT VINAYA_PROXY_USER VINAYA_PROXY_PASSWORD
  export MAVEN_ARGS="-gs "${settings}"\${MAVEN_ARGS:+ $MAVEN_ARGS}"
  export GRADLE_OPTS="\${GRADLE_OPTS:+$GRADLE_OPTS }-Dhttps.proxyHost=$VINAYA_PROXY_HOST -Dhttps.proxyPort=$VINAYA_PROXY_PORT -Dhttps.proxyUser=$VINAYA_PROXY_USER -Dhttps.proxyPassword=$VINAYA_PROXY_PASSWORD -Djdk.http.auth.tunneling.disabledSchemes="
  case "\${JAVA_TOOL_OPTIONS:-}" in
    *-Djava.net.preferIPv4Stack=true*) ;;
    *) export JAVA_TOOL_OPTIONS="\${JAVA_TOOL_OPTIONS:+$JAVA_TOOL_OPTIONS }-Djava.net.preferIPv4Stack=true" ;;
  esac
fi
${pip}`
}

export function generateClaudeSettings(roleGrants: RoleGrants, paths: GeneratorPaths): GeneratedAgentConfig {
  // An evaluation trial starts from less: the same generator then writes the narrower launch.
  const grants = paths.trial === undefined ? roleGrants : trialGrants(roleGrants)
  const builtinAllow = Object.entries(grants.tools.claude)
    .filter(([name, decision]) => name !== 'Bash' && decision === 'allow')
    .map(([name]) => name)
  // Every built-in the role may use, Bash included: the launch offers exactly these, so a built-in the pinned
  // catalog does not list is never offered, whatever the deny rules below name.
  const builtinOffered = Object.entries(grants.tools.claude)
    .filter(([, decision]) => decision === 'allow')
    .map(([name]) => name)
  const builtinDeny = Object.entries(grants.tools.claude)
    .filter(([, decision]) => decision === 'deny')
    .map(([name]) => name)
  const mcpAllow = Object.entries(grants.tools.mcp).flatMap(([server, tools]) =>
    tools.map((tool) => mcpRule(server, tool))
  )
  const hookPath = join(paths.generatedDir, 'hooks', 'pre-tool-use.mjs')
  const roleWritableRoots = resolveGrantValues(grants.writable_roots, paths.variables)
  const trial =
    paths.trial === undefined ? undefined : trialRole(grants, paths.trial, paths.variables, roleWritableRoots)
  const writableRoots = trial?.writableRoots ?? roleWritableRoots
  const settingsPath = join(paths.generatedDir, 'role-settings.json')
  const mcpPath = join(paths.generatedDir, 'role-mcp.json')
  const denyRead = credentialDenyRead()
  const shellDefaultAllow = grants.shell.default === 'allow'
  // The shell's rules matter only when the role has Claude's shell; a role that only reads gets none (Bash is denied).
  const hasShell = grants.tools.claude.Bash === 'allow'
  const shellAllow = hasShell ? grants.shell.allow : []
  const shellDeny = hasShell ? grants.shell.deny : []
  // Only a role with a shell of its own gets this machine's ports, in a normal launch and in a trial alike.
  const localPorts = hasShell && paths.allowLocalPorts === true
  // Refused inside the writable roots, by the shell's sandbox and by the file tools' guard. A role that writes
  // nowhere gets no list at all.
  const refusedPlaces = writableRoots.length === 0 ? [] : gitProgramPlaces(paths.variables, paths.openHookFolders)
  const refusal = refusedPlaces.length === 0 ? {} : { denyWrite: refusedPlaces }
  const hookPolicy: HookPolicy = {
    tools: grants.tools.claude,
    shellAllow,
    shellDeny,
    shellDefaultAllow: shellDefaultAllow,
    writableRoots,
    ...(refusedPlaces.length === 0 ? {} : { refusedPlaces }),
    guards: grants.hooks,
    callsFile: join(paths.generatedDir, GUARD_CALLS_FILE),
    ...(trial === undefined ? {} : { trial: trial.hook })
  }
  const settings = {
    ...(grants.vendor.claude.model === 'process-supplied' ? {} : { model: grants.vendor.claude.model }),
    permissions: {
      // Bash exposure is not a bare allow unless the role's grants say the
      // shell's default is allow; otherwise only the explicit command rules
      // below authorize shell commands. The deny rules hold either way.
      allow: [...builtinAllow, ...(shellDefaultAllow ? ['Bash'] : []), ...shellAllow, ...mcpAllow],
      // The Read tool is held to the same credential denial as the sandboxed shell.
      deny: [...builtinDeny, ...shellDeny, ...credentialReadRules(denyRead)]
    },
    sandbox: {
      enabled: true,
      // A host with no sandbox is a refused launch in a trial, never an open shell.
      ...(trial === undefined ? {} : { failIfUnavailable: true }),
      autoAllowBashIfSandboxed: false,
      allowUnsandboxedCommands: false,
      network: {
        allowedDomains: allowedHosts(grants, paths),
        strictAllowlist: true,
        ...(localPorts ? { allowLocalBinding: true } : {}),
        // The host opt-in turns off only the sandbox's Unix-socket seccomp filter.
        ...(trial === undefined && paths.allowUnixSockets === true ? { allowAllUnixSockets: true } : {})
      },
      filesystem:
        paths.trial === undefined || trial === undefined
          ? { allowWrite: writableRoots, denyRead, ...refusal }
          : {
              allowWrite: writableRoots,
              ...refusal,
              denyRead: [...paths.trial.deniedRoots.shell, ...denyRead],
              allowRead: trial.readable
            }
    },
    hooks: {
      PreToolUse: [
        {
          // A trial checks every tool, and only exit code 2 stops a call when the check itself fails.
          ...(trial === undefined
            ? {
                matcher: 'Bash|Write|Edit|NotebookEdit|Agent|Task|Workflow',
                hooks: [{ type: 'command', command: `node ${JSON.stringify(hookPath)}`, timeout: 30 }]
              }
            : {
                matcher: '*',
                hooks: [{ type: 'command', command: `node ${JSON.stringify(hookPath)} || exit 2`, timeout: 30 }]
              })
        }
      ]
    }
  }
  // A role granted none of the driver-run tools registers no server: a server it is granted nothing from has nothing to offer.
  const mcp = {
    mcpServers:
      Object.values(grants.tools.mcp).flat().length === 0
        ? {}
        : {
            vinaya_dev_tools: {
              type: 'stdio',
              command: paths.mcpCommand ?? 'vinaya-dev-bridge',
              args: [],
              timeout: Math.max(DEV_TOOLS_TOOL_TIMEOUT_SEC, paths.devToolsTimeoutSec ?? 0) * 1000
            }
          }
  }
  // Java reads no proxy variable, so a launch with added package servers also carries the two files that hand the
  // sandbox's proxy to Maven and Gradle. Claude Code reads the shell one before each command.
  const servers = addedPackageServers(grants, paths)
  const withServers = servers.length > 0
  // Only a project that lists PyPI starts `python3`: on a Mac without Apple's command line tools that opens a window.
  const scratch = paths.variables?.SCRATCH
  const pipAnswerPath =
    (paths.platform ?? process.platform) === 'darwin' &&
    servers.includes('pypi.org') &&
    scratch !== undefined &&
    writableRoots.includes(scratch)
      ? join(scratch, 'pip-legacy-certs')
      : undefined
  const launch = [
    'claude',
    '-p',
    // One JSON event per line, as the executor frames stdout and as the CLI's own Claude dispatch reads
    // it: the final `result` event carries the structured output and the session id.
    '--verbose',
    '--output-format',
    'stream-json',
    '--settings',
    settingsPath,
    // No source: neither the person's settings, hooks and plugins nor the branch's are loaded. `--settings` is still read.
    '--setting-sources',
    '',
    // The built-ins offered, by name; an empty list offers none, where leaving the flag out offers the default set.
    // MCP tools and the structured-output tool `--json-schema` adds are offered either way.
    '--tools',
    builtinOffered.join(','),
    '--strict-mcp-config',
    '--mcp-config',
    mcpPath,
    '--json-schema',
    JSON.stringify(paths.outputSchema),
    ...(grants.vendor.claude.model === 'process-supplied' ? [] : ['--model', grants.vendor.claude.model]),
    // The effort follows the model flag; the resume launch reuses these arguments, so it keeps it too.
    ...(grants.effort === undefined ? [] : ['--effort', grants.effort])
  ]
  return {
    vendor: 'claude-code',
    launch,
    // `claude -p --resume <id>` continues that session, as the CLI's own Claude dispatch resumes its Developer.
    resumeLaunch: [
      launch[0] as string,
      launch[1] as string,
      '--resume',
      RESUME_SESSION_PLACEHOLDER,
      ...launch.slice(2)
    ],
    // The claude.ai account connectors are no tool of the role: its only MCP server is the loop's own.
    env: {
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      // Saved memory notes and instruction files load whatever the setting sources say.
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      ...scratchCacheEnv(writableRoots, paths.variables),
      ...(withServers
        ? {
            ...packageCacheEnv(writableRoots, paths.variables),
            CLAUDE_ENV_FILE: join(paths.generatedDir, PACKAGE_PROXY_ENV_FILE)
          }
        : {}),
      ...trial?.env
    },
    files: {
      'role-settings.json': JSON.stringify(settings, null, 2) + '\n',
      'role-mcp.json': JSON.stringify(mcp, null, 2) + '\n',
      'hooks/pre-tool-use.mjs': preToolUseScript(hookPolicy),
      'effective-capabilities.json': JSON.stringify(normalizedCapabilities(grants, 'claude'), null, 2) + '\n',
      ...(withServers
        ? {
            [MAVEN_SETTINGS_FILE]: MAVEN_PROXY_SETTINGS,
            [PACKAGE_PROXY_ENV_FILE]: packageProxyEnvScript(
              join(paths.generatedDir, MAVEN_SETTINGS_FILE),
              pipAnswerPath
            )
          }
        : {})
    },
    executableFiles: ['hooks/pre-tool-use.mjs']
  }
}
