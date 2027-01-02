/**
 * The `vinaya.config.json` reference — an AUTHORED registry, not a Zod
 * introspection. `apps/vinaya/cli/src/lib/config.ts`'s `VinayaConfigSchema`
 * validates SHAPE only (zero `.describe()` calls); this module is the one
 * place semantics are written down in adopter-facing prose. Content is
 * reconciled from two sources of truth — `config.ts`'s own comments and
 * `specs/vinaya-spec.md`'s Configuration architecture chapter — never
 * invented.
 *
 * `apps/vinaya/cli/tests/checks/config-reference-coverage.test.ts` proves
 * every `VinayaConfigSchema` top-level key and every `CheckEntrySchema` key
 * has a row here, by key-presence only (it does not check prose accuracy —
 * that is a review concern, not a mechanizable one).
 *
 * `web` renders this registry (`apps/vinaya/web/src/app/(site)/config`);
 * `web` must never import `cli` internals, so this lives sources-side,
 * exactly like `commands.ts`'s `COMMANDS`.
 */

export type ConfigField = {
  /** Dotted path from the config root, e.g. `checks`, `checks.<name>.env`. Matches `VinayaConfigSchema`/`CheckEntrySchema`'s own key for top-level and check-entry rows — this is what the coverage test matches against. */
  key: string
  /** Human-readable type/forms summary, e.g. `object (optional)`, `true | { optional: true } | { anyOf: string[] } | string`. */
  type: string
  /** One–three adopter-facing sentences: what it's for and how it behaves. */
  semantics: string[]
  /** A runnable JSON snippet showing the field in context. */
  example: string
  /** Set only where a form invites a real security mistake (the `env` literal form). */
  warning?: string
}

