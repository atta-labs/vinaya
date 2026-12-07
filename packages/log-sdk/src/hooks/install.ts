import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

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

/** The project's Codex hooks file. Codex reads it once the person trusts the project and its hooks. */
export const CODEX_HOOKS_FILE = join('.codex', 'hooks.json')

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

/** Adds `command` for every event under the file's "hooks" object, keeping everything already there. */
function mergeHooks(
  file: string,
  events: readonly string[],
  command: string
): { ok: true; changed: boolean } | { ok: false; message: string } {
  const read = readJsonObject(file)
  if (!read.ok) return read
  const settings: Json = read.value ?? {}
  if (settings.hooks !== undefined && !isObject(settings.hooks)) {
    return { ok: false, message: `cannot merge into ${file}: its "hooks" is not an object` }
  }
  const hooks: Json = (settings.hooks as Json | undefined) ?? {}
  let added = false
  for (const event of events) {
    const groups = hooks[event]
    if (groups !== undefined && !Array.isArray(groups)) {
      return { ok: false, message: `cannot merge into ${file}: its "hooks.${event}" is not a list` }
    }
    const present = (groups ?? []).some(
      (group: unknown) =>
        isObject(group) &&
        Array.isArray(group.hooks) &&
        group.hooks.some((hook: unknown) => isObject(hook) && hook.type === 'command' && hook.command === command)
    )
    if (!present) {
      added = true
      hooks[event] = [...(groups ?? []), { hooks: [{ type: 'command', command }] }]
    }
  }
  // A file that already carries every hook is left exactly as the person formatted it.
  const changed =
    (added || read.value === undefined) && writeIfChanged(file, `${JSON.stringify({ ...settings, hooks }, null, 2)}\n`)
  return { ok: true, changed }
}

/** Adds the hook command to the project's Claude Code settings, keeping everything already there. */
export function installClaudeCode(projectDir: string): InstallResult {
  const file = join(projectDir, '.claude', 'settings.json')
  const merged = mergeHooks(file, CLAUDE_CODE_EVENTS, CLAUDE_CODE_COMMAND)
  if (!merged.ok) return merged
  return {
    ok: true,
    written: merged.changed ? [file] : [],
    unchanged: merged.changed ? [] : [file],
    notes: [`Claude Code hooks for ${CLAUDE_CODE_EVENTS.join(', ')} run \`${CLAUDE_CODE_COMMAND}\`.`]
  }
}

/**
 * Adds the hook command to the project's Codex hooks file, keeping everything already there.
 * Codex runs project hooks only in a trusted project and only once their hooks are trusted;
 * both are the person's choice, so the notes say how instead of doing it.
 */
export function installCodex(projectDir: string): InstallResult {
  const file = join(projectDir, CODEX_HOOKS_FILE)
  const merged = mergeHooks(file, CODEX_EVENTS, CODEX_COMMAND)
  if (!merged.ok) return merged
  return {
    ok: true,
    written: merged.changed ? [file] : [],
    unchanged: merged.changed ? [] : [file],
    notes: [
      `Codex hooks for ${CODEX_EVENTS.join(', ')} run \`${CODEX_COMMAND}\`.`,
      'Codex runs them only in a trusted project, once you trust the hooks: start `codex` in this project,',
      'accept the trust prompt, then review and trust the hooks with /hooks.'
    ]
  }
}
