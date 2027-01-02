#!/usr/bin/env bun

/**
 * Core check: registry-gates. Thin adapter over `@attalabs/process-vinaya`'s
 * `checkG1`–`checkG7` — mirrors `harness/processes/vinaya-strict/checks/standalone/verify-registry.ts`'s
 * input assembly (`harness/processes/vinaya-strict/doctrine/enforcement.md` parse, `.husky`/`.claude/hooks`
 * candidate-file glob, role/contract frontmatter, G4's `gh`-reachability
 * probe), collapsed into ONE registered check rather than five, emitting
 * the check contract instead of human text.
 *
 * DIVERGES from `verify-registry.ts`'s own glob on one point:
 * that standalone tool also globs `the process package/bin` as a `G2`
 * candidate-file location.
 * `the process package` is this monorepo's own package layout, not a fact any
 * shipped, adopter-facing check may assume — `verify-registry.ts` never
 * ships to an adopter (it is an internal-only tool this monorepo runs on
 * itself), so it keeps that probe; this shipped adapter drops it instead of
 * carrying a repo-specific path into every `vinaya init` install.
 *
 * Collapsed, not six separate `CheckSpec`s (a Developer's call): G1–G6
 * share nearly all their I/O (the same `enforcement.md`
 * parse, the same candidate-file glob, the same `gh`-reachability probe) —
 * six near-identical thin scripts would each redo that work. Each finding
 * still names its own G-number in BOTH `CheckError.check` (`registry-gates.G3`,
 * not just `registry-gates`) and `CheckError.message` — the hard constraint
 * from that task's own Traps-to-avoid (a Developer merging distinct
 * failure classes into one undifferentiated report is a regression, not a
 * simplification) is met by that per-finding tagging, not by the CheckSpec
 * count.
 *
 * G1 also scans every doctrine file the doctrine map names for a hook script the
 * doctrine names — a path under a hook directory or a bare `check-*.sh` name — and
 * fails one that is neither tracked in git nor emitted by `vinaya init`
 * (`initHookPaths`, read off `buildInitOps`). The standalone
 * `verify-registry.ts` cannot import those init paths, so it keeps G1's
 * implementation-resolves half only.
 *
 * G6 is the one G-check that genuinely needs to live
 * here rather than in `the process package`'s standalone `verify-registry.ts`: it
 * validates a doctrine row's `product`-audience claim against
 * `coreCheckRegistry()`, which only this package can import without closing
 * a dependency cycle — same reasoning `gate-audience.ts` documents for
 * `GATE_AUDIENCE` itself.
 *
 * DORMANT WHEN ABSENT, EXPLICITLY (the same discipline
 * `evaluateC5`/`.vinaya/doc-owners` already uses): G1–G6 validate
 * `harness/processes/vinaya-strict/doctrine/enforcement.md` against THIS monorepo's
 * own role doctrine and contracts under `harness/processes/vinaya-strict/` — the doctrine-authoring tree — a
 * fact about how Vinaya's own doctrine is developed, not something any
 * `vinaya init` install ever produces (settled by experiment: a fresh
 * `npm i @attalabs/vinaya` + `vinaya init --yes` repo carries no
 * doctrine tree at all — the doctrine ships read-only inside
 * `node_modules/@attalabs/vinaya/vinaya-strict`). Redirecting to that installed
 * copy would not fix this: G4 resolves the enforcement rows' own cited
 * issue/PR numbers against the CALLING repo's git remote
 * (`resolveRepo()`), so pointing G1–G6 at the package's copy while still
 * resolving against the adopter's own remote would assert facts about the
 * wrong repository entirely. This check means the author repo's own tree,
 * full stop — there is no adopter-facing form of it. Before this task, an
 * absent `harness/processes/vinaya-strict/doctrine/enforcement.md` made this adapter `exit(0)` with zero
 * findings — indistinguishable, in `vinaya check --all`'s own output, from
 * a real pass that inspected a real doctrine tree (confirmed: a fresh
 * adopter fixture reported `registry-gates: pass` while the doctrine tree did
 * not exist to inspect). It now instead emits one `warning`-severity
 * finding announcing the dormancy and its reason before exiting 0 — the
 * `check-reader-resolvable-prose` shape (an announced no-op), applied here
 * for the first time. `--all`'s own renderer already prints every finding
 * under its check's summary line regardless of exit code
 * (`commands/check.ts`), so the dormancy notice is visible in the same
 * transcript a silent `pass` used to hide it from.
 *
 * G7 (anything that can block a change or write to the forge reaches a log
 * producer) is gathered here, by the import resolution the test selector
 * already has — no second source search: the crossing files are G3's own list,
 * the blocking-gate files are the Ring-0 rows' `.ts` implementations, and a
 * producer is a CLI source file, or one of the process folders' sources, that
 * writes through the run's Log handle. Reaching is confined to the CLI
 * package's own sources and the process folders' non-test sources; a file
 * outside them is named, with its reason, in `.vinaya/g7-exemptions.json` of the
 * repository being checked, so a change that moves a blocking-gate file updates
 * the list in the same tree the rule judges.
 *
 * scope: full — reads the whole doctrine tree, not the local diff.
 */

