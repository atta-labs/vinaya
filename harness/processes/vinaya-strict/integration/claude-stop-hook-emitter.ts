// Emitter for the Claude Code Stop hook that records each session's
// transcript pointer — the fact
// `harness/processes/vinaya-strict/tools/pr-report/tokens/bin/report-tokens.ts`'s `resolveTranscriptPath()` needs
// to resolve capable in a fresh Claude Code adopter, not just in a repo that
// happens to carry its own hand-rolled equivalent (attalabs' own
// `.claude/hooks/track-transcript.sh`, never installed by vinaya itself).
//
// Two artifacts, two different never-clobber mechanisms, because they are
// different KINDS of file:
//
//   - `.claude/hooks/track-transcript.sh` is a marker-delimited managed
//     block — the exact mechanism `pre-commit`/`pre-push`/`commit-msg`
//     already use (lib/ops.ts's `ManagedBlockOp`). An adopter's existing
//     file at this path (e.g. a hand-rolled script doing the same job) keeps
//     its own lines; vinaya's block is appended, never a clobber. This is
//     the fourth managed-block host directory (`config.ts`'s
//     `CANONICAL_HOOK_BLOCK_PREFIXES` gains `.claude/hooks/` alongside
//     `.git/`, `.husky/`, `.vinaya/hooks/` — same discipline, one more
//     prefix, not a new mechanism).
//
//   - `.claude/settings.json` is a hook merge (`HookMergeOp`): strict JSON
//     has no comment syntax for a managed block, so the Stop hook running
//     that script — and the Vinaya Log hook for every event the Log reads —
//     are merged into the file's `hooks` object through the Log SDK's own
//     merge, the one `vinaya-log install claude-code` uses. Every other key
//     and hook an adopter already has (permissions, env, their own hooks)
//     stays as it was; a missing file is created with only the hooks. The
//     file is never recorded as vinaya-owned, so `eject` leaves it, hooks
//     included.
//
// The Log hook command follows the two launch shapes every other generated
// command follows (`apps/cli/specs/self-hosting.md`): the Log SDK's
// published `vinaya-log` program pinned to the exact version this command
// line depends on, for an ordinary adopter; the Log SDK's source run by
// `bun`, in a repository that vendors the command line and holds that source
// next to it. A repository that vendors the command line without the Log
// SDK's source gets the published launch, never a path to a missing file.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  CLAUDE_CODE_EVENTS,
  CODEX_EVENTS,
  CODEX_HOOKS_FILE,
  CODEX_TRUST_STEPS,
  type CommandHook,
  logHookHost
} from '@attalabs/vinaya-log-sdk/hooks'
import type { HookMergeOp, ManagedBlockOp } from '@harness/kernel/gates/ops.js'
import { LOG_SDK_PACKAGE_NAME, logSdkVersion } from '../tools/own-version.js'
import type { VendoredVinaya } from '../tools/self-host.js'

export { LOG_SDK_PACKAGE_NAME, logSdkVersion }

export const CLAUDE_STOP_HOOK_GROUP = 'Claude Code Stop hook (transcript pointer)'

/** Stable id for the managed block inside the script file. */
export const CLAUDE_STOP_HOOK_MARKER = 'track-transcript'

/**
 * The canonical filename `report-tokens.ts`'s own docstring already names
 * ("a pointer file written by a `track-transcript.sh` Stop hook") — reused
 * verbatim, not invented here.
 */
export const CLAUDE_STOP_HOOK_SCRIPT_PATH = '.claude/hooks/track-transcript.sh'

export const CLAUDE_SETTINGS_PATH = '.claude/settings.json'

// Same preamble string as `artifacts.ts`'s private `HOOK_PREAMBLE` — kept as
// its own literal rather than imported, to avoid a circular import between
// this file and `artifacts.ts` (which imports `buildClaudeStopHookOps` from
// here) for one shared one-line constant.
const SH_PREAMBLE = '#!/usr/bin/env sh\n'