export const CONFIG_REFERENCE: readonly ConfigField[] = [
  {
    key: 'rings',
    type: 'object (optional)',
    semantics: [
      'Declarative booleans for the two optional rings, on by default. Ring 0 (git hooks) and the CI/branch-protection guarantee are never represented here — they are universal, not configurable — so this object controls only whether the optional rings stay on.'
    ],
    example: `{
  "rings": {
    "ring1_forgeWriteInterception": true,
    "ring2_asyncAudits": true
  }
}`
  },
  {
    key: 'rings.ring1_forgeWriteInterception',
    type: 'boolean',
    semantics: [
      '`true` (the default — an absent key resolves the same way) RUNS forge-write interception: `pr`/`task_issue_create/task_issue_edit` validate a body against `briefSchema` before any `gh` write, exactly as they always have. `false` is the opt-OUT — the only value that changes behavior — and skips that validation entirely.',
      "Prior to issue-545's O2 fix this boolean's sense was inverted (`true` skipped, `false` ran) — `vinaya upgrade` migrates a config still holding the old values and prints what it changed."
    ],
    example: `{ "rings": { "ring1_forgeWriteInterception": true } }`
  },
  {
    key: 'rings.ring2_asyncAudits',
    type: 'boolean',
    semantics: [
      '`true` (the default — an absent key resolves the same way) RUNS the async audits: `vinaya-archive`’s provenance work and `vinaya-audit`’s dead-branch-push notification run exactly as they always have. `false` is the opt-OUT — the only value that changes behavior — and skips that work, exiting `0` without doing anything.',
      "Prior to issue-545's O2 fix this boolean's sense was inverted (`true` skipped, `false` ran) — `vinaya upgrade` migrates a config still holding the old values and prints what it changed.",
      'Deliberately does NOT gate `vinaya-audit`’s direct-main-push detection, which stays unconditional regardless of this flag — it is a real pass/fail that catches a branch-protection bypass, and its own on/off switch must never be readable from ordinary, PR-reachable config content (the security-review reasoning: the actor a detector exists to catch must never also be able to disable it in the same push).'
    ],
    example: `{ "rings": { "ring2_asyncAudits": true } }`
  },
  {
    key: 'checks',
    type: 'Record<string, CheckEntry> (optional)',
    semantics: [
      'Custom-check registration, keyed by check name. Each entry produces the exact same `CheckSpec` shape the built-in registry does — no field either side can carry that the other cannot.',
      'A key that exactly matches a core check id is an **override** (replaces the core check, contract-validated, fail-closed if malformed, and refused unless the entry carries a written `reason`); any other key must be namespaced `<yourname>/<id>` (exactly one `/`, both segments `[a-z0-9][a-z0-9-]*`, the `vinaya` prefix reserved). A bare key matching no core id is a config error.',
      'Globs (`include`) are permitted for scoping; conditionals (`if`/`unless`/`except`) are never part of this grammar. Registered from a repo-local `vinaya.config.json` only — a global `~/.vinaya/config.json`’s `checks` key is stripped at load time with a loud stderr warning, never resolved.'
    ],
    example: `{
  "checks": {
    "myteam/vocab-check": {
      "run": "./scripts/vinaya-checks/vocab-check.ts",
      "scope": "diff",
      "include": ["**/*.md"]
    }
  }
}`
  },
  {
    key: 'checks.run',
    type: 'string',
    semantics: ['The executable path (or bare command on PATH) the runner spawns directly — never through a shell.'],
    example: `{ "run": "./scripts/vinaya-checks/vocab-check.ts" }`
  },
  {
    key: 'checks.scope',
    type: `'diff' | 'full'`,
    semantics: [
      '`diff` checks may be skipped by the runner under `--diff-only` when no changed file matches `include`. `full` checks (coherence, dispatch-readiness) always run — they read live forge state, not the local diff.'
    ],
    example: `{ "scope": "diff" }`
  },
  {
    key: 'checks.include',
    type: 'string[] (optional)',
    semantics: ['Glob patterns that scope a `diff`-scoped check to changed files. Scoping only — never a conditional.'],
    example: `{ "include": ["**/*.md", "apps/**/*.ts"] }`
  },
  {
    key: 'checks.args',
    type: 'string[] (optional)',
    semantics: ['Extra argv elements passed to `run`, appended after the runner’s own fixed arguments.'],
    example: `{ "args": ["--strict"] }`
  },
  {
    key: 'checks.timeoutMs',
    type: 'number (optional)',
    semantics: [
      'Advisory to the check; the RUNNER enforces the actual deadline (kills the whole process group), never the check itself.'
    ],
    example: `{ "timeoutMs": 30000 }`
  },
  {
    key: 'checks.requiresOpenPr',
    type: 'boolean (optional)',
    semantics: [
      'Marks a check that can only meaningfully evaluate once a pull request exists — it reads the real PR body/number, not local git state. The generated `pre-commit`/`pre-push` hooks (`vinaya-check --all --local`) skip a check declaring this entirely rather than running it against a PR that cannot exist yet; CI (which only ever runs after a PR is open) always runs it for real.',
      'Use for a custom check with the same shape as the core `closes-n`/`test-plan` checks — anything that would otherwise deadlock the first commit on a fresh branch by requiring PR content before a PR can exist.'
    ],
    example: `{ "requiresOpenPr": true }`
  },
  {
    key: 'checks.ownWorkflow',
    type: 'boolean (optional)',
    semantics: [
      'Marks a check that a dedicated workflow of your own already reports. `vinaya-check --all` omits it, so the same check is never evaluated twice under two different job names. Naming the check directly (`vinaya-check <name>`) still runs it.',
      "Use it when a check's answer can change AFTER a push — for example one that reads pull-request comments. Such a check needs its own workflow that something re-runs when the input changes; a second copy inside `--all` is never re-run, so it freezes at push-time state and reports a stale result forever. The core `review-gate` check is exactly this shape and carries this flag."
    ],
    example: `{ "ownWorkflow": true }`
  },
  {
    key: 'checks.principalOwed',
    type: 'true (optional)',
    semantics: [
      "Marks a check whose failure only the Principal can clear — it reads a state only a human review/verification step produces, no diff the Developer pushes can satisfy it directly. The mechanical gate (`vinaya-check --all`'s own exit code, and the loop's CI reader) excludes this check's failure from what makes a run red ONLY when every error it reported that run is a pending wait-state — a structural failure on the same check still counts. Enforcement of the human-owed half itself does not disappear: it moves to `review-gate`, which refuses merge while the live PR body still carries an unticked `[principal]` item.",
      'Same no-privileged-field discipline as `requiresOpenPr` and `ownWorkflow` — a config-registered check declares this exactly like the core `test-plan` check does.'
    ],
    example: `{ "principalOwed": true }`
  },
  {
    key: 'checks.validates',
    type: "'body' | 'issue' (optional)",
    semantics: [
      "Names what forge-write object this check validates the outgoing bytes of. `'body'` marks a check `vinaya-pr create`/`pr edit`/`pr report --push` (and the Issue write paths' own body checks) run automatically, through the same registry runner, over the not-yet-shipped bytes before they ever reach the forge — a check declaring this needs no further wiring in the write path itself. `'issue'` marks a check that only ever applies to a task Issue's own content (never a pull request); it runs at Issue-write time and in the coherence sweep over open Issues, and is never selected into a pull-request workflow.",
      'Same no-privileged-field discipline as `requiresOpenPr`/`ownWorkflow`/`principalOwed` — a config-registered check declares this exactly like a core one, and the write path treats every check with this value identically regardless of origin. Absent (the default) for a check that grades the code diff itself, never forge-write content.'
    ],
    example: `{ "validates": "body" }`
  },
  {
    key: 'checks.advisory',
    type: 'true (optional)',
    semantics: [
      'Marks a check whose findings are reported as warnings and never fail a run — its own code exits 0 on every finding; only a configuration refusal (no Principal configured) can still exit non-zero. `vinaya-check --plan` shows it in an `ADVISORY` column (and as `advisory: true` in `--plan --json`), and each result line `vinaya-check` prints ends with ` — advisory`, so a passing advisory check is never read as a gate that held.',
      "A label only: it changes nothing about how the check runs or how a run's exit code is computed. Same no-privileged-field discipline as `principalOwed`/`validates` — a config-registered check declares this exactly like the core `doc-coverage-push`, `quoted-command`, `doctrine-portability` and `workspace-escape` checks do."
    ],
    example: `{ "advisory": true }`
  },
  {
    key: 'checks.reason',
    type: 'string (optional)',
    semantics: [
      'Why an entry replaces a core check. Required, and non-blank, on an entry whose key is a core check id: without it `vinaya-check` refuses the whole run before any check starts — at commit, at push and in CI alike — naming the check, the missing field and the fix, `vinaya doctor` reports an error, and `vinaya-check --plan` lists the entry among the failures and exits non-zero. With it, the replacement runs and every run names the replaced check and prints the reason on one line, control characters removed and the length capped.',
      'Never part of the check itself: it is read by the resolver alone. A namespaced check that replaces nothing needs none.'
    ],
    example: `{ "reason": "this repository gates it in another pipeline" }`
  },
  {
    key: 'checks.env',
    type: 'Record<string, EnvEntry> (optional)',
    semantics: [
      'The per-check environment allowlist. A check’s child process receives ONLY a fixed safe baseline (`PATH`, `LANG`, `HOME`, `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `TMPDIR`) plus whatever this declaration explicitly forwards — never the full parent environment.',
      'A check that reads `process.env`/`Bun.env`/`Deno.env` directly with no `env` declared is invisible to the child process; `vinaya doctor` carries the permanent diagnostic for that gap. Four declared forms, below.'
    ],
    example: `{
  "env": {
    "JIRA_TOKEN": { "anyOf": ["JIRA_TOKEN", "JIRA_PAT"] }
  }
}`
  },
  {
    key: 'checks.env.passthrough',
    type: 'true',
    semantics: [
      'Required passthrough — forwards the caller’s own value for this key verbatim. Absent from the caller’s environment synthesizes a `CheckError` before the check ever spawns.'
    ],
    example: `{ "env": { "GITHUB_TOKEN": true } }`
  },
  {
    key: 'checks.env.optional',
    type: '{ optional: true }',
    semantics: [
      'Passthrough if set, simply absent from the child otherwise — never fatal. Use for a var the check’s own code already tolerates missing (e.g. a CI-only secret that would otherwise hard-block `git push` on a developer laptop).'
    ],
    example: `{ "env": { "PR_BODY": { "optional": true } } }`
  },
  {
    key: 'checks.env.anyOf',
    type: '{ anyOf: string[] }',
    semantics: [
      'An either/or requirement with no deeper fallback — at least one named member must be set in the caller’s environment, or a `CheckError` is synthesized before spawn. Every set member passes through under its own name.',
      'The record key must be one of its own `anyOf` members, and at least 2 unique members are required (a single-member `anyOf` is just `true` under a different name). Adopter-facing only — no core check uses this form, since every core check’s env read already has a deeper fallback (a `gh auth token` subprocess, a default literal) that an `anyOf`’s hard pre-spawn failure would be wrong for.'
    ],
    example: `{ "env": { "JIRA_TOKEN": { "anyOf": ["JIRA_TOKEN", "JIRA_PAT"] } } }`
  },
  {
    key: 'checks.env.literal',
    type: 'string',
    semantics: [
      'Sets the key to this exact value, never interpolated — `spawn` takes an explicit `env` object, no shell expands `$VAR`.'
    ],
    example: `{ "env": { "NODE_ENV": "test" } }`,
    warning:
      'Never put a secret in a literal. `env` values live in a COMMITTED file, reviewed like any other code change — a literal is for fixed, non-sensitive values only (e.g. `"NODE_ENV": "test"`), never a token or credential. `vinaya doctor` warns on a high-entropy literal (looks like a leaked secret) and on a literal `"true"`/`"false"` string (almost certainly meant as the boolean passthrough form instead) as a backstop, but review is the real defense — do not rely on the linter to catch every case.'
  },
  {
    key: 'roles',
    type: 'Record<string, RoleEntry> (optional)',
    semantics: [
      'Per-role override and additive-role registration, keyed by config key. Each entry names a `contract`: a markdown file, structurally validated the same way a core role doc is — six frontmatter keys (`role_id`, `description`, `actor`, `performs`, `refuses_when`, `summary`), plus `title` and `order`, plus a non-empty "## The short version" body section.',
      "A key that exactly matches a core role id is an **override attempt** (a COMPLETE replacement of that role — never a patch, no frontmatter inheritance — whose contract's own `role_id` must equal the config key exactly); any other key must be namespaced `<yourname>/<id>` (exactly one `/`, both segments `[a-z0-9][a-z0-9-]*`, the `vinaya` prefix reserved) and is **additive**, whose contract's own `role_id` must equal the key's post-\"/\" segment exactly. A bare key matching no core role id is a config error.",
      'Unlike `checks`, there is deliberately NO grace period for a malformed entry — roles config is wholly new, with no legacy population a warn window would need to keep alive, so every malformed variant fails closed from day one.',
      "An additive role's own `role_id` (its \"render id\" — what every renderer, `vinaya-check --plan`'s RENDERS AS column included, actually shows) must not collide with a core role id or with another additive role's render id; either collision is a config error naming both colliding keys.",
      "Registered from a repo-local `vinaya.config.json` only — a global `~/.vinaya/config.json`'s `roles` key is stripped at load time with a loud stderr warning, never resolved, because a role contract is agent-facing doctrine (`vinaya doctrine --role` hands it to a third-party agent tool as operating instructions), and which contract a role name resolves to must come from the reviewed, committed repo file."
    ],
    example: `{
  "roles": {
    "developer": { "contract": "./roles/custom-developer.md" },
    "acme/qa-lead": { "contract": "./roles/qa-lead.md" }
  }
}`
  },
  {
    key: 'roles.contract',
    type: 'string',
    semantics: [
      'A PATH to the role\'s markdown contract, resolved relative to this `vinaya.config.json`\'s own directory. PATH-ONLY: a slash-free value (a bare filename like `"developer.md"`) is rejected at load — it must read as a path, never a bare role id.'
    ],
    example: `{ "contract": "./roles/custom-developer.md" }`
  },
  {
    key: 'briefSchema',
    type: 'object (optional)',
    semantics: [
      'The config-defined brief schema the forge-write commands (`pr create|edit`, `task_issue_create/task_issue_edit`) validate a body against, locally, before any `gh` write. Declarative only — a required section is either a named battle-tested builtin or a generic heading/field/phrase matcher; no conditional grammar.'
    ],
    example: `{
  "briefSchema": {
    "pr": { "sections": [{ "builtin": "tier" }, { "heading": "Rollback Plan" }] }
  }
}`
  },
  {
    key: 'briefSchema.pr',
    type: '{ sections: BriefSection[] } (optional)',
    semantics: ['Required sections for a PR body — checked by `vinaya-pr create|edit` before any `gh` write.'],
    example: `{ "pr": { "sections": [{ "builtin": "closesN" }] } }`
  },
  {
    key: 'briefSchema.issue',
    type: '{ sections: BriefSection[] } (optional)',
    semantics: [
      'Required sections for an Issue body — checked by `task_issue_create/task_issue_edit` before any `gh` write.'
    ],
    example: `{ "issue": { "sections": [{ "builtin": "issueRationale" }] } }`
  },
  {
    key: 'briefSchema.milestone',
    type: '{ sections: BriefSection[] } (optional)',
    semantics: [
      'Required sections for a Milestone body — checked by `milestone_create` before any `gh` write, same shape as `briefSchema.pr`/`briefSchema.issue`.',
      "`checkMilestoneShape`'s own refusal (goal absent, `Release:` present but malformed, the `### Tranche intents` section unparseable) is unconditional and runs whether or not this key is set — mirroring the Issue-only content gate (`checkBlastRadiusScope`/`checkNoBriefContent`/`checkRationaleNamesDocs`), config decides which EXTRA sections are required, never whether that check runs. This key only adds an adopter's own custom `heading`/`field`/`phrase` sections, or opts into the `milestoneShape` builtin explicitly for the same check surfaced through this path too."
    ],
    example: `{ "milestone": { "sections": [{ "builtin": "milestoneShape" }] } }`
  },
  {
    key: 'briefSchema.ack',
    type: 'BriefBuiltin[] (optional)',
    semantics: [
      "Builtin names this repo has deliberately dropped from `briefSchema.pr`/`briefSchema.issue`. Purely a silencer for `vinaya doctor`'s brief-schema divergence report — it grants nothing, gates nothing, and acking a builtin that is still declared changes no behaviour.",
      "`briefSchema` is yours: `vinaya upgrade` never rewrites it. That also means a builtin deleted as a workaround stays deleted and, without this report, stays invisible — no command surfaces it and no later upgrade repairs it. `doctor` reports the divergence at `info` severity, so it never fails anyone's CI; list a name here once the omission is a considered choice, and an accidental one keeps surfacing."
    ],
    example: `{ "briefSchema": { "ack": ["closesN"] } }`
  },
  {
    key: 'managed',
    type: 'object (optional)',
    semantics: [
      'The ownership manifest `vinaya init` writes and `vinaya eject` reads — machine-owned, never adopter-authored. It records exactly what the installer created (`files`, marker-delimited `blocks` inside adopter-owned files, created-if-absent `labels`) so `eject` reverses precisely: deleting only files it created, stripping only blocks it wrote, reporting labels for manual removal.',
      'If this manifest is absent or corrupt at eject time, `eject` refuses rather than guessing at ownership. Hand-editing this block is not a supported workflow.'
    ],
    example: `{
  "managed": {
    "version": 1,
    "files": [".github/workflows/vinaya-checks.yml"],
    "blocks": [],
    "labels": ["tier:1"]
  }
}`
  },
  {
    key: 'principals',
    type: 'string[] (optional, min 1)',
    semantics: [
      'GitHub logins trusted as THIS repo’s own principals — the only authors whose PR comments count as a review-gate verdict, and the only actors an actor-verified `vinaya/waiver:docs`/`vinaya/waiver:review` label trusts. There is no built-in default: this list is the whole set of Principals.',
      'Repo-local only, same rule as `checks`: a global `~/.vinaya/config.json`’s `principals` key is stripped at load time with a loud stderr warning, never resolved — who is trusted to approve merges must come from the reviewed, committed per-repo file, never a machine-wide personal config.',
      'Without this key on the default branch, every Principal-deciding gate and command refuses — review-gate, the waiver labels, and the commands that decide who counts as a Principal (`vinaya pr rule`, `task_objectives_edit`, `vinaya-review-post`, `vinaya-review-status`, `vinaya task status`, dispatch and the review loop) — naming this key as the fix. Set it to your own team’s GitHub logins.',
      'Read from your repository’s DEFAULT BRANCH via the GitHub API — the value itself never comes from the pull request’s own checkout or local git state, both of which a pull request can rewrite. A PR that edits this field therefore takes effect only once it merges, never for itself. (The API call is addressed using the repository identity the Actions runner provides; that part is not a separate lever, for the reason in the next note.)',
      '⚠️ **This field is only a security control if `main` has branch protection with the Vinaya check marked as a required status check.** Vinaya’s checks run in a `pull_request`-triggered workflow, which GitHub executes from the pull request’s own copy of the workflow file — so a PR can always edit or delete the job that runs them. What a PR cannot do is satisfy a required status check that never reports. Without branch protection, `principals` is a useful team convention, not an enforced boundary. `vinaya init` prints the exact `gh api` command to enable it, and `vinaya doctor` reports when it is missing.',
      '**Set this on your default branch before you need it.** Because the value is read from the default branch, a pull request that introduces `principals` for the first time is refused by every Principal-deciding check until the key is on the default branch — so land it with the `vinaya init` install commit, or any push to the default branch, before enabling branch protection. Once it is on the default branch, ordinary review applies: adding a principal thereafter needs an existing principal’s approval, which is the point.'
    ],
    example: `{ "principals": ["alice", "bob"] }`
  },
  {
    key: 'releaseActor',
    type: 'string (optional, min 1)',
    semantics: [
      'The GitHub login expected to author THIS repo’s Changesets release PR (branch `changeset-release/main`) — the identity `body-bare-digits` checks before treating that PR as machine-rendered, already-reviewed content instead of agent-narrated prose. Overrides the package’s default (`github-actions[bot]`, the identity `changesets/action` shows when it opens a release PR using the ambient `GITHUB_TOKEN`).',
      'Set this when your repository opens release PRs some other way — most commonly a custom PAT (e.g. a `RELEASE_TOKEN` secret) whose owner is a real user login, not a bot. Without it, the release-PR exemption silently never fires for a repo like that, and every release PR stays blocked by its own auto-generated bare version numbers and commit shas.',
      'Same trust class and sourcing rule as `principals` — repo-local only (a global `~/.vinaya/config.json`’s `releaseActor` is stripped at load time with a loud stderr warning), and read from your repository’s DEFAULT BRANCH via the GitHub API, never from the pull request’s own checkout, local git, or an env var. A PR that introduces or changes this field takes effect only once it merges.',
      'The exemption itself only runs from `vinaya-body-checks.yml`, a `pull_request_target` workflow — the same trust boundary `principals`/review-gate already use. `body-bare-digits` never trusts this decision from `vinaya-checks.yml`’s ordinary `pull_request` job, because that job runs the pull request’s own copy of the workflow file.'
    ],
    example: `{ "releaseActor": "your-release-bot-or-token-owner" }`
  },
  {
    key: 'ci',
    type: 'object (optional)',
    semantics: [
      'Adopter-declared CI preparation for the generated workflows. Vinaya’s own checks arrive whole via `npx` and need no setup; your custom checks are scripts in your repository that may import your repository’s code, and the generated jobs install none of it by default — without this key, any custom check with a dependency fails in CI as a spawn error while passing in the local hooks.'
    ],
    example: `{ "ci": { "setup": "npm ci" } }`
  },
  {
    key: 'ci.setup',
    type: 'string (optional, min 1)',
    semantics: [
      'A shell command emitted verbatim as an “Adopter CI setup” step in the generated workflows that execute `vinaya-check` (`vinaya-checks.yml`, `vinaya-review.yml`, `vinaya-review-verdict.yml` — not the archivist, whose jobs never spawn custom checks). It runs after checkout and `setup-node`, before any `vinaya-check` invocation.',
      'Declared, never inferred: vinaya cannot know your package manager or runtime. Declare whatever your custom checks need to spawn — e.g. `npm ci`, or a runtime install plus dependency install chained with `&&`.',
      'When absent, the generated workflows are byte-identical to before this key existed — existing installs see no churn until they both declare the key and run `vinaya upgrade`. The key is read at generation time (`init`/`upgrade`/`doctor`) from the repo-root config; changing it takes effect on the next `vinaya upgrade`, which regenerates the managed workflows.'
    ],
    example: `{
  "ci": {
    "setup": "npm install -g bun && bun install --frozen-lockfile --ignore-scripts"
  }
}`
  },
  {
    key: 'tokens',
    type: 'object (optional)',
    semantics: [
      'Adopter-declared token-usage collection for `vinaya-tokens` on a non-Claude-Code host — layer 2 of the token-report obligation. Vinaya ships one collection adapter, for Claude Code, which reads that host’s own session transcript; a host with no such transcript has no route to a real `Tokens:` line without this key.',
      'This is an opt-in collection route, never a capability declaration: `vinaya`’s metering-capability probe stays host-identity-blind — there is no `tokens.metering` key, and this key is read only inside `vinaya-tokens`’s own command path, never consulted by the probe `vinaya doctor`/`vinaya upgrade` call.',
      'Declaring this key is not enough to make it run: see `tokens.collect`’s own entry for the explicit machine-local trust gate a declared command must pass before `vinaya-tokens` will ever execute it.'
    ],
    example: `{ "tokens": { "collect": "node scripts/collect-usage.js" } }`
  },
  {
    key: 'tokens.collect',
    type: 'string (optional, min 1)',
    semantics: [
      'Exactly `"<interpreter> <repo-relative-script-path>"` — two whitespace-separated tokens, nothing else (no flags, no extra arguments, no shell syntax, no quoting; security review, PR #303, round 3). `vinaya-tokens` spawns the interpreter directly with the script as its one argument — never through a shell — whenever declared and `--in`/`--out` are not given. Its stdout must be a JSON object shaped `{"inputTokens":N,"outputTokens":N,"cacheCreationInputTokens":N,"cacheReadInputTokens":N,"model":"…"|null}` — the `TranscriptSummary` seam flattened to JSON.',
      'Declared, never inferred: vinaya cannot know a non-Claude-Code host’s own usage surface (an API response shape, a meter’s CLI, a log format) — same argument as `ci.setup`, applied to usage collection instead of CI preparation.',
      'When absent, `vinaya-tokens` falls back to the shipped Claude Code transcript adapter unchanged — this key only adds a second route, never removes the first. When declared, a script that fails to run or whose output cannot be parsed fails loudly rather than silently falling back to the transcript route or emitting zeros.',
      'Read from the repo-root config only, same trust class as `checks`/`principals`/`releaseActor`: a value that decides what runs on this turn must come from the reviewed, committed per-repo file — a global `~/.vinaya/config.json`’s `tokens` key is stripped at load time with a loud stderr warning, never resolved.',
      'Unlike `ci.setup` — which only ever executes inside a generated, reviewed CI workflow step, under the runner’s own isolation — a declared `tokens.collect` script executes IN-PROCESS, unsandboxed, wherever `vinaya-tokens` runs. Three layers close that gap (security review, PR #303, rounds 1-3): the rigid grammar above (so a declaration can only ever mean one file, never a guess); a trust gate that refuses to run ANY declaration at all until it has been explicitly approved via a one-time `vinaya-tokens --trust-collect`, keyed to the exact interpreter, script path, AND the script’s exact content (a real `git hash-object` blob hash) together with this repo’s git identity — survives this repo’s own per-task fresh worktrees, but a different interpreter, script path, or so much as one byte of script content, committed or not, needs its own fresh approval; and a printed audit trail — once trusted, the exact interpreter/script is still printed to stderr immediately before every run. Approvals live machine-local at `~/.vinaya/tokens-collect-trust.json`, never in any committed file — a pull request can no more grant itself trust than it can add itself to `principals`.',
      'The script itself runs with a bounded timeout — a stuck or hostile process is killed rather than blocking `vinaya-tokens` forever — and never falls back to the shipped transcript adapter on any failure (untrusted, content changed since approval, timed out, non-zero exit, unparseable output): a declared route that fails is reported as a failure, never silently masked by a different result.'
    ],
    example: `{
  "tokens": {
    "collect": "node scripts/collect-usage.js"
  }
}`
  },
  {
    key: 'blastRadius',
    type: 'object (optional)',
    semantics: [
      '`checkBlastRadiusScope`’s collision-domain declaration surface — the sanctioned "I need one more domain" path. The legacy static packages file is retired; this is the only way to declare a domain beyond live derivation. Every `packages/*` workspace member is derived live at check time (from `package.json`’s `workspaces`, or `pnpm-workspace.yaml`’s `packages:` list on a pnpm repo), and a built-in default set covers the common cross-cutting paths by presence-check (whichever lockfile exists, `turbo.json`/`biome.json`/`tsconfig.json`, `.github/workflows`, `.husky`) — this key is for anything beyond those two.'
    ],
    example: `{ "blastRadius": { "extraDomains": ["migrations", "packages/generated"] } }`
  },
  {
    key: 'blastRadius.extraDomains',
    type: 'string[] (optional)',
    semantics: [
      'Repo-relative path prefixes treated as additional shared collision domains — a `migrations/` folder, a codegen output directory, anything that couples tasks across package boundaries with no universal naming convention `checkBlastRadiusScope`’s built-in defaults can presence-check.'
    ],
    example: `{ "extraDomains": ["migrations"] }`
  },
  {
    key: 'projects',
    type: 'ProjectEntry[] (optional)',
    semantics: [
      'A config-native home for project metadata, alongside — not instead of — `.vinaya/projects.md` (the project registry). `vinaya init product <name>` appends an entry here at the same time it appends the registry row.',
      "Minimal metadata only: `name` (required, the dedup key — matches the registry row's own `Project` column), `description` (optional), `path` (optional). Display metadata, never load-bearing for enforcement — no gate or resolver reads this key.",
      'Absent entirely for a single-project repo, or for any repo that has never run `init product`. `vinaya doctor` reports (at `info` severity, never an error) when a registry row and a `projects` entry name the same project but only one of the two exists.'
    ],
    example: `{
  "projects": [
    { "name": "mobile", "path": "apps/mobile", "description": "The mobile client" }
  ]
}`
  },
  {
    key: 'proseGates',
    type: 'object (optional)',
    semantics: [
      "De-hardcodes the two prose/vocabulary core checks — `reader-resolvable-prose` and `retired-vocabulary` — behind adopter configuration, so both can run for real in an adopter repo instead of only inside this monorepo's own dev loop. Read fresh on every `vinaya-check` run (not at generation time), so an edit takes effect on the very next run with no `vinaya upgrade` needed.",
      "Every field is optional; unset entirely, both checks behave exactly as they did when this key did not exist — this repo's own prior hardcoded doctrine layout.",
      'The writing rules themselves are one rule set run by two checks: `reader-resolvable-prose` runs its reader-resolvable group and `retired-vocabulary` runs its retired group. `rules` below configures that set; `vinaya-check --plan` prints which rules each check runs.',
      "Both checks are report-only for the classes these fields configure — a finding prints as a `warning`, and the check's own exit code stays `0` for them — except `reader-resolvable-prose`'s two blocking classes, which fail with `severity: 'error'` and a non-zero exit: a tranche-slug citation in product code (`productPaths` below, `PRODUCT_SLUG_SCOPE` by default), and any citation in a spec-class file (`specPaths` below, whose defaults need no configuration at all; `specGrandfather` is its only exemption)."
    ],
    example: `{
  "proseGates": {
    "doctrineRoot": "governance-docs",
    "readerFacingPrefix": "apps/web/src/app/(site)",
    "readerFacingSuffix": "/page.tsx",
    "legacySlugDir": "governance-docs/tranches/completed"
  }
}`
  },
  {
    key: 'proseGates.doctrineRoot',
    type: 'string (optional, min 1)',
    semantics: [
      'The doctrine directory both checks sweep in full — every `.md` under it counts as "ships" prose. Unset, the checks sweep the doctrine map\'s source paths under `harness/processes/vinaya-strict`, this repo\'s own doctrine tree. An adopter who names their installed doctrine tree differently sets this once; both checks read the same value, and so do `quoted-command` and `doc-claims`, which sweeps the tracked pages under it for claim markers (a root outside the repository leaves that half of its sweep empty).'
    ],
    example: `{ "doctrineRoot": "governance-docs" }`
  },
  {
    key: 'proseGates.readerFacingPrefix',
    type: 'string (optional, min 1)',
    semantics: [
      "The path prefix of the adopter's reader-facing surface (a public site, docs app, …) that `reader-resolvable-prose` also sweeps. Must be set TOGETHER with `readerFacingSuffix` — either alone is a declared no-op, not a partial sweep, matching this repo's own dormant default (no public site here)."
    ],
    example: `{ "readerFacingPrefix": "apps/web/src/app/(site)" }`
  },
  {
    key: 'proseGates.readerFacingSuffix',
    type: 'string (optional, min 1)',
    semantics: [
      'The filename suffix (e.g. `"/page.tsx"`) that, combined with `readerFacingPrefix`, selects which files under the reader-facing tree actually carry reader-visible prose — sibling files (components, fixtures) are not swept.'
    ],
    example: `{ "readerFacingSuffix": "/page.tsx" }`
  },
  {
    key: 'proseGates.legacySlugDir',
    type: 'string (optional, min 1)',
    semantics: [
      'The archived-tranche directory `reader-resolvable-prose`\'s legacy-slug citation class derives its slug list from (filenames only, never content). Defaults to `"<doctrineRoot>/tranches/completed"`. Absent on disk degrades this class to explicitly dormant, never an error.'
    ],
    example: `{ "legacySlugDir": "governance-docs/tranches/completed" }`
  },
  {
    key: 'proseGates.sourceComments',
    type: 'object (optional)',
    semantics: [
      "`reader-resolvable-prose`'s source-comment class: scans comment lines of `.ts` files for a tranche-slug (`[a-z0-9]+(-[a-z0-9]+)*-v[0-9]+`) or forge-number (`#[0-9]{2,}`) citation. Unset entirely, the class is dormant — the same declared-no-op discipline `readerFacingPrefix`/`readerFacingSuffix` use.",
      'Report-only (`severity: "warning"`, exit `0`) by default. This repository sets `severity: "error"` once its own sweep reached zero findings, so a new citation now fails `check --all` the same way the `product` class always has.'
    ],
    example: `{
  "proseGates": {
    "sourceComments": {
      "globs": ["apps/cli/src", "packages/core/src"],
      "allowlist": ["packages/core/src/golden-forge-vs-file.test.ts"],
      "severity": "error"
    }
  }
}`
  },
  {
    key: 'proseGates.sourceComments.globs',
    type: 'string[] (optional)',
    semantics: [
      "Repo-relative directory (or file) roots swept recursively for `.ts` files — a prefix match, like `PRODUCT_SLUG_SCOPE`, never a shell glob pattern despite the field's name. Unset (the default) leaves the class dormant: no directory is swept."
    ],
    example: `{ "globs": ["apps/cli/src", "packages/core/src", "packages/forge-state/src"] }`
  },
  {
    key: 'proseGates.sourceComments.allowlist',
    type: 'string[] (optional)',
    semantics: [
      'Exact repo-relative file paths skipped entirely by the source-comment class — for a test fixture that deliberately pins a historical tranche name or forge number in a comment, where rewriting the citation away would break the thing the fixture exists to prove. Not a pattern; every entry is a full path.'
    ],
    example: `{ "allowlist": ["packages/core/src/golden-forge-vs-file.test.ts"] }`
  },
  {
    key: 'proseGates.sourceComments.severity',
    type: '"warning" | "error" (optional)',
    semantics: [
      'Defaults to `"warning"` (reports, exit `0`) — the same rollout precedent every class in this key follows. `"error"` fails the check\'s exit code on a reportable finding, same as the `product` class already does unconditionally.'
    ],
    example: `{ "severity": "error" }`
  },
  {
    key: 'proseGates.specPaths',
    type: 'string[] (optional)',
    semantics: [
      "Repo-relative files or folders ADDED to `reader-resolvable-prose`'s spec class — the blocking class that refuses a citation only this repository's own tracker can resolve. A folder entry is swept recursively for `.md` files; a file entry names that one file.",
      'Additive: the class already reads, with no configuration at all, a root `SPEC.md`, a root `CONTEXT.md`, every `.md` under `docs/adr/`, and every `apps/<app>/specs/**/*.md`. A repository carrying none of those files has nothing new to report. Setting this key adds to that set and never replaces it.',
      'The class blocks four shapes in every file it reads: an Issue or PR number (`#NNN`), an internal tranche slug (`<slug>-vN`), an archived-tranche slug, and a task number — the word `task` or `tasks` followed by a number (`task 4`, `tasks 11`, `task #7`), which a durable document copies out of a plan and which goes stale the moment that plan is renumbered. A document\'s own numbered structure ("Section 3", "step 2") is never a match.',
      '`README.md` is deliberately not a default and should not be added lightly: the tranche-slug pattern matches an ordinary stack badge, which is not a citation at all.',
      'Each entry names a path inside the repository. A trailing slash or a leading `./` is accepted and reduced to the same bare path, so `docs/adr/`, `./docs/adr` and `docs/adr` all name one folder. An entry that leaves the repository — absolute, or climbing through `..` — is refused when the configuration is read, since this class reads the repository under check and nothing else; a folder that is a symlink pointing outside is read through by nothing either.'
    ],
    example: `{
  "proseGates": {
    "specPaths": ["docs/architecture", "PRODUCT.md"]
  }
}`
  },
  {
    key: 'proseGates.specGrandfather',
    type: 'Record<string, integer ≥ 0> | string[] (optional)',
    semantics: [
      'Exact repo-relative paths of pre-existing spec prose that already carried citations when the spec class started reading it, so the class can block on day one without failing every open pull request against that backlog. Not a pattern; every key is a full path.',
      'The object form maps each path to the most spec-class findings that file may carry — the count the check reports for it today. A listed file with more findings than its number fails, naming the file, its count and its limit; a file at or below its number passes. A listed file therefore can never gain a citation, and its number is lowered as the document is rewritten to state its facts plainly, down to `0`.',
      "The array form exempts each listed file entirely, from every rule the class runs, the task-number one included, and the check prints one warning per entry saying so — a file on it can gain any number of citations and still pass. Either form covers a file the defaults brought in (a root spec, a decision record) exactly as it covers one under an app's own `specs/**`."
    ],
    example: `{ "specGrandfather": { "harness/processes/vinaya-strict/loops/dev-review/loop.md": 130 } }`
  },
  {
    key: 'proseGates.productPaths',
    type: 'string[] (optional)',
    semantics: [
      "Repository-relative files or folders that make up `reader-resolvable-prose`'s product class — the class where an internal tranche slug blocks outright, in comments and prose alike. Unset, the class reads this repository's own default set (`PRODUCT_SLUG_SCOPE`: the CLI source, the workflows folder, `.vinaya`, and two package READMEs).",
      'Setting it replaces that default set; it never adds to it. A folder entry is swept for `.ts`, `.tsx`, `.yml` and `.md` files. An entry that leaves the repository — absolute, or climbing through `..` — is refused when the configuration loads.'
    ],
    example: `{ "productPaths": ["src", "README.md"] }`
  },
  {
    key: 'proseGates.productExceptions',
    type: '({ path, reason } | { text, reason })[] (optional)',
    semantics: [
      "What `reader-resolvable-prose`'s product class leaves alone. Each entry has a `reason` and exactly one of `path` or `text`; an entry with no reason, with both or with neither, or with any other key, is refused when the configuration loads, naming the key.",
      '`path` is a repository-relative file, folder, or pattern (`*` within one path segment, `**` across segments). A matching file is not read by the product rules. The comment rules and the specification rules still read it, and a file that `productPaths` names by its own full path is read anyway.',
      '`text` drops a product finding whose whole cited text equals it, and no other finding.',
      'An entry that matches nothing — a path that matches no file the product paths hold, or a text cited in none of them — gives one warning naming the key and the entry. The same warning is given for an entry of `productPaths`, `sourceComments.globs`, `sourceComments.allowlist` or `specPaths` that matches nothing. A warning never fails the run.'
    ],
    example: `{ "productExceptions": [{ "path": "src/**/fixtures/*", "reason": "sample data quoting old names" }] }`
  },
  {
    key: 'proseGates.published',
    type: 'object (optional)',
    semantics: [
      "The published pass — the documentation gate's check that a published page carries no token a stranger cannot resolve. `allow` is its one setting; its rules are not configured through `proseGates.rules`."
    ],
    example: `{ "published": { "allow": [".worktrees/task/<tranche>/<n>", "task/<tranche>/<n>"] } }`
  },
  {
    key: 'proseGates.published.allow',
    type: 'string[] (optional)',
    semantics: [
      'Literal text masked out of published prose before any rule reads it — the protocol mechanics a reader is meant to learn, such as the task branch convention. Masked longest first, so a shorter literal never cuts a longer one apart.',
      'Unset, the shipped list applies: the task worktree path, the task branch name and the worktrees folder. Setting it replaces that list rather than adding to it, so a repository that wants the shipped entries too lists them.'
    ],
    example: `{ "allow": [".worktrees/task/<tranche>/<n>", "task/<tranche>/<n>", ".worktrees/"] }`
  },
  {
    key: 'proseGates.rules',
    type: 'object (optional)',
    semantics: [
      'The writing rules both prose checks run, configured by the repository: `exempt` (paths no rule reads), `defaults` (switch a shipped rule off or retune it) and `custom` (rules the repository writes itself). Read at check-run time, so an edit takes effect on the next `vinaya-check` with no reinstall.',
      'Each rule belongs to exactly one check by its scopes. `reader-resolvable-prose` runs every rule whose scopes are `ships` (the doctrine tree), `reader-facing` (the configured reader-facing pages), `product` (`productPaths`), `spec` (the spec class) or `source-comment` (the source-comment class); `retired-vocabulary` runs every rule whose scope is `repository` (the doctrine tree, line by line). Replacing either check with a no-op turns off exactly its rules.',
      'With none of it set, every finding is identical to before. The whole key is validated when the configuration loads, and every refusal names the key it refuses — a malformed rule refuses the run, never falls back to no rule.'
    ],
    example: `{
  "proseGates": {
    "rules": {
      "exempt": ["docs/archive"],
      "defaults": {
        "coined-term": "off",
        "tranche-slug": { "scopes": ["spec", "product"], "severity": { "spec": "warning" } }
      },
      "custom": [
        { "id": "acme/leverage", "pattern": "leverage", "flags": "i", "means": "say 'use' instead", "scopes": ["ships", "spec"] }
      ]
    }
  }
}`
  },
  {
    key: 'proseGates.rules.exempt',
    type: 'string[] (optional)',
    semantics: [
      'Repository-relative files or folders no rule reads, in either check. A folder entry covers everything under it; a trailing slash or a leading `./` is accepted. An entry that leaves the repository is refused.'
    ],
    example: `{ "exempt": ["docs/archive", "CHANGELOG.md"] }`
  },
  {
    key: 'proseGates.rules.defaults',
    type: 'Record<default rule id, "off" | { scopes?, severity?, exempt? }> (optional)',
    semantics: [
      'Per shipped rule, by its id (`vinaya-check --plan` lists them): `"off"` stops the rule entirely; an object retunes it. `scopes` replaces where the rule reads — any scope of its own check for a pattern rule; a built-in rule (`legacy-batch-name`, `coined-term`) may only narrow its own scopes. `severity` is `"error"`, `"warning"`, or a map from scope to one of them, merged over the rule\'s shipped severities. `exempt` adds paths this one rule does not read.',
      "A default's pattern and message are fixed: naming `pattern`, `patterns`, `flags` or `means` is refused — write a custom rule instead. An unknown id is refused, and so are the published pass's own rules, which this key does not configure.",
      "`proseGates.sourceComments.severity` stays the default severity of the `source-comment` scope; a rule's own `severity` for that scope overrides it."
    ],
    example: `{ "defaults": { "forge-number": "off", "task-number": { "severity": "warning", "exempt": ["SPEC.md"] } } }`
  },
  {
    key: 'proseGates.rules.custom',
    type: 'CustomRule[] (optional)',
    semantics: [
      'Rules a repository writes for itself. Each takes `id` (its own — a default id is refused), `pattern` or a per-scope `patterns` map (or both: the map wins for the scopes it names), optional `flags` (only `i` and `u`), `means` (the message a finding prints), `scopes` (at least one, all belonging to one check), optional `severity` (as for a default) and optional `exempt`.',
      'A finding prints the rule\'s id, the file and line, the matched text and `means`, e.g. `SPEC.md:3: acme/leverage: say "use" ("Leverage")`. With no `severity`, a rule warns in every scope except `repository`, where it blocks like the rest of `retired-vocabulary`, and `source-comment`, where it follows `proseGates.sourceComments.severity`.',
      'Refused at load, naming the key: a pattern that does not compile; a rule with no `means` or no scope; an unknown scope, severity or flag; a `patterns` map naming a scope the rule does not cover, or leaving one of its scopes with no pattern; an exempt path outside the repository; a pattern longer than 200 characters; and a pattern whose star height is above one as the `safe-regex2` library decides it. The last two limits hold only for configured patterns — two shipped defaults fail the star-height test and still run, so a repository that copies one into a custom rule is refused, and the message says so.'
    ],
    example: `{
  "custom": [
    { "id": "acme/todo", "patterns": { "spec": "TODO" }, "means": "unfinished prose", "scopes": ["spec"], "severity": "error" }
  ]
}`
  },
  {
    key: 'decisionRecords',
    type: 'object (optional)',
    semantics: [
      'Opt-in decision records: one short file per decision, numbered in order, kept in a folder of this repository. Its one setting is `path`. Absent — the default — every check, command and finding behaves exactly as if the key did not exist.'
    ],
    example: `{ "decisionRecords": { "path": "docs/adr" } }`
  },
  {
    key: 'decisionRecords.path',
    type: 'string (optional)',
    semantics: [
      "The folder, relative to the repository root, that holds the decision records. Refused at load, naming this key, when it leaves the repository (absolute, or climbing through `..`), names the repository root itself, or sits inside the doctrine tree (`proseGates.doctrineRoot`, or the doctrine map's tree `harness/processes/vinaya-strict` when that is unset).",
      "Set, it does two things. The folder joins the writing rules' `spec` scope, each file read once even when the folder is also the default `docs/adr`. And the `decision-record-citation` rule runs: it blocks `ADR` followed by a number, and any path to a numbered file in the folder, in the doctrine pages, the specs, product code, source comments and the published pass. The folder itself is exempt, so a record may name the record it supersedes.",
      'The rule exists only while this key is set, so `proseGates.rules.defaults` does not address it, and a custom rule may not take its id.'
    ],
    example: `{ "path": "docs/adr" }`
  },
  {
    key: 'generatedOutputs',
    type: 'object (optional)',
    semantics: [
      "The exact repository-relative file paths a review-loop run's controller may commit as the output of a built-in deterministic generator, keyed by the generator's identity. The built-in identities are `managed-files` (the installer-owned files and managed blocks, regenerated by the repository's own installer), `process-version` (the process version a governed edit needs), `package-compat-snapshot` (the package-compatibility snapshot, regenerated only when a published package's exports, declarations or shipped files can have changed), `config-golden` (the recorded configuration golden, rendered over the tree's tracked configuration files) and `loop-scenario-baseline` (the recorded loop-file digests in the scenario corpus). An unknown identity, a glob, a `..` or absolute path, a backslash and an empty list are refused at load. Absent, no path is exempt and every changed path is judged by the task's Surface alone."
    ],
    example: `{
  "generatedOutputs": {
    "loop-scenario-baseline": ["harness/processes/vinaya-strict/fixtures/dev-review-engine-scenarios.json"]
  }
}`
  },
  {
    key: 'generatedOutputs.managed-files',
    type: 'string[] (optional)',
    semantics: [
      "The closed list of exact paths the `managed-files` generator may write: the files and managed blocks the repository's own installer owns, regenerated by its own program over a scratch copy of the pinned tree. A path outside the list, the configuration file, the document-owner bindings, a vendor settings file or anything under `.git` stops the run before publication, naming the path, and the installer's host, forge and permission-allowlist operations are never run. Text around a managed block stays as it is."
    ],
    example: `{ "generatedOutputs": { "managed-files": ["AGENTS.md", "CLAUDE.md"] } }`
  },
  {
    key: 'generatedOutputs.process-version',
    type: 'string[] (optional)',
    semantics: [
      "The exact path the `process-version` generator may write: the process definition. A governed edit raises the version above the merged default branch's version only when the candidate's version is at or below it."
    ],
    example: `{ "generatedOutputs": { "process-version": ["harness/processes/vinaya-strict/process.yaml"] } }`
  },
  {
    key: 'generatedOutputs.package-compat-snapshot',
    type: 'string[] (optional)',
    semantics: [
      "The exact path the `package-compat-snapshot` generator may write: the package-compatibility snapshot. The package writer runs only when, against the merged default branch, a published package's manifest fields that decide exports, declarations or shipped files, a source file in a published package's own folder, a reviewed internal module's source, a source file whose type file the snapshot lists, the table of shipped programs, the release group or the snapshot changed, or a file under `harness/` was added or removed (a test only in a process folder whose files the snapshot lists as shipped); the controller records the trigger, the elapsed time and the output digest."
    ],
    example: `{ "generatedOutputs": { "package-compat-snapshot": ["scripts/package-compat/snapshot.json"] } }`
  },
  {
    key: 'generatedOutputs.config-golden',
    type: 'string[] (optional)',
    semantics: [
      "The exact path the `config-golden` generator may write: the recorded configuration golden snapshot. The generator always runs: the golden renderer runs over a scratch copy of the pinned tree and is given that tree's tracked configuration paths explicitly, because the scratch copy holds no git folder; the snapshot is formatted by the repository's own formatter and rules, so the bytes equal the checked-in file. A branch that edits the renderer, the configuration schema or anything the renderer imports earns no exemption for this path, because the golden then records a deliberate change that is reviewed as one."
    ],
    example: `{ "generatedOutputs": { "config-golden": ["harness/processes/vinaya-strict/integration/config/fixtures/config-golden/snapshot.json"] } }`
  },
  {
    key: 'generatedOutputs.loop-scenario-baseline',
    type: 'string[] (optional)',
    semantics: [
      'The exact paths the `loop-scenario-baseline` generator may write; the generator itself accepts only its own corpus path, so any other entry makes the run stop before publication.',
      "Read from the default branch only, never from the pull request's own checkout: a branch that edits this list earns no exemption until the edit has merged. With the list in force the controller runs the generator twice from the pinned task commit in isolated scratch state; two runs that differ in any path or byte stop the run before publication. The controller commits the proven output as its own commit carrying the trailer `Vinaya-Generated-Output: loop-scenario-baseline`, and the Surface checks accept that commit's paths only after rerunning the generator over the commit's parent and finding the commit's paths and bytes identical. The trailer alone confers nothing; a hand edit, a commit that also touches another path, or a later change to the output gets the ordinary Surface judgment."
    ],
    example: `{ "generatedOutputs": { "loop-scenario-baseline": ["harness/processes/vinaya-strict/fixtures/dev-review-engine-scenarios.json"] } }`
  },
  {
    key: 'commits',
    type: 'object (optional)',
    semantics: [
      "A project's own commit format, for a project whose own hook accepts another than Vinaya's `Type(scope): Description`. With it, the `commit-msg` hook and `publish_changes` judge the first line of a commit message by `pattern`, the Developer's prompt states it, and the first line of every commit Vinaya writes during a task run is made from `template`. Absent, Vinaya's format applies.",
      "Both keys are required, and only the first line is judged. Titles of Issues and pull requests keep Vinaya's format, because the task number and type are read from them. Repo-local only: a global `commits` is ignored with a warning."
    ],
    example: `{ "commits": { "pattern": "^(feat|fix|chore): .+", "template": "chore: {summary}" } }`
  },
  {
    key: 'commits.pattern',
    type: 'string',
    semantics: [
      'A regular expression, without flags, that the first line of a commit message must match. `publish_changes` also keeps its limit of 72 characters. Refused at load when it is not a valid expression, is more than one line or 200 characters, repeats without limit a group that does so too (such as `(a+)+`), or when a line Vinaya writes from `template` does not match it.'
    ],
    example: `{ "commits": { "pattern": "^(feat|fix|chore): .+", "template": "chore: {summary}" } }`
  },
  {
    key: 'commits.template',
    type: 'string',
    semantics: [
      "One line holding `{summary}` once. Vinaya fills it with its own summary, as written and then with a small first letter, and takes the first that matches `pattern`. Refused at load when `{summary}` is missing or repeated, or when a line it makes for Vinaya's own commits is longer than 72 characters."
    ],
    example: `{ "commits": { "pattern": "^(feat|fix|chore): .+", "template": "chore: {summary}" } }`
  },
  {
    key: 'dispatch',
    type: 'object (optional)',
    semantics: [
      '`vinaya-dispatch <role> --agent claude|codex` (`apps/cli/src/lib/dispatch.ts`) settings: role-scoped wall-time ceilings before the headless child is signaled, and a default vendor for repos that always dispatch the same one.'
    ],
    example: `{
  "dispatch": {
    "timeoutMs": 3600000,
    "reviewerTimeoutMs": 1200000,
    "agent": "claude"
  }
}`
  },
  {
    key: 'dispatch.timeoutMs',
    type: 'number (optional, positive integer)',
    semantics: [
      'The wall-time ceiling for a Developer dispatch. Absent defaults to four hours (14400000ms). When it elapses, `dispatchRole` sends `SIGTERM`, then `SIGKILL` after the configured grace window if the child has not exited.',
      '`vinaya.config.local.json` can set it for the task runs started on one computer, unless `hardSettings` locks it. A single agent started outside a task run keeps the value of this file.'
    ],
    example: `{ "dispatch": { "timeoutMs": 1800000 } }`
  },
  {
    key: 'dispatch.reviewerTimeoutMs',
    type: 'number (optional, positive integer)',
    semantics: [
      'The wall-time ceiling for code-reviewer and security dispatches, regardless of agent vendor. Absent defaults to twenty minutes (1200000ms). When it elapses, `dispatchRole` uses the same SIGTERM-then-SIGKILL escalation as every other dispatch.',
      '`vinaya.config.local.json` can set it for the task runs started on one computer, unless `hardSettings` locks it. A single agent started outside a task run keeps the value of this file.'
    ],
    example: `{ "dispatch": { "reviewerTimeoutMs": 900000 } }`
  },
  {
    key: 'dispatch.agent',
    type: '"claude" | "codex" (optional)',
    semantics: [
      "A default vendor `vinaya-dispatch`'s own `--agent` flag overrides when given. Absent, `--agent` is required on the command line.",
      '`vinaya.config.local.json` can name another default for one computer, unless `hardSettings` locks it; a run that goes on keeps the agent it recorded.'
    ],
    example: `{ "dispatch": { "agent": "claude" } }`
  },
  {
    key: 'reviewPolicy',
    type: 'object (optional)',
    semantics: [
      "Which severities block is repository policy, not a hardcoded literal: one threshold per review role's own ordered severity scale — code review over `BLOCKER > MAJOR > MINOR`, security review over `CRITICAL > HIGH > MEDIUM > LOW`. A finding at or above the threshold prevents approval everywhere a verdict is derived, accepted, or judged. Also carries the dev-review-loop's own bounds on a task: its round cap (`maxRounds`), its wall-clock budget (`maxTaskMinutes`) and its ready push's test-run limit (`readyPushTimeoutMinutes`), each below.",
      'A finding whose own location is the PR body, a comment, or a role file is capped to `MINOR` before it counts toward either threshold, unconditionally — never configurable, never a source or test file. Prose alone never blocks a merge.',
      "Omitted entirely, or any field omitted, defaults to today's behavior (`BLOCKER` / `HIGH` / 8 rounds / 180 minutes / 20 minutes). An unknown severity name, a `maxRounds` or `readyPushTimeoutMinutes` that isn't a positive integer, or a `maxTaskMinutes` that isn't a non-negative integer, refuses at config load — it never silently falls back, unlike the rest of this config's fields.",
      "Read only via the default branch's configuration (the same trust class as `principals`), never the pull request's own checkout, so a change cannot lower its own threshold."
    ],
    example: `{
  "reviewPolicy": {
    "codeReviewThreshold": "MAJOR",
    "securityThreshold": "HIGH",
    "maxRounds": 5,
    "maxTaskMinutes": 240
  }
}`
  },
  {
    key: 'reviewPolicy.codeReviewThreshold',
    type: 'string (optional)',
    semantics: [
      "One of `BLOCKER`, `MAJOR`, `MINOR` (code review's own ordered scale). Defaults to `BLOCKER` when omitted. Any other value refuses config load with the accepted scale named in the error."
    ],
    example: `{ "reviewPolicy": { "codeReviewThreshold": "MAJOR" } }`
  },
  {
    key: 'reviewPolicy.securityThreshold',
    type: 'string (optional)',
    semantics: [
      "One of `CRITICAL`, `HIGH`, `MEDIUM`, `LOW` (security review's own ordered scale). Defaults to `HIGH` when omitted. Any other value refuses config load with the accepted scale named in the error."
    ],
    example: `{ "reviewPolicy": { "securityThreshold": "HIGH" } }`
  },
  {
    key: 'reviewPolicy.maxRounds',
    type: 'number (optional, positive integer)',
    semantics: [
      "The dev-review-loop's own round cap — replaces a hardcoded constant. Defaults to 8 when omitted, under every flow and in the standalone loop (rounds 1 to 8 run); the task's time budget (`maxTaskMinutes`) bounds the task beside it. A round that reaches the cap without going green pauses `max_rounds`, naming the configured value, so no further round runs without a Principal ruling; a green round at the cap still publishes. Any non-positive-integer value refuses config load rather than falling back.",
      'An explicit value always wins over the default: the default applies only when the field is absent (a missing config file and an empty `reviewPolicy` included), never to a value the repository wrote. The eligible local pacing override (`vinaya.config.local.json`) still takes precedence over both. The version-2 Engine adds its own allowance of approved repair turns to the effective value as a ceiling, and tells the Developer the same figure.'
    ],
    example: `{ "reviewPolicy": { "maxRounds": 5 } }`
  },
  {
    key: 'reviewPolicy.maxTaskMinutes',
    type: 'number (optional, non-negative integer, minutes)',
    semantics: [
      "The dev-review-loop's own wall-clock budget for ONE task, in minutes. Defaults to 180 when omitted. Measured from the loop's first recorded start for that task — read from the durable control records, so a driver that was killed, restarted, or re-execed itself continues the same budget rather than starting a fresh one.",
      'Checked at every round boundary and every mechanical retry, so a task stuck short of review cannot run past the budget by more than the one attempt in flight when it ran out. Over budget pauses `time_budget`, and the pause names the budget, the time spent, and where that time went phase by phase.',
      'This bounds what `maxRounds` cannot: the round cap counts review rounds, and a loop spending hours pushing, rebasing and retrying advances no round at all, so the cap it would eventually hit is one it never reaches.',
      '`0` turns the budget off — the one value here that removes a bound rather than tightening it, for a repository that would rather bound rounds only. A negative or fractional value refuses config load rather than falling back.'
    ],
    example: `{ "reviewPolicy": { "maxTaskMinutes": 240 } }`
  },
  {
    key: 'reviewPolicy.readyPushTimeoutMinutes',
    type: 'number (optional, positive integer, minutes)',
    semantics: [
      "How long the version-2 ready push's test run may take, in minutes, before it is stopped. Defaults to 20 when omitted. A large core change can select over a hundred test files, which one machine runs serially while CI shards the same work, so a repository or a machine that needs longer raises it.",
      'Read from the default branch like `maxRounds`, so a change cannot raise its own limit. A run stopped at the limit is never sent back to the Developer as a test failure: the loop pauses for a person, naming the limit in minutes and the number of selected test files, and the approved code is left unchanged.',
      'Like the other limits, it is left out of the policy digest verdicts bind to: it bounds how long the loop runs, never whether a finding blocks. A value that is not a positive integer refuses config load rather than falling back.'
    ],
    example: `{ "reviewPolicy": { "readyPushTimeoutMinutes": 60 } }`
  },
  {
    key: 'hardSettings',
    type: 'string[] (optional, setting names)',
    semantics: [
      'Settings no personal file may change, each written as in this file, such as `factoryMode` or `reviewPolicy.maxRounds`. The name of a group, such as `reviewPolicy`, locks every setting in it. A name that is no setting is refused with that name.',
      "Counts only as the default branch holds it: a list in the working tree or in `vinaya.config.local.json` locks and unlocks nothing. A personal value of a locked setting is not used, higher or lower than the team's, and one line on standard error says so."
    ],
    example: `{ "hardSettings": ["reviewPolicy.maxRounds"] }`
  },
  {
    key: 'vinaya.config.local.json',
    type: 'file (optional, gitignored, primary checkout root)',
    semantics: [
      "A local, uncommitted file that overrides `reviewPolicy.maxRounds`, `reviewPolicy.maxTaskMinutes` and `reviewPolicy.readyPushTimeoutMinutes` for runs on this machine, with no commit, unless `hardSettings` locks the setting. It may also set `planning.autoApprove`, `factoryMode` or `vibeAutoMerge` to `false`, which only adds a stop (below). It may also choose `dispatch.agent`, `batch.maxCapacity`, `planning.reviewModel`, `planning.reviewRoundLimit`, `dispatch.timeoutMs`, `dispatch.reviewerTimeoutMs`, `report.commandTimeoutMs` and `council.maxRuns`, each validated as in this file and read only where a person starts something. It may also make `scopeBoundary`, `agentLocalPorts`, `agentPackageServers`, `council.automatic` and `council.advisor` more careful, never looser: these hold wherever a command runs on this computer, and a file that cannot be trusted gives each unlocked one its careful value. For the eight choices, a session with a role, a CI job and a linked worktree use the team's values of all of them but the two plan review settings, which count there too. Every other key in it is ignored with one warning naming the ignored keys; a bad value that counts refuses rather than falling back.",
      '`planning.autoApprove: false`, `factoryMode: false` and `vibeAutoMerge: false` hold wherever a command runs on this computer, a linked worktree and a process with `VINAYA_ROLE` set included, and are read again at each step. `true` changes nothing and one line says so. A file that cannot be read, is no valid JSON, is a link or is tracked by git counts as every one of these stops, except for a setting `hardSettings` locks. A repository with no primary checkout (bare, or a separate git folder) has no such file.',
      "Applied in exactly one place, the loop's review-policy resolver, from the primary checkout's root (never the working directory). The review thresholds and the merge gate stay on the default branch's policy.",
      'A limit is never honoured by a process with `VINAYA_ROLE` set, a CI job, a process inside a linked worktree, when git tracks the file, or when the file is a symlink. A linked worktree and a tracked file are each named in one line; an agent session and a CI job stay silent. `vinaya doctor` lists each value in use and each one not used, with its reason.'
    ],
    example: `{ "reviewPolicy": { "maxRounds": 5 } }`
  },
  {
    key: 'securityScan',
    type: 'object (optional)',
    semantics: [
      "The agent-configuration security scanner the dev-review-loop runs before the security pass. When a pull request touches agent configuration (`.claude/**`, `.mcp.json`, `.agents/**`, `.codex/**` — a fixed list, never configurable) and this key is set, the driver runs the scanner once per round on the head-verified candidate copy, in a constructed environment carrying no forge credential, with a time limit and an output cap, and hands the result to the security reviewer's prompt as input to its judgement — never the verdict.",
      "The scan runs outside the driver's trust: the security reviewer itself is denied `npx` and never runs a scanner. Absent, the security pass is told no scanner is configured and the round proceeds unchanged — a missing, not-applicable, or failed scan never pauses the loop.",
      "Read only from the default-branch trust anchor (the same trust class as `reviewPolicy`/`principals`), never the pull request's own checkout: the key names a subprocess that runs in the driver's environment, so a pull request must not be able to redirect it in its own diff."
    ],
    example: `{
  "securityScan": {
    "command": ["npx", "--yes", "ecc-agentshield@1.6.0", "scan", "--path"]
  }
}`
  },
  {
    key: 'securityScan.command',
    type: 'string[] (required within securityScan, min 1)',
    semantics: [
      'The scanner as an argv list — its first element the executable, the rest its arguments, the package version pinned in the args (`["npx", "--yes", "ecc-agentshield@1.6.0", "scan", "--path"]`). The loop adds the directory to scan (the head-verified candidate copy) as the last argument, so a scanner that takes the folder as an option needs that option last in the command. It spawns the command via `execFile`, never a shell, so no element is shell-interpreted. A completed run\'s report reaches the reviewer; a report over the size limit keeps its beginning and its end. Its exit code is not read as a verdict, but a run that exits with an error and prints nothing on its standard output is a failed scan, with its error text as the reason.'
    ],
    example: `{ "securityScan": { "command": ["npx", "--yes", "ecc-agentshield@1.6.0", "scan", "--path"] } }`
  },
  {
    key: 'gateCutovers',
    type: 'object (optional)',
    semantics: [
      "The Issue/PR number below which each of five gates is grandfathered — an Issue or pull request older than a gate's cutover passes it unconditionally. Every field is optional; **an absent key, or an absent field within it, means NO cutover for that gate — it applies to every Issue/PR from number 1.** A brand-new repository declares none, so its Issue 1 is refused without `## Objectives`, the brief sections, and `## Documentation` exactly as a high-numbered Issue is, and its pull requests are held to the brief-shape rules from PR 1.",
      "This key exists ONLY for a repository whose Issues or pull requests PREDATE a gate: set it to the number from which that gate first applied, so the older stock keeps passing while everything from the cutover on is enforced. A repository that has always had the gates leaves this unset. The values were once hardcoded constants inside `@attalabs/process-vinaya` (`OBJECTIVES_SINCE_ISSUE` etc.); moving them here is what lets every adopter's gates apply from Issue 1 by default.",
      "Read from the working-tree `vinaya.config.json` (not the default-branch trust anchor) by the Issue-write, coherence, and brief-shape gates, and from the default-branch trust anchor by the review-gate's own objectives grading (the same source as `reviewPolicy`/`principals`) — these are content-shape cutovers of the same reviewed-committed trust class as the source constants they replace, never a merge-authority lever like `reviewPolicy`."
    ],
    example: `{
  "gateCutovers": {
    "objectivesSinceIssue": 404,
    "briefSectionsSinceIssue": 426,
    "documentationSinceIssue": 626,
    "briefRulesSincePr": 394,
    "agentBoxesRefusedSincePr": 396
  }
}`
  },
  {
    key: 'gateCutovers.objectivesSinceIssue',
    type: 'number (optional, non-negative integer)',
    semantics: [
      'The Issue number from which the `## Objectives` gate (`checkIssueObjectives`, `task_issue_create/task_issue_edit`, and `vinaya-check coherence`’s R1) applies. Absent → no cutover: every task Issue must carry `## Objectives`, from Issue 1.'
    ],
    example: `{ "gateCutovers": { "objectivesSinceIssue": 404 } }`
  },
  {
    key: 'gateCutovers.briefSectionsSinceIssue',
    type: 'number (optional, non-negative integer)',
    semantics: [
      'The Issue number from which the four judgment sections (`## Surface`, `## Parts`, `## Test plan`, `## Stop conditions`, via `checkIssueBriefSections`) are required. Absent → no cutover: required from Issue 1.'
    ],
    example: `{ "gateCutovers": { "briefSectionsSinceIssue": 426 } }`
  },
  {
    key: 'gateCutovers.documentationSinceIssue',
    type: 'number (optional, non-negative integer)',
    semantics: [
      'The Issue number from which `## Documentation` is required (folded into `checkIssueBriefSections`). Absent → no cutover: required from Issue 1. Typically higher than `briefSectionsSinceIssue`, since `## Documentation` shipped later.'
    ],
    example: `{ "gateCutovers": { "documentationSinceIssue": 626 } }`
  },
  {
    key: 'gateCutovers.briefRulesSincePr',
    type: 'number (optional, non-negative integer)',
    semantics: [
      'The pull-request number from which the four brief-shape rules (unpinned code claim, commands-carry-output, consumer-tests, defeat-cases) block in CI (`brief-shape` / `partitionBriefErrorsByRollout`). A PR below it has those findings reported as informational, never a failure. Absent → no cutover: the rules block from PR 1.'
    ],
    example: `{ "gateCutovers": { "briefRulesSincePr": 394 } }`
  },
  {
    key: 'gateCutovers.agentBoxesRefusedSincePr',
    type: 'number (optional, non-negative integer)',
    semantics: [
      'The pull-request number from which a checkbox `[agent]` Test Plan item is refused (`checkNoAgentBoxes`, via the same `brief-shape` rollout). A PR below it is grandfathered. Absent → no cutover: refused from PR 1. A distinct number from `briefRulesSincePr` — each rule keeps its own rollout window.'
    ],
    example: `{ "gateCutovers": { "agentBoxesRefusedSincePr": 396 } }`
  },
  {
    key: 'planning',
    type: 'object (optional)',
    semantics: [
      'Plan-time policy — what the Planner-facing gates in `task_issue_create`/`task_issue_edit` enforce about a task Issue before it reaches the forge.'
    ],
    example: `{
  "planning": {
    "collisionThreshold": 3,
    "reviewRoundLimit": 2,
    "reviewAgent": "same",
    "reviewModel": { "claude": "opus" },
    "autoApprove": false
  }
}`
  },
  {
    key: 'planning.collisionThreshold',
    type: 'number (optional, non-negative integer)',
    semantics: [
      "How many files two tasks may have in common before the one being written must declare a `Conflicts-with` edge on the other. `task_issue_create`/`task_issue_edit` compare this Issue's Boundary `Pinned files:` against every other open task Issue's pinned files and every open pull request's changed files: at or above this many shared files, with no `Conflicts-with` edge declared in either direction, the write is refused, naming the other task and the shared files.",
      'Under the threshold the Issue is accepted and each shared file is printed as a warning, with the task it is shared with — a small overlap is worth running in parallel, because a merge conflict over one or two files costs minutes while serializing a task costs a whole dispatch.',
      '`0` turns the refusal off entirely and leaves only the warning. Absent → `3`. The same comparison runs when a task is dispatched, scoped to open pull requests only; only the first fifty open pull requests are read, and the output says so when that bound was reached.'
    ],
    example: `{ "planning": { "collisionThreshold": 3 } }`
  },
  {
    key: 'planning.reviewRoundLimit',
    type: 'number (optional, positive integer)',
    semantics: [
      "How many independent review rounds in a row may bring no progress before review stops and only the Principal decides. A round that does not approve makes progress when it leaves fewer blocking findings open than every round since the last approval; the first round, and the first round after an approval, always do. A larger number allows more rounds in a row without progress, not more rounds in all, which have no maximum. The count of rounds spent is kept with the stored draft of the tranche on this machine and is never reset: revising the draft, submitting it again or opening a new chat leaves it as it was. Once review has stopped, `plan_review_start` is refused and `plan_review_status` shows the findings still open; `plan_review_decide` records the Principal's choice to allow one more round or to stop the plan.",
      'Absent → `2`.',
      '`vinaya.config.local.json` can set it for one computer, unless `hardSettings` locks it.'
    ],
    example: `{ "planning": { "reviewRoundLimit": 2 } }`
  },
  {
    key: 'planning.reviewAgent',
    type: '"same" | "different" (optional)',
    semantics: [
      'Which agent runs a plan review round. `same` reviews on the agent the Planner runs on; `different` reviews on the other agent (Claude Code when the Planner runs on Codex, Codex when it runs on Claude Code), so a plan is read by a second vendor. `planning.reviewModel` names the model the round runs on.',
      'Absent → `same`.'
    ],
    example: `{ "planning": { "reviewAgent": "different" } }`
  },
  {
    key: 'planning.reviewModel',
    type: '{ claude?: string, codex?: string } (optional)',
    semantics: [
      'The model a plan review round runs on, named per agent. A round takes the name given for the agent that reviews, which `planning.reviewAgent` decides; a name given for the other agent is not used. An empty name, a name that is not text and any other agent are refused when the configuration is read.',
      "Absent, or no name for the reviewing agent → the agent's own default.",
      '`vinaya.config.local.json` can name it for one computer, unless `hardSettings` locks it.'
    ],
    example: `{ "planning": { "reviewModel": { "claude": "opus" } } }`
  },
  {
    key: 'planning.autoApprove',
    type: 'boolean (optional)',
    semantics: [
      'Lets `vinaya build <document>` go on after the plan review without a person: it records the approval, publishes the plan’s Issues and starts the batch. It does so only when the newest review round judged the draft’s current fingerprint and approved it, no blocking finding is open and the whole-plan check reports none. A blocking finding of the check or of the review is first corrected by a revising Planner, within the limit of plan review rounds without progress and unless a finding needs a person; otherwise the command stops where it stops with the key off and says why. The approval is stored, reported and posted on each Issue as the configuration’s, naming the review round, never as the Principal’s.',
      'Every step taken without a person needs a forge login on the Principal list and is refused inside an agent session Vinaya dispatched. `plan_approve` with `by: configuration`, and a publication that has only that approval, judge the key, the login and the session themselves.',
      'Absent means off. Read from the default branch’s configuration only, so a pull request cannot turn it on for itself; a configuration that cannot be read counts as off.',
      '`vinaya init` writes it as `true` into the configuration file it creates in a project without one. It adds or changes it in no file that exists, and neither does `vinaya upgrade`.',
      'It changes nothing about the plan review’s questions and verdict, its round limit, the Issue write gate, the reviews and required checks of a pull request, `factoryMode` or `vinaya vibe ship`.',
      '`vinaya.config.local.json` can set it to `false` on one computer, unless `hardSettings` locks it: the build then waits for a person.'
    ],
    example: `{ "planning": { "autoApprove": true } }`
  },
  {
    key: 'prePush',
    type: 'object (optional)',
    semantics: [
      "The pre-push hook's test-file selector (`lib/test-selector.ts`) chooses what to run by import-graph reachability from the diff — a rule whose own input is the repository itself (a generated file, an exec bit, a manifest re-derived from the repo tree) is never reached by that graph, so it never runs at push time on its own merits. This object is the escape hatch."
    ],
    example: `{
  "prePush": {
    "alwaysRun": ["apps/cli/tests/ci-shards.test.ts"]
  }
}`
  },
  {
    key: 'prePush.alwaysRun',
    type: 'string[] (optional)',
    semantics: [
      "Glob patterns (matched against a test file's repo-root-relative path) naming test files that run on EVERY push regardless of reachability — additive only, on top of whatever the import graph already selects, never a narrowing of it. Every test file added or renamed in the diff also runs unconditionally, with no config needed for that half."
    ],
    example: `{
  "prePush": {
    "alwaysRun": [
      "apps/cli/tests/ci-shards.test.ts",
      "apps/cli/tests/checks/changeset-coverage*.test.ts"
    ]
  }
}`
  },
  {
    key: 'prePush.readyTests',
    type: "{ mode: 'ci', workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' } (optional)",
    semantics: [
      "Opts a self-hosting repository's version-2 ready push, and the driver-owned repair pushes on its own open pull request, into required-CI testing: those pushes keep lint, every registered local check and the affected typecheck, and defer the automatic selected test suite to the named required check on the approved current head. The run reaches ready-for-merge only once that check, in that workflow's run for that head, completed successfully.",
      'Read from the default branch only — never from a task branch, a local override or an environment value — and a failed read refuses rather than deferring. Absent means local tests. The one supported value is the pair shown; any other value is refused. Approved explicit Test Plan commands still run locally, through the driver, on the head being published.',
      'Deferral is only where the selected tests run. The required check the publication owes is `prePush.requiredCi`; when that key is absent, this opt-in supplies the same pair as it, and removing the opt-in removes that supplied obligation — so a repository that moves its tests back to local pushes and still owes the check declares `prePush.requiredCi`.'
    ],
    example: `{
  "prePush": {
    "readyTests": { "mode": "ci", "workflow": ".github/workflows/ci.yml", "check": "Vinaya CI" }
  }
}`
  },
  {
    key: 'prePush.requiredCi',
    type: "{ workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' } (optional)",
    semantics: [
      "Names the required current-head check a self-hosting repository's version-2 publication owes, independent of where its selected tests run: a ready or repair publication whose tests ran locally owes it exactly as a deferred one does. The run reaches ready-for-merge only once that check, in that workflow's latest run attempt for the current published head, completed successfully; a missing workflow or job, a skipped or neutral result, another workflow or head, a stale attempt or unrelated green checks never complete it.",
      'Read from the default branch only, like `prePush.readyTests`; a failed read refuses completion. When absent, a `prePush.readyTests` opt-in supplies its pair; both set with different pairs is refused. Absent with no opt-in, nothing extra is owed. The one supported value is the pair shown.'
    ],
    example: `{
  "prePush": {
    "requiredCi": { "workflow": ".github/workflows/ci.yml", "check": "Vinaya CI" }
  }
}`
  },
  {
    key: 'prePush.roundTests',
    type: "'change' (optional)",
    semantics: [
      "Chooses the smaller test plan for a review round in a self-hosting repository: of the tests the selection picks for the whole branch, a round keeps the test files the branch changed or added, those beside a changed file whose name starts with that file's name, the ones every push runs, the listed rule tests and any the caller names. The rest run only in the required check, which runs every test for a pull request whose base commit has this setting.",
      'Needs `prePush.readyTests`, which hands the tests to that check; a configuration without it is refused, as is any other value. Read from the default branch only. Absent means a review round runs what it runs today.'
    ],
    example: `{
  "prePush": {
    "readyTests": { "mode": "ci", "workflow": ".github/workflows/ci.yml", "check": "Vinaya CI" },
    "roundTests": "change"
  }
}`
  },
  {
    key: 'prePush.advisoryWorkflows',
    type: 'string[] (optional)',
    semantics: [
      "Lists workflow files, each a path under `.github/workflows/`, whose runs never hold a review-loop run. The loop's CI read counts none of their check runs or workflow runs, so one that fails, is cancelled or never gets a runner neither sends the Developer back nor makes the head red; a check of any other workflow that did not pass still does. An entry that is not a workflow file path under `.github/workflows/` is refused.",
      'Read from the default branch only. Absent means no advisory workflow, so every other workflow is read as before. The list never relaxes the strict required check: a workflow named by `prePush.requiredCi` is still read and still required.'
    ],
    example: `{
  "prePush": {
    "advisoryWorkflows": [".github/workflows/sandbox-conformance-macos.yml"]
  }
}`
  },
  {
    key: 'report',
    type: 'object (optional)',
    semantics: [
      "Policy for `vinaya-pr-report`'s evidence runner (Group C, the Test Plan's `[agent]` fenced command list)."
    ],
    example: `{ "report": { "commandTimeoutMs": 900000 } }`
  },
  {
    key: 'report.commandTimeoutMs',
    type: 'number (optional)',
    semantics: [
      'The wall-time budget, in milliseconds, for each `[agent]` Test Plan command the evidence runner executes. Defaults to `900000` (15 minutes), capped at `3600000` (1 hour) — a config load refuses a value above the cap. A command that exceeds it is recorded in `VINAYA:EVIDENCE` as `timeout` alongside the budget it exceeded, never silently dropped — raising this key up to the cap is the sanctioned way to give a genuinely slow command more room; the runner never reads a bigger number from anywhere else.',
      '`vinaya.config.local.json` can set it for one computer, under the same cap, unless `hardSettings` locks it: it counts for the test commands a task run starts itself, never for a report `vinaya-pr` writes on its own.'
    ],
    example: `{ "report": { "commandTimeoutMs": 1800000 } }`
  },
  {
    key: 'logPublish',
    type: 'refused (any value)',
    semantics: [
      'Removed: telemetry is never posted to a tracker or a code host in any form, so the comment-posting flush and its `issue`/`pr`/`webhookUrl` destinations are gone. The key is still declared — refused, not silently stripped — so a config that still carries it fails config load loudly, naming `logs` as its replacement, rather than silently losing the setting.'
    ],
    example: `{ "logs": { "url": "https://ingest.example.com/vinaya" } }`
  },
  {
    key: 'batch',
    type: 'object (optional)',
    semantics: ['Configuration for starting batches of tasks from published tranches.'],
    example: `{ "batch": { "maxCapacity": 4 } }`
  },
  {
    key: 'batch.maxCapacity',
    type: 'positive integer (optional)',
    semantics: [
      'Caps the capacity of a new `batch run`. Omit this key to cap capacity at one. The command reports the configured maximum on refusal.',
      '`vinaya.config.local.json` can set it higher or lower for one computer, unless `hardSettings` locks it.'
    ],
    example: `{ "batch": { "maxCapacity": 4 } }`
  },
  {
    key: 'factoryMode',
    type: 'boolean (optional)',
    semantics: [
      "Lets a batch merge a task's pull request itself, once the code host reports it mergeable and clean or unstable at the head the run published, every check and commit status the code host requires for it has completed passing and every other check is only queued, in progress or cancelled before a step ran (a failure, a time-out or a cancellation after a step blocks, and so does the Principal's test plan wait while it holds), the newest code review approves and the newest security review passes that head, and no Principal ruling is newer than the publication. Absent means off: the batch shows the task as ready to merge and merges nothing, then continues when a person merges. Read from the default branch's configuration only, so a pull request cannot turn it on for itself. The changesets release pull request is never merged by a batch.",
      '`vinaya.config.local.json` can set it to `false` on one computer, unless `hardSettings` locks it: nothing started there merges, and the pull request reads ready to merge.'
    ],
    example: `{ "factoryMode": true }`
  },
  {
    key: 'vibeAutoMerge',
    type: 'boolean (optional)',
    semantics: [
      'Lets `vinaya vibe ship` merge its own pull request. After both reviews pass it waits up to an hour for the checks on the pushed commit, then merges under the conditions of `factoryMode`, which it does not need to be on: both reviews approve that commit, the required checks are green, there is no conflict, no `riskyChanges` path is touched, the computer is not paused, and it is not the changesets release pull request. Otherwise it merges nothing and says why. Absent means off: a person merges. Read from the default branch’s configuration only, so a shipped branch cannot turn it on for itself.',
      '`vinaya.config.local.json` can set it to `false` on one computer, unless `hardSettings` locks it: a ship from there merges nothing.'
    ],
    example: `{ "vibeAutoMerge": true }`
  },
  {
    key: 'riskyChanges',
    type: 'array of { name, paths, person } (optional)',
    semantics: [
      'With factory mode on, a pull request touching a listed path waits for a person to merge. Each entry names a part, one or more repository-relative paths and the GitHub login to ask. Files, folders, and patterns with `*` within a path segment or `**` across segments are supported.',
      'Read from the default branch only. When the list has entries, changes to `vinaya.config.json` wait for the people on the list. GitHub merge permissions stay the same. `vinaya doctor` warns about paths matching no tracked file.'
    ],
    example: `{ "riskyChanges": [{ "name": "Payments", "paths": ["src/payments/"], "person": "octocat" }] }`
  },
  {
    key: 'scopeBoundary',
    type: '"refuse" | "record" (optional)',
    semantics: [
      "Chooses what a publication does with a path outside the task's Surface that is not a protected administrative path, once a non-scope Principal ruling has continued the run. `refuse` stops the publication, naming the path and the ruling. `record` publishes the path, writes one driver-log line per such path naming the ruling, and marks the path in the pull request body's beyond-Surface block as added after that ruling. Absent means `refuse`; any other value is refused by the schema. A protected administrative path the Surface does not cover, a continuing ruling that cannot be read and a Surface that cannot be read refuse in both modes. Read from the default branch's configuration only, so a pull request cannot switch its own guard to `record`.",
      '`vinaya.config.local.json` can set it to `refuse` on one computer, never to `record`, unless `hardSettings` locks it.'
    ],
    example: `{ "scopeBoundary": "record" }`
  },
  {
    key: 'agentLocalPorts',
    type: 'boolean (optional)',
    semantics: [
      "Lets a role with a shell of its own, on Claude Code and on Codex, listen on this machine's ports and connect to them, so a test that starts a server or talks to a local database can run. A role that runs no commands never gets it. Absent means off. Read from the default branch's configuration only, so a pull request cannot turn it on for itself; a configuration that cannot be read leaves it off.",
      "On macOS it opens every port of the machine, not only the test's own: a local proxy, a debugger, a database or a development server that has internet can then be used by the agent, and through it the agent may reach what its own list refuses. A server that listens on all addresses may be called from other machines. Turn it on only for a machine where nothing of that kind runs, or where the owner accepts it.",
      "Hosts outside the role's list stay refused on Claude Code. An older Codex on macOS is an exception: with the option on, Codex 0.160.0 also lets the agent connect to port 53 of any host, on the internet or on the local network, past the role's list, so what the agent can read can be sent out that way. Codex 0.174.0 does not. The versions between them were not tried, so treat any Codex below 0.174.0 as open and update it before turning the option on.",
      "On Linux, Claude Code's documentation says that its key has no effect, because each sandboxed command has its own localhost. Codex's documentation says that its key allows wider local and private network access and names no difference between systems; it was not tried on Linux.",
      'It applies to a task run and to an evaluation trial. The older role dispatch, single-role evaluations, plan reviews and the Council do not read it and keep the refusal.',
      '`vinaya.config.local.json` can set it to `false` on one computer, never to `true`, unless `hardSettings` locks it.'
    ],
    example: `{ "agentLocalPorts": true }`
  },
  {
    key: 'agentPackageServers',
    type: 'string[] (optional)',
    semantics: [
      "The project's own package servers. To add one, write its exact host name in this list: no wildcard, scheme, port, path or user name, no IP address and no local name, each of which is refused. In a task run, a role that runs commands may then reach these hosts beside its own, on Claude Code and on Codex. Absent means none. Read from the default branch's configuration only, so a pull request cannot add a server for itself; a configuration that cannot be read adds none.",
      'PyPI needs `pypi.org` and `files.pythonhosted.org`, both. Maven Central needs `repo.maven.apache.org`. The Gradle wrapper needs `services.gradle.org`, `github.com` and `release-assets.githubusercontent.com`. A plugin from the Gradle plugin server needs `plugins.gradle.org` and `plugins-artifacts.gradle.org`.',
      "With servers listed, `pip`, Maven and Gradle keep their downloads in the role's scratch folder. Maven works on Claude Code from version 3.9 on, and not when the run's folder has a space in its path. Neither Maven nor Gradle works on Codex yet. On macOS Gradle also needs `agentLocalPorts`, because it opens a port of its own on this machine before it does anything.",
      'A listed server can also receive what an agent can read, including a password a package tool saved in your home folder, such as in `~/.m2/settings.xml`, `~/.gradle/gradle.properties`, `~/.pypirc` or `pip.conf`, so list only servers you trust with that.',
      'Reviewers, evaluation trials, plan reviews, the Council and the older role dispatch never get the list.',
      '`vinaya.config.local.json` can remove servers on one computer, unless `hardSettings` locks the list: only the names both lists hold are kept, and a server only that file names is never added.'
    ],
    example: `{ "agentPackageServers": ["pypi.org", "files.pythonhosted.org"] }`
  },
  {
    key: 'runtimeDir',
    type: 'string (optional)',
    semantics: [
      "The one directory every file a task's run writes lives under, laid out as `<runtimeDir>/tasks-execution/<task>/` with the task's files classified by nature: `control/` for the control-store records, `sessions/` for vendor session ids, `hooks/` for the per-run documentation-check files, `output/` for raw agent output and the driver's own log, `rounds/<n>/` for that round's reviewer hand-off files and its read-only candidate, and the driver lock at the task folder's root. Absent — this key's own default — runs write under `~/.vinaya/runtime/<owner>-<repo>` instead; the repository segment is kept there because task numbers repeat across repositories.",
      "Set it to put the tree on a disk with room, or somewhere an existing backup and retention policy already covers. The `logs` setting's own default folder (below) sits under this directory, so moving `runtimeDir` moves the default telemetry destination along with it — a configured `logs.folder`/`logs.url` is unaffected either way.",
      "Repo-local only, and absolute. It is stripped from the machine-global `~/.vinaya/config.json` with a warning, the same as `checks`/`roles`/`principals`/`releaseActor`/`tokens`: only the DEFAULT carries the `<owner>-<repo>` segment, so a machine-wide value would collapse every repository into one tree and give two repositories' identically-numbered tasks the same driver lock, ownership epochs and session records. A relative path is refused (each process would resolve it against its own working directory), and so is one naming a directory inside the repository (a confined role can write there).",
      "Read from the default branch only by an unattended caller, the same rule `logs` carries: a value the working tree declares but the default branch does not is refused and the per-repository default is used instead, so a pull request under review cannot redirect the driver's own lock, control records and reviewer hand-off files into a tree its own agent is allowed to write. An interactively-run command honours the working tree directly.",
      'Changing it does not move what earlier runs left behind — nothing reads or migrates the old folders, so let a run in flight finish, or cancel it, before changing this key.'
    ],
    example: `{ "runtimeDir": "/var/lib/vinaya/runs" }`
  },
  {
    key: 'runner',
    type: '"vinaya-engine" | "atta-engine" (optional)',
    semantics: [
      'Names the task runner, and the Engine is the only one. An absent key runs the Engine. `atta-engine`, the Engine runner’s earlier name, is still accepted and read as `vinaya-engine`, here, in the flag and in a recorded run. `standalone` is refused at config load, and by `task run --runner standalone` before the Issue is assigned or any file is written, with a message saying the standalone runner was removed and that deleting the `runner` setting or the `--runner` flag runs the task on the Engine. Any other value is refused at config load too.',
      'vinaya-engine starts the Engine runner as a Bun subprocess with the resolved task, agent and model, so it needs Bun on the PATH. The published package carries the Engine runner as a built program, `dist/programs/run-engine.js`, beside a copy of the process files it loads under `dist/vinaya-strict`; a checkout of this repository starts the runner’s source file. When the Engine runner file is absent or Bun is not on the PATH, the run is refused with one message naming the cause and what to install, before the Issue is assigned or a runner recorded; no other runner is offered. The Engine Log reaches the configured destination, a server included.',
      'Each run records the runner it used. A run with no recorded runner, or a record that cannot be read, is an Engine run for start, status, resume, cancel and switch. A run whose record names the removed standalone runner is refused by start, resume and switch with a message naming the task and saying its run cannot be continued; `task status` still lists it and says the same, and nothing rewrites the record.'
    ],
    example: `{ "runner": "vinaya-engine" }`
  },
  {
    key: 'logs',
    type: 'false | object (optional)',
    semantics: [
      '`false` disables every Log destination for both runners: no folder files, no server retry outbox and no server requests, including synchronous process-exit recording.',
      "Where the Vinaya Log delivers events LIVE, as they occur — no end-of-round batch, no tracker or code-host comment, and no `logPublish` key any more (removed: a config still carrying it is refused, naming this key). A folder (`logs.folder`) or a server (`logs.url`), never both. Absent — this key's own default — events go to a folder under this repository's own `runtimeDir`: `<runtimeDir>/logs/<owner>-<repo>/<task>.ndjson`, one line appended per event, in order, readable while the run is still going.",
      `A server destination (\`logs.url\`) delivers each event as it occurs too: the sink appends it to a small local retry queue first, then drains that queue in one POST — the queue holds events only while the server is unreachable, and a later event's own drain catches up whatever is still queued, in order, once it is back. \`logs.headers\` are extra HTTP headers merged into that POST; a value may reference an environment variable with \${VAR_NAME} instead of a literal secret, resolved at delivery time so a credential never sits in the committed config.`,
      "Read from the default branch only by an unattended caller, the same rule `runtimeDir` carries: a `logs.folder`/`logs.url` the working tree declares but the default branch does not is refused, and the per-repository default folder is used instead — a pull request under review cannot redirect an unattended run's own telemetry by editing its own diff. An interactively-run command honours the working tree directly. `logs.folder` must also be an absolute path, for the same reason `runtimeDir` requires one.",
      "A CI job never falls back to a folder, credentialed or not: it delivers to the configured `logs.url` when this job's own environment resolves every referenced header credential to a real value, and otherwise records nothing for this run and says so in the job's own output — never a tracker, a code-host comment, or a CI artifact. A job holding no credential (a fork pull request; GitHub withholds repository secrets from one) is exactly this second case, not a failure.",
      '`logs.otlp` is an optional OpenTelemetry HTTP(S) base address with a required `url` and optional `headers` supporting ${VAR_NAME} references. It can stand alone or accompany `logs.folder` or `logs.url`. The log send command appends `/v1/traces` and `/v1/logs` to its path and preserves its query string. Interactive calls read the working tree. Unattended calls and CI read the default branch, and CI requires every referenced credential.',
      "`logs.keepDays` is the number of whole days a run's local copy is kept, counted from each file's last write; at least 1, and 90 when absent. A run that opens a Log handle deletes the traces and logs files of its repository's local copy that were last written longer ago than the window, with their delivery state; newer files stay. An unattended run reads no working-tree setting for it and keeps the default window. A value below 1, or one that is not a whole number, is refused when the configuration loads, naming `logs.keepDays`.",
      '`logs.keepUnsentDays` applies when records are sent to a server: a local file that still holds an undelivered record is kept this many days instead of `logs.keepDays`; 30 when absent, and never less than `logs.keepDays`.',
      '`logs.sendSeconds` is the longest a command waits, when it ends, on sending its records; from 1 to 60, and 3 when absent.',
      '`logs.events` declares the repository\'s own log events by name, each `<namespace>.<event>` (lowercase, at most 64 characters; the `vinaya.` namespace is reserved) with at most 20 flat `fields`, each typed `"text"`, `"number"`, `"boolean"`, or a list of words the value must be one of. Every declared field is required; nested values and lists are never a value, and a text value is at most 500 characters. A declaration that breaks a rule is refused at load, naming the entry. A declared event is recorded as one `custom` line; an undeclared or malformed one writes none and records one `operation` refusal (`log.emit`) naming the reason and the field names, never the values. Not a destination, so not read from the default branch only.'
    ],
    example: `{
  "logs": {
    "url": "https://ingest.example.com/vinaya",
    "headers": { "authorization": "Bearer \${VINAYA_LOG_TOKEN}" },
    "events": {
      "acme.deploy": { "fields": { "env": ["prod", "staging"], "count": "number", "ok": "boolean" } }
    }
  }
}`
  },
  {
    key: 'missionControl',
    type: 'object (optional)',
    semantics: [
      'When Mission Control shows a silent run as quiet and when as presumed dead, in minutes. `quietMinutes` is 5 when absent and `presumedDeadMinutes` 10. Each is at least 1 and `quietMinutes` is the smaller; a configuration that breaks this is refused. Vinaya Brain reads them from each repository it shows.'
    ],
    example: `{ "missionControl": { "quietMinutes": 8, "presumedDeadMinutes": 20 } }`
  },
  {
    key: 'findings',
    type: 'object (optional)',
    semantics: [
      'The thresholds `vinaya findings` judges counts against. Each field is optional and must be a positive number; zero, a negative number or a non-number is refused when the configuration loads, naming the field.',
      '`minRuns` is the fewest runs the filters must keep before any finding is returned (5 when absent). `count` is how many occurrences a repeated refusal, pause, ruling, check not passing or finding category needs (3 when absent). `rounds` is the round count above which a task is over (5 when absent). `minutes` is the total run minutes above which a task is over (120 when absent).',
      'Read from the working tree by the command, which only reads and never writes the configuration.'
    ],
    example: `{ "findings": { "minRuns": 10, "count": 5, "rounds": 6, "minutes": 180 } }`
  },
  {
    key: 'council',
    type: 'object (optional)',
    semantics: [
      'The `council` key sets how many runs one investigation reads and turns on `vinaya council next` and `vinaya council advise`. `maxRuns` is the most runs, newest first, whose Log records one investigation hands to the agent; it must be a positive whole number (20 when absent). Zero, a fraction, a negative number or text is refused when the configuration loads, naming the field.',
      '`vinaya.config.local.json` can set `maxRuns` for the investigations started on one computer, unless `hardSettings` locks it. It can also set `automatic` and `advisor` to `false`, so no run on that computer starts the command by itself; a typed command still works.',
      '`maxRuns` is read from the working tree by the commands, which only read and never write the configuration.',
      '`automatic` turns `vinaya council next` on; without it that command starts no session. All five fields are required and no other is taken; a configuration that breaks this is refused, naming the field. `agent` is `claude` or `codex`. `model` is the model the session runs, required so that no start runs on a default of the vendor. `merges` is how many tasks must have merged since the last start for an investigation to be due, a whole number of at least 1. `minutes` is the lost time that makes one due earlier, and the least a picked finding must have lost, a whole number of at least 10, since a smaller loss is left out of the findings. `perDay` is the most investigations the command starts in any 24 hours, a whole number of at least 1.',
      "`automatic` is read from the default branch's configuration only, never the working tree, because it spends the person's subscription.",
      '`advisor` turns `vinaya council advise` on; without it that command starts no session. All four fields are required and no other is taken; a configuration that breaks this is refused, naming the field. `agent` is `claude` or `codex` and `model` the model it runs. `checkerModel` is the model of the other agent, which judges a ruling. `perDay` is the most questions asked in any 24 hours, a whole number of at least 1. It too is read from the default branch’s configuration only.'
    ],
    example: `{ "council": { "maxRuns": 10, "automatic": { "agent": "claude", "model": "claude-sonnet-5-5", "merges": 5, "minutes": 60, "perDay": 1 } } }`
  }
] as const