import { execSync, execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import matter from 'gray-matter'
import {
  checkG1,
  checkG2,
  checkG3,
  checkG4,
  checkG5,
  checkG6,
  checkG7,
  type HookScanFile,
  type RegistryCheckResult
} from '../registry-checks'
import { parseEnforcementRegistry } from '../../tools/registry-parse'
import {
  CONTRACT_ENTRIES,
  type DoctrineMapEntry,
  DOCTRINE_REPO_PATHS,
  doctrineRepoPath,
  ROLE_KEY_ENTRIES
} from '../../tools/doctrine/doctrine-map'
import { initHookPaths } from '@harness/kernel/gates/ring0-hooks/init-hook-paths.js'
import { findCrossingFiles, globCandidateFiles } from '@harness/kernel/gates/checks/github-crossing-files.js'
import { blockingGateFiles, gatherLogProducerGraph, readG7Exemptions } from '../log-producer-graph.js'
import { CHECK_SCHEMA_VERSION, emitCheckError } from '@harness/kernel/gates/checks/contract'
import {
  exitOnIncompleteForgeSnapshot,
  snapshotIssue,
  snapshotPullRequest
} from '@harness/kernel/adapters/code-host/github/forge-snapshot'
import { readTaskOnce } from '../../tools/task-issue-read'
import { coreCheckRegistry } from '@harness/workflow/checks/registry.js'

const CHECK_NAME = 'registry-gates'
const ENFORCEMENT_PATH = doctrineRepoPath('enforcement.md')
/** Every doctrine file the doctrine map names that exists in this checkout, repository-relative. */
function readHookScanFiles(): HookScanFile[] {
  return DOCTRINE_REPO_PATHS.filter((path) => existsSync(path)).map((path) => ({
    path,
    content: readFileSync(path, 'utf8')
  }))
}

/** Every hook path that counts as shipped: tracked in git, or emitted by `vinaya init`. */
function shippedHookPaths(): Set<string> {
  const tracked = sh('git ls-files').split('\n').filter(Boolean)
  return new Set([...tracked, ...initHookPaths()])
}

type GatesRoleFrontmatter = { file: string; role_id: string; performs: string[]; refuses_when: string }
type GatesContractFrontmatter = { file: string; producer: string; consumer: string }

/** The repository-relative paths of the map rows that exist in this checkout, in logical-key order. */
function presentPaths(entries: readonly DoctrineMapEntry[]): string[] {
  return [...entries]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((entry) => doctrineRepoPath(entry.key))
    .filter((path) => existsSync(path))
}

function readRoles(): GatesRoleFrontmatter[] {
  return presentPaths(ROLE_KEY_ENTRIES).map((rel) => {
    const { data } = matter(readFileSync(rel, 'utf8'))
    return {
      file: rel,
      role_id: typeof data.role_id === 'string' ? data.role_id : '',
      performs: Array.isArray(data.performs) ? data.performs.map(String) : [],
      refuses_when: typeof data.refuses_when === 'string' ? data.refuses_when : ''
    }
  })
}

function readContracts(): GatesContractFrontmatter[] {
  return presentPaths(CONTRACT_ENTRIES).map((rel) => {
    const { data } = matter(readFileSync(rel, 'utf8'))
    return {
      file: rel,
      producer: typeof data.producer === 'string' ? data.producer : '',
      consumer: typeof data.consumer === 'string' ? data.consumer : ''
    }
  })
}

function ghReachable(): boolean {
  try {
    execSync('gh auth status', { encoding: 'utf8', stdio: ['ignore', 'ignore', 'ignore'], timeout: 8000 })
    return true
  } catch {
    return false
  }
}

function sh(cmd: string): string {
  try {
    return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

/**
 * Whether one cited number names a task or a pull request: from the run's saved
 * copy when it holds that number, else through the tracker, whose one request
 * answers for both. A read that fails resolves nothing.
 */
async function resolvesOnForge(n: number, repository: string): Promise<boolean> {
  try {
    if (snapshotPullRequest(n) !== null || snapshotIssue(n) !== null) return true
    return (await readTaskOnce(n, repository)) !== null
  } catch {
    return false
  }
}

/** G4 over `content`: the numbers it cites are read first, then judged by the rule. */
async function checkReferences(content: string, repository: string): Promise<RegistryCheckResult> {
  const cited: number[] = []
  checkG4(content, (n) => cited.push(n) > 0)
  const resolved = new Map<number, boolean>()
  for (const n of cited) resolved.set(n, await resolvesOnForge(n, repository))
  return checkG4(content, (n) => resolved.get(n) ?? false)
}

function resolveRepo(): { owner: string; repo: string } | null {
  const fromEnv = process.env.VINAYA_REPO
  if (fromEnv) {
    const m = fromEnv.match(/^([^/]+)\/(.+)$/)
    if (m?.[1] && m[2]) return { owner: m[1], repo: m[2] }
  }
  let url: string
  try {
    url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  } catch {
    return null
  }
  const ssh = url.match(/^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/)
  if (ssh?.[1] && ssh[2]) return { owner: ssh[1], repo: ssh[2] }
  const https = url.match(/^https?:\/\/(?:[^@]+@)?github\.com\/([^/]+)\/(.+?)(?:\.git)?\/?$/)
  if (https?.[1] && https[2]) return { owner: https[1], repo: https[2] }
  return null
}

function emitResult(result: RegistryCheckResult, blocking: boolean): void {
  for (const f of result.findings) {
    emitCheckError({
      schema: CHECK_SCHEMA_VERSION,
      check: `${CHECK_NAME}.${result.check}`,
      severity: blocking ? 'error' : 'warning',
      message: `${result.check}: ${f.reason}`,
      agent_recovery_prompt: `Read the ${result.check} finding above (enforcement.md row / candidate file / role-contract frontmatter) and fix the drift it names, then re-run \`vinaya-check registry-gates\`.`,
      ...(f.path ? { file: f.path } : {})
    })
  }
}

async function main(): Promise<void> {
  if (!existsSync(ENFORCEMENT_PATH)) {
    // Dormant, EXPLICITLY — see module doc's "DORMANT WHEN ABSENT,
    // EXPLICITLY". A warning finding, not a silent exit: `--all` prints
    // findings under their check's summary line regardless of exit code,
    // so this is visible in the same transcript a bare `exit(0)` hid it
    // from.
    emitCheckError({
      schema: CHECK_SCHEMA_VERSION,
      check: `${CHECK_NAME}.dormant`,
      severity: 'warning',
      message: `${CHECK_NAME}: dormant here. It only checks Vinaya's own rule files, which this repository does not hold.`,
      agent_recovery_prompt:
        'No action needed — this check only applies inside the repository that authors the Vinaya doctrine tree (the role doctrine, the contracts and the enforcement page the doctrine map names under harness/processes/vinaya-strict). An adopter repo installing @attalabs/vinaya never carries that tree and is not expected to.'
    })
    process.exit(0)
  }

  const enforcementContent = readFileSync(ENFORCEMENT_PATH, 'utf8')
  const rows = parseEnforcementRegistry(enforcementContent)
  const ring0Rows = rows.filter((r) => r.ring === 'ring0')

  const candidateFiles = globCandidateFiles()
  const crossingFiles = findCrossingFiles(candidateFiles)
  const roles = readRoles()
  const contracts = readContracts()

  exitOnIncompleteForgeSnapshot(CHECK_NAME)
  const repo = resolveRepo()
  const ghOk = repo !== null && ghReachable()

  const g4Result: RegistryCheckResult = ghOk
    ? await checkReferences(
        enforcementContent,
        `${(repo as { owner: string; repo: string }).owner}/${(repo as { owner: string; repo: string }).repo}`
      )
    : {
        check: 'G4',
        status: 'fail',
        findings: [
          {
            reason:
              "severity:infra — could not resolve a GitHub repo (VINAYA_REPO / git remote) or `gh` is unreachable (`gh auth status` failed). G4 skipped — cannot evaluate whether enforcement.md's cited forge numbers resolve."
          }
        ]
      }

  const g1 = checkG1(rows, existsSync, { docs: readHookScanFiles(), shipped: shippedHookPaths() })
  const g2 = checkG2(rows, candidateFiles)
  const g3 = checkG3(ring0Rows, crossingFiles)
  const g5 = checkG5(roles, contracts)
  const g6 = checkG6(rows, new Set(coreCheckRegistry().map((s) => s.name)))
  const { producers, imports } = gatherLogProducerGraph(process.cwd())
  const g7 = checkG7({
    enforcementMapPresent: true,
    crossingFiles,
    blockingFiles: blockingGateFiles(ring0Rows, existsSync),
    producers,
    imports,
    exemptions: readG7Exemptions(process.cwd()),
    existsFn: existsSync
  })

  // G1 and G2 (both re-graded blocking in this same wave) and
  // G3/G4/G5/G6: blocking.
  emitResult(g1, true)
  emitResult(g2, true)
  emitResult(g3, true)
  emitResult(g4Result, true)
  emitResult(g5, true)
  emitResult(g6, true)
  emitResult(g7, true)

  const blockingFailed = [g1, g2, g3, g4Result, g5, g6, g7].some((r) => r.status === 'fail')
  process.exit(blockingFailed ? 1 : 0)
}

main()
