import { isEntryPoint } from '@harness/kernel/gates/checks/entry-point.js'
import { execFileSync } from 'node:child_process'
import { dirname } from 'node:path'
import {
  emitCheckError,
  type CheckError,
  type CheckOutcome,
  type CheckSpec
} from '@harness/kernel/gates/checks/contract'
import { installedCheckRegistry } from '@harness/kernel/gates/checks/registry'
import { runsUnderAll } from '@harness/kernel/gates/checks/registry'
import {
  bareKeyRejectedDiagnostic,
  overriddenReplacesCoreDiagnostic,
  reasonRequiredDiagnostic,
  resolveChecks,
  type ResolvedCheck,
  type ResolverFailure,
  type ResolveResult
} from '@harness/kernel/gates/checks/resolver'
import { CHECK_EXCLUDE_ENV, defaultParallelism, runChecks } from '@harness/kernel/gates/checks/runner'
import { brokenSettingsMessage, configPath, type VinayaConfig } from '../integration/config/compose'
import { checkedCheckoutSettings, type CheckedSettings } from '../integration/config/read-settings'
import type { ProseRulesConfig as ProseRulesSetting } from '../tools/prose-rules'
import { printJson } from '@harness/kernel/effects/envelope'
import { checkProgressWriter } from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress'
import { type ProseRulesPlan, proseRulesPlanSection } from '../tools/prose-rules-plan'
import { buildRolePlan, type RolePlan } from '../integration/roles/plan'
import type { RoleResolutionState } from '@harness/kernel/config/loader/roles/resolver'

// Array-form execFileSync — no shell, so `base` (env-controlled) is passed
// to git as an inert literal argv element, never shell-interpreted.
function git(args: string[]): string | null {
  try {
    return execFileSync('git', args, { encoding: 'utf8' })
  } catch {
    return null
  }
}

function changedFiles(): string[] | null {
  const base = process.env.BASE_SHA || 'origin/main'
  // Match repository paths verbatim and include both sides of cross-scope renames.
  const args = ['diff', '--name-only', '-z', '--no-renames']
  const out = git([...args, `${base}...HEAD`]) ?? git([...args, 'main...HEAD'])
  return out === null ? null : out.split('\0').filter(Boolean)
}

/** The time limit of a check that declares none. */
const DEFAULT_CHECK_TIMEOUT_MS = 30_000

/** What the summary says below a check stopped at its time limit, which leaves no finding of its own. */
function noAnswerSentence(limitMs: number): string {
  return `this check gave no answer within ${limitMs / 1000} seconds; this says nothing about the change`
}

function parseParallel(args: string[]): number | undefined {
  for (const a of args) {
    const m = a.match(/^--parallel(?:=(\d+))?$/)
    if (m) return m[1] ? Number(m[1]) : defaultParallelism()
  }
  return undefined
}

type EnvLabel = 'passthrough' | 'optional' | 'literal' | 'anyOf'

type PlanJsonOutput = {
  schema: 1
  checks: Record<
    string,
    {
      state: ResolveResult['resolved'][number]['state']
      source: ResolveResult['resolved'][number]['source']
      env: Record<string, EnvLabel>
      envAnyOf?: Record<string, string[]>
      scope: CheckSpec['scope']
      advisory?: true
    }
  >
  roles:
    | {
        available: true
        resolved: Record<
          string,
          {
            state: RoleResolutionState
            source: 'core' | 'config'
            rendersAs: string
            title: string
            gating: 'core' | 'inert'
          }
        >
        errors: Array<{ key: string; reason: string }>
      }
    | { available: false; reason: string }
  proseRules: ProseRulesPlan
  errors: ResolveResult['failures']
}

function classifyEnvValue(value: true | { optional: true } | { anyOf: string[] } | string): EnvLabel {
  if (value === true) return 'passthrough'
  if (typeof value === 'string') return 'literal'
  if ('anyOf' in value) return 'anyOf'
  return 'optional'
}