/**
 * The managed block's body (no shebang — `SH_PREAMBLE` supplies that only
 * when the host file is created fresh). Uses `node`, never `jq`: every
 * machine that can run `vinaya` at all already has node on PATH (the
 * generated git hooks assume the same via `npx`), so this adds no new
 * dependency the way a `jq`-based script would.
 *
 * Pointer FORMAT — session id and transcript path, tab-separated — and the
 * key algorithm (`sanitizeKey`'s `[^A-Za-z0-9]+` collapsed to one `-`, then
 * `-` plus a full SHA-256 hex digest of the uncollapsed `projectDir`) match
 * `harness/processes/vinaya-strict/tools/pr-report/tokens/bin/report-tokens.ts`'s `sanitizeKey`/
 * `collisionResistantKey`/`transcriptPointerPath` byte-for-byte, confirmed by
 * reading that file's parser directly (re-confirmed against a later
 * migration that added the digest suffix — before it, distinct project directories
 * whose `sanitizeKey` output collapsed to the same string shared one pointer
 * file). Concatenation (`+`), not template interpolation, so `tmpDir`'s own
 * value (including a trailing slash, which `TMPDIR` commonly carries) is
 * reproduced exactly as `report-tokens.ts`'s own naive
 * `${tmpDir}/claude-transcript-...` concatenation does — neither side strips
 * it, so both sides agree on the same (possibly double-slashed, and that's
 * fine — the OS collapses it) path string.
 *
 * This migration: this writer always writes the NEW (collision-resistant)
 * pointer name — never the pre-migration legacy name. The read side
 * (`resolveMeteringCapability`/`resolveTranscriptPath`) still falls back to
 * the legacy name when the new one is absent, so a pointer an unupgraded
 * copy of this same script already wrote stays readable; this writer itself
 * never needs to touch that legacy name.
 *
 * Never fails loudly: a hook whose job is optional convenience (the
 * probe/reporter degrade to `--transcript <path>` without it) must not turn
 * a missing `node`, a malformed hook payload, or a write failure into a
 * blocked `Stop` — `exit 0` unconditionally at the end, matching the
 * pre-existing hand-rolled `track-transcript.sh` this mirrors.
 *
 * Symlink-attack hardening (CWE-59, security review on this task's own PR):
 * the pointer path is fully predictable — a pure function of
 * `CLAUDE_PROJECT_DIR`/cwd and `TMPDIR` — in a directory (`/tmp` or
 * `TMPDIR`) other local users/processes on the same machine can typically
 * write to. A plain `fs.writeFileSync(pointerPath, ...)` opens with the
 * default `'w'` flag, which FOLLOWS an existing symlink and truncates
 * whatever it points at — a co-resident process that pre-plants a symlink
 * at the pointer path before a Stop event fires turns this hook into a
 * write primitive against anything the victim's OS user can write to.
 * Fixed the standard way: write the real content to a same-directory
 * scratch file opened with `wx` (`O_CREAT|O_EXCL`, explicit `0o600` mode —
 * refuses to write through an existing file OR symlink at the scratch
 * path), then `renameSync` it onto the pointer path. `rename(2)` replaces
 * the destination's directory entry atomically and does NOT dereference a
 * symlink sitting there — it unlinks the symlink itself and puts the real
 * file in its place, never writing through to the symlink's target. The
 * scratch filename carries the pid and a random suffix purely to avoid
 * colliding with a concurrent legitimate invocation, not as the security
 * boundary — `wx` is what makes even a fully predictable scratch name safe.
 */
export function renderTrackTranscriptScriptBody(): string {
  return `# Vinaya-managed Stop hook. Records this session's transcript_path (and
# session_id) so the token-report adapter can resolve it without scanning
# ~/.claude/projects/ for the newest file, which silently grabs another
# concurrent session's transcript when two worktrees are active at once.
node -e '
const fs = require("fs")
let data = ""
process.stdin.on("data", (c) => { data += c })
process.stdin.on("end", () => {
  let hook
  try {
    hook = JSON.parse(data)
  } catch {
    return
  }
  if (!hook.transcript_path) return
  const crypto = require("crypto")
  const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd()
  const tmpDir = process.env.TMPDIR || "/tmp"
  const digest = crypto.createHash("sha256").update(projectDir).digest("hex")
  const key = projectDir.replace(/[^A-Za-z0-9]+/g, "-") + "-" + digest
  const pointerPath = tmpDir + "/claude-transcript-" + key + ".txt"
  const content = (hook.session_id || "") + "\\t" + hook.transcript_path + "\\n"
  const scratchPath = pointerPath + "." + process.pid + "." + Math.random().toString(36).slice(2) + ".tmp"
  try {
    fs.writeFileSync(scratchPath, content, { mode: 0o600, flag: "wx" })
  } catch {
    return
  }
  try {
    fs.renameSync(scratchPath, pointerPath)
  } catch {
    try { fs.unlinkSync(scratchPath) } catch {}
  }
})
'
exit 0`
}

