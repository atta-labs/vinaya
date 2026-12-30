// `vinaya eject` — the inverse of `vinaya init`.
//
// Reads the ownership records `init` wrote (the `managed` manifest inside
// vinaya.config.json + the in-file block markers) and applies each op's
// inverse: delete vinaya-created files, strip managed blocks while keeping the
// adopter's own lines, take Vinaya's own hooks out of the agents' hook files
// (the adopter's settings and hooks stay; a file left with nothing is deleted),
// and REPORT created labels for manual removal (never
// auto-delete — a label may be in use elsewhere). Un-owned state is never
// touched. Same diff-and-confirm / --dry-run / --yes contract as init,
// inverted. No-op on an untouched repo. Round-trips clean: init→eject returns
// the repo to its exact pre-init state.
//
// If ownership cannot be determined (the manifest is gone or corrupt while
// vinaya.config.json is present), eject STOPS short of any delete, reports the
// orphans, and exits non-zero — never a destructive guess (Section 10).

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CONFIG_PATH,
  MERGED_HOOK_PATHS,
  removeVinayaHooks,
  TRACKED_HOOK_DIR
} from '@harness/workflow/integration/artifacts.js'
import { type ManagedManifest, VinayaConfigSchema } from '@harness/workflow/integration/config/compose.js'
import {
  detectGitRepo,
  readCoreHooksPath,
  type RepoInfo,
  unsetCoreHooksPath
} from '@harness/kernel/connectors/git/detect.js'
import { applyEject, planEject, renderEjectDiff } from '@harness/kernel/gates/ops.js'
import { closeStdin, promptYesNoAnswer } from '@harness/kernel/effects/prompt.js'

export type EjectDeps = {
  detectRepo: () => Promise<RepoInfo | null>
  readHooksPath: (repoRoot: string) => Promise<string | null>
  unsetHooksPath: (repoRoot: string) => Promise<void>
  /** `null` means nobody answered: the input ended without a line. */
  confirm: (question: string) => Promise<boolean | null>
}

function realDeps(): EjectDeps {
  return {
    detectRepo: detectGitRepo,
    readHooksPath: readCoreHooksPath,
    unsetHooksPath: unsetCoreHooksPath,
    confirm: (q) => promptYesNoAnswer(q, false)
  }
}

type Parsed = { dryRun: boolean; yes: boolean }
function parse(args: string[]): Parsed {
  return { dryRun: args.includes('--dry-run'), yes: args.includes('--yes') }
}

type ManifestRead =
  | { kind: 'none' } // no vinaya.config.json — untouched repo
  | { kind: 'ok'; manifest: ManagedManifest }
  | { kind: 'orphan'; reason: string } // config present but ownership unreadable

function readManifest(repoRoot: string): ManifestRead {
  const p = join(repoRoot, CONFIG_PATH)
  if (!existsSync(p)) return { kind: 'none' }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(p, 'utf-8'))
  } catch (err) {
    return { kind: 'orphan', reason: `vinaya.config.json is not valid JSON: ${(err as Error).message}` }
  }
  const parsed = VinayaConfigSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      kind: 'orphan',
      reason: `vinaya.config.json failed schema validation: ${parsed.error.issues.map((i) => i.message).join('; ')}`
    }
  }
  if (!parsed.data.managed) {
    return {
      kind: 'orphan',
      reason: 'vinaya.config.json has no `managed` ownership manifest — cannot determine what to remove.'
    }
  }
  return { kind: 'ok', manifest: parsed.data.managed }
}

