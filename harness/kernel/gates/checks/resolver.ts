/**
 * The checks-side resolver — a pure function, no I/O, no process
 * import (mirrors `contract.ts`'s own "pure contract" discipline).
 *
 * AUTHORITATIVE as of the execution flip: `vinaya check --plan` /
 * `--plan --json` and `vinaya check`'s real execution both resolve through
 * this one function, so what the plan prints IS what runs. The classification
 * logic below (`resolveChecks`, `isValidNamespacedKey`) is unchanged by that
 * flip — only its consumers moved.
 *
 * Reference for the resolution rules: the `checks` rows of
 * `harness/processes/vinaya-strict/integration/config-reference.ts` (the adopter-facing field
 * reference) and the process doctrine's enforcement page's `vinaya check` row. The former
 * pointer here — a Configuration architecture chapter in
 * `apps/vinaya/specs/vinaya-spec.md` — named a path that exists in no
 * checkout of this repo (a review finding).
 */
import type { UntrustedSettings } from '../../config/loader/config-provider.js'
import type { CheckEntry } from '../../config/schema/config-schema'
import type { CheckSpec } from './contract'

export type ResolutionState = 'default' | 'overridden' | 'additive'

export type ResolvedCheck = {
  name: string
  state: ResolutionState
  source: 'core' | 'config'
  spec: CheckSpec
  /** The written reason of an `overridden` entry; absent for every other state. */
  reason?: string
}

/**
 * Which refusal a failure is, so each caller prints the text for that kind and
 * never tells an adopter to rename a check that only needs a reason.
 */
export type ResolverFailureKind = 'bare-key' | 'missing-reason' | 'duplicate' | 'config-load'

export type ResolverFailure = {
  key: string
  kind: ResolverFailureKind
  reason: string
}

export type ResolveResult = {
  resolved: ResolvedCheck[]
  failures: ResolverFailure[]
}

const NAMESPACE_SEGMENT = /^[a-z0-9][a-z0-9-]*$/
const RESERVED_PREFIX = 'vinaya'

/**
 * Exactly one `/`, both segments non-empty and matching `[a-z0-9][a-z0-9-]*`,
 * with `vinaya` reserved as an exact segment match (`vinaya/x` rejected,
 * `vinayatools/x` fine — a startsWith check would wrongly reject the latter).
 */
export function isValidNamespacedKey(key: string): boolean {
  const parts = key.split('/')
  if (parts.length !== 2) return false
  const [prefix, rest] = parts
  if (!prefix || !rest) return false
  if (!NAMESPACE_SEGMENT.test(prefix) || !NAMESPACE_SEGMENT.test(rest)) return false
  if (prefix === RESERVED_PREFIX) return false
  return true
}

/**
 * `resolved = core_registry ⊕ overridden-by-exact-key-match ⊕
 * additive-by-namespace-grammar`. Uniqueness among `core`'s own names is
 * guaranteed by `registry.ts` (15 distinct names) — not re-checked here.
 *
 * Render order is core order, then config's own key-iteration order for
 * additive entries — stable for deterministic table/JSON rendering. This is
 * distinct from "order-independent" classification (spec chapter, Resolution
 * algorithm section): which state a key resolves to never depends on
 * config-file key order, but render order legitimately follows file order.
 */
export function resolveChecks(core: CheckSpec[], settings: UntrustedSettings | undefined): ResolveResult {
  const configChecks = settings?.get('checks') as Record<string, CheckEntry> | undefined
  const resolved: ResolvedCheck[] = core.map((spec) => ({ name: spec.name, state: 'default', source: 'core', spec }))
  const failures: ResolverFailure[] = []

  if (!configChecks) return { resolved, failures }

  const indexByName = new Map(resolved.map((entry, index) => [entry.name, index]))

  for (const [key, entry] of Object.entries(configChecks)) {
    const coreIndex = indexByName.get(key)
    // The reason is the resolver's own field: a check spec holds only what a core check may hold.
    const { reason, ...specFields } = entry
    if (coreIndex !== undefined) {
      if (reason === undefined || reason.trim() === '') {
        // Refused: the core check stays in the set, so the plan still lists it and the refused run never swaps it.
        failures.push({ key, kind: 'missing-reason', reason: 'replaces a core check without a written "reason"' })
        continue
      }
      resolved[coreIndex] = {
        name: key,
        state: 'overridden',
        source: 'config',
        spec: { name: key, ...specFields },
        reason
      }
      continue
    }
    if (isValidNamespacedKey(key)) {
      resolved.push({ name: key, state: 'additive', source: 'config', spec: { name: key, ...specFields } })
      continue
    }
    failures.push({ key, kind: 'bare-key', reason: 'bare key has no "/" and matches no core check id' })
  }

  return { resolved, failures }
}