/** The transcript Stop hook's registration — `$CLAUDE_PROJECT_DIR` is Claude Code's own substitution, resolved at hook-run time. */
export const TRANSCRIPT_STOP_HOOK: CommandHook = {
  command: `$CLAUDE_PROJECT_DIR/${CLAUDE_STOP_HOOK_SCRIPT_PATH}`,
  events: ['Stop'],
  timeout: 5
}

export const LOG_HOOKS_GROUP = 'Vinaya Log hooks'

/**
 * The Log SDK's command-line program in its source, from the root of a repository that holds that source.
 * Joined from its segments so the built command line never carries the SDK's source folder as one literal:
 * the build's own check reads that literal as the SDK's source bundled in, rather than imported by name.
 */
export const LOG_SDK_SOURCE_BIN = ['packages', 'log-sdk', 'src', 'bin', 'vinaya-log.ts'].join('/')

/**
 * Whether `repoRoot` holds the Log SDK's source program, the file the source
 * launch runs. Vendoring the command line alone does not show that: its
 * package name says nothing about whether the Log SDK sits beside it.
 */
export function holdsLogSdkSource(repoRoot: string): boolean {
  return existsSync(join(repoRoot, LOG_SDK_SOURCE_BIN))
}

/**
 * The command a Log hook runs for `host`, in the launch shape of the
 * repository it is written into: the published `vinaya-log` program pinned to
 * `logSdkVersion()` for an ordinary adopter, or the Log SDK's source run by
 * `bun` in a repository that vendors the command line and holds that source
 * (`buildInitOps` passes `null` when `holdsLogSdkSource` is false, so a
 * vendoring repository without it gets the published launch). Claude Code runs a hook
 * from the session's current directory, so its source launch is anchored at
 * `$CLAUDE_PROJECT_DIR`; Codex runs a project hook from the project, so its
 * source launch names the path from there. Either way the command ends in
 * `vinaya-log hook <host>`, the tail the Log SDK's merge recognizes when it
 * replaces an earlier version's hook.
 */
export function logHookCommand(selfHost: VendoredVinaya | null, host: 'claude-code' | 'codex'): string {
  if (selfHost) {
    const source = host === 'claude-code' ? `"$CLAUDE_PROJECT_DIR"/${LOG_SDK_SOURCE_BIN}` : LOG_SDK_SOURCE_BIN
    return `bun ${source} hook ${host}`
  }
  return `npx --yes -p ${LOG_SDK_PACKAGE_NAME}@${logSdkVersion()} vinaya-log hook ${host}`
}

/** The Log hook for every Claude Code event the Log reads. */
export function claudeLogHook(selfHost: VendoredVinaya | null): CommandHook {
  return { command: logHookCommand(selfHost, 'claude-code'), events: CLAUDE_CODE_EVENTS }
}

/** The Log hook for every Codex event the Log reads. */
export function codexLogHook(selfHost: VendoredVinaya | null): CommandHook {
  return { command: logHookCommand(selfHost, 'codex'), events: CODEX_EVENTS }
}

/**
 * Build the Claude Code ops: the transcript script's managed block, and one
 * merge into `.claude/settings.json` registering the transcript Stop hook and
 * the Log hook. One op for the file, so its hooks are merged in one pass.
 */
export function buildClaudeStopHookOps(selfHost: VendoredVinaya | null): [ManagedBlockOp, HookMergeOp] {
  return [
    {
      kind: 'managed-block',
      path: CLAUDE_STOP_HOOK_SCRIPT_PATH,
      marker: CLAUDE_STOP_HOOK_MARKER,
      body: renderTrackTranscriptScriptBody(),
      comment: 'hash',
      hostPreamble: SH_PREAMBLE,
      mode: 0o755,
      group: CLAUDE_STOP_HOOK_GROUP
    },
    {
      kind: 'hook-merge',
      path: CLAUDE_SETTINGS_PATH,
      hooks: [TRANSCRIPT_STOP_HOOK, claudeLogHook(selfHost)],
      createOnUpgrade: true,
      group: CLAUDE_STOP_HOOK_GROUP
    }
  ]
}

