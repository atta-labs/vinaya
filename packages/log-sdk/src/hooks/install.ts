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

/**
 * How the person lets Codex run the project's hooks. Codex runs project hooks only in a trusted
 * project and only once their hooks are trusted; both are the person's choice, so an installer
 * prints these steps instead of doing them.
 */
export const CODEX_TRUST_STEPS = [
  'Codex runs them only in a trusted project, once you trust the hooks: start `codex` in this project,',
  'accept the trust prompt, then review and trust the hooks with /hooks.'
] as const

export type InstallResult =
  | { ok: true; written: string[]; unchanged: string[]; notes: string[] }
  | { ok: false; message: string }

/** One command hook to register: its command, the events it runs for, and an optional timeout in seconds. */
export type CommandHook = { command: string; events: readonly string[]; timeout?: number }

/**
 * One event's hook for a command, as a settings file holds it: exactly once, in another version, launch
 * shape or timeout (`found` is the command there), more than once (`count` copies, which would record
 * every event that many times), or not at all.
 */
export type HookEventState =
  | { event: string; state: 'current' }
  | { event: string; state: 'other'; found: string }
  | { event: string; state: 'duplicate'; count: number }
  | { event: string; state: 'missing' }

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCommandHandler(hook: unknown): hook is Json {
  return isObject(hook) && hook.type === 'command'
}

/**
 * The host a Vinaya Log hook command records for, read from its tail — `vinaya-log hook claude-code`
 * or `vinaya-log hook codex`, whatever launches the program before it: the bare program, a pinned
 * `npx --yes -p @attalabs/vinaya-log-sdk@<version> vinaya-log`, or the source file `…/vinaya-log.ts`.
 * `undefined` for any other command.
 */
export function logHookHost(command: string): 'claude-code' | 'codex' | undefined {
  const match = /(?:^|[\s/"'])vinaya-log(?:\.[cm]?[jt]s)?["']?\s+hook\s+(claude-code|codex)\s*$/.exec(command)
  return match?.[1] as 'claude-code' | 'codex' | undefined
}

/** True when `existing` is `wanted` itself, or both are Vinaya Log hook commands for the same host. */
function sameHook(existing: unknown, wanted: string): boolean {
  if (typeof existing !== 'string') return false
  if (existing === wanted) return true
  const host = logHookHost(wanted)
  return host !== undefined && logHookHost(existing) === host
}

function parseSettings(
  text: string | undefined,
  label: string
): { ok: true; settings: Json; hooks: Json } | { ok: false; message: string } {
  let settings: Json = {}
  if (text !== undefined) {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = undefined
    }
    if (!isObject(parsed)) {
      return { ok: false, message: `cannot read ${label} as a JSON object; fix or remove it and run the command again` }
    }
    settings = parsed
  }
  if (settings.hooks !== undefined && !isObject(settings.hooks)) {
    return { ok: false, message: `cannot merge into ${label}: its "hooks" is not an object` }
  }
  const hooks: Json = (settings.hooks as Json | undefined) ?? {}
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) {
      return { ok: false, message: `cannot merge into ${label}: its "hooks.${event}" is not a list` }
    }
  }
  return { ok: true, settings, hooks }
}

function commandHandlers(groups: unknown): Json[] {
  if (!Array.isArray(groups)) return []
  return groups.flatMap((group: unknown) =>
    isObject(group) && Array.isArray(group.hooks) ? group.hooks.filter(isCommandHandler) : []
  )
}

/**
 * Reads the text of a settings file (a Claude Code settings file or a Codex hooks file) and reports,
 * for every event of `hook`, whether its command is there exactly once, there in another version,
 * launch shape or timeout, there more than once, or missing. Nothing is written. `label` names the file in a refusal.
 */