/**
 * `--plan --json`'s resolver-failure surface — a top-level `errors` array so
 * a FAIL_CLOSED entry is never dropped from the JSON the way it isn't
 * dropped from the human table. `roles` is the resolved role registry
 * (`available: true`) once a doctrine source resolves, or an explicit
 * degraded placeholder naming why it couldn't (`available: false`) — see
 * `../roles/plan.ts`.
 */
function renderPlanJson(result: ResolveResult, rolePlan: RolePlan, proseRules: ProseRulesPlan): PlanJsonOutput {
  const checks: PlanJsonOutput['checks'] = {}
  for (const entry of result.resolved) {
    const env: Record<string, EnvLabel> = {}
    let envAnyOf: Record<string, string[]> | undefined
    for (const [key, value] of Object.entries(entry.spec.env ?? {})) {
      env[key] = classifyEnvValue(value)
      if (typeof value === 'object' && value !== null && 'anyOf' in value) {
        envAnyOf ??= {}
        envAnyOf[key] = value.anyOf
      }
    }
    checks[entry.name] = {
      state: entry.state,
      source: entry.source,
      env,
      envAnyOf,
      scope: entry.spec.scope,
      // Present only when set, so every existing consumer's columns are unchanged.
      ...(entry.spec.advisory ? { advisory: true as const } : {})
    }
  }

  const roles: PlanJsonOutput['roles'] = rolePlan.available
    ? {
        available: true,
        resolved: Object.fromEntries(
          rolePlan.resolved.map((r) => [
            r.name,
            {
              state: r.state,
              source: r.source,
              rendersAs: r.renderId,
              title: r.contract.title,
              gating: r.inertToGating ? ('inert' as const) : ('core' as const)
            }
          ])
        ),
        errors: rolePlan.failures
      }
    : { available: false, reason: rolePlan.reason }

  return {
    schema: 1,
    checks,
    roles,
    proseRules,
    errors: result.failures
  }
}

/**
 * `ENV` cell: bare `NAME` for passthrough, `NAME?` for optional, `NAME|ALT`
 * for an `anyOf` group, `NAME=<redacted>` for a literal — the literal's
 * actual value is never printed, only that it resolves to a fixed string.
 */
function envCellFor(spec: CheckSpec): string {
  const entries = Object.entries(spec.env ?? {})
  if (entries.length === 0) return '—'
  return entries
    .map(([key, value]) => {
      if (value === true) return key
      if (typeof value === 'string') return `${key}=<redacted>`
      if ('anyOf' in value) return value.anyOf.join('|')
      return `${key}?`
    })
    .join(', ')
}

function renderPlanTable(result: ResolveResult): string {
  const header = ['NAME', 'STATE', 'SOURCE', 'ADVISORY', 'ENV']
  const rows = result.resolved.map((entry) => [
    entry.name,
    entry.state,
    entry.source,
    entry.spec.advisory ? 'yes' : '—',
    envCellFor(entry.spec)
  ])
  const failureRows = result.failures.map((f) => [f.key, 'FAILED', '—', '—', f.reason])
  const table = [header, ...rows, ...failureRows]
  const widths = header.map((_, col) => Math.max(...table.map((row) => row[col]?.length ?? 0)))
  return table.map((row) => row.map((cell, col) => (cell ?? '').padEnd(widths[col] ?? 0)).join('  ')).join('\n')
}

/**
 * The roles half of `--plan`'s human table — a `RENDERS AS` column, because
 * the registry key (`NAME`) an entry is addressed by and the role id it
 * actually renders as are different identifiers once an additive role is
 * involved (`acme/qa-lead` registers as that whole key, renders as
 * `qa-lead`). `GATING` names whether the resolved role participates in core
 * enforcement (`core`, every `default`/`overridden` entry) or is
 * documentation-only (`inert`, every `additive` entry — no core `ACTIONS`
 * wiring exists for a render id core doctrine never declared).
 */
