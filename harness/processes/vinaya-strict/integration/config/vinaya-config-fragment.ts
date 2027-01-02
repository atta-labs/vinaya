import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { AGENT_VENDORS } from '@harness/kernel/adapters/agents/agent-vendors.js'
import { isSafeRepoRelPath, KERNEL_CHECK_ENTRY_FIELDS } from '@harness/kernel/config/schema/config-schema.js'
import { CustomEventDeclarationsSchema } from '@harness/kernel/log/custom'
import {
  ProductExceptionSchema,
  ProseRulesSchema,
  PublishedProseSchema,
  RepoRelativePathSchema
} from '../../tools/prose-rules-config.js'
import { isExactGeneratedOutputPath } from '../../tools/task-contract/generated-output'

// Vinaya's keys of the configuration file as schemas, the names of its files and the leaves it supplies to the
// kernel's keys. Both the configuration's composition and the settings catalogue read them here, so this file loads
// nothing that runs the factory. Rules that join two keys, and the resolvers, are `vinaya-config-section.ts`'s.

/** Vinaya's machine-wide home folder and the names of its configuration files. */
export const VINAYA_HOME = join(homedir(), '.vinaya')
export const VINAYA_GLOBAL_CONFIG_FILENAME = 'config.json'
export const VINAYA_CONFIG_FILENAME = 'vinaya.config.json'

// The managed-block path spellings `buildInitOps` ever generates.
// `startsWith('.git/')` (lib/ops.ts's runtime discriminator) is a
// case-sensitive prefix test, and `.git` alone (no trailing slash) resolves
// to a real directory rather than a file — both escape it, one via a
// case-insensitive filesystem, one on every filesystem. Rejecting any spelling
// that isn't byte-exactly one of these prefixes at parse time means
// lib/ops.ts's resolvers never see a bad `blocks[].path`.
//
// `.claude/hooks/` is the fourth: the Claude Code Stop-hook script
// (`claude-stop-hook-emitter.ts`) is a marker-delimited managed block exactly
// like the three git-hook directories, just never `.git/`-prefixed.
export const CANONICAL_HOOK_BLOCK_PREFIXES = ['.git/', '.husky/', '.vinaya/hooks/', '.claude/hooks/'] as const

// A name of at least two labels whose last one starts with a letter: so no IP address, however written, and no bare
// local name. No scheme, port, path, user name or wildcard has a character this allows.
const HOST_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const EXACT_HOST = new RegExp(`^(?:${HOST_LABEL}\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$`, 'i')
/** The endings that name this machine or its local network. */
const LOCAL_HOST_SUFFIXES = ['.local', '.localhost', '.localdomain', '.internal', '.lan', '.home.arpa']

/** One entry of `agentPackageServers`: the exact host name of a package server. */
const PackageServerHostSchema = z.string().superRefine((host, context) => {
  const named = host.toLowerCase()
  if (host.length <= 253 && EXACT_HOST.test(host) && !LOCAL_HOST_SUFFIXES.some((end) => named.endsWith(end))) return
  context.addIssue({
    code: z.ZodIssueCode.custom,
    message: `agentPackageServers: ${JSON.stringify(host)} is not an exact host name. Write only the name, such as "pypi.org": no wildcard, scheme, port, path or user name, no IP address and no local name.`
  })
})

// Same no-privileged-field discipline as every check field: an adopter's own
// custom check whose failure only their own equivalent of the Principal can
// clear declares this exactly like `test-plan` does in the core registry — see
// `CheckSpec.principalOwed`'s doc comment for the exclusion semantics this
// unlocks. Placed after `ownWorkflow` in every check entry.
export const VINAYA_CHECK_ENTRY_FIELDS = {
  principalOwed: z.literal(true).optional()
}

// `roles`: per-role override and additive-role registration, keyed by
// config key. `contract` is PATH-ONLY, resolved relative to this config
// file's own directory — a slash-free value (e.g. `"developer.md"`) is
// rejected at load, so the field can never be confused for a bare role id
// or a shell command the way `checks.run` legitimately can be. The
// resolver (`src/roles/resolver.ts`) does the override-vs-additive
// classification and structural contract validation; this schema only
// proves the shape is a path.
const RoleEntrySchema = z.object({
  contract: z.string().refine((p) => p.includes('/'), {
    message: 'must be a path (contain at least one "/"), not a bare filename'
  })
})
export type RoleEntry = z.infer<typeof RoleEntrySchema>

// The upper bound the `report` key's own `superRefine` enforces on
// `report.commandTimeoutMs` — 1 hour. A misconfigured value above this could
// otherwise leave `pr report`'s evidence runner hanging on a stuck
// subprocess for arbitrarily long (a security ruling).
const MAX_REPORT_COMMAND_TIMEOUT_MS = 3_600_000

