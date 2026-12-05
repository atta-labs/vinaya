import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'

export const CLAUDE_CODE_EVENTS = [
  'SessionStart',
  'SessionEnd',
  'SubagentStart',
  'SubagentStop',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Stop'
] as const

export const CODEX_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'SubagentStart',
  'SubagentStop',
  'PreToolUse',
  'PostToolUse',
  'PostModelRequest',
  'Stop'
] as const

export const CLAUDE_CODE_COMMAND = 'vinaya-log hook claude-code'
export const CODEX_COMMAND = 'vinaya-log hook codex'

const MARKETPLACE_NAME = 'vinaya-log'
const PLUGIN_NAME = 'vinaya-log-hooks'
/** The plugin's own folder, relative to the project. Codex loads hooks only from an installed plugin. */
export const CODEX_MARKETPLACE_DIR = join('.vinaya-log', 'codex')

export type InstallResult =
  | { ok: true; written: string[]; unchanged: string[]; notes: string[] }
  | { ok: false; message: string }

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readJsonObject(file: string): { ok: true; value: Json | undefined } | { ok: false; message: string } {
  if (!existsSync(file)) return { ok: true, value: undefined }
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (isObject(parsed)) return { ok: true, value: parsed }
  } catch {
    // Reported below with the file's name.
  }
  return { ok: false, message: `cannot read ${file} as a JSON object; fix or remove it and run the command again` }
}

function writeIfChanged(file: string, content: string): boolean {
  if (existsSync(file) && readFileSync(file, 'utf8') === content) return false
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  return true
}

/** Adds the hook command to the project's Claude Code settings, keeping everything already there. */
export function installClaudeCode(projectDir: string): InstallResult {
  const file = join(projectDir, '.claude', 'settings.json')
  const read = readJsonObject(file)
  if (!read.ok) return read
  const settings: Json = read.value ?? {}
  if (settings.hooks !== undefined && !isObject(settings.hooks)) {
    return { ok: false, message: `cannot merge into ${file}: its "hooks" is not an object` }
  }
  const hooks: Json = (settings.hooks as Json | undefined) ?? {}
  let added = false
  for (const event of CLAUDE_CODE_EVENTS) {
    const groups = hooks[event]
    if (groups !== undefined && !Array.isArray(groups)) {
      return { ok: false, message: `cannot merge into ${file}: its "hooks.${event}" is not a list` }
    }
    const present = (groups ?? []).some(
      (group: unknown) =>
        isObject(group) &&
        Array.isArray(group.hooks) &&
        group.hooks.some(
          (hook: unknown) => isObject(hook) && hook.type === 'command' && hook.command === CLAUDE_CODE_COMMAND
        )
    )
    if (!present) {
      added = true
      hooks[event] = [...(groups ?? []), { hooks: [{ type: 'command', command: CLAUDE_CODE_COMMAND }] }]
    }
  }
  // A file that already carries every hook is left exactly as the person formatted it.
  const changed =
    (added || read.value === undefined) && writeIfChanged(file, `${JSON.stringify({ ...settings, hooks }, null, 2)}\n`)
  return {
    ok: true,
    written: changed ? [file] : [],
    unchanged: changed ? [] : [file],
    notes: [`Claude Code hooks for ${CLAUDE_CODE_EVENTS.join(', ')} run \`${CLAUDE_CODE_COMMAND}\`.`]
  }
}

function onPath(binary: string, path: string | undefined): string | undefined {
  for (const dir of (path ?? '').split(delimiter)) {
    if (dir === '') continue
    const candidate = join(dir, binary)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

/** Writes the local Codex plugin and its marketplace, then registers it or says how. */
export function installCodex(
  projectDir: string,
  env: { PATH?: string | undefined } = { PATH: process.env.PATH }
): InstallResult {
  const root = join(projectDir, CODEX_MARKETPLACE_DIR)
  const pluginDir = join(root, 'plugins', PLUGIN_NAME)
  const manifests = [
    [
      join(root, '.agents', 'plugins', 'marketplace.json'),
      {
        name: MARKETPLACE_NAME,
        interface: { displayName: 'Vinaya Log' },
        plugins: [
          {
            name: PLUGIN_NAME,
            source: { source: 'local', path: `./plugins/${PLUGIN_NAME}` },
            policy: { installation: 'AVAILABLE', authentication: 'ON_USE' },
            category: 'Developer Tools'
          }
        ]
      }
    ],
    [
      join(pluginDir, '.codex-plugin', 'plugin.json'),
      {
        name: PLUGIN_NAME,
        version: '0.0.1',
        description: 'Records Codex sessions to the Vinaya Log.',
        interface: {
          displayName: 'Vinaya Log hooks',
          shortDescription: 'Records sessions to the Log',
          category: 'Developer Tools'
        }
      }
    ],
    [
      join(pluginDir, 'hooks.json'),
      {
        hooks: Object.fromEntries(
          CODEX_EVENTS.map((event) => [event, [{ hooks: [{ type: 'command', command: CODEX_COMMAND }] }]])
        )
      }
    ]
  ] as const
  const written: string[] = []
  const unchanged: string[] = []
  for (const [file] of manifests) {
    const read = readJsonObject(file)
    if (!read.ok) return read
  }
  for (const [file, content] of manifests) {
    ;(writeIfChanged(file, `${JSON.stringify(content, null, 2)}\n`) ? written : unchanged).push(file)
  }
  const notes = [`Codex hooks for ${CODEX_EVENTS.join(', ')} run \`${CODEX_COMMAND}\`.`]
  const commands = [
    ['plugin', 'marketplace', 'add', root, '--json'],
    ['plugin', 'add', `${PLUGIN_NAME}@${MARKETPLACE_NAME}`, '--json']
  ]
  const shown = commands.map((args) => ['codex', ...args.filter((a) => a !== '--json')].join(' '))
  const codex = onPath('codex', env.PATH)
  if (codex === undefined) {
    notes.push('codex is not on the path. Register the plugin by running:', ...shown.map((c) => `  ${c}`))
    return { ok: true, written, unchanged, notes }
  }
  try {
    for (const args of commands) {
      execFileSync(codex, args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 20_000,
        env: { ...process.env, PATH: env.PATH }
      })
    }
  } catch (error) {
    const stderr = (error as { stderr?: Buffer | string }).stderr?.toString().trim()
    const files = written.length === 0 ? '' : ` Wrote: ${written.join(', ')}.`
    return {
      ok: false,
      message: `codex could not register the plugin${stderr ? `: ${stderr}` : ''}.${files} Run:\n${shown.map((c) => `  ${c}`).join('\n')}`
    }
  }
  // The files are written only when they differ; registration is codex's own and is repeated on every run.
  notes.push(
    "Registered the plugin with codex (a repeat registration is codex's to accept):",
    ...shown.map((c) => `  ${c}`)
  )
  return { ok: true, written, unchanged, notes }
}