export async function runEject(args: string[], deps: EjectDeps): Promise<number> {
  const parsed = parse(args)

  const repo = await deps.detectRepo()
  if (!repo) {
    console.error('Error: not a git repository. Run `vinaya eject` from inside your repo.')
    return 1
  }

  const read = readManifest(repo.repoRoot)
  if (read.kind === 'none') {
    process.stdout.write('Nothing to eject — this repo is not Vinaya-initialized.\n')
    return 0
  }
  if (read.kind === 'orphan') {
    console.error(`Error: ${read.reason}`)
    console.error(
      'Refusing to remove anything without a valid ownership record. Restore or fix vinaya.config.json, then re-run.'
    )
    return 1
  }

  const plan = planEject(read.manifest, repo.repoRoot, {
    paths: MERGED_HOOK_PATHS,
    remove: (text, options) => removeVinayaHooks(text, options)
  })

  // A tracked-hooks install also armed `core.hooksPath` — its inverse is
  // unsetting it, but ONLY when the value is still vinaya's own (an adopter
  // who re-pointed it since owns that config now).
  const unarm =
    read.manifest.blocks.some((b) => b.path.startsWith(`${TRACKED_HOOK_DIR}/`)) &&
    (await deps.readHooksPath(repo.repoRoot)) === TRACKED_HOOK_DIR

  // A recorded path that resolves outside the bounds its own kind is allowed
  // means the manifest is corrupt or hostile — refuse the whole eject rather
  // than run a partial destructive pass (Section 10: never a destructive
  // guess). Belt-and-suspenders with the schema refinement (which already
  // rejects `..` at parse) and applyEject's per-op containment recheck.
  //
  // Bounds are per-kind: a vinaya-owned file must be inside `repoRoot`, a
  // `.git/hooks/*` managed block inside the git common dir's `hooks/` subtree
  // — which, from a linked worktree, is legitimately outside `repoRoot`
  // Saying "outside this repo" here would now be wrong for the block
  // case and would send someone hunting for corruption that isn't there.
  if (plan.escapes.length > 0) {
    console.error('Error: the ownership manifest records paths that resolve OUTSIDE the bounds vinaya may touch:')
    for (const p of plan.escapes) console.error(`  ${p}`)
    console.error(
      'Refusing to remove anything. This manifest is corrupt or hand-edited — fix vinaya.config.json, then re-run.'
    )
    return 1
  }

  if (plan.unclear.length > 0) {
    for (const p of plan.unclear) {
      console.error(`Error: ${p} has unclear Vinaya marker lines — remove the extra marker lines by hand.`)
    }
    console.error('Nothing was removed.')
    return 1
  }

  process.stdout.write('vinaya eject — the full diff of every removal:\n\n')
  process.stdout.write(`${renderEjectDiff(plan)}\n`)
  if (unarm) {
    process.stdout.write(
      `  ~ unset core.hooksPath (currently ${TRACKED_HOOK_DIR} — vinaya's own tracked-hooks routing)\n`
    )
  }

  if (parsed.dryRun) {
    process.stdout.write('\n--dry-run: nothing was removed.\n')
    return 0
  }

  if (!parsed.yes) {
    const ok = await deps.confirm('Remove these vinaya-installed artifacts?')
    if (ok === null) {
      process.stderr.write(
        '\nNobody answered the question, so nothing was removed. `--yes` runs it without the question.\n'
      )
      return 1
    }
    if (!ok) {
      process.stdout.write('Aborted. Nothing was removed.\n')
      return 0
    }
  }

  const { removedLabelsToReport } = applyEject(plan, repo.repoRoot)
  if (unarm) await deps.unsetHooksPath(repo.repoRoot)

  process.stdout.write('\nVinaya ejected.\n')
  if (removedLabelsToReport.length > 0) {
    process.stdout.write('These labels were created by vinaya and left in place — remove them manually if unused:\n')
    for (const name of removedLabelsToReport) process.stdout.write(`  gh label delete ${name}\n`)
  }
  return 0
}

export async function ejectCommand(args: string[]): Promise<void> {
  // Released once, after the last question, or the open input keeps the process alive.
  const code = await runEject(args, realDeps()).finally(closeStdin)
  process.exit(code)
}

import type { SurfaceExemption } from '@harness/workflow/tools/pr-report/surface-exemption'

export const SURFACE_EXEMPTIONS: Record<string, SurfaceExemption> = {
  eject: { date: '2026-09-05', callsToday: 5, retiresVia: 'sharedCommandShell' }
}