// briefSchema: the config-defined brief schema
// the forge-write commands validate a body against. WHICH sections a `pr`/
// `issue` body must carry is expressed HERE, never hardcoded in the command
// code — this repo's required-section set is just one instance (one
// derivation, N consumers). Declarative only: a section is either a named
// battle-tested built-in (backed by an `@attalabs/process-vinaya` validator) or a
// generic heading/field/phrase matcher an adopter authors for their own
// required sections. No conditional grammar (no if/unless/except) —
// any diff-conditionality (lock-ack, premise coverage) lives inside the
// built-in validator's code, never in this config.
export const BRIEF_BUILTINS = [
  'tier',
  'testPlan',
  'testPlanExclusivity',
  'principalPlaceholder',
  'surfaceMap',
  'docUpdateList',
  'worktreeStep0',
  'stopConditions',
  'autonomyClause',
  'project',
  'for',
  'closesN',
  'premiseCoverage',
  'issueRationale',
  'objectives',
  'briefSections',
  'milestoneShape'
] as const
export type BriefBuiltin = (typeof BRIEF_BUILTINS)[number]

// A single required section. Discriminated by which key is present:
//   { "builtin": "tier" }             — run the named process-package validator
//   { "heading": "Rollback Plan" }    — require a matching `## …` heading
//   { "field": "Ticket" }             — require a `Ticket:` header field
//   { "phrase": "signed-off-by" }     — require a literal phrase anywhere
// `name` is an optional human label for the custom-matcher forms.
const BriefSectionSchema = z.union([
  z.object({ builtin: z.enum(BRIEF_BUILTINS) }),
  z.object({ heading: z.string().min(1), name: z.string().optional() }),
  z.object({ field: z.string().min(1), name: z.string().optional() }),
  z.object({ phrase: z.string().min(1), name: z.string().optional() })
])
export type BriefSection = z.infer<typeof BriefSectionSchema>

const BriefSchemaSchema = z.object({
  pr: z.object({ sections: z.array(BriefSectionSchema) }).optional(),
  issue: z.object({ sections: z.array(BriefSectionSchema) }).optional(),
  // Same shape as pr/issue — an adopter's required sections for `vinaya
  // milestone create` bodies. `checkMilestoneShape`'s own goal/Release:/
  // intents refusal is unconditional (called directly by the command, not
  // config-gated, mirroring the Issue-only A/B/D content gate) — this key
  // only lets an adopter layer their own custom `heading`/`field`/`phrase`
  // sections on top, or opt into the `milestoneShape` builtin explicitly.
  milestone: z.object({ sections: z.array(BriefSectionSchema) }).optional(),
  // Builtins this adopter has DELIBERATELY dropped, by builtin name
  // (`closesN`, `tier`, …). Purely a silencer for `vinaya doctor`'s
  // brief-schema divergence report — it grants nothing and gates nothing, so
  // acking a builtin that is still present in `sections` changes no
  // behaviour anywhere. `briefSchema` is adopter-owned and `upgrade` never
  // rewrites it, which is correct; before this key existed, that ownership
  // also meant a dropped builtin was permanently invisible. The report
  // makes the divergence visible; this makes a considered choice quiet while
  // an accidental one keeps surfacing.
  ack: z.array(z.enum(BRIEF_BUILTINS)).optional()
})
export type BriefSchema = z.infer<typeof BriefSchemaSchema>

// `projects`: a config-native home for project metadata, alongside (not
// instead of) `.vinaya/projects.md` (`registry-write.ts`'s `PROJECTS_REGISTRY_PATH`).
// `init product <name>` appends an entry here at the same time it appends the
// registry row — see `registry-write.ts`'s `planConfigProjectEntry`/
// `applyConfigProjectEntry`, the config-side sibling of `planRegistryRow`/
// `applyRegistryRow`. Minimal metadata only, matching the config grammar's
// declarative discipline: `name` identifies the entry (dedup key, mirrors the
// registry row's own `Project` column); `description`/`path` are optional
// display metadata. Never load-bearing for enforcement — no gate or resolver
// reads this key, exactly like the registry file it sits beside.
const ProjectEntrySchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1).optional(),
  path: z.string().min(1).optional()
})
export type ProjectEntry = z.infer<typeof ProjectEntrySchema>

/** A parsed `tokens.collect` declaration — see `tokens.collect`'s own schema comment. */
export type TokensCollectDeclaration = { interpreter: string; script: string }

/**
 * Parses a `tokens.collect` string into its two required parts, or `null`
 * if the string is not shaped that way. Deliberately RIGID, not a shell
 * tokenizer: exactly one interpreter token, one script-path token, nothing
 * else — no flags, no quoting, no `&&`/`|`/`;`, no extra arguments. This is
 * what makes the content-pinning fix (`tokens.collect trust cache`,
 * below) rigorous rather than heuristic: there is exactly one file this
 * declaration can ever mean, identified by parsing alone, never by
 * guessing which whitespace-delimited token of an otherwise-arbitrary
 * shell string "looks like a path" (a security-review finding —
 * that guessing was the earlier design this one replaces).
 *
 * The script segment must additionally satisfy `isSafeRepoRelPath` — no
 * absolute path, no `..` segment — since it is later resolved relative to
 * this repo-local config file's own directory, exactly like
 * `RoleEntrySchema.contract`'s resolution.
 */
export function parseTokensCollectDeclaration(value: string): TokensCollectDeclaration | null {
  const m = value.trim().match(/^(\S+)\s+(\S+)$/)
  if (!m) return null
  const [, interpreter, script] = m as [string, string, string]
  if (!isSafeRepoRelPath(script)) return null
  return { interpreter, script }
}