export function inspectCommandHook(
  text: string,
  hook: CommandHook,
  label: string
): { ok: true; events: HookEventState[] } | { ok: false; message: string } {
  const parsed = parseSettings(text, label)
  if (!parsed.ok) return parsed
  const events: HookEventState[] = []
  for (const event of hook.events) {
    const same = commandHandlers(parsed.hooks[event]).filter((h) => sameHook(h.command, hook.command))
    const exact =
      same.length === 1 &&
      same[0]?.command === hook.command &&
      (hook.timeout === undefined || same[0]?.timeout === hook.timeout)
    if (exact) events.push({ event, state: 'current' })
    else if (same.length === 0) events.push({ event, state: 'missing' })
    else if (same.length > 1) events.push({ event, state: 'duplicate', count: same.length })
    else {
      const other = same.find((h) => h.command !== hook.command) ?? same[0]
      events.push({ event, state: 'other', found: String(other?.command) })
    }
  }
  return { ok: true, events }
}

/**
 * Merges command hooks into the text of a settings file (a Claude Code settings file or a Codex
 * hooks file), keeping every other key and hook. Each hook is registered once per event: a missing
 * one is added in a group of its own, and an earlier Vinaya Log hook for the same host — another
 * version or launch shape — is replaced where it stands instead of being joined by a second one,
 * since two would record every event twice. `text` is `undefined` for a file that does not exist
 * yet. Returns `content: undefined` when the text already carries every hook exactly, so a file the
 * person formatted is left as it is. `label` names the file in a refusal.
 */
export function mergeCommandHooks(
  text: string | undefined,
  wanted: readonly CommandHook[],
  label: string
): { ok: true; content: string | undefined } | { ok: false; message: string } {
  const parsed = parseSettings(text, label)
  if (!parsed.ok) return parsed
  const hooks: Json = { ...parsed.hooks }
  let changed = text === undefined
  for (const hook of wanted) {
    const handler: Json = { type: 'command', command: hook.command }
    if (hook.timeout !== undefined) handler.timeout = hook.timeout
    for (const event of hook.events) {
      const groups = (hooks[event] as unknown[] | undefined) ?? []
      let placed = false
      let eventChanged = false
      const next: unknown[] = []
      for (const group of groups) {
        if (!isObject(group) || !Array.isArray(group.hooks)) {
          next.push(group)
          continue
        }
        const kept: unknown[] = []
        for (const h of group.hooks) {
          if (!isCommandHandler(h) || !sameHook(h.command, hook.command)) {
            kept.push(h)
          } else if (!placed) {
            placed = true
            const replaced = { ...h, ...handler }
            if (JSON.stringify(replaced) !== JSON.stringify(h)) eventChanged = true
            kept.push(replaced)
          } else {
            // A second copy of the same hook would record the event twice.
            eventChanged = true
          }
        }
        if (kept.length > 0 || group.hooks.length === 0) next.push({ ...group, hooks: kept })
        else eventChanged = true
      }
      if (!placed) {
        next.push({ hooks: [handler] })
        eventChanged = true
      }
      if (eventChanged) {
        hooks[event] = next
        changed = true
      }
    }
  }
  return { ok: true, content: changed ? `${JSON.stringify({ ...parsed.settings, hooks }, null, 2)}\n` : undefined }
}

/** Adds `command` for every event under the file's "hooks" object, keeping everything already there. */
function mergeHooks(
  file: string,
  events: readonly string[],
  command: string
): { ok: true; changed: boolean } | { ok: false; message: string } {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : undefined
  const merged = mergeCommandHooks(text, [{ command, events }], file)
  if (!merged.ok) return merged
  // A file that already carries every hook is left exactly as the person formatted it.
  if (merged.content === undefined) return { ok: true, changed: false }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, merged.content)
  return { ok: true, changed: true }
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
    notes: [`Codex hooks for ${CODEX_EVENTS.join(', ')} run \`${CODEX_COMMAND}\`.`, ...CODEX_TRUST_STEPS]
  }
}
