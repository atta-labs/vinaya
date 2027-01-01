// `vinaya upgrade` — regenerate vinaya-owned artifacts to the installed
// package's current generators. The only sanctioned migration path: the
// same detect → plan → render diff → confirm → apply engine `init` uses, but
// inverted in intent — where init never touches an already-owned file,
// upgrade's whole job is bringing an owned-but-stale artifact current.
//
// Adopter-owned content is NEVER touched: `vinaya.config.json`'s semantic
// fields (rings/checks/briefSchema) are the adopter's own and are preserved
// verbatim; only the `managed` ownership manifest inside it is regenerated.
// A file/block vinaya does not own (foreign content, or never installed) is
// left exactly alone — upgrade regenerates what init already owns, it does
// not perform a fresh install.
//
// ONE deliberate exception to "never a fresh install": the
// agent-native emitter files (`.claude/commands/vinaya.md`,
// `.gemini/commands/vinaya.toml`, and the role skills
// `.agents/skills/vinaya-<role>/SKILL.md` and `.claude/skills/vinaya-<role>/SKILL.md`).
// `resolveAgentVendors` already defaults an install that predates the
// `--agents` flag entirely to every vendor — the same default a fresh
// `vinaya init` gives everyone else — precisely so new capability reaches an
// existing adopter through `upgrade` alone, without anyone ever being told
// to re-run `init` by hand. `isDefaultedAgentVendorPath` below is the other
// half: it lets `planUpgrade` actually WRITE those files the first time,
// instead of resolving the right vendor set and then discarding it at the
// blanket `ownedFiles` gate. It fires ONLY when `manifest.agents` is
// `undefined` (this repo has literally never recorded a choice) — an
// adopter who ran `--agents=claude` (or `--agents=none`) gets a real,
// persisted `agents` array, `isDefaultedAgentVendorPath` never fires for
// them, and the vendors they didn't select stay `not-installed` exactly as
// before (found live: attalabs' own pre-existing install never got
// `.claude/commands/vinaya.md` this way, silently, forever, since nothing
// ever told it to re-run `init`).

import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { DOC_OWNERS_PATH } from '@harness/workflow/tools/doc-owners'
import {
  buildInitOps,
  CONFIG_PATH,
  DOCTRINE_POINTER_PATHS,
  type HookDir,
  type InitContext,
  MCP_JSON_PATH,
  RETIRED_DOCTRINE_POINTER_PATH,
  TASK_LOG_COLLECTOR_WORKFLOW_PATH,
  TRACKED_HOOK_DIR
} from '@harness/workflow/integration/artifacts.js'
import { isAgentSkillPath, staleAgentSkillPaths } from '@harness/workflow/integration/agents-skills-emitter.js'
import {
  CLAUDE_SETTINGS_PATH,
  CLAUDE_STOP_HOOK_MARKER,
  CLAUDE_STOP_HOOK_SCRIPT_PATH,
  holdsLogSdkSource
} from '@harness/workflow/integration/claude-stop-hook-emitter.js'
import { resolveDoctrineRoot } from '@harness/workflow/tools/doctrine/resolve-doctrine.js'
import { detectVendoredVinaya } from '@harness/workflow/tools/self-host.js'
import { printedCommit } from './init.js'
import {
  allowBrokenSettings,
  brokenSettingsMessage,
  isDefaultedAgentVendorPath,
  MANAGED_MANIFEST_VERSION,
  type ManagedManifest,
  readRepoCiSetup,
  readRepoCommitFormat,
  resolveAgentVendors,
  VinayaConfigSchema
} from '@harness/workflow/integration/config/compose.js'
import {
  activeRawHooks,
  detectGitRepo,
  foreignRawHooks,
  hookDirFromManifest,
  readCoreHooksPath,
  type RepoInfo,
  resolveHookDir,
  setCoreHooksPath,
  unsetCoreHooksPath
} from '@harness/kernel/connectors/git/detect.js'
import {
  appendBlock,
  applyHookMerge,
  classifyHookMerge,
  containedAbs,
  createHost,
  indent,
  inspectGitHook,
  isGitHook,
  managedBlockEncoding,
  managedBlockRemovesHost,
  markerLines,
  nonShellHook,
  type CommentStyle,
  type CreateFileOp,
  type HookMergeClassification,
  type HookMergeOp,
  type ManagedBlockOp,
  type Op,
  renderBlock,
  renderHookMerge,
  resolveManagedBlockPath,
  stripBlockFromContent,
  writeFileWithDirs
} from '@harness/kernel/gates/ops.js'
import { closeStdin, promptYesNoAnswer } from '@harness/kernel/effects/prompt.js'
import type { Finding } from './doctor.js'

export type UpgradeDeps = {
  detectRepo: () => Promise<RepoInfo | null>
  hookDirFor: (repoRoot: string) => HookDir
  readHooksPath: (repoRoot: string) => Promise<string | null>
  setHooksPath: (repoRoot: string, dir: string) => Promise<void>
  /** `null` means nobody answered: the input ended without a line. */
  confirm: (question: string) => Promise<boolean | null>
  /** Removes the hooks path setting. Omitted, the real git setting is unset. */
  unsetHooksPath?: (repoRoot: string) => Promise<void>
  /** The repository's own git folder, where the saved copy lives. Omitted, git is asked. */
  gitDir?: (repoRoot: string) => string
  /** The findings about the installation, read before and after the writes. Omitted, doctor's local findings. */
  readFindings?: (repo: RepoInfo) => Promise<Finding[]>
}

function realDeps(): UpgradeDeps {
  return {
    detectRepo: detectGitRepo,
    hookDirFor: resolveHookDir,
    readHooksPath: readCoreHooksPath,
    setHooksPath: setCoreHooksPath,
    unsetHooksPath: unsetCoreHooksPath,
    confirm: (q) => promptYesNoAnswer(q, false)
  }
}

type Flags = { dryRun: boolean; yes: boolean; diff: boolean }
function flags(args: string[]): Flags {
  return { dryRun: args.includes('--dry-run'), yes: args.includes('--yes'), diff: args.includes('--diff') }
}

// ---------------------------------------------------------------------------
// vinaya.config.json — read repoRoot-scoped (never the cwd-walking loader),
// same reasoning as init.ts/eject.ts/doctor.ts.
// ---------------------------------------------------------------------------
type ConfigRead =
  | { kind: 'missing' }
  | { kind: 'invalid'; error: string }
  | { kind: 'not-initialized' }
  | {
      kind: 'ok'
      manifest: ManagedManifest
      rings: { ring1_forgeWriteInterception?: boolean; ring2_asyncAudits?: boolean } | undefined
    }

function readManifest(repoRoot: string): ConfigRead {
  const p = join(repoRoot, CONFIG_PATH)
  if (!existsSync(p)) return { kind: 'missing' }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(p, 'utf-8'))
  } catch (err) {
    return { kind: 'invalid', error: `invalid JSON: ${(err as Error).message}` }
  }
  const parsed = VinayaConfigSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      kind: 'invalid',
      error: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
    }
  }
  if (!parsed.data.managed) return { kind: 'not-initialized' }
  return { kind: 'ok', manifest: parsed.data.managed, rings: parsed.data.rings }
}

// ---------------------------------------------------------------------------
// issue-545, O2 — `rings.ring1_forgeWriteInterception`/`ring2_asyncAudits`
// migration. Before this fix `false` (the starter default) meant "run the
// ring" and `true` meant "skip it" — inverted from what the keys say. The
// fix flips the meaning (`true` now runs, `false` now skips) and moves the
// default from `false` to `true`. Every EXPLICIT pre-fix value therefore
// means the opposite of what it now reads as, in both directions: the
// starter's own `false` (old "run") would silently start SKIPPING a ring it
// was never meant to skip, and an adopter's deliberate `true` (old "opt-in
// to skip") would silently start RUNNING a ring they chose to turn off, so
// handling only the `false` case is not enough. The migration is
// symmetric: any explicit boolean
// on a config still below manifest version 3 gets negated, whichever value
// it holds. Gated on `manifest.version` (bumped to 3 for this exact fix),
// never on the rings values alone: a config already at version 3 is never
// re-migrated even if an adopter later sets a ring to `false` (or `true`) on
// purpose — this runs at most once per repo.
// ---------------------------------------------------------------------------
export type RingsMigration = {
  ring1: { from: boolean; to: boolean } | null
  ring2: { from: boolean; to: boolean } | null
}

export function planRingsMigration(
  manifestVersion: number,
  rings: { ring1_forgeWriteInterception?: boolean; ring2_asyncAudits?: boolean } | undefined
): RingsMigration | null {
  if (manifestVersion >= 3) return null
  const ring1From = rings?.ring1_forgeWriteInterception
  const ring2From = rings?.ring2_asyncAudits
  const ring1 = ring1From !== undefined ? { from: ring1From, to: !ring1From } : null
  const ring2 = ring2From !== undefined ? { from: ring2From, to: !ring2From } : null
  if (!ring1 && !ring2) return null
  return { ring1, ring2 }
}