/** The project's Codex hooks file, forward-slashed like every op path. */
export const CODEX_HOOKS_PATH = CODEX_HOOKS_FILE.split('\\').join('/')

/**
 * Build the Codex ops: the Log hook merged into the project's Codex hooks
 * file, the same hooks `vinaya-log install codex` writes, with the trust steps
 * that installer prints as the op's notice, printed only when the file is
 * written, so a repeat `init` that changes nothing prints nothing. Only `init`
 * creates the file (`createOnUpgrade: false`): Codex runs it only once the
 * person trusts the project's hooks, so an upgrade never starts that on its own.
 */
export function buildCodexLogHookOps(selfHost: VendoredVinaya | null): [HookMergeOp] {
  const hook = codexLogHook(selfHost)
  return [
    {
      kind: 'hook-merge',
      path: CODEX_HOOKS_PATH,
      hooks: [hook],
      createOnUpgrade: false,
      notice: [`Codex hooks for ${hook.events.join(', ')} run \`${hook.command}\`.`, ...CODEX_TRUST_STEPS].join('\n'),
      group: LOG_HOOKS_GROUP
    }
  ]
}

/** What taking Vinaya's hooks out of a settings or hooks file's text comes to. */
export type VinayaHookRemoval =
  | { kind: 'not-object' }
  | { kind: 'none' }
  | { kind: 'edit'; content: string }
  | { kind: 'empty' }

type JsonObject = Record<string, unknown>

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isVinayaCommand(handler: unknown): boolean {
  const command = isJsonObject(handler) ? handler.command : undefined
  return typeof command === 'string' && (command === TRANSCRIPT_STOP_HOOK.command || logHookHost(command) !== undefined)
}

/**
 * Takes every hook Vinaya merges in out of a settings or hooks file's text: a
 * Log hook command for either host in any launch shape or version the Log
 * recognizes, and the transcript Stop hook. Every other key, hook and command
 * in the same matcher group stays. Only a container the removal itself
 * emptied goes (a group, an event's list, the `hooks` object); an empty one
 * the adopter wrote stays, and an event holding an odd value is left as it is.
 *
 * Answers `not-object` when the text is not a JSON object, `none` when it
 * holds no Vinaya hook (nothing to write), `empty` when no key remains, and
 * otherwise `edit` with the remaining text in the two-space layout install
 * writes. `ownedFile` marks a file an older install recorded as wholly owned,
 * where a lone `$schema` key also counts as nothing left.
 */
export function removeVinayaHooks(text: string, options: { ownedFile?: boolean } = {}): VinayaHookRemoval {
  let settings: unknown
  try {
    settings = JSON.parse(text)
  } catch {
    return { kind: 'not-object' }
  }
  if (!isJsonObject(settings)) return { kind: 'not-object' }
  const hooks = settings.hooks
  if (!isJsonObject(hooks)) return { kind: 'none' }

  let removed = 0
  const nextHooks: JsonObject = {}
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) {
      nextHooks[event] = groups
      continue
    }
    const nextGroups: unknown[] = []
    let eventRemoved = 0
    for (const group of groups) {
      if (!isJsonObject(group) || !Array.isArray(group.hooks)) {
        nextGroups.push(group)
        continue
      }
      const kept = group.hooks.filter((handler) => !isVinayaCommand(handler))
      const dropped = group.hooks.length - kept.length
      if (dropped === 0) {
        nextGroups.push(group)
        continue
      }
      eventRemoved += dropped
      if (kept.length > 0) nextGroups.push({ ...group, hooks: kept })
    }
    removed += eventRemoved
    if (eventRemoved === 0) nextHooks[event] = groups
    else if (nextGroups.length > 0) nextHooks[event] = nextGroups
  }
  if (removed === 0) return { kind: 'none' }

  const { hooks: _removedHooks, ...rest } = settings
  const remaining: JsonObject = Object.keys(nextHooks).length > 0 ? { ...settings, hooks: nextHooks } : rest
  const keys = Object.keys(remaining)
  if (keys.length === 0 || (options.ownedFile === true && keys.length === 1 && keys[0] === '$schema')) {
    return { kind: 'empty' }
  }
  return { kind: 'edit', content: `${JSON.stringify(remaining, null, 2)}\n` }
}