function renderRolesTable(rolePlan: RolePlan): string {
  if (!rolePlan.available) return `roles: unavailable — ${rolePlan.reason}`
  const header = ['NAME', 'STATE', 'SOURCE', 'RENDERS AS', 'GATING']
  const rows = rolePlan.resolved.map((r) => [r.name, r.state, r.source, r.renderId, r.inertToGating ? 'inert' : 'core'])
  const failureRows = rolePlan.failures.map((f) => [f.key, 'FAILED', '—', '—', f.reason])
  const table = [header, ...rows, ...failureRows]
  const widths = header.map((_, col) => Math.max(...table.map((row) => row[col]?.length ?? 0)))
  return table.map((row) => row.map((cell, col) => (cell ?? '').padEnd(widths[col] ?? 0)).join('  ')).join('\n')
}

/**
 * A resolved set may never carry the same id twice. The resolver's own
 * classification cannot produce one (an exact core-id match replaces in
 * place; an additive key must contain a `/`, which no core id does), so this
 * is a boundary invariant asserted where execution consumes the set, NOT a
 * re-implementation of resolver logic: if the two ever diverge, the run
 * refuses instead of silently running one of the two colliding specs.
 * Reported once per duplicated name, however many times it repeats.
 */
export function duplicateIdFailures(resolved: ResolvedCheck[]): ResolverFailure[] {
  const seen = new Set<string>()
  const reported = new Set<string>()
  const failures: ResolverFailure[] = []
  for (const entry of resolved) {
    if (!seen.has(entry.name)) {
      seen.add(entry.name)
      continue
    }
    if (reported.has(entry.name)) continue
    reported.add(entry.name)
    failures.push({
      key: entry.name,
      kind: 'duplicate',
      reason: 'duplicate check id — two resolved entries claim the same name'
    })
  }
  return failures
}

const FAIL_CLOSED_RECOVERY =
  'Fix or remove the rejected `checks` entries named above in vinaya.config.json, then re-run `vinaya-check`. Until every entry resolves, NO check runs — vinaya refuses the whole run rather than executing a partial ruleset. `vinaya-check --plan` prints the same resolution, and `vinaya doctor` carries the permanent diagnostic for each rejected entry.'

function refusal(message: string): CheckError {
  return { schema: 1, check: 'config', severity: 'error', message, agent_recovery_prompt: FAIL_CLOSED_RECOVERY }
}

/**
 * The ONE resolution both `--plan` and real execution read. Sharing it is
 * what makes plan-vs-execution agreement structural rather than a property
 * two code paths have to be kept in sync about.
 *
 * `result` is exactly what `--plan` renders. `refusals` is FAIL_CLOSED's
 * side: the same failures, phrased for the human being refused. They are
 * built HERE rather than by string-matching `result.failures` afterwards,
 * because only here is each failure's provenance still known — a bare key
 * rejected by the resolver gets the resolver's own permanent diagnostic
 * (naming the rename requirement), while a config that failed to load at
 * all, or a duplicate id caught at this boundary, gets its own wording.
 *
 * A `checkedCheckoutSettings()` failure (invalid JSON / schema) resolves core-only
 * plus a synthesized failure naming the config file: `--plan` still renders
 * whatever it can rather than crashing uncaught, and execution reads that
 * same failure as a refusal rather than proceeding as if the config didn't
 * exist.
 */