/** One exact repository-relative file path a built-in generator may write: no glob, traversal, absolute or backslash form. */
const GeneratedOutputPathSchema = z
  .string()
  .refine(
    isExactGeneratedOutputPath,
    'an exact repository-relative file path with no glob, `..`, absolute or backslash form'
  )

const RiskyChangeSchema = z.object({
  name: z.string().trim().min(1),
  paths: z
    .array(
      z.string().refine((path) => {
        const parts = path.replace(/\/$/, '').split('/')
        return (
          path.trim() !== '' &&
          !path.startsWith('!') &&
          !path.includes('\0') &&
          parts.every((part) => part !== '' && part !== '.' && part !== '..')
        )
      }, 'Expected a repository-relative file, folder or pattern')
    )
    .min(1),
  person: z
    .string()
    .max(39)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/i, 'Expected a GitHub login')
})

export type RiskyChange = z.infer<typeof RiskyChangeSchema>

/** Vinaya's top-level keys, each the schema the composed configuration places under it. */
export const VINAYA_CONFIG_FRAGMENT = {
  roles: z.record(z.string(), RoleEntrySchema).optional(),
  briefSchema: BriefSchemaSchema.optional(),
  // GitHub logins trusted as this repo's own principals for review-gate
  // verdict-author verification and actor-verified waiver labels
  // (`vinaya/waiver:docs`, `vinaya/waiver:review`). There is no built-in
  // default: without it every Principal-deciding check and command refuses
  // (`resolveTrustedPrincipals`). Repo-local only, same as `checks` — stripped from a global config below, since who
  // counts as a trusted approver must come from the reviewed, committed
  // per-repo file, never a machine-wide personal config.
  principals: z.array(z.string()).min(1).optional(),
  // The GitHub login expected to author this repo's Changesets release PR
  // (`changeset-release/main`) — overrides `DEFAULT_RELEASE_ACTOR`
  // (`github-actions[bot]`, the stock `changesets/action` + ambient
  // `GITHUB_TOKEN` identity) when this repo opens release PRs some other
  // way, e.g. a custom PAT (`RELEASE_TOKEN`) whose owner is a real user
  // login, not a bot. Same trust class as `principals` — repo-local only,
  // resolved via the same server-side trust-anchor read
  // (`resolveReleaseActor` + `loadTrustAnchorConfig`), never from local git
  // or an env var: this value gates the Changesets-release exemption on
  // `body-bare-digits`, a merge-authority decision.
  releaseActor: z.string().min(1).optional(),
  // Adopter-declared token-usage collection for `vinaya tokens`
  // (`harness/processes/vinaya-strict/doctrine/tranche-model.md` §12 layer 2), for a non-Claude-Code host —
  // whose stdout must be a JSON object shaped `{ inputTokens, outputTokens,
  // cacheCreationInputTokens, cacheReadInputTokens, model }` — the
  // `TranscriptSummary` seam flattened to JSON. Absent, `vinaya tokens`
  // falls back to the shipped Claude Code transcript adapter unchanged —
  // this key is a pure ADDITION of a second route, never a replacement of
  // the first, and the shipped adapter is never removed when this key is
  // present.
  //
  // This is an opt-in collection route, not a capability declaration:
  // `resolveMeteringCapability`'s probe stays host-identity-blind exactly as
  // ruled (Principal, 2026-08-28) — there is no `tokens.metering` key, and
  // this key is read only inside `vinaya tokens`'s own command path, never
  // consulted by the probe `vinaya doctor`/`vinaya upgrade` call.
  //
  // Read from the repo-root config only, same trust class as `checks` and
  // `principals`: a value that decides what runs on this turn must come
  // from the reviewed, committed per-repo file, never a machine-wide
  // personal config — stripped from a global config below with a loud
  // warning, never resolved.
  //
  // GRAMMAR: exactly
  // `"<interpreter> <repo-relative-script-path>"` — two whitespace-
  // delimited tokens, nothing else. `parseTokensCollectDeclaration`
  // (above) is the one parser; no flags, no shell syntax (`&&`/`|`/`;`),
  // no quoting are ever part of this grammar, and the script segment must
  // satisfy `isSafeRepoRelPath`. This is deliberately RIGID, replacing an
  // earlier, more permissive "any shell command" shape that
  // security review found real holes in:
  //   - An arbitrary shell command ran with no printed trace at
  //     all. Fixed: `vinaya tokens` prints the exact command to stderr
  //     immediately before every run (`tokens.ts`) — an audit trail, never
  //     a gate on its own.
  //   - A printed trace is not a gate — nothing stopped a
  //     malicious or mistaken value from running the first time anyone ran
  //     `vinaya tokens`. Fixed: `vinaya tokens` REFUSES to run at all until
  //     a human has explicitly approved it, per exact declaration, per
  //     repo, per machine, via `vinaya tokens --trust-collect`
  //     (`tokens.collect trust cache`, below).
  //   - Approval bound to the command STRING alone,
  //     never to the CONTENT of the script it invoked — editing only the
  //     script, never this config, executed the new content silently on
  //     the next run. Closed by narrowing the grammar itself (this
  //     comment): the interpreter/script split is exact, never heuristic,
  //     so the ONE file a declaration can mean is always identifiable, and
  //     trust now pins that file's content (a real `git hash-object` blob
  //     hash) alongside the declaration. Spawned via `execFile` — never a
  //     shell — closing the earlier "shell interpretation" surface as a
  //     side effect of the narrower grammar, not a separate fix.
  tokens: z
    .object({
      collect: z
        .string()
        .min(1)
        .refine((v) => parseTokensCollectDeclaration(v) !== null, {
          message:
            'tokens.collect must be exactly "<interpreter> <repo-relative-script-path>" — two whitespace-separated tokens, no flags, no shell syntax, no quoting'
        })
    })
    .optional(),
  // The sanctioned "I need one more blast-radius collision domain" path —
  // the legacy static packages file is retired, zero backward
  // compatibility, so this is now the ONLY way to declare one beyond
  // derivation. `checkBlastRadiusScope`'s domain list
  // (`harness/processes/vinaya-strict/tools/task-contract/forge/forge-write.ts`'s `readSharedPackages`, mirroring
  // `harness/processes/vinaya-strict/thinking/planner/tools/open-issue.ts`'s own) is live-derived from
  // `package.json` workspaces plus a built-in cross-cutting default set
  // (lockfile, monorepo config, CI, git hooks); an adopter who needs a
  // domain beyond those (a `migrations/` folder, a codegen output dir)
  // declares it here.
  blastRadius: z.object({ extraDomains: z.array(z.string()).optional() }).optional(),
  // De-hardcodes `reader-resolvable-prose`/`retired-vocabulary`'s repo-specific
  // inputs — the two prose/vocabulary core checks read
  // this key at check-run time (`check-reader-resolvable-prose.ts`,
  // `check-retired-vocabulary.ts`), never at generation time, so editing it
  // takes effect on the very next `vinaya check` with no `upgrade` needed.
  // Every field is optional and additive: an adopter who sets nothing gets
  // this repo's own defaults (the doctrine map's source paths under `harness/processes/vinaya-strict`, a
  // dormant reader-facing sweep, `legacySlugDir` derived from `doctrineRoot`).
  proseGates: z
    .object({
      // The doctrine directory these checks sweep in full (`ships` class) —
      // the doctrine map's source paths under `harness/processes/vinaya-strict` by default. An adopter
      // who names their installed doctrine tree differently sets this once;
      // both checks read it the same way.
      doctrineRoot: z.string().min(1).optional(),
      // The reader-facing surface's path prefix and filename suffix — e.g.
      // `apps/web/src/app` and `/page.tsx`. BOTH must be set together for the
      // reader-facing sweep to run at all; either absent (the default) is a
      // declared no-op, matching this repo's own `READER_FACING_ROOT: null`
      // (no public site here to sweep), not a silent gap.
      readerFacingPrefix: z.string().min(1).optional(),
      readerFacingSuffix: z.string().min(1).optional(),
      // The archived-tranche directory `checkUnresolvableReferences`'s
      // legacy-slug list is derived from (filenames, not content). Defaults
      // to `<doctrineRoot>/tranches/completed`; absent-on-disk degrades to
      // an explicitly dormant legacy-slug class, never an error.
      legacySlugDir: z.string().min(1).optional(),
      // The source-comment class — scans `.ts` comment lines
      // under these directory roots for a tranche-slug or forge-number
      // citation. Unset entirely (the default) leaves the class dormant, the
      // same "declared no-op, not a silent gap" discipline `readerFacingPrefix`/
      // `readerFacingSuffix` use above. Each entry is a repo-relative
      // directory (or file) path swept recursively for `.ts` files — a
      // prefix, like `PRODUCT_SLUG_SCOPE`, not a shell glob pattern, despite
      // the field's name (chosen to match the brief's own vocabulary for
      // this key).
      sourceComments: z
        .object({
          globs: z.array(z.string().min(1)).optional(),
          // Exact repo-relative file paths to skip entirely — a test fixture
          // that deliberately pins a historical tranche name or forge number
          // in a comment, where rewriting the citation away would break the
          // thing the fixture exists to prove.
          allowlist: z.array(z.string().min(1)).optional(),
          // `'warning'` (the default) reports without failing the run —
          // the rollout precedent every class in this file follows. `'error'`
          // makes a reportable finding fail the check's exit code, same as
          // the `product` class always has.
          severity: z.enum(['warning', 'error']).optional()
        })
        .optional(),
      // Exact repo-relative paths skipped entirely by the spec class below:
      // stock already failing the day this sweep was extended to specs,
      // listed here so the sweep can turn blocking on day one without
      // failing every open PR against the existing backlog. Shrinks as each
      // spec's prose is rewritten to state its facts plainly instead of
      // citing a tranche, an Issue, or a document outside this repository.
      // Exempts a path the defaults below brought in exactly as it exempts
      // one under an app's own `specs/**`.
      //
      // Two forms. An array exempts each listed file entirely. An object maps
      // each listed file to the most spec-class findings it may carry: above
      // its number the file fails, at or below it passes, so a listed file
      // can no longer gain a citation and its number only goes down.
      specGrandfather: z
        .union([z.array(z.string().min(1)), z.record(z.string().min(1), z.number().int().min(0))])
        .optional(),
      // Repo-relative files or folders ADDED to the spec class, on top of
      // the defaults every repository gets with no configuration at all: a
      // root `SPEC.md`, a root `CONTEXT.md`, every `.md` under `docs/adr/`,
      // and every `apps/<app>/specs/**/*.md`. A folder entry is swept
      // recursively for `.md` files; a file entry names that one file.
      // `README.md` is never a default and should not be added lightly — the
      // tranche-slug pattern the class runs matches an ordinary stack badge.
      //
      // An entry names a path inside THIS repository, so one that reaches
      // outside it — absolute, or climbing through `..` — is refused here
      // rather than resolved: the class would otherwise read a file this
      // repository does not own and quote its text in a finding. A trailing
      // slash or a leading `./` is accepted and normalized, since both spell
      // a path this repository does own.
      specPaths: z.array(RepoRelativePathSchema).optional(),
      // The product class's file set — repository-relative files or folders
      // under which a tranche-slug citation in product code blocks. Replaces
      // `PRODUCT_SLUG_SCOPE` (this repository's CLI source, workflows,
      // `.vinaya` and the two package READMEs) when set; never added to it.
      productPaths: z.array(RepoRelativePathSchema).optional(),
      // What the product class leaves alone: a file, folder or path pattern,
      // or one cited text, each with its reason. The other classes ignore it.
      productExceptions: z.array(ProductExceptionSchema).optional(),
      // The published pass (the documentation gate's C7) — see
      // `PublishedProseSchema`.
      published: PublishedProseSchema.optional(),
      // The writing rules both prose checks run: `exempt` (paths no rule
      // reads), `defaults` (per default rule id, `"off"` or a partial
      // override of scopes, severity or exempt) and `custom` (rules a
      // repository writes itself). Validated in full at load, every refusal
      // naming its key — see `prose-rules-config.ts`. Read at check-run time
      // like every key here, so an edit takes effect on the next run.
      rules: ProseRulesSchema.optional()
    })
    .optional(),
  // Config-native project metadata — see the `ProjectEntrySchema` comment
  // above. Additive-only; absent entirely for a single-project repo.
  projects: z.array(ProjectEntrySchema).optional(),
  // `vinaya dispatch <role> --agent <vendor>` (`harness/processes/vinaya-strict/loops/dev-review/dispatch/dispatch.ts`).
  // `timeoutMs` is the Developer wall-time ceiling before `dispatchRole`
  // sends `SIGTERM` (then `SIGKILL`) to the child; absent defaults to four
  // hours (`DEFAULT_TIMEOUT_MS` in `dispatch.ts`). `reviewerTimeoutMs` is the
  // corresponding ceiling for code-reviewer and security dispatches; absent
  // defaults to twenty minutes (`DEFAULT_REVIEWER_TIMEOUT_MS`).
  // `agent` is a default vendor the CLI's own `--agent` flag overrides, for a
  // repo that always dispatches the same vendor.
  //
  // The three vendor names are duplicated here as a literal enum rather than
  // imported from `./dispatch.js`'s `AGENT_VENDOR_NAMES`: `dispatch.ts`
  // itself calls `loadConfig()` (this file) to resolve `dispatch.timeoutMs`,
  // so importing the other direction would make the two files circular. The
  // list is fixed at three and reviewed alongside any change to
  // `dispatch.ts`'s own `AgentVendor` union, which stays the source of truth
  // for the type.
  // `killGraceMs`: the window between the SIGTERM sent
  // at `timeoutMs` and the SIGKILL escalation that follows it — absent
  // defaults to five seconds (`SIGKILL_GRACE_MS` in `dispatch.ts`). Exists
  // so a test proving the SIGTERM-then-SIGKILL escalation itself happens
  // does not have to pay the real production grace window to observe it: a
  // test config can set this to a few milliseconds and assert the same
  // behavior in a fraction of the wall time, without faking the process
  // signalling it exercises.
  dispatch: z
    .object({
      timeoutMs: z.number().int().positive().optional(),
      reviewerTimeoutMs: z.number().int().positive().optional(),
      killGraceMs: z.number().int().positive().optional(),
      agent: z.enum(['claude', 'codex']).optional()
    })
    .optional(),
  batch: z
    .object({
      maxCapacity: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
    })
    .optional(),
  // Whether a batch merges a ready task's pull request itself. Absent means off. Same trust class as
  // `principals` and `releaseActor`: a merge decision, so it is read only through `loadTrustAnchorConfig` (the
  // default branch) and never from the checkout, which would let a pull request turn it on for itself.
  factoryMode: z.boolean().optional(),
  // Whether `vinaya vibe ship` merges its own pull request, under the merge step's conditions. Absent means off. The
  // trust class of `factoryMode`: read only from the default branch, so a shipped branch cannot turn it on for itself.
  vibeAutoMerge: z.boolean().optional(),
  // Setting names no personal file may change, written as in the file; a group's name covers every setting in it.
  // Whether each name is a setting is checked over the whole composed schema (`compose.ts`). It counts only as the
  // default branch holds it, so it is read only through `loadTrustAnchorConfig`.
  hardSettings: z.array(z.string(), { invalid_type_error: 'hardSettings: must be a list of setting names' }).optional(),
  riskyChanges: z.array(RiskyChangeSchema).optional(),
  // What a publication does with a non-protected path outside the task's Surface after a non-scope ruling
  // continued the run: `refuse` stops it, `record` publishes it and marks it in the beyond-Surface block. Absent
  // means `refuse`. A scope decision, so it is read only through `loadTrustAnchorConfig` (the default branch).
  scopeBoundary: z.enum(['refuse', 'record']).optional(),
  // Whether a role that runs commands may listen on this machine's ports and connect to them. Absent means off.
  // It widens what an agent reaches, so it is read only through `loadTrustAnchorConfig` (the default branch).
  agentLocalPorts: z.boolean().optional(),
  // Package servers a role that runs commands may reach beside its own hosts, as exact host names. It widens what
  // an agent reaches, so it is read only through `loadTrustAnchorConfig` (the default branch).
  agentPackageServers: z.array(PackageServerHostSchema).optional(),
  // Which severities block is repository policy — two separate thresholds,
  // one per review role's own ordered
  // severity scale (`@attalabs/process-vinaya`'s `CODE_REVIEW_SEVERITY_ORDER`/
  // `SECURITY_SEVERITY_ORDER`). Typed as a bare string here, deliberately NOT
  // `z.enum(...)`: a `z.enum` failure fails the WHOLE config's schema parse,
  // which both `loadConfig`/`loadTrustAnchorConfig` turn into a `null`
  // (each with a one-line warning, but every other field falls back too) —
  // the opposite of this field's own contract. `resolveReviewPolicy`
  // (below) is where an unknown value actually refuses, so a typo here is a
  // review-policy-specific refusal, never a whole-config fallback to
  // defaults. Same trust class as `principals` —
  // read only via `loadTrustAnchorConfig` (the default branch), never the PR
  // checkout, so a change cannot lower its own threshold.
  reviewPolicy: z
    .object({
      codeReviewThreshold: z.string().min(1).optional(),
      securityThreshold: z.string().min(1).optional(),
      // Same deliberately-loose typing as the two thresholds
      // above, for the same reason: a `z.number().int().positive()` failure
      // here would fail the WHOLE config's schema parse (a one-line warning,
      // then every field falls back to defaults) rather than this field's
      // own loud refusal in `resolveReviewPolicy`, below.
      maxRounds: z.number().optional(),
      // Same deliberately-loose typing, same reason as the fields above: a
      // schema-level refusal here would fail the WHOLE config's parse rather
      // than this field's own loud refusal in `resolveReviewPolicy`.
      maxTaskMinutes: z.number().optional(),
      // Same deliberately-loose typing, same reason: the positive-integer
      // refusal lives in `resolveReviewPolicy`.
      readyPushTimeoutMinutes: z.number().optional()
    })
    .optional(),
  // The agent-configuration security scanner the review loop runs before the
  // security pass. `command` is the scanner as an argv
  // list — its first element the executable, the rest its arguments, a pinned
  // version included in the args (`["npx", "--yes", "ecc-agentshield@1.6.0",
  // "scan"]`). The loop appends the directory to scan (the head-verified
  // candidate copy) as a final argument and runs it once per round, ONLY when
  // the pull request touches agent configuration (`.claude/**`, `.mcp.json`,
  // `.agents/**`, `.codex/**` — fixed in code, never configurable), with a constructed
  // environment carrying no forge credential, a time limit and an output cap.
  // Absent, the security pass is told no scanner is configured and the round
  // proceeds unchanged — never a pause. Read, like `reviewPolicy`/`principals`,
  // only from the default-branch trust anchor (`resolveSecurityScanCommand` +
  // `loadTrustAnchorConfig`), never the pull request's own checkout: the key
  // names a subprocess that runs in the driver's environment, so a pull request
  // must not be able to choose it in its own diff.
  securityScan: z
    .object({
      command: z.array(z.string().min(1)).min(1)
    })
    .optional(),
  // The five Issue/PR gate cutovers — one Issue/PR number per gate below
  // which that gate is grandfathered (an older Issue/PR passes
  // unconditionally). These were hardcoded constants in `@attalabs/process-vinaya`
  // (`OBJECTIVES_SINCE_ISSUE` etc.); they are now this optional key so a
  // repository can set its own, and — crucially — an ABSENT key means NO
  // cutover: `resolveGateCutovers` resolves every field to `null`, and each
  // pure gate then applies to every Issue/PR from number 1 (a new repository's
  // Issue 1 is refused without `## Objectives` exactly as a high-numbered
  // Issue is, O1). Only a repository whose Issues/PRs predate a gate sets these
  // — this monorepo does, restating its own historical numbers so its older
  // Issues and pull requests are judged exactly as before (O2). Every field is
  // an optional non-negative integer; an omitted field within the block is
  // itself "no cutover" for that one gate. Read from the working-tree config
  // (`loadConfig`/`loadConfigChecked`), not the trust anchor: the value must be
  // present on THIS branch for the transition to work (the default branch does
  // not carry the key until this merges), and it is the same reviewed-committed
  // trust class the source constants it replaces already had, never a
  // merge-authority decision like `principals`/`reviewPolicy`.
  gateCutovers: z
    .object({
      objectivesSinceIssue: z.number().int().nonnegative().optional(),
      briefSectionsSinceIssue: z.number().int().nonnegative().optional(),
      documentationSinceIssue: z.number().int().nonnegative().optional(),
      briefRulesSincePr: z.number().int().nonnegative().optional(),
      agentBoxesRefusedSincePr: z.number().int().nonnegative().optional()
    })
    .optional(),
  // Plan-time policy. `collisionThreshold` is how many files two open tasks
  // may share before the one being written must declare a `Conflicts-with`
  // edge on the other: at or above it the write is refused, under it the
  // overlap is printed as a warning and both tasks run in parallel. The
  // asymmetry is the whole point — a merge conflict over one or two files
  // costs minutes, serializing a task costs a whole dispatch — so the default
  // (`DEFAULT_COLLISION_THRESHOLD`, three files) is deliberately permissive,
  // and `0` turns the refusal off entirely, leaving only the warning. Read
  // from the working-tree config like `gateCutovers`, and for the same
  // reason: it is adopter policy of the reviewed-committed trust class, never
  // a merge-authority decision like `principals`/`reviewPolicy`.
  planning: z
    .object({
      collisionThreshold: z.number().int().nonnegative().optional(),
      reviewRoundLimit: z.number().int().positive().optional(),
      reviewAgent: z.enum(['same', 'different']).optional(),
      // The model of a plan review round, per agent. Strict: an unknown agent
      // is refused rather than dropped and left unused in silence.
      reviewModel: z
        .object({ claude: z.string().trim().min(1).optional(), codex: z.string().trim().min(1).optional() })
        .strict()
        .optional(),
      autoApprove: z.boolean().optional()
    })
    .optional(),
  // The pre-push hook's test-file selector (`lib/test-selector.ts`) chooses
  // what to run by import-graph reachability from the diff — a rule whose
  // own INPUT is the repository itself (scans `.github/workflows`, walks
  // `package.json` exec bits, re-derives the changeset/CI-shard manifests)
  // is never reached by that graph; nothing imports it, so it never ran at
  // push time at all. `alwaysRun` names test files (glob, matched
  // against the repo-root-relative path) that run on every push regardless
  // of reachability — additive only, on top of whatever the import graph
  // already selects, never a narrowing of it.
  //
  // `readyTests` opts a self-hosting repository's version-2 ready push, and
  // the driver-owned repair pushes on its own open pull request, into
  // required-CI testing: those pushes keep every cheap local gate and defer
  // the selected test suite to the named required check on the approved
  // head. Read from the default branch only (`pre-push-ready-policy.ts`);
  // absent means local tests. The one supported pair is this repository's
  // own CI workflow and its aggregate check — any other value is refused
  // rather than read as an adopter CI protocol.
  //
  // `requiredCi` names the required current-head check a version-2 run's
  // publication owes whether its selected tests ran locally or were deferred:
  // test execution policy (`readyTests`) never removes it. Read from the
  // default branch only, like `readyTests`; the same one supported pair. An
  // existing `readyTests` opt-in supplies it when this field is absent, and a
  // differing pair in both is refused. Absent with no opt-in, nothing extra is
  // owed.
  //
  // `roundTests: "change"` chooses the smaller test plan for a review round
  // (the change's own tests and the listed rule tests); absent leaves a round
  // as it is. The rest then run only in the required check, so it is refused
  // without `readyTests` (`roundTestsNeedReadyTests`). The CI base guard reads
  // it from the base commit and runs every test while it is set.
  //
  // `advisoryWorkflows` lists workflow files (under `.github/workflows/`)
  // whose runs never hold a review-loop run: the loop's CI read counts none of
  // their check runs or workflow runs, so one that fails, is cancelled or never
  // gets a runner neither sends the Developer back nor reads the head red. Read
  // from the default branch only. Absent means no advisory workflow. It does
  // not touch the strict required check: a workflow named by `requiredCi` is
  // still read.
  prePush: z
    .object({
      alwaysRun: z.array(z.string()).optional(),
      readyTests: z
        .object({
          mode: z.literal('ci'),
          workflow: z.literal('.github/workflows/ci.yml'),
          check: z.literal('Vinaya CI')
        })
        .strict()
        .optional(),
      requiredCi: z
        .object({
          workflow: z.literal('.github/workflows/ci.yml'),
          check: z.literal('Vinaya CI')
        })
        .strict()
        .optional(),
      roundTests: z.literal('change').optional(),
      advisoryWorkflows: z
        .array(
          z.string().regex(/^\.github\/workflows\/[^/\s]+\.ya?ml$/, 'a workflow file path under .github/workflows/')
        )
        .optional()
    })
    .optional(),
  // The evidence runner's (`vinaya pr report`'s Group C) per-`[agent]`-command
  // subprocess budget — replaces the runner's own prior hardcoded
  // `AGENT_COMMAND_TIMEOUT_MS` constant (30 seconds, far too small for a real
  // Test Plan command — a production build, a booted app, an end-to-end
  // check) with adopter policy. Absent defaults to `900000` (15 minutes,
  // `DEFAULT_COMMAND_TIMEOUT_MS` in `commands/pr-report.ts`). Capped by the
  // `superRefine` below at `3600000` (1 hour) so a misconfigured value cannot
  // leave `pr report` hanging on a stuck subprocess for arbitrarily long
  // (a security ruling) — checked there, not inline on the
  // field itself, so this field's own type stays exactly what it always was.
  report: z
    .object({
      commandTimeoutMs: z.number().int().positive().optional()
    })
    .superRefine((report, ctx) => {
      const commandTimeoutMs = report.commandTimeoutMs
      if (commandTimeoutMs !== undefined && commandTimeoutMs > MAX_REPORT_COMMAND_TIMEOUT_MS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['commandTimeoutMs'],
          message: 'must be at most 3600000 (1 hour)'
        })
      }
    })
    .optional(),
  // Opt-in decision records. `path` is the folder, relative to the
  // repository root, that holds them: `vinaya new adr <title>` writes the
  // next numbered record there and indexes it, the folder joins the writing
  // rules' `spec` scope, and the `decision-record-citation` rule — which runs
  // only while this key is set — bans citing a record by number anywhere
  // outside the folder. Absent, none of that happens. A path outside the
  // repository, or inside the doctrine tree, is refused by the
  // `superRefine` below, naming this key.
  decisionRecords: z
    .object({
      path: RepoRelativePathSchema
    })
    .strict()
    .optional(),
  // The exact repository-relative paths a review-loop run's controller may
  // commit as the output of a built-in deterministic generator, keyed by the
  // generator's identity. A closed list: no glob, no alias, no command. Read
  // from the default branch only, so a pull request that edits it earns no
  // exemption until it has merged.
  generatedOutputs: z
    .object({
      'managed-files': z.array(GeneratedOutputPathSchema).min(1).optional(),
      'process-version': z.array(GeneratedOutputPathSchema).min(1).optional(),
      'package-compat-snapshot': z.array(GeneratedOutputPathSchema).min(1).optional(),
      'config-golden': z.array(GeneratedOutputPathSchema).min(1).optional(),
      'loop-scenario-baseline': z.array(GeneratedOutputPathSchema).min(1).optional()
    })
    .strict()
    .optional(),
  // A project's own commit format: the `commit-msg` hook, `publish_changes`, the Developer's prompt and Vinaya's
  // own commits read it. Titles of Issues and pull requests keep Vinaya's format. The pair is checked together in
  // `commitFormatFits` of `vinaya-config-section.ts`.
  commits: z
    .object({ pattern: z.string().min(1), template: z.string().min(1) })
    .strict()
    .optional()
}