/** Rewrite the `managed.version` field, preserving every other top-level key
 * (rings/checks/briefSchema — adopter-owned) exactly as they were — except
 * `ringsMigration`, when given, which is the one deliberate exception to
 * "adopter-owned content is never touched" (see `planRingsMigration`). The
 * `files`/`blocks`/`labels` arrays are written verbatim from the `manifest`
 * argument — ownership doesn't change from an ordinary content regeneration,
 * so callers normally pass the manifest through unmodified, except the one
 * caller merging in newly-retrofitted ownership via
 * `withClaudeStopHookRecorded` below. */
function nextConfigContent(repoRoot: string, manifest: ManagedManifest, ringsMigration: RingsMigration | null): string {
  const configAbs = join(repoRoot, CONFIG_PATH)
  const seed = JSON.parse(readFileSync(configAbs, 'utf-8'))
  const updated: ManagedManifest = { ...manifest, version: MANAGED_MANIFEST_VERSION }
  const rings = ringsMigration
    ? {
        ...seed.rings,
        ...(ringsMigration.ring1 ? { ring1_forgeWriteInterception: ringsMigration.ring1.to } : {}),
        ...(ringsMigration.ring2 ? { ring2_asyncAudits: ringsMigration.ring2.to } : {})
      }
    : seed.rings
  return `${JSON.stringify({ ...seed, ...(ringsMigration ? { rings } : {}), managed: updated }, null, 2)}\n`
}

// ---------------------------------------------------------------------------
// Hook routing — where this upgrade regenerates hooks, and what that implies.
//
// A `.git/hooks` install has a real defect: git never
// versions `.git/`, so the manifest survives every clone while the hooks do
// not — the installing machine has ring 0, everyone who clones has none,
// silently. Upgrade is the sanctioned migration path, so it is where a legacy
// install moves to the tracked `.vinaya/hooks` layout: tracked copies land
// first, the legacy blocks are stripped, `core.hooksPath` is armed, and the
// manifest's block paths are rewritten.
//
// The migration REFUSES (keeps `.git/hooks`, `doctor` keeps warning) whenever
// arming `core.hooksPath` would silently disable something vinaya does not
// own: an adopter's own lines in a hook host, a host at a manifest path with
// no vinaya block, or any other active raw hook in `.git/hooks`. Same
// refuse-if-foreign ethos as init — never trade the adopter's hooks for ours.
// The already-migrated branch carries the SAME arm guard: the manifest saying
// "tracked" records the migrating machine's situation, not this machine's,
// and raw hooks never travel with a clone — so arming here still refuses
// while `foreignRawHooks` is non-empty (a reviewer finding).
// ---------------------------------------------------------------------------
type HookStrip = { path: string; marker: string; comment: CommentStyle; present: boolean; removesHost: boolean }

export type HookRouting = {
  /** the hook dir this upgrade's ops regenerate into */
  target: HookDir
  /** legacy `.git/hooks` vinaya blocks to strip once tracked copies exist */
  strips: HookStrip[]
  /** set `core.hooksPath .vinaya/hooks` as part of apply */
  arm: boolean
  /** manifest block paths are rewritten `.git/hooks/` → `.vinaya/hooks/` */
  migratesManifest: boolean
  /** why a wanted migration was refused — printed, and doctor keeps warning */
  blockedReason: string | null
}

function stripFor(repoRoot: string, path: string, marker: string, comment: CommentStyle): HookStrip {
  const abs = resolveManagedBlockPath(repoRoot, path)
  if (!existsSync(abs)) return { path, marker, comment, present: false, removesHost: false }
  const content = readFileSync(abs, managedBlockEncoding(marker, comment))
  // `upgrade` leaves a hook that is not a shell script unchanged; `eject` is what takes a block out of one.
  const stripped = nonShellHook(content) ? null : stripBlockFromContent(content, marker, comment)
  if (stripped === null) return { path, marker, comment, present: false, removesHost: false }
  return {
    path,
    marker,
    comment,
    present: true,
    removesHost: managedBlockRemovesHost(content, stripped, { path, marker, comment })
  }
}

export function planHookRouting(
  repoRoot: string,
  manifest: ManagedManifest,
  recorded: HookDir,
  hooksPathValue: string | null
): HookRouting {
  const none: HookRouting = { target: recorded, strips: [], arm: false, migratesManifest: false, blockedReason: null }
  if (recorded === '.husky') return none

  if (recorded === TRACKED_HOOK_DIR) {
    // Already migrated. Two per-machine residues can remain: an unarmed
    // `core.hooksPath` (e.g. a fresh clone, or a machine that merged the
    // migration commit without running it), and stale legacy blocks still
    // sitting in this machine's `.git/hooks` from before the migration.
    const strips = manifest.blocks
      .filter((b) => b.path.startsWith(`${TRACKED_HOOK_DIR}/`))
      .map((b) => stripFor(repoRoot, `.git/hooks/${b.marker}`, b.marker, b.comment))
      .filter((s) => s.present)
    if (hooksPathValue === TRACKED_HOOK_DIR) return { ...none, strips }
    // Arming is subject to the SAME refuse-if-foreign guard as the migration
    // branch below — the manifest saying "tracked" was another machine's
    // situation, not this one's. A teammate whose `.git/hooks` holds their
    // own active hooks (raw hooks never travel with a clone, so the machine
    // that migrated could not see them) must not have them silently disabled
    // by pulling the migration commit and running upgrade. `foreignRawHooks`
    // already excludes vinaya's own stale legacy hosts — the sweep above
    // removes exactly those, so they cannot block the arm they make way for.
    const foreign = foreignRawHooks(repoRoot)
    for (const name of activeRawHooks(repoRoot)) {
      if (foreign.includes(name)) continue
      const cleanup = strips.find((s) => s.path === `.git/hooks/${name}`)
      if (!cleanup?.removesHost) foreign.push(name)
    }
    if (foreign.length > 0) {
      return {
        ...none,
        strips: strips.filter((strip) => strip.removesHost),
        blockedReason:
          `${foreign.map((f) => `.git/hooks/${f}`).join(', ')} ` +
          `${foreign.length === 1 ? 'is an active raw hook' : 'are active raw hooks'} vinaya does not manage, and ` +
          `arming core.hooksPath would silently disable ${foreign.length === 1 ? 'it' : 'them'} — move ` +
          `${foreign.length === 1 ? 'it' : 'them'} into ${TRACKED_HOOK_DIR}/ (and commit) or remove ` +
          `${foreign.length === 1 ? 'it' : 'them'}, then re-run \`vinaya upgrade\``
      }
    }
    return { ...none, strips, arm: true }
  }

  // recorded === '.git/hooks' — attempt the migration.
  const legacy = manifest.blocks.filter((b) => b.path.startsWith('.git/hooks/'))
  const blocked: string[] = []
  for (const b of legacy) {
    const abs = resolveManagedBlockPath(repoRoot, b.path)
    if (!existsSync(abs)) continue // nothing on disk (fresh-clone shape) — nothing arming could disable
    const content = readFileSync(abs, managedBlockEncoding(b.marker, b.comment))
    // A hook that is not a shell script stays as it is, so routing away from it would disable it.
    const stripped = nonShellHook(content) ? null : stripBlockFromContent(content, b.marker, b.comment)
    if (stripped === null) blocked.push(`${b.path} exists without vinaya's managed block`)
    else if (!managedBlockRemovesHost(content, stripped, b))
      blocked.push(`${b.path} carries your own lines alongside the managed block`)
  }
  const legacyNames = new Set(legacy.map((b) => b.path.slice('.git/hooks/'.length)))
  for (const f of activeRawHooks(repoRoot)) {
    if (!legacyNames.has(f)) blocked.push(`.git/hooks/${f} is an active raw hook vinaya does not manage`)
  }
  if (blocked.length > 0) return { ...none, blockedReason: blocked.join('; ') }

  return {
    target: TRACKED_HOOK_DIR,
    strips: legacy.map((b) => stripFor(repoRoot, b.path, b.marker, b.comment)).filter((s) => s.present),
    arm: hooksPathValue !== TRACKED_HOOK_DIR,
    migratesManifest: true,
    blockedReason: null
  }
}