function resolveForRun(configResult: CheckedSettings): { result: ResolveResult; refusals: CheckError[] } {
  const base = configResult.ok
    ? resolveChecks(installedCheckRegistry(), configResult.settings.get('checks') as VinayaConfig['checks'])
    : {
        resolved: resolveChecks(installedCheckRegistry(), undefined).resolved,
        failures: [
          {
            key: configResult.path,
            kind: 'config-load' as const,
            reason: brokenSettingsMessage({ path: configResult.path, detail: configResult.error })
          }
        ]
      }

  const duplicates = duplicateIdFailures(base.resolved)
  const refusals: CheckError[] = [
    ...base.failures.map((failure) => {
      if (failure.kind === 'config-load') {
        return {
          ...refusal(`${failure.reason} Vinaya is refusing to run any check.`),
          agent_recovery_prompt: `Stop and report this: ${failure.key} must be repaired by its owner. No check runs until it is.`
        }
      }
      if (failure.kind === 'bare-key') return refusal(bareKeyRejectedDiagnostic(failure.key))
      if (failure.kind === 'missing-reason') return refusal(reasonRequiredDiagnostic(failure.key))
      return refusal(`${failure.key}: ${failure.reason} — refusing to run any check.`)
    }),
    ...duplicates.map((failure) => refusal(`${failure.key}: ${failure.reason} — refusing to run any check.`))
  ]

  return { result: { resolved: base.resolved, failures: [...base.failures, ...duplicates] }, refusals }
}

/**
 * Substitution notices for the REAL run — one `warning` finding per
 * `overridden` entry, announcing on the enforcing surface that a core check
 * was replaced and did not run.
 *
 * This is deliberately NOT the pre-flip grace-period warning coming back:
 * that one predicted a future minor ("will replace…"), this one reports
 * what this very run did. It exists because the flip made substitution
 * load-bearing while removing the only signal of it from the surface CI
 * shows — `vinaya-checks.yml` runs `check --all --diff-only` and tees that
 * to the step summary; no generated workflow runs `doctor` or `--plan`,
 * so without this a substituted gate reads `✓ <core-id>: pass`,
 * byte-indistinguishable from the real gate (a security-review finding).
 * Detection is the doctrine's declared backstop for a
 * config-authored gate substitution, so it has to live where the gate runs.
 *
 * `severity: 'warning'`, never `error`: an override is a supported,
 * documented extension point, and this must not change any exit code.
 */
function substitutionNotices(resolved: ResolvedCheck[]): CheckError[] {
  return resolved
    .filter((entry) => entry.state === 'overridden')
    .map((entry) => ({
      schema: 1 as const,
      check: 'config',
      severity: 'warning' as const,
      message: overriddenReplacesCoreDiagnostic(entry.name, entry.reason),
      agent_recovery_prompt: `If replacing the core check "${entry.name}" was intended, nothing to do — this is a notice, not a failure. If it was not, remove or rename that \`checks\` entry in vinaya.config.json so the core check runs again.`
    }))
}

/**
 * A finding's words as the summary prints them. A message can carry line breaks
 * from a file name, and GitHub reads a log line that starts with `::`, or holds
 * `##[`, as a command to the runner. Both are broken apart on every line, and
 * later lines are indented under the first. The JSON line keeps the message.
 */
function printable(message: string): string {
  return message
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/^(\s*):(?=:)/, '$1\\:').replaceAll('##[', '#\\#['))
    .join('\n    ')
}