/**
 * Shared message builders for the two classification classes. Before the
 * execution flip these were `vinaya check`'s own grace-period warnings
 * ("...starting next minor"); the flip demoted them from check output to
 * `vinaya doctor`'s permanent diagnostics and retargeted the wording at the
 * behavior that is now live. They stay HERE, next to the predicates that
 * produce them, so a diagnostic can never describe a classification the
 * resolver no longer makes.
 *
 * A rejected config is refused whole (FAIL_CLOSED, `commands/check.ts`), so
 * `vinaya doctor` is the only surface left that can explain WHY — deleting
 * these would leave a refused config undiagnosable.
 */

/**
 * A config key is adopter-authored, arbitrary-length text these builders
 * interpolate into a `CheckError.message` — emitted as a JSON line for agent
 * consumption and written raw to stdout. Left verbatim, a crafted key can
 * inject instruction-shaped text into an agent's error-handling context or
 * newline-flood a CI log (a security-review finding), so control
 * characters are stripped and the key is truncated before it ever reaches a
 * message. Display only — no classification ever compares against the
 * sanitized form.
 */
const MAX_KEY_DISPLAY_LENGTH = 80

export function sanitizeKeyForDisplay(key: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point.
  const stripped = key.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
  return stripped.length > MAX_KEY_DISPLAY_LENGTH ? `${stripped.slice(0, MAX_KEY_DISPLAY_LENGTH)}…` : stripped
}

const MAX_REASON_DISPLAY_LENGTH = 200

/** An adopter-written reason as one printable line: control characters become spaces, runs of spaces collapse, the length is capped. */
export function sanitizeReasonForDisplay(reason: string): string {
  const isControl = (code: number) =>
    code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029
  const spaced = Array.from(reason, (ch) => (isControl(ch.charCodeAt(0)) ? ' ' : ch)).join('')
  const oneLine = spaced.replace(/ +/g, ' ').trim()
  return oneLine.length > MAX_REASON_DISPLAY_LENGTH ? `${oneLine.slice(0, MAX_REASON_DISPLAY_LENGTH)}…` : oneLine
}

export function overriddenReplacesCoreDiagnostic(name: string, reason?: string): string {
  const base = `check "${sanitizeKeyForDisplay(name)}" shares its name with a core check — it REPLACES that core check. The core check does not run.`
  return reason === undefined ? base : `${base} Reason: ${sanitizeReasonForDisplay(reason)}`
}

/** The refusal for an entry that replaces a core check with no written reason (absent or blank): names the check, the field and the fix. */
export function reasonRequiredDiagnostic(name: string): string {
  const shown = sanitizeKeyForDisplay(name)
  return `check "${shown}" replaces a core check but has no "reason" — it is REFUSED, and \`vinaya-check\` refuses the whole run rather than executing a partial ruleset. Add a non-blank "reason" to the \`checks\` entry "${shown}" in vinaya.config.json, saying why the core check is replaced, e.g. "reason": "this repository gates it in another pipeline".`
}

/**
 * Names the rename requirement in full, because a prefix alone is NOT always
 * enough: the namespaced form is `<yourname>/<id>` with BOTH segments
 * matching `[a-z0-9][a-z0-9-]*`, so a bare name that already breaks that
 * grammar (`my_check`, `QALint`) still breaks it after prefixing and needs a
 * real rename.
 */
export function bareKeyRejectedDiagnostic(key: string): string {
  return `check "${sanitizeKeyForDisplay(key)}" has no namespace and matches no core check — it is REJECTED, and \`vinaya-check\` refuses the whole run rather than executing a partial ruleset. Rename it to "<yourname>/<id>", both segments matching [a-z0-9][a-z0-9-]* — prefixing alone is not enough when the bare name itself breaks that grammar ("my_check", "QALint" need a real rename, not just a prefix).`
}