/** The migrated manifest: block paths rewritten `.git/hooks/` → `.vinaya/hooks/`. */
export function translateHookPaths(manifest: ManagedManifest): ManagedManifest {
  return {
    ...manifest,
    blocks: manifest.blocks.map((b) =>
      b.path.startsWith('.git/hooks/') ? { ...b, path: `${TRACKED_HOOK_DIR}/${b.path.slice('.git/hooks/'.length)}` } : b
    )
  }
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------
type FileAction = 'current' | 'regenerate' | 'recreate' | 'refuse-foreign' | 'not-installed' | 'keep'
type BlockAction =
  | 'current'
  | 'regenerate-block'
  | 'recreate-append'
  | 'recreate-host'
  | 'not-installed'
  | 'refuse-non-shell'
  | 'refuse-unclear'

type UpgradeEntry =
  | {
      kind: 'create-file'
      op: CreateFileOp
      action: FileAction
      /** set only when a regenerated `.github/workflows/*.yml` file's top-level
       * trigger key is changing — see `extractWorkflowTrigger`. */
      triggerChange?: { from: string; to: string }
    }
  | { kind: 'managed-block'; op: ManagedBlockOp; action: BlockAction; replacement?: string }
  | { kind: 'hook-merge'; op: HookMergeOp; classification: HookMergeClassification | { action: 'not-installed' } }

// ---------------------------------------------------------------------------
// Workflow trigger-type migration detection.
//
// Every generated workflow in this repo emits its trigger the same
// block-style shape: `on:` on its own line, then the trigger key indented
// two spaces on the next line (`  pull_request:`, `  pull_request_target:`,
// `  issue_comment:`, `  push:`). Extracting that key from both the on-disk
// content and the freshly-generated content lets `planUpgrade` notice when a
// regenerated workflow's trigger TYPE is about to change — the exact
// situation that leaves the resulting upgrade PR unable to satisfy its own
// required review-gate check (see `renderUpgradeDiff`'s warning block).
// ---------------------------------------------------------------------------
function extractWorkflowTrigger(content: string): string | null {
  const match = content.match(/^on:\r?\n {2}([A-Za-z0-9_]+):/m)
  return match?.[1] ?? null
}

/** A manifest-recorded file that is retired outright — an agent-skill file whose role was removed, or a managed artifact (e.g. the collector workflow) nothing generates any more — removed on apply, dropped from the manifest. */
export type StaleFile = { path: string; present: boolean }

export type UpgradePlan = {
  entries: UpgradeEntry[]
  routing: HookRouting
  staleFiles: StaleFile[]
  /** null when the manifest is already at the package's current version. */
  versionMigration: { from: number; to: number } | null
  /**
   * True when the manifest still records `.claude/settings.json` as a whole
   * file vinaya owns — an install from before its hooks were merged in. The
   * record is dropped (the file itself is kept), so `eject` no longer
   * deletes a settings file the adopter may have added to.
   */
  releasesClaudeSettings: boolean
  hasChanges: boolean
}

export function planUpgrade(
  ops: Op[],
  repoRoot: string,
  manifest: ManagedManifest,
  routing: HookRouting,
  staleManagedPaths: readonly string[] = []
): UpgradePlan {
  const entries: UpgradeEntry[] = []
  const staleFiles: StaleFile[] = staleManagedPaths.map((path) => ({
    path,
    present: existsSync(join(repoRoot, path))
  }))
  const releasesClaudeSettings = manifest.files.includes(CLAUDE_SETTINGS_PATH)
  let hasChanges =
    releasesClaudeSettings ||
    routing.arm ||
    routing.migratesManifest ||
    routing.strips.some((s) => s.present) ||
    staleFiles.some((f) => f.present)
  const ownedFiles = new Set(manifest.files)
  const blockKey = (path: string, marker: string) => `${path}::${marker}`
  const ownedBlocks = new Set(manifest.blocks.map((b) => blockKey(b.path, b.marker)))

  for (const op of ops) {
    if (op.kind === 'create-file') {
      const abs = join(repoRoot, op.path)
      const exists = existsSync(abs)
      const owned = ownedFiles.has(op.path) || isDefaultedAgentVendorPath(op.path, manifest)
      let action: FileAction
      let triggerChange: { from: string; to: string } | undefined
      if ((op.path === CONFIG_PATH || op.path === DOC_OWNERS_PATH) && exists) {
        // CONFIG_PATH: semantic content (rings/checks/briefSchema) is
        // adopter-owned; only the `managed` sub-object is regenerated,
        // separately below. DOC_OWNERS_PATH: real bindings are adopter-owned
        // the same way — without this exemption, upgrade would classify any
        // added binding as drift from the pristine empty starter and
        // silently regenerate the file back to empty, destroying it (found
        // live, doctor.ts carries the matching fix).
        //
        // Gated on `exists`: that reasoning is about a file that EXISTS and
        // has diverged — there is nothing to preserve, and nothing to
        // destroy, in a file that is missing. Unconditionally short-circuiting
        // on the path check made the `!exists` branch below unreachable for
        // these two paths, so `doctor`'s "run `vinaya upgrade`" remedy for a
        // missing-but-manifest-owned `.vinaya/doc-owners` provably could not
        // work — three consecutive `upgrade --yes` runs left the
        // file absent and `doctor` still erroring. A missing file falls
        // through to the ordinary `!exists` → `recreate` handling instead,
        // which restores the pristine starter doctor promised.
        //
        // CONFIG_PATH itself cannot actually take this fallthrough via the
        // real CLI: `runUpgrade` reads `vinaya.config.json` (for the
        // manifest this very function needs) before `planUpgrade` is ever
        // called, and bails out with "not initialized" the moment that read
        // finds the file missing — so `exists` is always `true` for
        // CONFIG_PATH by the time this line runs in practice. Gating it here
        // anyway keeps this classification symmetric with DOC_OWNERS_PATH
        // (and with doctor.ts's parallel `diagnoseInstall`, which checks
        // `!exists` before this same exemption) rather than leaving an
        // unconditional carve-out whose two paths would otherwise diverge
        // for no reason. Recreating a missing `vinaya.config.json` from a
        // starter is a materially different decision — it carries the
        // ownership manifest itself — and is deliberately out of this fix's
        // scope; the guard above is what keeps it out of reach.
        action = 'keep'
      } else if (op.path === MCP_JSON_PATH && !owned && !exists) {
        // Retrofit for the task-tools `.mcp.json`: a repo that ran `init`
        // before the `.mcp.json`
        // existed never recorded it, so the generic `!owned` branch below would
        // skip it forever as `not-installed`. It is emitted only when `claude`
        // is a selected vendor (the op is absent otherwise), and strict JSON has
        // no comment syntax to merge into — so write it only when nothing exists
        // yet; an adopter who already has a `.mcp.json` falls through to the
        // ordinary `!owned` branch and is refused/left untouched like any other
        // foreign file at a vinaya path.
        action = 'recreate'
        hasChanges = true
      } else if (DOCTRINE_POINTER_PATHS.includes(op.path) && !owned && !exists) {
        // Retrofit for the doctrine pointer's vendor-read files: an install
        // that predates them recorded the old `VINAYA.md` instead, so the
        // generic `!owned` branch below would skip them forever as
        // `not-installed`. Written only when nothing exists yet — an
        // adopter's own `AGENTS.md`, `CLAUDE.md` or `.gemini/settings.json`
        // falls through to that branch and is refused, left untouched.
        action = 'recreate'
        hasChanges = true
      } else if (isAgentSkillPath(op.path) && !owned && !exists) {
        // Retrofit for a role skill the recorded selection never wrote: a
        // new role, or a skill directory added after the install (the
        // `.claude/skills/` copy for a `claude` install). The op exists
        // only for a selected vendor, so a selection is never widened; a
        // file already present that vinaya never recorded falls through to
        // the ordinary `!owned` branch and is refused like any foreign file.
        action = 'recreate'
        hasChanges = true
      } else if (!owned) {
        action = exists ? 'refuse-foreign' : 'not-installed'
      } else if (!exists) {
        action = 'recreate'
        hasChanges = true
      } else {
        const diskContent = readFileSync(abs, 'utf-8')
        if (diskContent !== op.content) {
          action = 'regenerate'
          hasChanges = true
          if (op.path.startsWith('.github/workflows/')) {
            const from = extractWorkflowTrigger(diskContent)
            const to = extractWorkflowTrigger(op.content)
            if (from && to && from !== to) triggerChange = { from, to }
          }
        } else {
          action = 'current'
        }
      }
      entries.push({ kind: 'create-file', op, action, ...(triggerChange ? { triggerChange } : {}) })
    } else if (op.kind === 'managed-block') {
      const abs = resolveManagedBlockPath(repoRoot, op.path)
      // Retrofit: a repo that ran `init` before the Claude Stop hook existed
      // never recorded this block. It IS a managed block — the append/regenerate
      // machinery just below already never clobbers foreign content, so
      // there is no narrower `!exists` guard needed here. The `commit-msg`
      // hook is the same situation: a manifest written before that hook
      // existed never recorded it, so the generic `!owned` branch would
      // skip it forever as `not-installed`.
      const isRetrofitStopHookBlock = op.path === CLAUDE_STOP_HOOK_SCRIPT_PATH && op.marker === CLAUDE_STOP_HOOK_MARKER
      const isRetrofitCommitMsgBlock = op.marker === 'commit-msg'
      const owned = ownedBlocks.has(blockKey(op.path, op.marker)) || isRetrofitStopHookBlock || isRetrofitCommitMsgBlock
      // A git hook's block is recognised in the file itself, recorded or not.
      const hook =
        isGitHook(op.marker, op.comment) && existsSync(abs)
          ? inspectGitHook(op, readFileSync(abs, 'latin1'))
          : undefined
      const found = hook !== undefined && hook.state !== 'missing' && hook.state !== 'non-shell'
      let action: BlockAction
      if (!owned && !found) {
        action = 'not-installed'
      } else if (!existsSync(abs)) {
        action = 'recreate-host'
        hasChanges = true
      } else if (hook) {
        const { state, block } = hook
        if (state === 'non-shell') action = 'refuse-non-shell'
        else if (state === 'unclear') action = 'refuse-unclear'
        else if (state === 'current') action = 'current'
        else {
          action = state === 'missing' ? 'recreate-append' : 'regenerate-block'
          hasChanges = true
        }
        entries.push({ kind: 'managed-block', op, action, replacement: block })
        continue
      } else {
        const content = readFileSync(abs, 'utf-8')
        const { begin, end } = markerLines(op.marker, op.comment)
        if (!(content.includes(begin) && content.includes(end))) {
          action = 'recreate-append'
          hasChanges = true
        } else if (!content.includes(renderBlock(op))) {
          action = 'regenerate-block'
          hasChanges = true
        } else {
          action = 'current'
        }
      }
      entries.push({ kind: 'managed-block', op, action })
    } else if (op.kind === 'hook-merge') {
      // Merged, never owned: the hooks are added to whatever the file holds,
      // so there is no foreign content to refuse and no ownership to check.
      // A missing file is created only when every install of its vendor
      // carries it (`createOnUpgrade`); otherwise creating it is `init`'s job.
      if (!op.createOnUpgrade && !existsSync(join(repoRoot, op.path))) {
        entries.push({ kind: 'hook-merge', op, classification: { action: 'not-installed' } })
        continue
      }
      const classification = classifyHookMerge(op, repoRoot)
      if (classification.action === 'create' || classification.action === 'merge') hasChanges = true
      entries.push({ kind: 'hook-merge', op, classification })
    }
    // create-label / print ops are outside upgrade's surface: labels are
    // already create-if-absent idempotent, branch protection is print-only.
  }

  const versionMigration =
    manifest.version === MANAGED_MANIFEST_VERSION ? null : { from: manifest.version, to: MANAGED_MANIFEST_VERSION }
  return {
    entries,
    routing,
    staleFiles,
    versionMigration,
    releasesClaudeSettings,
    hasChanges: hasChanges || versionMigration !== null
  }
}

/**
 * Drops every `plan.staleFiles` path from `manifest.files` — deleted from
 * disk above (or already gone), so the manifest must stop claiming
 * ownership of it too. Otherwise the next `upgrade` (or `eject`) still finds
 * the retired role's path recorded and re-derives it as stale forever, or
 * `eject` reports "gone" for a path that was never really ambiguous.
 */
function withoutStaleFiles(manifest: ManagedManifest, plan: UpgradePlan): ManagedManifest {
  if (plan.staleFiles.length === 0) return manifest
  const stale = new Set(plan.staleFiles.map((f) => f.path))
  return { ...manifest, files: manifest.files.filter((f) => !stale.has(f)) }
}

/**
 * Records in the manifest actually written to disk what this run genuinely
 * took ownership of — the Claude Stop-hook script's managed block whenever its
 * entry isn't `not-installed`, and each retrofitted file — and releases
 * `.claude/settings.json`, which hooks are merged into instead of owned. A
 * second `upgrade` run — and `doctor`, which reads the same manifest — then
 * see them as genuinely recorded rather than re-derived every time, exactly
 * as `init` records them for a fresh install.
 */
function withClaudeStopHookRecorded(manifest: ManagedManifest, plan: UpgradePlan): ManagedManifest {
  let files = manifest.files
  let blocks = manifest.blocks

  // `.claude/settings.json` is merged into now, never owned whole: drop an
  // earlier install's record of it, keeping the file.
  if (files.includes(CLAUDE_SETTINGS_PATH)) files = files.filter((f) => f !== CLAUDE_SETTINGS_PATH)

  // A role skill the retrofit just wrote for a recorded selection is now
  // owned; a defaulted install (no recorded selection) keeps deriving
  // ownership from `isDefaultedAgentVendorPath`, never from `files`.
  for (const e of plan.entries) {
    if (
      e.kind === 'create-file' &&
      e.action === 'recreate' &&
      isAgentSkillPath(e.op.path) &&
      !isDefaultedAgentVendorPath(e.op.path, manifest) &&
      !files.includes(e.op.path)
    )
      files = [...files, e.op.path]
  }

  // The doctrine pointer files the retrofit just wrote are now owned.
  for (const e of plan.entries) {
    if (
      e.kind === 'create-file' &&
      e.action === 'recreate' &&
      DOCTRINE_POINTER_PATHS.includes(e.op.path) &&
      !files.includes(e.op.path)
    )
      files = [...files, e.op.path]
  }

  const mcpEntry = plan.entries.find((e) => e.kind === 'create-file' && e.op.path === MCP_JSON_PATH)
  if (mcpEntry && mcpEntry.kind === 'create-file' && mcpEntry.action === 'recreate' && !files.includes(MCP_JSON_PATH)) {
    files = [...files, MCP_JSON_PATH]
  }

  const blockEntry = plan.entries.find(
    (e) =>
      e.kind === 'managed-block' &&
      e.op.path === CLAUDE_STOP_HOOK_SCRIPT_PATH &&
      e.op.marker === CLAUDE_STOP_HOOK_MARKER
  )
  const alreadyRecorded = blocks.some(
    (b) => b.path === CLAUDE_STOP_HOOK_SCRIPT_PATH && b.marker === CLAUDE_STOP_HOOK_MARKER
  )
  if (blockEntry && blockEntry.kind === 'managed-block' && blockEntry.action !== 'not-installed' && !alreadyRecorded) {
    blocks = [...blocks, { path: CLAUDE_STOP_HOOK_SCRIPT_PATH, marker: CLAUDE_STOP_HOOK_MARKER, comment: 'hash' }]
  }

  // Same retrofit, for the `commit-msg` hook: matched by marker alone since
  // its path varies with hookDir (tracked/.husky/.git/hooks), unlike the
  // Stop-hook script above which always lives at one fixed path.
  const commitMsgEntry = plan.entries.find((e) => e.kind === 'managed-block' && e.op.marker === 'commit-msg')
  const commitMsgAlreadyRecorded = blocks.some((b) => b.marker === 'commit-msg')
  if (
    commitMsgEntry &&
    commitMsgEntry.kind === 'managed-block' &&
    commitMsgEntry.action !== 'not-installed' &&
    commitMsgEntry.action !== 'refuse-non-shell' &&
    commitMsgEntry.action !== 'refuse-unclear' &&
    !commitMsgAlreadyRecorded
  ) {
    blocks = [
      ...blocks,
      { path: commitMsgEntry.op.path, marker: commitMsgEntry.op.marker, comment: commitMsgEntry.op.comment }
    ]
  }

  // A git hook block found unrecorded and written again is now owned, so `eject` removes it.
  for (const e of plan.entries) {
    if (e.kind !== 'managed-block' || e.action !== 'regenerate-block') continue
    if (!isGitHook(e.op.marker, e.op.comment)) continue
    if (blocks.some((b) => b.path === e.op.path && b.marker === e.op.marker)) continue
    blocks = [...blocks, { path: e.op.path, marker: e.op.marker, comment: e.op.comment }]
  }

  if (files === manifest.files && blocks === manifest.blocks) return manifest
  return { ...manifest, files, blocks }
}

// ---------------------------------------------------------------------------
// Plan rendering — the short form and the full one are one walk over one plan, so
// they never name different files. The full form adds each written file's
// content and lists the files left as they are; the short one counts those.
// Every refusal and warning is in both.
// ---------------------------------------------------------------------------
export function renderUpgradeDiff(plan: UpgradePlan): string {
  return renderPlan(plan, { full: true })
}

/** The short form of `renderUpgradeDiff`: one line per file; `configChanges` says whether the configuration is rewritten. */
export function renderUpgradeSummary(plan: UpgradePlan, configChanges: boolean): string {
  return renderPlan(plan, { full: false, configChanges })
}

function renderPlan(plan: UpgradePlan, form: { full: true } | { full: false; configChanges: boolean }): string {
  const { full } = form
  const lines: string[] = []
  const content = (text: string): void => {
    if (full) lines.push(indent(text))
  }
  // Files left as they are: listed by the full form, counted by the short one.
  const untouched = new Set<string>()
  const named = new Set<string>()
  const leave = (path: string, line: string): void => {
    untouched.add(path)
    if (full) lines.push(line)
  }
  const change = (path: string, line: string): void => {
    named.add(path)
    lines.push(line)
  }

  if (!form.full && form.configChanges) {
    const version = plan.versionMigration ? `, version ${plan.versionMigration.from} → ${plan.versionMigration.to}` : ''
    change(CONFIG_PATH, `  ~ update     ${CONFIG_PATH} (Vinaya's ownership manifest${version})`)
  }

  if (full && plan.versionMigration) {
    lines.push('── Manifest ─────────────────────────────')
    lines.push(`  ~ migrate manifest version ${plan.versionMigration.from} → ${plan.versionMigration.to}`)
    lines.push('')
  }

  if (plan.releasesClaudeSettings) {
    lines.push('── Manifest ─────────────────────────────')
    lines.push(
      `  ~ release  ${CLAUDE_SETTINGS_PATH} from the ownership manifest (file kept: its hooks are merged in now, ` +
        "so `vinaya eject` removes only Vinaya's hooks from it)"
    )
    lines.push('')
  }

  if (plan.staleFiles.length > 0) {
    lines.push('── Retired managed files ─────────────────────────────')
    for (const f of plan.staleFiles) {
      lines.push(
        f.present
          ? `  - remove ${f.path} (no longer generated by this version — retired)`
          : `  · gone   ${f.path} (already removed)`
      )
    }
    lines.push('')
  }

  const r = plan.routing
  if (r.blockedReason || r.arm || r.migratesManifest || r.strips.length > 0) {
    lines.push('── Hook location ─────────────────────────────')
    if (r.blockedReason) {
      if (r.target === TRACKED_HOOK_DIR) {
        lines.push(`  ✖ NOT armed core.hooksPath left unset — ${r.blockedReason}`)
        lines.push('              (ring 0 stays inert in this working copy; `vinaya doctor` keeps reporting this)')
      } else {
        lines.push(`  · keep      hooks at .git/hooks — migration to ${TRACKED_HOOK_DIR} skipped: ${r.blockedReason}`)
        lines.push(
          '              (git never tracks .git/hooks, so fresh clones have no ring-0 hooks; `vinaya doctor` keeps reporting this)'
        )
      }
    }
    if (r.migratesManifest) {
      lines.push(
        `  ~ migrate   hooks to the tracked ${TRACKED_HOOK_DIR}/ directory (commit them — they travel with the repo)`
      )
    }
    for (const s of r.strips) {
      lines.push(
        `  - strip     vinaya-managed block from ${s.path} (legacy untracked location` +
          `${s.removesHost ? '; vinaya-created host is deleted' : '; your other lines are kept'})`
      )
    }
    if (r.arm) {
      lines.push(
        `  ~ arm       git config core.hooksPath ${TRACKED_HOOK_DIR} (shared config — this clone and all its linked worktrees)`
      )
    }
    lines.push('')
  }

  for (const e of plan.entries) {
    if (e.kind === 'create-file') {
      switch (e.action) {
        case 'regenerate':
          change(e.op.path, `  ~ regenerate ${e.op.path}`)
          content(e.op.content)
          if (e.triggerChange) {
            lines.push('')
            lines.push(
              `  ⚠ TRIGGER CHANGE: ${e.op.path} is moving from \`${e.triggerChange.from}\` to ` +
                `\`${e.triggerChange.to}\`.`
            )
            lines.push(
              "     GitHub evaluates a `pull_request` trigger from the pull request branch's own copy of the " +
                'workflow file, but a `pull_request_target` trigger from the copy on the BASE branch — never ' +
                "the pull request branch's. The pull request that carries this exact change matches NEITHER: " +
                'as `pull_request` it no longer matches (the pull request branch now declares ' +
                '`pull_request_target`), and as `pull_request_target` the base branch still declares the old ' +
                'trigger until this pull request merges. No workflow run fires under either event, so this ' +
                "file's required check-run never appears for this pull request — not failing, not pending, " +
                'simply absent — and a ruleset or branch-protection rule that requires it will block this pull ' +
                'request from merging through the normal flow.'
            )
            lines.push(
              '     To get this pull request merged: temporarily add a ruleset bypass actor (or, under classic ' +
                'branch protection, a temporary admin override) for the merge, then remove it once this pull ' +
                'request is in.'
            )
          }
          break
        case 'recreate':
          change(e.op.path, `  + recreate   ${e.op.path} (recorded as owned but missing on disk)`)
          content(e.op.content)
          break
        case 'current':
          leave(e.op.path, `  = current    ${e.op.path}`)
          break
        case 'keep':
          leave(
            e.op.path,
            `  = keep       ${e.op.path} (adopter-owned content; only the ownership manifest is regenerated)`
          )
          break
        case 'refuse-foreign':
          change(
            e.op.path,
            `  ✖ REFUSE    ${e.op.path} — foreign content at a vinaya path not owned by vinaya; not touched`
          )
          break
        case 'not-installed':
          leave(e.op.path, `  · skip      ${e.op.path} (not installed — that's \`vinaya init\`'s job, not upgrade's)`)
          break
      }
    } else if (e.kind === 'hook-merge') {
      if (e.classification.action === 'not-installed') {
        leave(e.op.path, `  · skip      ${e.op.path} (not installed — that's \`vinaya init\`'s job, not upgrade's)`)
      } else if (e.classification.action === 'unchanged') {
        leave(e.op.path, `  = current    ${e.op.path}`)
      } else if (full || e.classification.action === 'refuse') {
        change(e.op.path, renderHookMerge(e.op, e.classification))
      } else {
        change(
          e.op.path,
          e.classification.action === 'create'
            ? `  + create ${e.op.path} (with Vinaya's hooks)`
            : `  ~ merge  hooks into ${e.op.path} (every other setting and hook kept)`
        )
        // The steps the person takes for this file are not content: both forms carry them.
        if (e.op.notice !== undefined) lines.push(`  ⓘ ${e.op.notice.split('\n').join('\n    ')}`)
      }
    } else {
      switch (e.action) {
        case 'regenerate-block':
          change(e.op.path, `  ~ regenerate managed block in ${e.op.path}`)
          content(e.replacement ?? renderBlock(e.op))
          break
        case 'recreate-append':
          change(e.op.path, `  + restore    managed block in ${e.op.path} (your other lines untouched)`)
          content(e.replacement ?? renderBlock(e.op))
          break
        case 'recreate-host':
          change(e.op.path, `  + recreate   ${e.op.path} (recorded as owned but missing on disk — e.g. a fresh clone)`)
          content(`${e.op.hostPreamble ?? ''}${renderBlock(e.op)}`)
          break
        case 'current':
          leave(e.op.path, `  = current    ${e.op.path}`)
          break
        case 'not-installed':
          leave(e.op.path, `  · skip      ${e.op.path} (not installed — that's \`vinaya init\`'s job, not upgrade's)`)
          break
        case 'refuse-non-shell':
          change(e.op.path, `  ✖ REFUSE ${e.op.path} — the existing hook is not a shell script`)
          break
        case 'refuse-unclear':
          change(e.op.path, `  ✖ REFUSE ${e.op.path} — unclear Vinaya marker lines; remove the extra ones by hand`)
          break
      }
    }
  }

  if (!full) {
    const count = [...untouched].filter((path) => !named.has(path)).length
    if (count > 0) lines.push(`  = ${count} ${count === 1 ? 'file' : 'files'} already current, kept or not installed`)
  }

  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------
function regenerateBlock(repoRoot: string, op: ManagedBlockOp): void {
  if (isGitHook(op.marker, op.comment)) {
    appendBlock(repoRoot, op)
    return
  }
  const abs = resolveManagedBlockPath(repoRoot, op.path)
  const content = readFileSync(abs, 'utf-8')
  const stripped = stripBlockFromContent(content, op.marker, op.comment)
  if (stripped !== null) {
    writeFileSync(abs, stripped.endsWith('\n') ? stripped : `${stripped}\n`, 'utf-8')
  }
  appendBlock(repoRoot, op)
}

export function applyUpgrade(plan: UpgradePlan, repoRoot: string): void {
  for (const e of plan.entries) {
    if (e.kind === 'create-file') {
      if (e.action === 'regenerate' || e.action === 'recreate') {
        writeFileWithDirs(join(repoRoot, e.op.path), e.op.content, e.op.mode)
      }
    } else if (e.kind === 'hook-merge') {
      // The merge's notice is left to the next steps, which `runUpgrade` prints after the result.
      const { notice: _notice, ...op } = e.op
      if (e.classification.action !== 'not-installed') applyHookMerge(repoRoot, op, e.classification)
    } else {
      if (e.action === 'recreate-host') createHost(repoRoot, e.op)
      else if (e.action === 'recreate-append') appendBlock(repoRoot, e.op)
      else if (e.action === 'regenerate-block') regenerateBlock(repoRoot, e.op)
    }
  }

  // Retired-role agent skills — same idiom as `applyEject`'s `delete-file`
  // action: re-resolve containment at apply time rather than trust the plan,
  // and only touch a path that is actually present.
  for (const f of plan.staleFiles) {
    if (!f.present) continue
    const abs = containedAbs(repoRoot, f.path)
    if (abs !== null) rmSync(abs, { force: true })
  }

  // Legacy `.git/hooks` strips run AFTER the tracked copies above are on
  // disk, so there is no instant with neither location holding the hooks.
  // Resolved through `resolveManagedBlockPath` (linked-worktree `.git` is a
  // gitdir-pointer file, not a directory) like every other hook touch here.
  for (const s of plan.routing.strips) {
    if (!s.present) continue
    const abs = resolveManagedBlockPath(repoRoot, s.path)
    if (!existsSync(abs)) continue
    const encoding = managedBlockEncoding(s.marker, s.comment)
    const content = readFileSync(abs, encoding)
    const stripped = stripBlockFromContent(content, s.marker, s.comment)
    if (stripped === null) continue
    if (managedBlockRemovesHost(content, stripped, s)) rmSync(abs, { force: true })
    else writeFileSync(abs, encoding === 'latin1' || stripped.endsWith('\n') ? stripped : `${stripped}\n`, encoding)
  }
}

// ---------------------------------------------------------------------------
// The driver's deterministic managed-file plan
// ---------------------------------------------------------------------------

export type ManagedWritesResult = { ok: true; changed: string[] } | { ok: false; reason: string }

/**
 * Regenerates, inside the tree at `scratchRoot`, every vinaya-owned file and managed block the installed generators
 * would write, and returns the repository-relative paths that changed. The review loop's driver runs it over a
 * scratch copy of the pinned tree, never the worktree. It is `vinaya upgrade`'s own plan minus everything that
 * needs the host or the forge: no hook-directory migration, no `core.hooksPath`, no retired-file removal, no
 * label or branch-protection ops, no settings merge (the vendor settings hold permission allowlists), and no
 * prompt. Adopter-owned content stays untouched: `planUpgrade` rewrites only a managed block between its markers,
 * keeps the lines around it, and refuses a foreign file at a managed path. The plan reads the manifest and the
 * tree only, so the same tree gives the same bytes.
 */
export function regenerateManagedFiles(scratchRoot: string): ManagedWritesResult {
  const read = readManifest(scratchRoot)
  if (read.kind === 'missing' || read.kind === 'not-initialized') return { ok: true, changed: [] }
  if (read.kind === 'invalid') {
    return { ok: false, reason: brokenSettingsMessage({ path: join(scratchRoot, CONFIG_PATH), detail: read.error }) }
  }
  const { manifest } = read
  if (manifest.version > MANAGED_MANIFEST_VERSION)
    return { ok: false, reason: `the manifest is version ${manifest.version}, newer than this package understands` }
  const hookDir = hookDirFromManifest(manifest, TRACKED_HOOK_DIR)
  // A legacy `.git/hooks` install lives outside the tracked tree; moving it is the interactive upgrader's job.
  if (hookDir === '.git/hooks') return { ok: true, changed: [] }
  const routing: HookRouting = {
    target: hookDir,
    strips: [],
    arm: false,
    migratesManifest: false,
    blockedReason: null
  }
  const ops = buildInitOps({
    // The owner and repository name decide no generated byte: they only name the forge in the label and ruleset ops.
    owner: '',
    repo: '',
    hookDir,
    selfHost: detectVendoredVinaya(scratchRoot),
    holdsLogSdkSource: holdsLogSdkSource(scratchRoot),
    ciSetup: readRepoCiSetup(scratchRoot),
    agents: resolveAgentVendors(manifest)
  }).filter((op) => op.kind === 'create-file' || op.kind === 'managed-block')
  const plan = planUpgrade(ops, scratchRoot, manifest, routing, [])
  const writes: string[] = []
  for (const entry of plan.entries) {
    if (entry.kind === 'create-file' && (entry.action === 'regenerate' || entry.action === 'recreate'))
      writes.push(entry.op.path)
    else if (
      entry.kind === 'managed-block' &&
      (entry.action === 'regenerate-block' || entry.action === 'recreate-append' || entry.action === 'recreate-host')
    )
      writes.push(entry.op.path)
  }
  applyUpgrade({ ...plan, staleFiles: [], routing }, scratchRoot)
  return { ok: true, changed: [...new Set(writes)].sort() }
}

// ---------------------------------------------------------------------------
// The saved copy — what an upgrade keeps so it can put the installation back.
//
// Before the first write, every file the upgrade will write or remove is saved
// (its bytes and mode, or the fact that it did not exist) together with the
// hooks path setting, in a folder inside the repository's git folder. The copy
// is marked complete only once its last file is on disk, so a copy without the
// mark belongs to a run that stopped before changing anything. A copy with the
// mark and no run still going is an interrupted upgrade.
// ---------------------------------------------------------------------------
const SAVED_FOLDER = 'vinaya-upgrade-saved'
const SAVED_STATE_FILE = 'state.json'
const SAVED_COMPLETE_FILE = 'complete'

type SavedEntry = {
  /** absolute path the writer uses */
  abs: string
  /** how the path reads in messages */
  label: string
  existed: boolean
  mode: number | null
  /** the file under `files/` holding the bytes, when the file existed */
  blob: string | null
}
type SavedState = { entries: SavedEntry[]; hooksPath: string | null }

function realGitDir(repoRoot: string): string {
  try {
    const dir = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--absolute-git-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    if (dir !== '') return isAbsolute(dir) ? dir : join(repoRoot, dir)
  } catch {
    // git cannot answer — fall back to the folder a plain checkout has.
  }
  return join(repoRoot, '.git')
}

/** Every file this upgrade will write or remove, as the writers resolve each path. */
function plannedWrites(plan: UpgradePlan, repoRoot: string): Array<{ abs: string; label: string }> {
  const writes = new Map<string, string>()
  const add = (abs: string | null, label: string) => {
    if (abs !== null && !writes.has(abs)) writes.set(abs, label)
  }
  // The configuration file is rewritten last, whatever else changes.
  add(join(repoRoot, CONFIG_PATH), CONFIG_PATH)
  for (const e of plan.entries) {
    if (e.kind === 'create-file') {
      if (e.action === 'regenerate' || e.action === 'recreate') add(join(repoRoot, e.op.path), e.op.path)
    } else if (e.kind === 'hook-merge') {
      if (e.classification.action === 'create' || e.classification.action === 'merge')
        add(join(repoRoot, e.op.path), e.op.path)
    } else if (e.action === 'recreate-host' || e.action === 'recreate-append' || e.action === 'regenerate-block') {
      add(resolveManagedBlockPath(repoRoot, e.op.path), e.op.path)
    }
  }
  for (const f of plan.staleFiles) if (f.present) add(containedAbs(repoRoot, f.path), f.path)
  for (const s of plan.routing.strips) if (s.present) add(resolveManagedBlockPath(repoRoot, s.path), s.path)
  return [...writes].map(([abs, label]) => ({ abs, label }))
}

/**
 * The files to commit: those this run wrote or removed that git sees as changed, each by its path. A file inside the
 * git folder, an ignored one and a removed one git never tracked are left out. When git cannot say, every written or
 * removed file outside the git folder is named.
 */
function pathsToCommit(repoRoot: string, written: readonly string[]): string[] {
  const candidates = written.filter((path) => !path.startsWith('.git/')).sort()
  if (candidates.length === 0) return []
  try {
    const out = execFileSync(
      'git',
      ['-C', repoRoot, 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', ...candidates],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    )
    const changed = new Set(out.split('\0').map((entry) => entry.slice(3)))
    return candidates.filter((path) => changed.has(path))
  } catch {
    return candidates
  }
}

/** A path as one shell word. */
const shellWord = (path: string): string => (/^[\w./@+-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`)

/** What the person does after the upgrade, in order. */
function renderUpgradeNextSteps(
  plan: UpgradePlan,
  commit: readonly string[],
  format: Parameters<typeof printedCommit>[0]
): string {
  const steps: string[] = []
  for (const e of plan.entries) {
    if (e.kind !== 'hook-merge' || e.op.notice === undefined) continue
    if (e.classification.action === 'create' || e.classification.action === 'merge') steps.push(e.op.notice)
  }
  if (commit.length > 0) {
    const { command, writeItYourself } = printedCommit(format, 'Upgrade vinaya')
    steps.push(
      [
        'Commit these files:',
        '',
        `  git add ${commit.map(shellWord).join(' \\\n    ')}`,
        `  ${command}`,
        ...(writeItYourself === null ? [] : ['', writeItYourself])
      ].join('\n')
    )
  }
  steps.push('Check the installation: `vinaya doctor`')
  return [
    'What you do next, in order:',
    '',
    ...steps.map(
      (step, i) =>
        `${i + 1}. ${step
          .split('\n')
          .join('\n   ')
          .replace(/\n +(?=\n)/g, '\n')}\n`
    )
  ].join('\n')
}

/** Saves the files and the hooks path, then marks the copy complete. Returns the folder it wrote. */
function saveBeforeWrites(
  gitDir: string,
  writes: Array<{ abs: string; label: string }>,
  hooksPath: string | null
): string {
  const folder = join(gitDir, SAVED_FOLDER)
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(join(folder, 'files'), { recursive: true })
  const entries: SavedEntry[] = writes.map((w, i) => {
    if (!existsSync(w.abs)) return { abs: w.abs, label: w.label, existed: false, mode: null, blob: null }
    const blob = String(i)
    writeFileSync(join(folder, 'files', blob), readFileSync(w.abs))
    return { abs: w.abs, label: w.label, existed: true, mode: statSync(w.abs).mode & 0o7777, blob }
  })
  const state: SavedState = { entries, hooksPath }
  writeFileSync(join(folder, SAVED_STATE_FILE), `${JSON.stringify(state, null, 2)}\n`, 'utf-8')
  // Last: only now does the copy describe a state that can be put back.
  writeFileSync(join(folder, SAVED_COMPLETE_FILE), 'complete\n', 'utf-8')
  return folder
}

function removeSaved(gitDir: string, gitDirExisted: boolean): void {
  rmSync(join(gitDir, SAVED_FOLDER), { recursive: true, force: true })
  // A folder this run had to create only to hold the copy goes with it.
  if (!gitDirExisted) {
    try {
      rmdirSync(gitDir)
    } catch {
      // not empty — leave it.
    }
  }
}

function readSaved(folder: string): SavedState | null {
  try {
    const parsed = JSON.parse(readFileSync(join(folder, SAVED_STATE_FILE), 'utf-8')) as SavedState
    return Array.isArray(parsed.entries) ? parsed : null
  } catch {
    return null
  }
}

/** The labels of the saved files whose present state differs from the saved one. */
function differingFromSaved(folder: string, state: SavedState): string[] {
  const out: string[] = []
  for (const e of state.entries) {
    if (!e.existed) {
      if (existsSync(e.abs)) out.push(e.label)
      continue
    }
    if (!existsSync(e.abs)) {
      out.push(e.label)
      continue
    }
    const same =
      readFileSync(e.abs).equals(readFileSync(join(folder, 'files', e.blob ?? ''))) &&
      (statSync(e.abs).mode & 0o7777) === e.mode
    if (!same) out.push(e.label)
  }
  return out
}

/** Puts every saved file and the hooks path back. Throws when any of it cannot be put back. */
async function restoreSaved(folder: string, state: SavedState, repoRoot: string, deps: UpgradeDeps): Promise<void> {
  const failures: string[] = []
  for (const e of state.entries) {
    try {
      if (!e.existed) {
        rmSync(e.abs, { force: true })
        continue
      }
      mkdirSync(dirname(e.abs), { recursive: true })
      writeFileSync(e.abs, readFileSync(join(folder, 'files', e.blob ?? '')))
      if (e.mode !== null) chmodSync(e.abs, e.mode)
    } catch (err) {
      failures.push(`${e.label}: ${(err as Error).message}`)
    }
  }
  try {
    const now = await deps.readHooksPath(repoRoot)
    if (now !== state.hooksPath) {
      if (state.hooksPath === null) await (deps.unsetHooksPath ?? unsetCoreHooksPath)(repoRoot)
      else await deps.setHooksPath(repoRoot, state.hooksPath)
    }
  } catch (err) {
    failures.push(`core.hooksPath: ${(err as Error).message}`)
  }
  if (failures.length > 0) throw new Error(failures.join('; '))
}

/**
 * Finishes what an earlier, interrupted upgrade left. Returns an exit code when this run must stop, `null` when it
 * may go on to plan.
 */
async function settleInterrupted(
  repo: RepoInfo,
  gitDir: string,
  flagsIn: Flags,
  deps: UpgradeDeps
): Promise<number | null> {
  const folder = join(gitDir, SAVED_FOLDER)
  if (!existsSync(folder)) return null

  if (!existsSync(join(folder, SAVED_COMPLETE_FILE))) {
    // The copy was never completed, so no file had changed yet.
    if (flagsIn.dryRun) {
      process.stdout.write(
        'An earlier upgrade stopped before it changed any file; its unfinished saved copy is left as is by --dry-run.\n'
      )
      return null
    }
    rmSync(folder, { recursive: true, force: true })
    process.stdout.write(
      'An earlier upgrade stopped before it changed any file; its unfinished saved copy was discarded.\n'
    )
    return null
  }

  const state = readSaved(folder)
  if (!state) {
    process.stderr.write(
      `Error: an earlier upgrade was interrupted and its saved copy at ${folder} cannot be read. Nothing was changed.\n`
    )
    return 1
  }
  const differing = differingFromSaved(folder, state)
  const hooksNow = await deps.readHooksPath(repo.repoRoot)
  if (hooksNow !== state.hooksPath) differing.push('core.hooksPath')

  process.stdout.write('An earlier `vinaya upgrade` was interrupted before it finished.\n')
  if (differing.length === 0) {
    process.stdout.write('Every file it saved is already as it was; nothing needs restoring.\n')
  } else {
    process.stdout.write(
      'Restoring puts these back as they were before that upgrade, writing over their present content:\n'
    )
    for (const label of differing) process.stdout.write(`  ~ ${label}\n`)
  }
  if (flagsIn.dryRun) {
    process.stdout.write('\n--dry-run: nothing was written. Run `vinaya upgrade` to restore.\n')
    return 0
  }
  if (differing.length > 0 && !flagsIn.yes) {
    const ok = await deps.confirm('Restore the files saved before the interrupted upgrade?')
    if (ok === null) {
      process.stderr.write(
        '\nNobody answered the question, so nothing was written and the saved copy is kept. ' +
          '`--yes` runs it without the question.\n'
      )
      return 1
    }
    if (!ok) {
      process.stdout.write('Aborted. Nothing was written; the saved copy is kept.\n')
      return 1
    }
  }
  try {
    await restoreSaved(folder, state, repo.repoRoot, deps)
  } catch (err) {
    process.stderr.write(
      `Error: the restore failed — ${(err as Error).message}\nThe saved copy is kept at ${folder}.\n`
    )
    return 1
  }
  rmSync(folder, { recursive: true, force: true })
  process.stdout.write('Restored. Continuing with a fresh upgrade.\n\n')
  return null
}

/** How doctor's warning about hooks in `.git/hooks` begins. What follows it depends on the files there. */
export const UNTRACKED_HOOKS_WARNING = "this repo's ring 0 is installed at .git/hooks, which git does not track"

// The untracked-hooks warning is one finding whatever it goes on to say: an upgrade that writes a block into a hook
// of the project's own changes the reason it gives, and that is not a finding the upgrade added.
const findingKey = (f: Finding): string =>
  `${f.check}\u0000${f.severity}\u0000${f.message.startsWith(UNTRACKED_HOOKS_WARNING) ? UNTRACKED_HOOKS_WARNING : f.message}`

/** The warnings and errors present after the writes beyond those present before, counting repeats. */
export function newFindings(before: readonly Finding[], after: readonly Finding[]): Finding[] {
  const seen = new Map<string, number>()
  for (const f of before) seen.set(findingKey(f), (seen.get(findingKey(f)) ?? 0) + 1)
  const added: Finding[] = []
  for (const f of after) {
    const key = findingKey(f)
    const left = seen.get(key) ?? 0
    if (left > 0) {
      seen.set(key, left - 1)
      continue
    }
    if (f.severity === 'warn' || f.severity === 'error') added.push(f)
  }
  return added
}

// ---------------------------------------------------------------------------
// vinaya upgrade
// ---------------------------------------------------------------------------
export async function runUpgrade(args: string[], deps: UpgradeDeps): Promise<number> {
  const { dryRun, yes, diff } = flags(args)

  const repo = await deps.detectRepo()
  if (!repo) {
    console.error('Error: not a git repository. Run `vinaya upgrade` from inside your repo.')
    return 1
  }

  // An earlier run that stopped half way is settled before anything is planned.
  const gitDir = (deps.gitDir ?? realGitDir)(repo.repoRoot)
  const interrupted = await settleInterrupted(repo, gitDir, { dryRun, yes, diff }, deps)
  if (interrupted !== null) return interrupted

  const read = readManifest(repo.repoRoot)
  if (read.kind === 'missing' || read.kind === 'not-initialized') {
    console.error('Error: vinaya is not initialized in this repo. Run `vinaya init` first.')
    return 1
  }
  if (read.kind === 'invalid') {
    console.error(`Error: ${brokenSettingsMessage({ path: join(repo.repoRoot, CONFIG_PATH), detail: read.error })}`)
    console.error('Fix it before upgrading (upgrade never guesses at a corrupt manifest).')
    return 1
  }

  const { manifest } = read
  if (manifest.version > MANAGED_MANIFEST_VERSION) {
    console.error(
      `Error: this repo's vinaya manifest is version ${manifest.version}, newer than the installed vinaya ` +
        `package understands (version ${MANAGED_MANIFEST_VERSION}). Upgrade the vinaya package itself first, ` +
        'then re-run `vinaya upgrade`.'
    )
    return 1
  }

  const ringsMigration = planRingsMigration(manifest.version, read.rings)

  const recorded = hookDirFromManifest(manifest, deps.hookDirFor(repo.repoRoot))
  const routing = planHookRouting(repo.repoRoot, manifest, recorded, await deps.readHooksPath(repo.repoRoot))
  // Plan (and later persist) against the MIGRATED manifest when hooks move:
  // ownership is keyed by path, so the tracked-path ops only classify as
  // owned once the recorded `.git/hooks/*` paths are rewritten.
  const planManifest = routing.migratesManifest ? translateHookPaths(manifest) : manifest
  const ctx: InitContext = {
    owner: repo.owner,
    repo: repo.repo,
    hookDir: routing.target,
    selfHost: detectVendoredVinaya(repo.repoRoot),
    holdsLogSdkSource: holdsLogSdkSource(repo.repoRoot),
    ciSetup: readRepoCiSetup(repo.repoRoot),
    // Read back, never re-flagged: `upgrade` takes no `--agents` flag, so a
    // repo initialized with a narrowed selection must regenerate only that
    // selection, not silently widen it to (or drop it from) the default.
    agents: resolveAgentVendors(planManifest)
  }
  const ops = buildInitOps(ctx)
  // Only when a skill-writing vendor is active (`skills` for `.agents/skills/`,
  // `claude` for `.claude/skills/`): a repo that opted into neither never
  // recorded a role skill in `manifest.files` either, so
  // `staleAgentSkillPaths` would trivially find nothing — but resolving a
  // doctrine root it doesn't need is needless work on every other upgrade.
  const doctrineRootForStaleSkills = ctx.agents.has('skills') || ctx.agents.has('claude') ? resolveDoctrineRoot() : null
  const staleSkillPaths = doctrineRootForStaleSkills
    ? staleAgentSkillPaths(doctrineRootForStaleSkills, planManifest.files)
    : []
  // The collector workflow is retired outright: no adopter should keep
  // uploading a log artifact or running a collector, so any manifest that
  // still owns this path gets it removed the same way a retired role's
  // agent skill does — never re-emitted, unconditionally stale for every
  // adopter that has it, not filtered by a "still live" check the way
  // `staleAgentSkillPaths` filters retired role names.
  const staleWorkflowPaths = planManifest.files.includes(TASK_LOG_COLLECTOR_WORKFLOW_PATH)
    ? [TASK_LOG_COLLECTOR_WORKFLOW_PATH]
    : []
  // The pointer's former name is retired the same way: `AGENTS.md` replaces
  // it, so a manifest that still owns `VINAYA.md` gets it removed.
  const stalePointerPaths = planManifest.files.includes(RETIRED_DOCTRINE_POINTER_PATH)
    ? [RETIRED_DOCTRINE_POINTER_PATH]
    : []
  const plan = planUpgrade(ops, repo.repoRoot, planManifest, routing, [
    ...staleSkillPaths,
    ...staleWorkflowPaths,
    ...stalePointerPaths
  ])
  const hasChanges = plan.hasChanges || ringsMigration !== null

  if (!hasChanges) {
    // A refused hook migration is not a "change", but silence here would
    // leave the adopter stuck on the untracked layout with no explanation —
    // say why, every run, until the blocker is resolved.
    if (routing.blockedReason) {
      process.stdout.write(
        routing.target === TRACKED_HOOK_DIR
          ? `Note: core.hooksPath NOT armed — ${routing.blockedReason}.\n` +
              '(ring 0 stays inert in this working copy; `vinaya doctor` keeps reporting this.)\n'
          : `Note: hooks stay at .git/hooks — migration to ${TRACKED_HOOK_DIR} skipped: ${routing.blockedReason}.\n` +
              '(git never tracks .git/hooks, so fresh clones have no ring-0 hooks; `vinaya doctor` keeps reporting this.)\n'
      )
    }
    for (const e of plan.entries) {
      if (e.kind === 'create-file' && e.action === 'refuse-foreign')
        process.stdout.write(`Note: ${e.op.path} holds content Vinaya does not own; left as it is.\n`)
      if (e.kind === 'hook-merge' && e.classification.action === 'refuse')
        process.stdout.write(`Note: ${e.classification.message}.\n`)
      if (e.kind !== 'managed-block') continue
      if (e.action === 'refuse-non-shell')
        process.stdout.write(`Note: ${e.op.path} is not a shell script; left as it is.\n`)
      if (e.action === 'refuse-unclear')
        process.stdout.write(
          `Note: ${e.op.path} has unclear Vinaya marker lines; left as it is — remove the extra marker lines by hand.\n`
        )
    }
    process.stdout.write('vinaya upgrade — already current. Nothing to do.\n')
    return 0
  }

  const nextManifest = withClaudeStopHookRecorded(withoutStaleFiles(planManifest, plan), plan)
  const configChanges =
    nextConfigContent(repo.repoRoot, nextManifest, ringsMigration) !==
    readFileSync(join(repo.repoRoot, CONFIG_PATH), 'utf-8')

  process.stdout.write(
    diff
      ? 'vinaya upgrade — the full diff of every intended change:\n\n'
      : 'vinaya upgrade — what it will change (every line of it: `vinaya upgrade --dry-run --diff`):\n\n'
  )
  if (ringsMigration) {
    process.stdout.write(`── Settings in ${CONFIG_PATH} ─────────────────────────────\n`)
    process.stdout.write(renderRingsMigration(ringsMigration))
    process.stdout.write('\n')
  }
  process.stdout.write(`${diff ? renderUpgradeDiff(plan) : renderUpgradeSummary(plan, configChanges)}\n`)

  if (dryRun) {
    process.stdout.write('\n--dry-run: nothing was written.\n')
    return 0
  }

  if (!yes) {
    const ok = await deps.confirm('Regenerate these vinaya-owned artifacts?')
    if (ok === null) {
      // Says nothing about an earlier restore in this run, which stays.
      process.stderr.write(
        '\nNobody answered the question, so the upgrade was not applied. `--yes` runs it without the question.\n'
      )
      return 1
    }
    if (!ok) {
      process.stdout.write('Aborted. Nothing was written.\n')
      return 0
    }
  }

  // Read what is already wrong, then keep a copy of everything about to change.
  const readFindings =
    deps.readFindings ?? (async (r: RepoInfo) => (await import('./doctor.js')).readLocalFindings(r, deps))
  const before = await readFindings(repo)
  const gitDirExisted = existsSync(gitDir)
  const writes = plannedWrites(plan, repo.repoRoot)
  const savedFolder = saveBeforeWrites(gitDir, writes, await deps.readHooksPath(repo.repoRoot))

  applyUpgrade(plan, repo.repoRoot)
  // Arm AFTER the tracked hooks are on disk — never route git at nothing.
  if (routing.arm) await deps.setHooksPath(repo.repoRoot, TRACKED_HOOK_DIR)
  writeFileSync(
    join(repo.repoRoot, CONFIG_PATH),
    nextConfigContent(repo.repoRoot, nextManifest, ringsMigration),
    'utf-8'
  )

  const added = newFindings(before, await readFindings(repo))
  if (added.length > 0) {
    process.stderr.write('Error: this upgrade added findings to the installation, so it was undone:\n')
    for (const f of added) process.stderr.write(`  ${f.severity === 'error' ? '✖' : '⚠'} [${f.check}] ${f.message}\n`)
    const saved = readSaved(savedFolder)
    try {
      if (!saved) throw new Error('the saved copy cannot be read')
      await restoreSaved(savedFolder, saved, repo.repoRoot, deps)
    } catch (err) {
      process.stderr.write(
        `Error: the restore failed — ${(err as Error).message}\nThe saved copy is kept at ${savedFolder}; run \`vinaya upgrade\` to restore from it.\n`
      )
      return 1
    }
    removeSaved(gitDir, gitDirExisted)
    process.stderr.write('Every file and the hooks path are back as they were before the upgrade.\n')
    return 1
  }
  removeSaved(gitDir, gitDirExisted)

  process.stdout.write('\nVinaya upgraded.\n\n')
  const written = writes.map((w) => w.label).filter((path) => path !== CONFIG_PATH || configChanges)
  // Read after the configuration is rewritten: the format as the commit-msg hook will read it.
  const format = readRepoCommitFormat(repo.repoRoot)
  process.stdout.write(renderUpgradeNextSteps(plan, pathsToCommit(repo.repoRoot, written), format))
  return 0
}

/** The human-readable "what changes" lines for a rings migration — printed once, before the write. */
function ringsMigrationNote(to: boolean): string {
  return to ? '(now means "run", not "skip")' : '(now means "skip", not "run")'
}

function renderRingsMigration(migration: RingsMigration): string {
  const lines: string[] = []
  if (migration.ring1) {
    lines.push(
      `  ~ rings.ring1_forgeWriteInterception: ${migration.ring1.from} → ${migration.ring1.to} ${ringsMigrationNote(migration.ring1.to)}`
    )
  }
  if (migration.ring2) {
    lines.push(
      `  ~ rings.ring2_asyncAudits: ${migration.ring2.from} → ${migration.ring2.to} ${ringsMigrationNote(migration.ring2.to)}`
    )
  }
  return `${lines.join('\n')}\n`
}

/** The flag the review loop's driver passes: regenerate the managed files of the tree at the given scratch folder. */
export const REGENERATE_MANAGED_FLAG = '--regenerate-managed'

export async function upgradeCommand(args: string[]): Promise<void> {
  allowBrokenSettings()
  const at = args.indexOf(REGENERATE_MANAGED_FLAG)
  if (at >= 0) {
    // Driver mode: no repository detection, no prompt, no host or forge call. One JSON line says what changed.
    const scratch = args[at + 1]
    const result =
      scratch === undefined || scratch.startsWith('-')
        ? ({ ok: false, reason: `${REGENERATE_MANAGED_FLAG} needs the scratch folder` } as const)
        : existsSync(join(scratch, '.git'))
          ? ({ ok: false, reason: `${scratch} holds a git folder, so it is no scratch extraction` } as const)
          : regenerateManagedFiles(scratch)
    process.stdout.write(`${JSON.stringify(result)}\n`)
    process.exit(result.ok ? 0 : 1)
  }
  // Released once, after the last of the two questions, or the open input keeps the process alive.
  process.exit(await runUpgrade(args, realDeps()).finally(closeStdin))
}

import type { SurfaceExemption } from '@harness/workflow/tools/pr-report/surface-exemption'

export const SURFACE_EXEMPTIONS: Record<string, SurfaceExemption> = {
  upgrade: { date: '2026-09-08', callsToday: 33, retiresVia: 'sharedCommandShell' }
}