/**
 * The documented home of `vinaya check --plan --json`'s `schema: 1` shape
 * (`apps/vinaya/cli/src/commands/check.ts`), field by field — not part of
 * `vinaya.config.json` itself, but the config reference's natural companion:
 * this is what reading the resolved config back out looks like.
 */
export type PlanJsonField = {
  key: string
  type: string
  semantics: string[]
}

export const PLAN_JSON_SCHEMA: readonly PlanJsonField[] = [
  {
    key: 'schema',
    type: '1',
    semantics: [
      'The envelope version. Additive evolution only — a field is never removed or retyped under the same version number.'
    ]
  },
  {
    key: 'checks',
    type: 'Record<name, { state, source, env, envAnyOf?, scope }>',
    semantics: [
      'The fully resolved check registry, keyed by name — every core and config entry, after override/additive resolution.'
    ]
  },
  {
    key: 'checks.<name>.state',
    type: `'default' | 'overridden' | 'additive'`,
    semantics: [
      '`default`: shipped with Vinaya, unmodified. `overridden`: a config entry currently claims this (core) id and satisfies its contract. `additive`: a wholly new, namespaced entry.'
    ]
  },
  {
    key: 'checks.<name>.source',
    type: `'core' | 'config'`,
    semantics: ['Where the resolved spec came from — `registry.ts` (`core`) or `vinaya.config.json` (`config`).']
  },
  {
    key: 'checks.<name>.env',
    type: `Record<string, 'passthrough' | 'optional' | 'literal' | 'anyOf'>`,
    semantics: [
      'How each declared env var resolves — never the actual value. A security reviewer auditing the plan needs to see "reads the caller’s real token" vs. "sets a fixed string," never the token or string itself.'
    ]
  },
  {
    key: 'checks.<name>.envAnyOf',
    type: 'Record<string, string[]> (optional)',
    semantics: ['Present only for `anyOf`-labeled env keys — the full member list for that key.']
  },
  {
    key: 'checks.<name>.scope',
    type: `'diff' | 'full'`,
    semantics: ['The resolved check’s scope, echoed from its `CheckSpec`.']
  },
  {
    key: 'roles',
    type: '{ available: true, resolved: Record<name, {...}>, errors: RoleResolverFailure[] } | { available: false, reason: string }',
    semantics: [
      '`available: false` only when no bundled doctrine can be found next to this CLI install (nothing to resolve core roles against) — `reason` names why. Otherwise `available: true`, with the fully resolved role registry.'
    ]
  },
  {
    key: 'roles.resolved.<name>.state',
    type: `'default' | 'overridden' | 'additive'`,
    semantics: [
      '`default`: a core doctrine role, unmodified. `overridden`: a config entry currently claims this (core) role id and satisfies its contract. `additive`: a wholly new, namespaced role.'
    ]
  },
  {
    key: 'roles.resolved.<name>.source',
    type: `'core' | 'config'`,
    semantics: [
      "Where the resolved contract came from — bundled doctrine (`core`) or `vinaya.config.json`'s `roles` (`config`)."
    ]
  },
  {
    key: 'roles.resolved.<name>.rendersAs',
    type: 'string',
    semantics: [
      'The role\'s own `role_id` — the identifier every downstream consumer actually sees. Equal to `<name>` for `default`/`overridden`; the post-"/" segment of `<name>` for `additive` (the registry-id/render-id decoupling that lets `acme/qa-lead` register under that whole key but render as `qa-lead`).'
    ]
  },
  {
    key: 'roles.resolved.<name>.title',
    type: 'string',
    semantics: ["The resolved contract's own `title` frontmatter."]
  },
  {
    key: 'roles.resolved.<name>.gating',
    type: `'core' | 'inert'`,
    semantics: [
      "`core` for every `default`/`overridden` entry — it participates in core enforcement (doctrine's own `ACTIONS.performedBy` wiring). `inert` for every `additive` entry — documentation-only, since no core `ACTIONS` entry can name a render id core doctrine never declared."
    ]
  },
  {
    key: 'roles.errors',
    type: 'RoleResolverFailure[]',
    semantics: [
      "Every role-resolution failure (a malformed `roles` entry, a `role_id` mismatch, a render-id collision, a bare key matching no core role id) — rendered inline, never dropped. Non-empty `roles.errors` makes `--plan`'s own exit code non-zero, same as a non-empty top-level `errors` does for `checks`."
    ]
  },
  {
    key: 'roles.reason',
    type: 'string',
    semantics: ['Present only when `roles.available` is `false` — why no doctrine could be resolved.']
  },
  {
    key: 'errors',
    type: 'ResolverFailure[]',
    semantics: [
      'Every `FAIL_CLOSED` entry (a bare key with no namespace matching no core check) — rendered inline, never dropped. Non-empty `errors` always exits non-zero; `--plan` never swallows a failure to render a clean-looking table.',
      'Non-empty `errors` is also what real execution refuses on: `vinaya-check` runs NOTHING while any entry is unresolvable, so a non-empty `errors` here is a preview of a refused run, not an advisory.'
    ]
  }
] as const