export async function checkCommand(args: string[]): Promise<void> {
  const jsonOutput = args.includes('--json')
  const diffOnly = args.includes('--diff-only')
  const localOnly = args.includes('--local')
  const skipFull = args.includes('--skip-full')
  const requestedParallel = parseParallel(args)
  const allRequested = args.includes('--all')
  const planRequested = args.includes('--plan')
  const positional = args.filter((a) => !a.startsWith('--'))
  const requestedName = positional[0]

  const configResult = checkedCheckoutSettings()
  const { result, refusals } = resolveForRun(configResult)

  if (planRequested) {
    const configFilePath = configPath()
    const rolePlan = await buildRolePlan(
      configFilePath ? dirname(configFilePath) : null,
      configResult.ok ? (configResult.settings.get('roles') as VinayaConfig['roles']) : undefined
    )
    // Which writing rules each prose check runs, from the same rule set the
    // checks resolve; unavailable when the configuration did not load.
    const proseRules = proseRulesPlanSection(
      new Map(result.resolved.map((entry) => [entry.name, entry.state])),
      configResult.ok ? (configResult.settings.get('proseGates.rules') as ProseRulesSetting) : null,
      configResult.ok ? (configResult.settings.get('decisionRecords.path') as string | undefined) : undefined
    )
    if (jsonOutput) {
      process.stdout.write(`${JSON.stringify(renderPlanJson(result, rolePlan, proseRules.plan), null, 2)}\n`)
    } else {
      process.stdout.write(`${renderPlanTable(result)}\n\n${renderRolesTable(rolePlan)}\n\n${proseRules.text}\n`)
    }
    const roleFailureCount = rolePlan.available ? rolePlan.failures.length : 0
    process.exitCode = result.failures.length > 0 || roleFailureCount > 0 ? 1 : 0
    return
  }

  if (!allRequested && !requestedName) {
    console.error(
      'Usage: vinaya-check <name> | --all | --plan [--json] [--diff-only] [--local] [--skip-full] [--parallel[=n]]'
    )
    process.exitCode = 2
    return
  }

  // FAIL_CLOSED — refuse the whole run before a single check is spawned.
  // Not core-only, not best-effort: a partially-applied ruleset that still
  // prints green is the failure this design exists to prevent.
  if (refusals.length > 0) {
    const outcome: CheckOutcome = {
      name: 'config',
      status: 'error',
      exitCode: null,
      errors: refusals,
      durationMs: 0
    }
    for (const e of refusals) emitCheckError(e)
    if (jsonOutput) {
      printJson({ checks: [outcome] })
    } else {
      process.stdout.write(`✗ ${outcome.name}: refused — no checks ran\n`)
      for (const e of refusals) process.stdout.write(`    ${e.severity}: ${printable(e.message)}\n`)
    }
    process.exitCode = 1
    return
  }

  // The resolved set IS the registry: an entry whose key matched a core id
  // replaced that core spec in place (it no longer runs alongside it), and a
  // namespaced entry was appended. Same `ResolveResult` `--plan` just
  // rendered, so what the plan printed is what runs here.
  const allSpecs: CheckSpec[] = result.resolved.map((entry) => entry.spec)

  // Announce every substitution BEFORE the run, on the surface the run
  // itself is read from — see `substitutionNotices`.
  const notices = substitutionNotices(result.resolved)
  for (const notice of notices) emitCheckError(notice)
  if (!jsonOutput) {
    for (const notice of notices) process.stdout.write(`⚠ ${printable(notice.message)}\n`)
  }

  // `--all` omits a check whose own workflow already reports it. Running it
  // twice produces a second conclusion nothing can refresh: `review-gate`'s
  // verdicts arrive as PR comments AFTER a push, and only the dedicated
  // `vinaya-review.yml` is re-run when one lands. Naming the check
  // explicitly still runs it — this narrows `--all`, never the check itself.
  const specsToRun = allRequested ? allSpecs.filter(runsUnderAll) : allSpecs.filter((s) => s.name === requestedName)
  if (!allRequested && specsToRun.length === 0) {
    console.error(`Unknown check: ${requestedName}`)
    process.exitCode = 2
    return
  }

  const changed = diffOnly ? changedFiles() : null

  // A comma-separated list of check names to leave out of THIS run, read from
  // the environment rather than argv: the one caller that needs it (`vinaya pr
  // report`'s Group C) spawns `vinaya check --all` from a Test
  // Plan and must not edit that recorded command text, so it carries the
  // exclusion as `CHECK_EXCLUDE_ENV` instead. Absent/empty for every ordinary
  // invocation — CI, the pre-push hook, a hand-run `vinaya check` — which then
  // pass an empty list and exclude nothing.
  const excludeChecks = (process.env[CHECK_EXCLUDE_ENV] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  // A hook's run behind a live driver writes one progress record per finished check. Resolved here, before any check
  // starts: the resolution spawns `git` and `ps`, which must never run while async check children are running.
  const onCheckComplete = specsToRun.length > 0 ? checkProgressWriter(process.env.VINAYA_HOST, process.cwd()) : null
  const outcomes =
    specsToRun.length > 0
      ? await runChecks(specsToRun, {
          parallel: requestedParallel ?? defaultParallelism(),
          diffOnly,
          changedFiles: changed,
          defaultTimeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
          localOnly,
          skipFull,
          excludeChecks,
          ...(onCheckComplete !== null ? { onCheckComplete } : {})
        })
      : []

  // Findings go to stderr as the contract's JSON lines regardless of which
  // stdout mode (--json envelope or human summary) is chosen below.
  for (const o of outcomes) {
    for (const e of o.errors) emitCheckError(e)
  }

  if (jsonOutput) {
    printJson({ checks: outcomes })
  } else {
    // Appended after the duration, never between name and status, so a reader
    // keyed on `<name>: <status>` still matches an advisory check's line.
    const advisoryNames = new Set(specsToRun.filter((s) => s.advisory).map((s) => s.name))
    for (const o of outcomes) {
      const symbol = o.status === 'pass' ? '✓' : o.status === 'skipped' ? '·' : '✗'
      const statusText = o.skipReason ? `${o.status} (${o.skipReason})` : o.status
      const advisoryMark = advisoryNames.has(o.name) ? ' — advisory' : ''
      process.stdout.write(`${symbol} ${o.name}: ${statusText} (${Math.round(o.durationMs)}ms)${advisoryMark}\n`)
      if (o.status === 'timeout') {
        const limitMs = specsToRun.find((s) => s.name === o.name)?.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS
        process.stdout.write(`    ${noAnswerSentence(limitMs)}\n`)
      }
      for (const e of o.errors) process.stdout.write(`    ${e.severity}: ${printable(e.message)}\n`)
    }
  }

  process.exitCode = isRunFailed(outcomes, specsToRun) ? 1 : 0
}

/**
 * The run's own pass/fail verdict — what becomes `vinaya check --all`'s exit
 * code, and therefore the ONE GitHub check-run conclusion a bundled
 * `scope: 'diff'` run like `test-plan` reports under (they share one CI job;
 * GitHub exposes no per-check granularity inside it — confirmed live against
 * this repo's own `vinaya check --all --diff-only` run).
 *
 * A `principalOwed` check whose every reported error THIS run is
 * `pending: true` is waiting on the Principal, not on this
 * diff, and is excluded — the registry flag names the check, never a name
 * list, and the exclusion applies ONLY to that one cause: a structural
 * failure on the same check (no `pending` errors at all, or a mix of
 * pending/non-pending) still counts, because that half the Developer can
 * actually fix. `test-plan`'s own red still runs and is reported per-check
 * by the caller above; only the run's aggregate verdict is affected — the
 * loop's CI reader (`fetchCiConclusion`) needs no change of its own, since
 * `success`/`neutral`/`skipped` already read as green there, and this
 * function is what decides which of those this run reports. Exported for
 * direct unit coverage rather than only through a spawned end-to-end run.
 */
export function isRunFailed(outcomes: CheckOutcome[], specs: CheckSpec[]): boolean {
  return outcomes.some((o) => {
    if (o.status !== 'fail' && o.status !== 'error' && o.status !== 'timeout') return false
    const spec = specs.find((s) => s.name === o.name)
    if (spec?.principalOwed && o.errors.length > 0 && o.errors.every((e) => e.pending === true)) return false
    return true
  })
}

// Run as a program (`vinaya-check`): started through the shared program entry.
if (isEntryPoint(import.meta.url, 'check')) {
  const { runProgram } = await import('../tools/program-entry.js')
  await runProgram('check', async (argv: string[]) => {
    await checkCommand(argv)
  })
}