/** The parsed value of Vinaya's own keys. */
export type VinayaSectionConfig = z.infer<z.ZodObject<typeof VINAYA_CONFIG_FRAGMENT>>

/** The one file name a local run may use to override pacing settings; gitignored, never committed. */
export const LOCAL_OVERRIDE_FILENAME = 'vinaya.config.local.json'

/** How many independent plan review rounds in a row may bring no progress before review stops and the Principal decides. */
export const DEFAULT_REVIEW_ROUND_LIMIT = 2

/** Which agent reviews a plan: the one the Planner runs on, or the other one. */
export const REVIEW_AGENT_SETTINGS = ['same', 'different'] as const
export type ReviewAgentSetting = (typeof REVIEW_AGENT_SETTINGS)[number]
export const DEFAULT_REVIEW_AGENT: ReviewAgentSetting = 'same'

// ── The leaves of the kernel's keys ─────────────────────────────────────────

// One check entry's fields: the kernel's, with Vinaya's `principalOwed` after `ownWorkflow`.
const { validates, advisory, ...kernelCheckFieldsBeforeValidates } = KERNEL_CHECK_ENTRY_FIELDS

/** The names Vinaya supplies to `kernelConfigFragment`. */
export const VINAYA_KERNEL_LEAVES = {
  agentVendors: AGENT_VENDORS,
  hookBlockPrefixes: CANONICAL_HOOK_BLOCK_PREFIXES,
  logEvents: CustomEventDeclarationsSchema,
  checkEntryFields: { ...kernelCheckFieldsBeforeValidates, ...VINAYA_CHECK_ENTRY_FIELDS, validates, advisory }
}

// ── Names ───────────────────────────────────────────────────────────────────

/**
 * Every setting's name as written in the file, group names included, taken from
 * the schema itself: objects (and each object of a union) are walked, anything
 * else is a setting with nothing to name inside it.
 */
export function settingNames(schema: z.ZodTypeAny, prefix = '', names = new Set<string>()): Set<string> {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable)
    return settingNames(schema.unwrap(), prefix, names)
  if (schema instanceof z.ZodDefault) return settingNames(schema.removeDefault(), prefix, names)
  if (schema instanceof z.ZodEffects) return settingNames(schema.innerType(), prefix, names)
  if (schema instanceof z.ZodUnion) {
    for (const option of schema.options as z.ZodTypeAny[]) settingNames(option, prefix, names)
  }
  if (schema instanceof z.ZodObject) {
    for (const [key, value] of Object.entries(schema.shape as z.ZodRawShape)) {
      const name = prefix ? `${prefix}.${key}` : key
      names.add(name)
      settingNames(value, name, names)
    }
  }
  return names
}
