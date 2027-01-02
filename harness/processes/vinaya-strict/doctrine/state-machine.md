---
sidebar_title: State Machine
---
# State Machine — the Vinaya Model

The constitution. This document defines the **Vinaya** model — the authoritative reference for artifacts, mutation permissions, authority hierarchy, escalation paths, and governance mechanics. Vinaya is governance plus orchestration of delegated AI execution; it is not project management (there is no product plan, timeline, or resource tracking here).

**Vinaya is forge-native, orchestrator-independent.** It depends on a Git forge (GitHub/GitLab) as its source of truth for execution state — task status is *derived* from Issue/branch/PR/merge state, never stored. It does not depend on any orchestration tool. Where this document names a specific tool (in this repo, Cetana), it is naming *this repo's* orchestration tool by way of example; Vinaya itself names no tool, and a tool may know Vinaya while Vinaya does not know the tool.

**What Vinaya governs — and what it does not.** Vinaya governs the **software-delivery workflow**: turning intent into reviewed, spec-conformant, merged code produced by AI agents, with humans at the gates. Its unit of governance is *the change* — is this AI-written diff planned, reviewed, and merge-worthy? This is a distinct layer from **agent-runtime governance** (the "control plane" category — policy gates on an agent's live actions: *should this running agent be allowed to send this email / hit this API right now?*). That is a different layer, solved by different tools, and Vinaya neither competes with it nor depends on it; a team that needs runtime action-gating runs such a layer *beneath* its agents, beside Vinaya. Vinaya's seam is the dev workflow, derived-from-the-forge, with the human checkpoints that let a team adopt agents without losing visibility or control. State the seam plainly when describing Vinaya; do not describe Vinaya in the vocabulary of runtime control planes (pre-dispatch action gates, policy-as-code over tool calls) — that is a different layer and the conflation misleads.

If you are unsure whether an action is permitted, the answer is here. If a role doc and this document conflict, this document wins.

For the prose walkthrough (thirteen phases), see `process.md`. For the tranche/task model, see `tranche-model.md`. For role-specific instructions, see `roles/`. For the role-seam contracts, see `contracts/`.

**`vinaya doctrine --role <name> --print` is a seat's one-hop entry.** An agent's generated skill or slash command shells out to this exact invocation and treats its output as the session's own operating instructions — no second file to read. For an agent role (every `actor: agent`/`either` role, `principal` excluded — it is `actor: human` and never resolves through `--role` at all), that output's first line is a fixed, per-role acknowledgement token declared in the role file's own frontmatter; the role's text requires the agent's first session message to echo that token verbatim, so a transcript proves the doctrine was actually read with one search — in an interactive session; a Developer, reviewer or security session the review loop dispatched gives no receipt, since the driver supplies the doctrine and reads only the turn's result or output files. Every agent role but the Operator — whose grant is already the mechanical `allowed-tools` list checked at `roles/operator.md` §"you never invent authority" — also declares the verbs its prose forbids as denied tools in its frontmatter; the generated skill carries that list forward as a disallowed-tools grant where the host enforces one, and as a plain body line naming the denial where it does not.

---

## Section 1: Purpose

The operational model is not role-based. It is a **state transition system**.

Artifacts have states. Roles are interfaces authorized to trigger certain transitions:

```
Artifact class
  → state (draft, ratified, target, superseded, ...)
  → authorized transitions (who can mutate, ratify, retire)
  → escalation path (what happens when a decision exceeds role authority)
```

Roles exist because different decisions require different accountability levels. The Principal is accountable for irreversible (Type 1) decisions. The Planner is accountable for reversible (Type 2) decisions within a ratification window. The Developer executes. The Reviewer (code and security specializations) judges shipped code with fresh context but cannot mutate it. The Archivist closes out.

The conversational role set is: **Principal, Planner, Developer, Reviewer** (plus the non-conversational Archivist). The Reviewer was added to an earlier three-role model, making it four. **The Planner has two acts** (`roles/planner/reference.md` § The dispatch act) — plan and dispatch — rather than being split across two roles: a task's Issue-cutting and its later dispatch gate check are the same role's two passes, one entry gate each, not two role docs. (2026-09: the former Brief Author role was retired and folded into the Planner's dispatch act; the role count dropped from five to four.) Architecture and design conversation is work the Planner does with the Principal, not a third seat. Security is a specialization of Reviewer, not a separate role. **Verification (`roles/developer/reference.md` § Verification) is a *phase*, not a fifth role:** it is jointly satisfied by the Developer-agent (the `[agent]` half of the brief's Test Plan) and the Principal (the `[principal]` half), so the role count remains unchanged (June 2026). The per-task **Archivist** named above closes out a single task at merge; a distinct non-conversational role, the **Tranche Archivist** (`roles/tranche-archivist.md`), closes out a whole tranche at Phase 13 — neither is conversational, so both sit outside the conversational role set without changing its count.

**Role seams are governed by contracts.** Where one role hands work to the next (Planner → Developer, Developer → Reviewer, …), what crosses the boundary is defined **once**, in a contract file under `doctrine/contracts/`, not described twice in two role docs (which drift). A contract is the single source of truth for its seam: the producing role fills it, the consuming role drains it, and the two role docs *point at* the contract rather than redefining it. The first is `contracts/planner-developer.md`; others are added as each seam is modeled. See Section 2 (Class 1) and Section 3.

**A task is a forge Issue, and its status is derived, never stored** (see Section 2, Class 2, and `tranche-model.md` §3). No role writes a status field; transitions are facts about the forge (branch exists, PR open, review decision, merged).

"What can I do?" → the mutation permission matrix. "Whose decision is this?" → the authority hierarchy. "What if I'm stuck?" → the escalation paths. "Is what I'm doing consistent with what was decided?" → the ratified spec for that surface. "What must I hand the next role?" → the seam contract. "Which label goes where?" → the label vocabulary (Section 14).

### One Vinaya model, at the root. Always orient from there.

There is exactly one Vinaya model in this monorepo, in the process folder `harness/processes/vinaya-strict/` (constitution, flow, roles, skills, contracts, the project registry `projects.md`). It exists nowhere else. **Any agent, executing any task for any project — an app, a package, a library, the monorepo itself — orients from `vinaya-strict/` first:** it reads the constitution and the role doc there, and the active tranche on the forge — its Milestone and labeled Issues. It never expects a per-project copy of the model.

Living **state** is held in no folder at all. Active, blocked and finished work is derived from the forge — Issues, branches, pull requests, Milestones — and anything genuinely non-derivable is an ordinary open Issue, closed when resolved. No project carries a state directory or a copy of the model, which is what forces every agent back to `vinaya-strict/` for the rules and to the forge for the state.

---

## Section 2: Artifact Classes

Every artifact falls into one of five persistence classes. Persistence class determines how long it survives, how it's recovered, and what authority mutates it.

### Class 1: Repo files (canonical, git-tracked)

**What:** Specs (`apps/*/specs/*.md`), skills (canonical `doctrine/skills/*/SKILL.md`, with a generated agent-surface view e.g. `.claude/skills/*`), **role-seam contracts (`doctrine/contracts/*.md`)**, agent definitions, Vinaya model docs (`vinaya-strict/*.md` + `vinaya-strict/{roles,contracts,diagrams}/*.md`), source code, scripts, CI workflows.

**Persistence:** Survives anything short of repo deletion. Git history preserves every mutation with authorship and timestamp.

**Create:** PR merged to main by Principal (or delegated merge for Tier 0/1).
**Mutate:** PR opened by Developer, reviewed by Reviewer (code + security) and Planner (specs) and Principal (code), merged by Principal.
**Read-only:** All roles always.

**Contracts change as a unit.** A role-seam contract (`contracts/*.md`) is the single source of truth for what crosses a role boundary. Editing it is a **Tier 3** change, because it alters a cross-role interface; and the producer and consumer sides change **together** — you cannot change what one role emits without, in the same PR, updating what the next role consumes. The two role docs on either side reference the contract; they never redefine the seam, so they need no field-level edit when the contract's *prose* changes, but the same PR must confirm both still point at it and match. (The first contract is `contracts/planner-developer.md`: the Planner's dispatch act produces, Developer consumes.)

### Class 2: Forge objects (execution state + audit)

**What:** Issues (a task **is** an Issue — identity + metadata: the `vinaya/tier:*` label, the `Project:` field, ticket link, dependency/conflict references — see Section 14 for the label vocabulary and the field-vs-label rule), Pull Requests, review decisions, CI run results, Issue/PR comments.

**Persistence:** Survives unless deliberately deleted. Treated as permanent for operational purposes.

**This is where execution status lives — derived, not written.** A task's status is computed from forge facts: Issue open (assigned or not), no branch = `todo` (all open tranche tasks are at minimum `todo` — backlog is project-level only); branch `task/<tranche>/<n>` exists, no PR = `in-flight`; PR open = `in-review`; PR `reviewDecision: CHANGES_REQUESTED` = `changes-requested`; merged = `merged`; a `vinaya/blocked` label = `blocked`. A **closed Issue with no merged PR never resolves to `todo`**: the derivation reads GitHub's native `stateReason` — `NOT_PLANNED` = `dropped` (legitimately abandoned, never done), anything else (`COMPLETED` or no reason) = `incoherent` (done-but-unprovable or a broken close, surfaced for a human, never auto-reopened). The one law: a task-Issue reaches *done* only via a merged PR that names it (`Closes #N`); a `COMPLETED` close without that merge is incoherent, not done. No role sets a status field — opening the branch/PR and merging are the transitions. (The canonical status-derivation table is `tranche-model.md` §3.) **These rules are code-owned**: they live as an ordered, pure-data list in `@attalabs/process-vinaya`'s state-machine model, which `deriveStatus` executes directly rather than restating as an `if`-chain — the discipline, one list read by both the logic and the rendered docs so the two cannot drift. Order is load-bearing and each rule records why its position matters: `blocked` wins over everything, and the reopened-after-merge rules must precede the plain `merged` rule or a reopened Issue would read `merged` forever off a stale fact. The label vocabulary the mechanism reads is code-owned the same way, in the forge-state modules' label module; derivation itself never touches label *strings* — the one label that matters arrives pre-read as the `blockedLabel` fact.

**The provenance block is a Class 2 object too — a close-out projection, not stored status.** At close-out the Archivist assembles a provenance record (task → intent → reviews → model → merge metadata) and posts it as a comment on the **merged** PR. It is *assembled from facts the merge already froze*, written once, append-only — a projection of frozen forge facts in exactly the way derived status is a projection of live forge facts. It is therefore explicitly **not** the forbidden "stored status" of `tranche-model.md` §9: it lives on the merged PR (never in the task Issue's body or the Milestone), it records history (not current state), and nothing ever updates it. See `roles/archivist.md` and §13.

**Create:** Planner (Issues); Developer (PRs); Reviewer (review verdicts/comments); Archivist (advisory PR comments + the provenance block); any role (Issue comments with appropriate authority).
**Mutate:** Labels — the closed vocabulary in Section 14 (`vinaya/tier:*`, `vinaya/blocked`, `vinaya/needs:*-input`, `vinaya/needs:brief-correction`, `vinaya/override:docs`), applied by the role and at the transition Section 14 specifies. **No `status:*` labels** — status is derived. Issue/PR body — for a task branch, the brief lives on the task **Issue's `vinaya:brief:v1` comment**, posted once, frozen, by `vinaya-task-brief`, before the Developer starts; the Issue's own body holds metadata only, never the brief, never planning fields (priority/estimates), which a required template + CI reject. The PR body itself never carries a brief copy (frozen after open — Section 7); a standalone `fix/*` brief, having no task Issue, is unaffected and still authored directly into its PR body.
**Read-only:** All roles always.

### Class 3: Orchestration-tool runtime (ephemeral, optional)

**What:** If an orchestration tool is used, its runtime state — static config, append-only event logs, IPC files. No such tool is in use in this repo today — the orchestrator that once filled this slot was retired and deleted. **This class only exists when a tool is in use; Vinaya does not require it.**

**Persistence:** Survives process restarts; lost on machine reinstall; recoverable from the tool's backup.

**Create / mutate:** the orchestration tool, per its own protocol. The Principal edits the tool's config directly.
**Read-only:** All roles can inspect; the event log is human-readable for monitoring.

This is a tool detail, not part of the Vinaya model. Nothing canonical depends on it.

### Class 4: Worktrees (per-task isolation)

**What:** `.worktrees/task/<tranche>/<n>/` — a full repo checkout on branch `task/<tranche>/<n>`.

**Persistence:** Survives as long as the directory exists. Manual cleanup by the Principal; the Archivist flags merged worktrees as candidates.

**Create:** The Developer's worktree-first pre-flight Step 0 (manual flow), or an automation layer at dispatch (it creates the same worktree). Branch convention `task/<tranche>/<n>` is what lets any role derive a task's status from the forge.
**Mutate:** Developer works in the worktree — commits, file changes, test runs.
**Retire:** Principal runs `git worktree remove` after merge.
**Read-only:** All roles can inspect.

### Class 5: Conversation logs (ephemeral)

**What:** Chat sessions (any chat or coding-agent surface); an orchestration tool's progress events.

**Persistence:** Ephemeral; not reliably retrievable across sessions.

**Create:** Any conversational agent.
**Promote:** the Planner promotes decisions made during conversation into the spec for the surface they govern (Section 6); Principal ratifies Type 1 promotions.
**Cannot mutate:** No role retroactively edits conversation logs.

---

## Section 3: Mutation Permission Matrix

Rows = artifact types. Columns = roles. "—" means no authority. The Reviewer is absent as a mutation authority (it has read + PR-review-comment authority only — see the subsection after the table).

| Artifact | Principal | Planner | Developer | Archivist |
|----------|-----------|-------------|-----------|-----------|
| **Conversation logs** | Flags for retention | Writes during chat; proposes what belongs in the pull request | Reads only | Cannot mutate |
| **Tranche plan** (a Milestone + the `vinaya/tranche:*`-labeled task Issues, edges on each Issue's body) | Approves the plan | Writes (Planner mode) at plan time — the Issues, their label, their `Depends-on` / `Conflicts-with` edges, the Milestone grouping; **no status, no PR numbers, no dates** | — | Flags execution-metadata creep in drift cron |
| **Role-seam contracts** (`contracts/*.md`) | Approves PR; Type 1 ratification (a contract is a cross-role interface) | Proposes via PR; changes producer + consumer sides together (Tier 3) | — | Flags a role doc that contradicts its contract in drift cron |
| **Task Issues** (identity + metadata) | Approves merge | Creates (Planner mode); metadata + Planner's rationale — no brief, no status, no planning fields | Reads; references via `Closes #N` | Validates template (no forbidden fields) |
| **Briefs (dispatched)** | Can amend via reply to escalation | Can amend via reply to escalation — logged as an event, NOT a brief edit | Reads only — brief is frozen after dispatch; escalate if wrong | Cannot mutate |
| **Briefs (pre-dispatch)** | Approves the underlying rationale | Renders it mechanically — no hand-authoring — per the dispatch act (`roles/planner/reference.md` § The dispatch act), consuming the planner-developer contract; `vinaya-task-brief` posts it once, frozen, as the task Issue's `vinaya:brief:v1` comment — never into the PR body | — | Validates structure; flags malformed (`vinaya/needs:brief-correction`) |
| **Specs** (`apps/*/specs/*.md`) | Approves PR; ratifies a spec-only change | Coherence review on PR; can open spec-only PRs | Writes in PR per brief scope | Validates cross-references; flags stale specs in drift cron |
| **Skills** (canonical `doctrine/skills/*/SKILL.md`) | Approves PR | Coherence review | Writes in PR per brief scope | Flags stale skill references in drift cron |
| **Agent defs** | Approves PR | Coherence review | Writes in PR per brief scope | Flags stale agent references in drift cron |
| **Per-project backlogs** (`apps/*/specs/*-backlog.md`) | Approves PR | Writes (held/future items — out of the flow) | — | — |
| **`state-machine.md`** | Approves PR; final authority on system-level rule changes | Proposes changes via PR | — | Flags inconsistencies in drift cron |
| **`thinking.md`** | Reads | Writes freely in any Planner session (best-effort, optional) | Reads | Flags if untouched >7 days |
| **Lessons log** (the standing lessons Issue) | Approves/rejects/defers items at windows | Appends items; marks resolved after Principal action | Appends via escalation (`severity: product`) | The **Tranche Archivist** appends the retrospective at Phase 13 close-out (`roles/tranche-archivist.md`) — one new comment per tranche, never an edit. (The hand-edited per-project state Issue this row once also covered is retired: everything it held is either forge-derived — Milestones + `vinaya/tranche:*` labels — or belongs in an ordinary open Issue closed when resolved.) |
| **Source code** | Merges PR | — | Writes in PR per brief scope; opens PR | — |
| **Forge labels** (the Section 14 vocabulary) | Applies `vinaya/override:docs` (Principal-only) | Applies `vinaya/tier:*` (Planner, at cut) + `vinaya/needs:*-input` / `vinaya/blocked` (by hand or via automation) | Applies `vinaya/needs:*-input` / `vinaya/blocked` (by hand or via automation) | Applies `vinaya/needs:brief-correction`; asserts `vinaya/tier:*` label == PR-body `Tier:` (drift cron) |
| **Task status** | — | — | — | — *(nobody writes it — derived from the forge)* |
| **Provenance block** (on the merged PR) | Reads (audit) | Reads (audit) | — | Assembles + posts at close-out (append-only; from frozen facts) |
| **Token ledger** (the archived per-tranche ledgers, `tranche-model.md` §12) | Fills a previously-`—` cell left by an operator-metered role, from whatever usage view its host shows a human (forward-reference exception, §13); approves PR | Reports tokens at turn-end, does not append — the plan act in the plan PR (or planning report if none), the dispatch act in its dispatch report | Reports no token figures anywhere: a dispatched turn's usage is collected from the agent host and written to the Vinaya log as its own `usage` event (`tranche-model.md` §12); does not append the ledger row either | **Sole writer** of the ledger — collects every role's token report for the task and appends all rows at close-out; flags missing-row drift |
| **Test Plan execution** (Verification phase, on the open PR) | Runs the `[principal]` half (auth-gated/key-dependent/visual items) in a browser and ticks those checkboxes on the PR | — | Runs the `[agent]` half (scriptable items) against the booted app and reports the output in its turn result, which the controller records as evidence on the PR; reports `[agent]` failures back to itself via new commits on the same branch | Flags an unticked checkbox / missing evidence comment as a merge-gate failure at close-out time (won't happen if discipline holds — merge is gated on ticked boxes) |
| **Worktrees** | Removes after merge | — | Works in (created at dispatch) | Flags merged worktrees as cleanup candidates |
| **Orchestration-tool runtime** (if used) | Edits config; reads (audit) | Reads | Appends events via the tool | — |
| **CI/forge Actions** | Approves workflow changes via PR | Proposes workflow changes via PR | — | Runs as forge-CI automation |

**Token ledger — a second read path:** the table row above still governs who *writes* a ledger row (the Archivist, sole writer) — that is unchanged. Vinaya Brain's tranche page, however, no longer *reads* that file to render totals: it re-derives the Developer/Reviewer/Security rows live from the task's own merged PR(s) (`aggregateTaskTokenRows`, `@attalabs/process-vinaya`'s token-report parser, called from the Brain's own forge-reading layer in the repo that hosts it) — narrower than an archived ledger (it cannot recover the Planner's report; see `tranche-model.md` §12). The archived ledgers are not deleted and remain the durable record of the tranches they cover.

### Reviewer & Security review authority (extended)

The Reviewer role has two specializations — code review (`roles/reviewer.md`) and security review (`roles/security.md`) — and one narrow authority profile:

- **Read:** all Class 1 (repo) and Class 2 (forge) artifacts, plus the brief (frozen on the task Issue's own `vinaya:brief:v1` comment) and the PR diff. **Including the `Project:` spec(s) in `apps/*/specs/`** — the code Reviewer checks the diff for **spec-conformance**, not only brief-conformance: a diff can satisfy its brief and still contradict or drift from the project's specced behavior, and catching that gap is the Reviewer's job. A spec **contradiction** is a BLOCKER; **drift** is a MAJOR finding; if the diff is right but the spec is stale, that is a `severity:strategy` escalation, not a failure. This adds **no new persistent artifact** — it reads the project spec that already exists. Always read-only on canonical artifacts.
- **Write:** PR review verdicts and review comments only (a Class 2 object) — **nothing to disk**. The verdict is the structured block in the role doc (`APPROVE | REQUEST CHANGES` for code, with a `SPEC CONFORMANCE` line; `PASS | FAIL` for security). A REQUEST CHANGES sets the PR's review decision, which is the derived `changes-requested` status — the Reviewer writes no status field. **Plus a one-line token report** in the same verdict comment — numeric cells `—` when the role is **operator-metered** — the host exposes no usage figure to the agent — which is the reviewing role's usual case and the one sanctioned reason for a blank token cell (`tranche-model.md` §12). The per-task Archivist reads this report and records the ledger row at close-out (§13 append-only artifacts; `tranche-model.md` §12).
- **Cannot:** edit code, specs, skills, PM docs; mutate labels; or merge. The Reviewer reports; the Developer remediates; the Principal merges.
- **Independence:** fresh context (a separate invocation), never reviewing work it authored. This is the whole point.
- **Escalation:** a concern that exceeds review authority is posted via `--escalate authority | strategy | product` — its own review outcome, never a finding — and routed to the Planner (`strategy`) or Principal (`authority`/`product`).

Because the Reviewer never mutates a canonical artifact, it has no column. Its position is Phase 10 (`process.md`): code-reviewer pass → security pass → Principal code review → Planner spec review → **Phase 11 Verification (`roles/developer/reference.md` § Verification)** → merge.

---

## Section 4: Authority Hierarchy of Truth

When two artifacts conflict, which wins? Depends on **audit mode** vs **planning mode**. Note that *live task status* is never in this hierarchy — it is derived from the forge, which is definitional, not a claim to be ranked.

### Audit mode — "What is currently true?"

Used when verifying state, resolving contradictions, running verify-docs, post-mortems. Ordering (highest first):

1. Ratified specs (`Status: ratified`)
2. Shipped code (main — what actually runs)
3. Aspirational specs (`Status: target`)
4. The lessons Issue (append-only retrospectives/calibration) — non-derivable observations; active status always derived from the forge, never from any doc
5. Skills + `thinking.md`
6. Briefs / Issues / PR descriptions — intent at time of writing
7. Conversation logs / tool runtime logs — lowest

A contradiction (a ratified spec says X, shipped code does Y) → the Archivist opens a contradiction Issue (Section 11), which blocks new Tier 3 work on the affected subsystem until resolved.

### Planning mode — "What should we change it to?"

Used when designing future state, writing briefs, planning tranches. Ordering:

1. Target specs (`Status: target`) — intent governs the next mutation
2. Ratified specs (current accepted state)
4. Shipped code (what we're changing from)
5. PM docs — current priorities + the tranche's plan
6. Skills + `thinking.md`
7. Briefs / Issues / PR descriptions — prior intent
8. Conversation logs — lowest

**Mode selection:** "currently true?" → audit. "change it to?" → planning. verify-docs runs in audit mode; the Planner's dispatch act and tranche planning run in planning mode.

---

## Section 5: Spec Ratification Mechanism

A spec file exists in one of four states:

| State | Header | Meaning | Authority rank (audit) |
|-------|--------|---------|------------------------|
| Draft | `Status: draft` | Intent, not commitment | Below shipped code |
| Target | `Status: target` | Aspirational future state | Below shipped code (planning rank: above code) |
| Ratified | `Status: ratified` | Committed decision | Above shipped code |
| Retired | `Status: retired` | Historical record | Below all active artifacts |

**Ratified iff both:** (1) the file carries the metadata block (`Status: ratified` / `Ratified on:` / `Ratified by:`); and (2) the pull request that introduced or last modified it was approved by the Principal. Otherwise it is `draft`.

Most specs are `draft` — no deliberate ratification pass has been done. Future PRs ratify as appropriate.

**Spec naming (locked):** spec filenames are `{product}-spec.md` or `{component}-spec.md` — no `-v0`/`-v1`/`-draft`/date suffixes. Version state lives in the file's `Status:` block above, never the filename. Renaming to add a version suffix requires a lock challenge.

> Note: the Reviewer's spec-conformance check (§3) reads the project spec **as written** — at whatever ratification state it currently holds. A `draft` spec is still the project's stated intent and is checked against; a contradiction with a `ratified` spec is the most serious. The Reviewer never edits the spec; if it's wrong, that's an escalation.

---

## Section 6: Recording why

A change's reasoning lives in the pull request that makes it. A repository may also keep decision records: one short, numbered file per architecturally significant decision, in the folder its configuration names. When it does, the Planner reads them before planning and stops for the Principal before reversing one; the change that makes a significant decision adds its record; the Tranche Archivist lists merged Tier 3 changes that added none; and specifications, doctrine and code state each rule in plain words, never citing a record. A record, once accepted, changes only to name the record that supersedes it.

A decision is significant when it concerns structure, a quality attribute such as security or reliability, a dependency, an interface, or a tool or process, and at least two real options existed or no standard settled the choice.

Before a planning document kept outside the repository is retired, each significant decision it made is distilled into a record.

## Section 7: Escalation Paths

When a Developer reaches a decision not covered by the brief, it escalates through the escalation mechanism — a manual escalation note, or, if dispatched by an automation layer, that layer's request-input mechanism — tagged with a `severity` that routes it. Each severity has a matching `vinaya/needs:*-input` label (Section 14).

### Three severity levels

**`severity: execution`** — routine, answerable by the Planner. ("Library X is deprecated"; "null or throw?"; "I need an unanticipated flag.") Adds label `vinaya/needs:execution-input`; the Planner replies; the Developer resumes.

**`severity: strategy`** — which design path to take; a question for the Planner's design judgment rather than its dispatch work. ("The brief's approach A has a structural issue — switch to B?"; "this touches an undiscussed area"; "the diff is right but the spec is stale.") Adds `vinaya/needs:strategy-input`; same role, different question.

**`severity: product`** — requires a Principal decision. Rare; reserved for Type 1 decisions discovered during execution. Adds `vinaya/needs:principal-input`. If the Principal is present, they decide and reply; if not, the item stays labeled `vinaya/needs:principal-input` and the Developer terminates, resuming via a follow-up dispatch after the window.

While blocked, the task carries a `vinaya/blocked` label (the one status with no native forge fact). The Reviewer's own `--escalate authority | strategy | product` outcome uses this same class vocabulary.

### Type 1 decisions during execution

Type 1 (irreversible) decisions cannot be self-ratified by the Planner in a solo session. They ALWAYS get the `vinaya/needs:principal-input` label unless the Principal is actively present (has replied to an escalation in this session). For labeled items, the Developer terminates after acknowledgment and resumes after the window.

### Emergency override

If the brief itself is wrong in a way that blocks all paths, the Developer escalates with `severity: execution` and a `brief_amendment_needed` flag. The Planner issues an amendment (logged as an event, not a brief edit — briefs are frozen) or kills the task. The original brief is preserved as the audit record.

---

## Section 9: Tiered Documentation

Every piece of work is assigned an impact tier; the tier determines required documentation before the PR is ready. The tier is declared two ways that must agree — the `Tier:` field in the PR body (the binding source of truth, read by verify-docs) and the `vinaya/tier:*` label on the Issue (the scannable projection). Section 14 defines the field-vs-label rule and the sync obligation.

**Tier 0 — Trivial.** Isolated, no API/contract changes, no patterns shifted. Required: code comments where non-obvious, PR description following template, declare `Tier: 0` in the PR body.

**Tier 1 — Implementation.** A meaningful feature/fix within existing architectural contracts. Required: Tier 0 + specs updated, skills updated if conventions shifted, `verify-docs --pr` passes.

**Tier 3 — Project/roadmap.** No Tier 2 (deliberately eliminated; disputes go to Tier 3). Qualifies when ANY of: introduces/breaks public contracts (including a role-seam contract in `contracts/`); changes roadmap sequencing or project direction; requires Type 1 decisions; affects more than one project boundary; changes persistence/storage semantics; changes escalation/governance rules; requires Principal ratification to continue. Required: Tier 1, state docs updated if state changed, `docs-index.md` regenerated, and the reasoning stated in the pull request. Merge during a ratification window.

**Spike exception:** `spike: true` reduces docs to typecheck + lint, with what was tried and learned recorded in the pull request. Spike code does not merge.

**Tier detection:** when in doubt between 1 and 3, choose 3 — the cost of excess docs is low; under-documented architectural change is how the BYOK gap happened.

**Canonical PR-body form (including the exact `Tier:` syntax).** The verbatim, copy-pasteable PR-body template — Summary / Test plan / Scope with `**Tier:** N` — lives in [`roles/developer/reference.md` § PR body — canonical form](../executing/developer/reference.md#pr-body--canonical-form). That section is the single source of truth for the field shape `verify-docs` accepts; do not freestyle the PR body or maintain a parallel template elsewhere (not in `.github/PULL_REQUEST_TEMPLATE.md`, not in an agent-runtime skill).

**Tier orthogonality with the coherence seam (Section 15).** The tier system above asks *"how much documentation does this class of work require?"* — a class-level question. The coherence seam asks the orthogonal *"which specific docs does **this** code change make incoherent?"* — a per-change question, answered from `.vinaya/doc-owners`. A Tier-0 PR with no bound code surface need not touch any doc; a Tier-0 PR that edits a code surface bound in `doc-owners` MUST update that doc, acknowledge it via `Doc-ack:` (URL pointers only), or have a principal apply the actor-verified `vinaya/waiver:docs` label. They are different axes; both gates run; both must pass.

---

## Section 10: Ratification Windows

1-2 daily windows batch governance decisions so the Principal isn't continuously interrupted.

**Batches at a window:** Type 1 decisions; Tier 3 PR merges; `severity: product` escalations; PENDING Type 2 decisions.

**Does NOT wait:** Tier 0/1 merges (anytime); `severity: execution`/`strategy` escalations (Planner resolves); Type 2 decisions made with the Principal present.

**Cadence:** the Principal sets the times; the queue assumes no specific schedule. Items are labeled `vinaya/needs:principal-input`, not appended to a file. **Planner responsibility:** before the window, ensure labeled items carry enough context to decide without follow-up; after, remove the label and update artifacts to reflect what was ratified.

---

## Section 11: Contradiction Mechanism

The Archivist monitors for contradictions — shipped code and a ratified spec disagreeing.

**Triggers:** the drift cron (spec dates vs referenced code dates); post-merge semantic-relatedness checks; or a direct report by any role.

**Entry format:** a forge Issue titled `Contradiction — <topic>`, labeled `vinaya/incoherent`, listing the conflicting artifacts, its severity and strategy, and `Owner: Planner`. It auto-escalates as `severity: strategy` and blocks new Tier 3 work on the affected subsystem until the Issue closes — the resolution is the closing comment.

---

## Section 12: Enforced vs. Trusted Discipline

Vinaya runs along an **advisory → enforced gradient**. A mechanism can be *advisory* (it produces a finding; nothing blocks) or *enforced* (CI/gates block merge). A repo tightens mechanisms from advisory to enforced one at a time — it does not flip everything at once. **Observe mode is the floor of this gradient:** every mechanism advisory, nothing enforced (see below). Full Vinaya is the ceiling: the gates below enforced.

### Observe mode — the advisory floor

The lowest-commitment way to run Vinaya: read-only over a team's existing process. The roles produce their outputs — Reviewer/Security verdicts, the Planner's topology, the Archivist's provenance — but **none of it blocks a merge**; a finding is a comment, not a gate. Status is still **derived** from the forge (read-only); Vinaya writes nothing it wouldn't write in full mode except that the gates run **report-only** (they print what *would* fail). This is the "monitoring, not restriction" on-ramp (`manual-flow.md` §8); a team climbs from here by promoting one gate at a time to enforced. It is also the deliberate on-ramp for a team **adopting agents for the first time** — the visible-but-non-blocking mode that lets a cautious team see exactly what agent work is doing before handing it any authority. That adoption-on-ramp is Vinaya's least-crowded property; describe Vinaya's value to a new team in those terms (visibility and trust), not in the vocabulary of runtime control planes.

### Enforced (CI blocks merge)

- **Tier-appropriate documentation** — the `verify-docs` script checks the PR's tier has the corresponding artifact changes; fails CI if missing. **Real**, not a stub. The blocking gate now runs as the `Tier-appropriate documentation gate` step of the consolidated **Vinaya gate suite** job in `.github/workflows/forge-lifecycle.yml`. The gate also runs locally (this repo: `bun run verify-docs --pr`). (In observe mode this runs report-only.)
- **Coherence seam — code→doc coverage (C5)** — the same `verify-docs` script reads `.vinaya/doc-owners`, glob-matches changed code files, and fails CI if a matched binding's doc is not in the diff (or, for URL pointers, not acknowledged via `Doc-ack:` in the PR body). The escape hatch is a single PR-wide `vinaya/waiver:docs` label whose labeling timeline event's actor is a configured principal — a forge-authenticated human act, never a parseable string, and never per-binding. At the `.husky/pre-push` ring-0 gate specifically, where a branch's first push has no PR yet for such a label to exist on, an owned-doc violation is **warn-with-declared-intent, not a hard block**: the push always succeeds, and the printed message states plainly that ring 1 stays red until a principal applies the label or the doc is updated. `Doc-ack:` (unaffected by that hatch) is still read from the branch's own commit messages at that same chokepoint before a PR exists (the trailer-fallback mechanism, kept for this one grammar). For a pre-authoring dry run via `verify-dispatch --simulate`, before any commit exists at all, `verify-docs --push` also accepts a `PR_BODY_FILE` env var — a local path to the drafted PR body — as an equally valid source for the same `Doc-ack:` lines. **Dormant when `.vinaya/doc-owners` is absent or no glob matches** — the gate has no opinion until the repo teaches it one. **Real**, no stub period. Full seam defined in Section 15.
- **Commit-message format** — `commitlint` (reusing the same `commitlint.config.js` Husky runs locally) runs against every commit in the PR range. Real, installed as the `Commit-message format` step (7/9) of the Vinaya gate suite job in `.github/workflows/forge-lifecycle.yml`. Closes the gap where API/MCP writes, direct pushes, and hand-merges bypass Husky entirely (evidence: pre- main contains several non-conforming commit headers authored via the API). **Enforcement substrate (this repo):** CI shows red/green and the repository ruleset blocks a red merge for every actor, through the required `review-gate` check plus branch protection; local Husky/commitlint hooks enforce for agent writes running locally.
- **Biome lint/format** — `bun run format-and-lint` (i.e. `biome check .`) runs on every PR. Real, installed as the `Biome lint/format` step (6/9) of the Vinaya gate suite job in `.github/workflows/forge-lifecycle.yml`. Same Biome config enforces locally via `.husky/pre-commit`'s `bun run check` — local and CI cannot diverge. Same enforcement substrate as above (CI red/green + required review-gate check with branch protection + local pre-commit hook).
- **Host-defined convention checks** — a repo may register its own diff-scoped checks for conventions the model has no opinion about, and they run on the same substrate as every gate above. Whatever patterns such a check encodes, and whichever document defines them, belong to the adopting repo, not to this model: the mechanism is "a registered check, scoped to added lines, blocking new violations without forcing a legacy cleanup," and the content is the host's. This repo's own instance is a UI-color check registered against its house style; another repo's would be something else entirely. Same enforcement substrate as above (CI red/green + required review-gate check with branch protection + local hooks).
- **Typecheck, tests** — standard CI gates; always blocking.
- **Issue template / no forbidden fields** — a required Issue template + a CI check reject planning metadata (priority/estimates/points) on task Issues, keeping them execution-only.
- **Brief validation** — the Archivist's `brief-validation` job runs `harness/processes/vinaya-strict/checks/standalone/verify-brief.ts` against the PR body and checks presence of every required brief section (Tier, `For:` model attribution, `Project:` — both read from the PR body's header block, before the first `##` heading, the same region the post-merge Archivist's provenance assembly reads — tagged Test Plan, surface map, doc-update list, worktree Step 0, stop conditions, autonomy clause, `Closes #N`); flags malformed briefs (`vinaya/needs:brief-correction`) and fails CI. **The trigger is the body, not the branch (`fix/brief-gate-nontask`):** the gate runs when the branch is `task/<tranche>/<n>` **or** the body is brief-shaped (`isBriefShaped` — ≥2 of surface map / doc-update list / stop conditions / autonomy clause, matched on `stripCode`'d text so a brief *quoted inside a fence* stays exempt). Bodies that are neither still bypass — that exemption is for an ordinary non-Vinaya PR (a one-line dependency bump) which carries no brief and must not be forced to grow one. The old branch-only bypass was the wrong proxy for it: a standalone `fix/*` brief **is** a brief, and it skipped every section check — confirmed live on `fix/brain-tranche-href`, which shipped with no §7 documentation-update list because `checkDocUpdateList`, the checker that exists for exactly that, never ran. `Closes #N` remains **task-branch-only** (`BriefSectionsOptions.requireClosesN`): a standalone fix brief has no task Issue to close, and a `plan/*` PR is *forbidden* to carry one by the plan-PR guard below — requiring it there would make the two gates jointly unsatisfiable. The same validator also runs at **authoring time** as the `brief-shape` check — `PR_BODY="$(cat brief.md)" vinaya-check brief-shape` (on this repo's toolchain, also `bun harness/processes/vinaya-strict/checks/standalone/verify-brief.ts --body-file <brief.md>`) — before a PR or even a branch exists, so the Planner's dispatch act gates a brief before dispatch rather than after the Developer has done the work (`roles/planner/reference.md` § The dispatch act); with no `BRANCH`, the branch is read from the brief's own Step 0 `git worktree add … -b` line. **Includes the plan-PR Closes guard**: a `plan/*` branch whose PR body carries `Closes #N` fails CI before the non-task bypass even runs — a plan PR creates Issues, it does not resolve one (`roles/planner.md`); this closed a confirmed pattern of plan PRs prematurely closing task Issues on merge. **Real**, now the `Brief Validation` step (9/9) of the Vinaya gate suite job in `.github/workflows/forge-lifecycle.yml`. Presence-only — it cannot judge whether a Test Plan item is truly scriptable or whether a declared `unit-tests-only` is justified by the surface map; those remain Reviewer + Verification judgment. Same enforcement substrate as above.
- **Per-task Archivist close-out** — `.github/workflows/vinaya-archivist.yml::post-merge` (`bun harness/processes/vinaya-strict/retrospecting/bin/archive.ts`) runs on every push to `main`, resolves the merge commit's PR via `gh api repos/{owner}/{repo}/commits/{sha}/pulls`, and — for task-branch PRs only — assembles and posts the Archivist provenance block (`roles/archivist.md` item 6) and explicitly closes the task's Issue, confirming the closed state before exiting. Idempotent **per PR**, not per Issue (an Issue can legitimately accrue multiple merged PRs over its life; idempotency never spans PRs): skips silently if the PR already carries a provenance comment. Skips silently on non-task branches (`plan/*`, `fix/*`, …). Fails loud (non-zero exit) on any `gh`/permission error — never a silent no-op. Real, installed with `contents: read`, `issues: write`, `pull-requests: write` permissions. Does not automate the Tranche Archivist or items 2–5 of per-task close-out (docs coherence, non-derivable facts recorded as Issues, `docs-index.md`, token ledger) — those remain dispatched-Archivist judgment work.
- **Manifest integrity** — `verify-docs --full` and the coherence oracle validate the doc-owners manifest: pointer existence (M1), glob syntax (M2 advisory), and duplicate globs (M3). There is no decision-number sequencing: the log it validated is gone.
- **Closes #N gate** — task-branch PRs must declare `Closes #<its-issue>` in the PR body; absence fails CI. Non-task branches bypass this forward direction automatically. Real, installed at `.github/workflows/forge-lifecycle.yml::closes-n-gate`. Same enforcement substrate as above. **Forge-native-tranche fix (`fix/closes-n-forge-native`):** the gate's scoped `loadTrancheFiles(null, onlySlug)` call once discovered which tranches exist from the pre-cutover files alone (`tranche-model.md` §4) — a tranche planned as a Milestone plus labeled Issues never entered that enumeration, so the forge derivation was never invoked for it, and the gate failed every such PR with a misleading "not found." Fixed by falling back to a direct forge derivation (the Milestone-existence check plus the file-and-forge composition, today `indexTrancheMilestonesAsync` + `mergeFileTopology`) when the requested `onlySlug` isn't found via files, gated on an actual open Milestone existing so an unrecognized branch slug still fails honestly — the scoped-path counterpart to `verify-dispatch.ts`'s `otherActiveTrancheSlugs` fix. **Reverse direction (`fix/closes-n-reverse`):** a `Closes #N` that resolves to a real Vinaya task Issue (title matches the `[<tranche-slug>] <task-id>...` convention and carries a `vinaya/tranche:<slug>` label) now requires the branch to actually be named `task/<tranche-slug>/<task-id>`, regardless of what the branch itself is called — closing the blind spot that let a mis-named branch implement a real task Issue with zero forge-visible status. One batched forge query (`fetchTaskIssueRefs`) resolves each referenced Issue's task identity before `checkClosesN` runs. **Code-span hardening (`fix/closes-gate-hardening`):** both the pre-merge gate (`checkClosesN` in `brief-validation.ts`) and the coherence-side parse (`extractClosesReferences` in `coherence-checks.ts`) now `stripCode` the body before matching the closing keyword, as GitHub's own auto-close parser ignores `Closes #N` inside a code span or fenced block. Inline spans of **any backtick-run length** are covered (`` `x` ``, `` ``x`` ``, …) via CommonMark's `(`+)…\1` matched-run rule — the double-backtick form was a false-green in the first cut (peeled as two empty spans). Fenced blocks are matched by a line scanner that pairs a fence with its own closer by **character and run length**: `~~~` tilde fences, info strings (```` ```js ````), and runs longer than three (```` `````` ````) all strip correctly, and an unclosed fence runs to end of body as GitHub renders it — the earlier `` /```[\s\S]*?```/g `` regex missed all three. The keyword set matches GitHub's own: `close`/`closes`/`closed`, `fix`/`fixes`/`fixed`, `resolve`/`resolves`/`resolved`. Before this, a body whose only `Closes #N` was backticked passed the gate **green** yet merged **without** closing its Issue, then read red on every open PR via A3 `auto-close-misfire`; "verify-docs green" now implies "GitHub will auto-close" for fenced + inline-code forms. 4-space **indented** code blocks are stripped too, conservatively: a ≥4-column-indented run counts as code only when it follows a blank line *and* is not inside a list — since within a list item that indentation is the item's own content indent, which GitHub *does* auto-close (blanking it would be a false-red, the brief's over-strip stop condition). The strip runs on the **whole body, before any region is sliced out of it** — never on a slice. Every rule in it is block-structural (a fence pairs with its own closer; an indented run is code only after a blank line and outside list context), so a fragment strips differently from the same text in place: stripping the sliced `VINAYA:CLOSES` region blanked an anchor indented inside a list item — list content GitHub *does* auto-close — and the Archivist's `extractIssue` returned no Issue, stranding it on merge exactly as before. Markers are HTML comments and survive the strip, so selecting the region from stripped text loses nothing and subsumes the decoy protection: a decoy anchor inside code never survives to be sliced. The same grammar governs `maskCode`, the index-preserving variant `anchoredRegion` runs to find the `VINAYA:*` markers themselves — it is **upstream** of every `stripCode` call, so while it stayed on the naive fence/inline regexes a decoy `VINAYA:CLOSES` anchor inside a tilde fence, a ≥4-backtick fence, a double-backtick span, or an indented block won the region outright and the gate resolved a **wrong** Issue number (worse than the strandings above: the post-merge Archivist's `extractIssue` would explicitly close an unrelated Issue). Both now delegate to one pair of scanners, differing only in what they emit per code line — nothing for `stripCode`, same-length filler for `maskCode` — so a divergence is a compile-level impossibility rather than a convention. This hardens all five anchored fields (`CLOSES`, `PROJECT`, `TIER`, `PREMISE`, `TEST-PLAN`) at once, not just the closing reference. `stripCode` normalises `\r\n`/`\r` to `\n` before any of these scanners run: the fence scanners anchor per line, and JS's `.`/`$` never match `\r`, so a CRLF body opened no fence at all and let a fenced `Closes #N` walk free — the same false-green along a new axis, and it hit exactly the web-UI-authored bodies this CI backstop exists for (HTML normalises textarea newlines to CRLF on submit). The closing-keyword separator is **bounded** (`\s{0,8}:?\s{0,8}`, identical in both parsers): two adjacent unbounded `\s*` groups backtrack quadratically on `closes` + long whitespace + no `#` — ~2.0 s at GitHub's 65,536-char body cap, run twice on the fail path — where the bound is 0.1 ms. **Known residual:** a genuine indented code block *nested inside a list* is therefore left unstripped — the deliberately safe direction of that trade. A `Closes #N` surviving only inside code fails with an actionable message pointing at a bare reference in the `VINAYA:CLOSES` anchor. `stripCode` is the one shared stripper, exported from `anchored-region.ts` (no duplicated regex).
- *(The practitioner-facing map of every enforcement mechanism — prevention, detection, audit — lives in `doctrine/enforcement.md`; this section remains the normative gate registry.)*
- **Validated forge writes (ring 0)** — the earliest enforcement point this repo has: the validated wrappers `harness/processes/vinaya-strict/tools/pull-request/bin/open-pr.ts` (runs verify-brief + verify-docs `--pr` + the Closes #N gate locally, calls `gh` only on green) and `bin/open-issue.ts` (a task Issue with a `vinaya/tranche:*` label must carry the full eight-field Planner rationale — `checkIssueRationale`, planner-developer contract, **and pass three content checks on what those fields say, `checkBlastRadiusScope` (the declared surface may not reach a shared collision domain — live-derived `packages/*` workspace members, built-in cross-cutting defaults, plus any `vinaya.config.json` `blastRadius.extraDomains` entries — that no declared project owns, absent a second **registered** project or a `blast-radius-ack:` line), `checkNoBriefContent` (no brief-shaped section in the Issue), `checkRationaleNamesDocs` (the rationale names a concrete doc/skill path, or the `no-doc-surface` sentinel). `checkConflictCompleteness` warns on an undeclared collision-domain overlap and never blocks**). Prevention, not detection: a malformed PR/Issue body sent through a wrapper is refused locally and never reaches the forge; no hook refuses a raw `gh` write, so the CI gates below re-run the identical the process package checks against whatever landed, and a dispatched reviewer's permissions additionally deny raw `gh pr` writes. Also enforced at the same layer: title grammar (`checkForgeTitle`, both wrappers), the single-plan-PR guard (`checkSinglePlanPr` — dormant, see the CI backstop below), and a `.husky/pre-push` gate refusing `task/<tranche>/<id>` pushes whose id has no task in that tranche's forge-derived plan (mechanical). This repo ships no tool-interception hook, so nothing at the agent's own tool call refuses a raw forge write. Operational rule: restart running agent sessions after merging hook/settings changes — hooks load at session start.
- **Single-plan-PR CI backstop** — `checkSinglePlanPr` (`harness/processes/vinaya-strict/tools/single-plan-pr.ts`) was extracted from `open-pr.ts` (previously private to that wrapper) so the identical predicate could also run forge-side: `.github/workflows/forge-lifecycle.yml::single-plan-pr-gate` re-fetches this PR's touched files plus every other open PR's touched files and fails CI on the same violation the validated `open-pr.ts` wrapper refuses locally. Closes the gap where a PR opened directly via the GitHub web UI bypasses `open-pr.ts` entirely. **Dormant, as of the forge-native cutover:** it refuses two open PRs editing the same tranche's plan file, and a plan is now a Milestone plus labeled Issues — no diff carries a plan file to collide over (`tranche-model.md` §4 records the retired form). The guard is kept, not deleted, but nothing can trip it, and a gate that cannot fire should say so rather than read as active protection. One implementation, two enforcement points — no second copy of the predicate.
- **Coherence oracle (A1/A2/A3/T1/T2/T3/D1/M1/M3)** — `harness/processes/vinaya-strict/checks/standalone/verify-coherence.ts` runs against every PR and genuinely blocks CI — the CLI's own exit code, non-zero on any `fail`-status check, is what the `coherence-gate` job exits with. Failures in A1 (closed-without-merge), A2 (archived-without-provenance, from 30 minutes after the merge), A3 (auto-close-misfire), T1 (phantom-issue-ref), T2 (orphan-task — **plan PRs only, see below**), T3 (tbd-in-active-tranche), D1 (dispatched-on-unmet-deps), M1 (manifest-dangling), and M3 (manifest-duplicate-glob) fail CI. L1–L4 and M2 are advisory (info-only) — `checkL1` through `checkL4` return `status: info`, so a premature-archive, lifecycle-hygiene, or Milestone-attachment-drift finding is surfaced for a human to investigate but never fails CI. L5 (tranche-not-archived) blocks: `checkL5` returns `status: fail` for an active tranche whose every task Issue is closed, so a finished tranche that was never archived fails CI the same as A2. On A1 failures the relevant Issues receive the `vinaya/incoherent` label (Section 14). Real, installed at `.github/workflows/forge-lifecycle.yml::coherence-gate`. Same enforcement substrate as above. **The job's repo-state inputs (the tranche list) are read from a freshly-fetched `origin/main` — not the checkout's `refs/pull/N/merge`, which GitHub materializes lazily and can lag behind main (5+ false-red cycles, 2026-07-03/04). A plan PR's own diff still reads from its head ref.**
- **Planner→Developer rationale completeness (R1)** — the same coherence oracle's **R1** check re-runs `checkIssueRationale` **and `checkProjectsRegistered`** (`harness/processes/vinaya-strict`) against every open task Issue's body, batched per active tranche alongside T2. A non-grandfathered Issue missing any of the eight `contracts/planner-developer.md` rationale fields — or whose `Project:` field names a project with no row in the project registry — fails CI. Paired with the ring-0 creation gate (`bin/open-issue.ts`, the validated forge writes bullet above) — R1 is the continuous half, `bin/open-issue.ts` is the point-of-creation half; one grammar, two enforcement points (`doctrine/enforcement.md`). Pre- Issues are grandfathered by explicit Issue number (`R1_GRANDFATHERED_ISSUES`), reported `info`, never blocking — see Section 15b. **Real.** Moves this seam's rationale-completeness half from Trusted (below) to Enforced; the "role doc matches contract prose" half of contract conformance remains Trusted.
- **Review gate — code-review + security-review verdicts, bound to the commit they judged** — `harness/processes/vinaya-strict/checks/standalone/verify-review-gate.ts`, a step of the Vinaya gate suite job, blocks merge on a task-branch PR unless a clean code-reviewer `APPROVE` verdict comment AND a clean security-review `PASS` verdict comment both exist AND both cover the PR's current head commit — `REQUEST CHANGES`, `FAIL`, a missing verdict, an unclear one, or a clean verdict bound to a superseded commit (or carrying no binding at all) all fail CI (reviewed-commit binding). Reuses `extractCodeReviewVerdict`/`extractSecurityReviewVerdict` (`verdict-extraction.ts`) — the exact detection the post-merge Archivist's provenance assembly already ran, previously advisory-only (a DANGLING note on the merged PR, never a block) — now also parsing a same-comment `Judged head: <sha>` line and comparing it against `gh pr view --json headRefOid`, resolved from GitHub, never an env var or local git. A principal can waive it for one PR with an actor-verified `vinaya/waiver:review` label (the same `isWaiverLabelActorVerified` pattern, parameterized by label — see the waiver-label-actor row above); label presence alone is never sufficient. **Real, installed at `.github/workflows/forge-lifecycle.yml` (its gate suite).** Closes the gap where task PRs could previously merge with no review pass at all, and the second gap where a clean verdict could still merge stale code because nothing checked which commit it covered. **What remains Trusted, not Enforced: *dispatching* the code-reviewer/security-reviewer subagents in the first place** — see below; this gate only verifies a dispatched review's verdict is clean and current, it cannot make a review happen.
- **Verification phase — `[principal]` Test Plan checkbox state** — `harness/processes/vinaya-strict/checks/standalone/verify-test-plan.ts` (`evaluateTestPlanGate`, `test-plan-gate.ts`), the registered `test-plan` check, runs in the same blocking suite as every other check above and fails CI on any unticked `- [ ] **[principal]**` line due before merge (an item whose text begins `After merge:` is due after merge and is only counted), or on a missing Test Plan section for a task branch. **Real.** Moves the `[principal]`-checkbox-state half of the Verification phase from Trusted (below) to Enforced; the `[agent]` half is no longer a checkbox at all (task 12) — it is a fenced command list `vinaya-pr-report` executes, graded by the Evidence block's own freshness check instead.
- **Registry load-bearing checks G1/G3/G4/G5/G6** — `harness/processes/vinaya-strict/checks/bin/check-registry-gates.ts` (the registered `registry-gates` check; `harness/processes/vinaya-strict/checks/standalone/verify-registry.ts` is the standalone the process package-purity mirror, minus G6 — see below), a step of the Vinaya gate suite job, blocks merge on: G1 (a row's non-empty `implementation` that does not resolve to a real path on disk — report-only through its own rollout window, re-graded to blocking at task 8 once that window had cleared the orphan backlog it existed to surface); G3 (a file making the class of GitHub-mutating call the doctrine gates — PR/Issue create, PR/Issue body/title edit, `gh api` create/edit, raw curl/wget writes — with no guarding Ring-0 row); G4 (a `#NNN` cited anywhere in `doctrine/enforcement.md`'s body that does not resolve to a real Issue or PR in the forge); G5 (a contract's `producer`/`consumer` that is not a real `role_id`, or a role with an empty `performs`/`refuses_when`); G6 (task 8 — a row whose `Audience` cell reads `product` but whose `implementation` does not resolve to a real `coreCheckRegistry()` entry, the parity check "claimed checks must ship" exists for). **G2 (no-orphan-hook/CLI) stays report-only** — unchanged by task 8, it runs in the same step and prints `info` findings but never affects the exit code. Pure evaluators in `harness/processes/vinaya-strict/checks/registry-checks.ts`, parsing `harness/processes/vinaya-strict/tools/registry-parse.ts` — same shape (pure predicate + thin I/O shim) as `coherence-checks.ts`/`verify-coherence.ts`, deliberately a separate mechanism (different registry: `enforcement.md`'s own ring tables, not the tranche/forge state coherence-checks.ts reads). `registry-parse.ts`'s `GateRow` additionally carries `summary`/`category` and `description`/`spec` — purely descriptive fields consumed by the Vinaya `/how-it-works` page, not read by any G-check; G1–G6's pass/fail behavior is unaffected. `description` is the row's plain-language sentence and is resolved by header name, not column index; `spec` is the enforcement column it must never be confused with (the "what must be true"/"Re-verifies"/"Catches" slot before `implementation`). `GateRow.audience` (task 8) is the third by-header-name field, `product` or `repo-own`, defaulting to `repo-own` when the column is absent — the sole input G6 reads; it maps a `product` row's `implementation` to its claimed `coreCheckRegistry()` name(s) via `GATE_AUDIENCE` (`gate-audience.ts`, same package, no import cycle) for a `harness/processes/vinaya-strict/checks/standalone/*` path, or 1:1 for a direct `harness/processes/vinaya-strict/checks/bin/check-*.ts` path. G6 needs `coreCheckRegistry()` itself, which lives in `apps/cli`; the process package cannot import it without closing a dependency cycle (same reasoning `gate-audience.ts` documents), so G6 runs only from `check-registry-gates.ts` — the standalone `verify-registry.ts` prints an explanatory note and skips it.
- **Canonical action set** — `harness/processes/vinaya-strict/tools/actions.ts` exports `ACTIONS`, the 10-entry list of every Vinaya action that either crosses into GitHub (`crosses: 'into-github'`) or hands work across a role-seam contract (`crosses: 'none'`) — 6 crossings plus 4 seam-only actions, with no duplicate id for the two seams already accomplished by a crossing. Pure data (zero I/O, same shape as `waiver-label.ts`); `commit-the-work` is `'none'` because `git commit` is local-only (only `git push`/`publish-the-branch` reaches the forge). G3's crossing-file detection uses the `crosses: 'into-github'` subset; the `DiagramModel` derivation (`deriveDiagramModel`, `harness/processes/vinaya-strict/tools/diagram-model.ts`) now exists and places each action on a ring-0 gate (via `guards` edges) or a role/contract edge (via `performs`/`produces`/`consumes`), consuming this same `ACTIONS` list plus its `CROSSING_KEYWORDS` map (promoted into `actions.ts` alongside `ACTIONS` this task) — so G3's completeness set and the diagram's edge count cannot drift apart. The derivation is pure and takes doctrine through a `DoctrineSource` seam (`harness/processes/vinaya-strict/tools/doctrine-source.ts`, I/O-free; file-backed adapter `createFileDoctrineSource` in `@attalabs/vinaya-sources`), never `vinaya-strict/` paths directly. `actions.test.ts` cross-checks every `into-github` action against a real Ring-0 gate row in `enforcement.md` and every `performedBy` against a real `role_id`. Each entry also carries a `summary` question and a **required** `description` — required, so a new action cannot be added without one; `deriveDiagramModel` threads both onto the action's node, along with its `crosses`, which a client renderer cannot read off `ACTIONS` itself (importing it drags `node:child_process` into the browser bundle).
- **Code-owned state machine + label vocabulary** — the same one-list-of-pure-data discipline, applied to status derivation. `harness/processes/vinaya-strict/tools/task-contract/state-machine-model.ts` exports three parts: `FORGE_FACT_INPUTS` (every `ForgeFacts` field and the GitHub object it is read from), `DERIVED_STATUSES` (the 9-value set; `backlog` stays a member but derivation never emits it inside a tranche), and `DERIVATION_RULES` — the ordered rule list, first match wins, each entry carrying its predicate, its prose, and the reason its position matters. `deriveStatus` (`derive-tranche.ts`) executes that list, so the rules a reader sees rendered and the rules that actually run are the same objects. The list is total (its final rule matches unconditionally), and `state-machine-model.test.ts` pins the order rule-for-rule, proves every derivable status reachable, proves no rule is shadowed by an earlier one, and asserts equivalence with the pre-refactor `if`-chain across all 432 combinations of the facts derivation reads. The label vocabulary lives in `harness/processes/vinaya-strict/tools/task-contract/forge/labels.ts` (`LABELS` + `BLOCKED_LABEL`) — in `forge-state modules`, not the process package, because the dependency direction is `the process package → forge-state modules → task-contract types` and the vocabulary's first consumer, `map-forge-facts.ts`, lives there and cannot import backward. Each label records the single orthogonal fact it carries; there is deliberately no `status:*` label, since status is derived and never written. `state-machine-model.ts` does **not** import that vocabulary: derivation works on `ForgeFacts`, never on label strings, and importing the forge-state modules would drag its `node:child_process` into any browser bundle rendering the model — the same hazard the `ACTIONS` note above records.

### Trusted (agent discipline — no CI enforcement in V0)

- **Dispatching code-review and security-review passes** — Phase 10 requires them, including the spec-conformance check, but no CI bot dispatches the Reviewer subagents automatically yet; Principal + agent discipline decides when to invoke them. Automating dispatch is future work. **Once a review IS dispatched and posts a verdict, that verdict's existence and cleanliness is mechanically enforced pre-merge — see the Review gate row above.** This is the same shape as the Verification phase below: doctrine + one enforced half + one still-trusted half.
- **Verification phase — runtime Test Plan execution**. Phase 11 requires the brief's §9 Test Plan to be executed before merge: the Developer-agent runs the `[agent]` items against the booted app and reports the output in its turn result, which the controller records as evidence on the PR; the Principal runs the `[principal]` items in a real signed-in browser and ticks the checkboxes. **Merge is gated on every checkbox being ticked AND the review verdicts being clean** — the runtime Test Plan executed-and-passing is a merge precondition alongside CI passing. The doctrine is mechanical (an unticked checkbox = not mergeable); the `[principal]`-checkbox-state half of that mechanism is now Enforced (see the Enforced list above — `verify-test-plan` fails CI on any unticked `[principal]` box). What remains trusted discipline: that the Developer-agent genuinely ran each `[agent]` command against a booted app rather than fabricating its output, and that the Principal genuinely exercised each `[principal]` item in a browser before ticking it — no CI can watch either happen. `Test Plan: unit-tests-only` (a first-class allowed value for pure-logic briefs whose §4 surface has no runtime path) satisfies the phase by the CI unit-test gate alone. **Parser hardening:** the section locator (`locateTestPlanSection`, `harness/processes/vinaya-strict/tools/task-contract/test-plan-section.ts`) now recognizes both the inline `**Test Plan:**` marker and the `## N. Test Plan` heading form — the original inline-only regex is what let a heading-form body advisory-PASS with an unticked `[principal]` box, since "no section found" (a parser miss, not a genuinely missing section) read as PASS. A task-branch PR with no Test Plan section in either form now FAILs loud instead, naming what was searched for; non-task branches keep the advisory bypass. The runtime Test Plan check — now the `Runtime Test Plan checkbox state` step (4/9) of the Vinaya gate suite job in `.github/workflows/forge-lifecycle.yml` — now also passes `BRANCH` (previously only `PR_BODY`), without which the task-branch distinction could never fire in real CI.
- **Dispatch gates** (depends-on merged / no conflicting PR open) — read from the forge and complied with; mechanical enforcement arrives when an automation tool runs dispatch (`tranche-model.md` §8). Admitting a new run, the post of version 1 of a task's frozen brief, also needs a current review record on the task's Issue: a missing or stale record refuses, naming which, what changed when stale, and the planner tools that bring the task back, with nothing posted and no agent started. A record stays current through an edit to the task's own Surface or edges, or to a related task's, because the Issue write gate and the dispatch edge gates judge those on the live Issue first; each such change is named as accepted without review. A dispatch repair that adds a new importer of a pinned file to a task's `Out:` clause changes text the record judges, so once the repaired text is written the dispatch posts a refreshed record, with the same fingerprint and question version, on the repaired task and on each task its record names, but only for a record that was current before the repair; a record already stale or missing still refuses, and the repair comment names each record refreshed. A run already started continues without that condition — a superseding brief, a resume, a repair and the push checks never read the review record.
- **Label discipline** (Section 14) — `vinaya/tier:*` present on every task Issue and kept in sync with the PR-body `Tier:`; `vinaya/needs:*-input` / `vinaya/blocked` present-when-true *and removed when false*; no `status:*` labels; no `project:*` labels; no label outside the closed set. Trusted discipline; the Archivist drift cron asserts the tier label/field match and flags stale `vinaya/needs:*` labels.
- **Contract conformance** (a role doc matches its `contracts/*.md` seam) — trusted discipline; the Archivist drift cron flags a role doc that contradicts its contract. The contract is the source of truth; a divergent role doc is the bug. (The Planner's own rationale grammar's *field-completeness* — every task Issue body carries all eight fields (`roles/planner/reference.md` § Rationale grammar) — moved to Enforced via R1 above; only the "role doc text matches contract prose" half remains trusted here.)
- **Provenance assembly at close-out — items 1/6 moved to Enforced**, see "Per-task Archivist close-out" above; items 2–5 of close-out (docs coherence, non-derivable facts recorded as Issues, `docs-index.md`, token ledger) remain trusted, dispatched-Archivist judgment work — it records, it never gates.
- **Decision logging during chat** — the Planner announces and logs during the conversation; CI cannot verify.
- **No execution metadata on a task Issue or Milestone; no dynamic conflict scanner** — the two anti-regression rules (`tranche-model.md` §9); trusted discipline, flagged by the Archivist drift cron and the Planner's gates.
- **`thinking.md` updates; ratification-window attendance; lock acknowledgment (advisory in V0); spec ratification passes** — all trusted.

### Emergency override

- `[skip-archivist]` in a commit message: suppresses Archivist advisory comments.
- `vinaya/override:docs` PR label (or `[vinaya/override:docs]` in the body, or `OVERRIDE_DOCS=1`): suppresses the verify-docs gate for this PR.
- Author should be the Principal (verified by the forge commit author field).

Every override is logged (verify-docs prints that the override was active; the Archivist records it). This is an audit mechanism, not a security one — the Principal can always override; the log keeps it visible.

**Override truthfulness across modes.** The override applies identically in `verify-docs --pr` and `verify-docs --push` — before, `runPushMode()` never called the override-check function, so `OVERRIDE_DOCS=1`/`vinaya/override:docs` was silently dead code on a first push (no PR yet to carry the label/body). Fixed by having `runPushMode()` call the identical override check `runPrMode()` already used; no gate was weakened — the escape hatch now honors what this section already documented, in the mode where it previously didn't.

---

## Section 13: Append-Only Artifacts

Append-only; never edited in place except to add `SUPERSEDED`/`RETIRED`/`EXPIRED` status or fill forward-reference fields:

- **The tranche retrospective** — one new comment per tranche on the pinned lessons Issue, never an edit.
- **The provenance block on a merged PR** — assembled once at close-out from frozen facts, posted as a PR comment, never updated. Append-only by construction: a record of what shipped, not a status to maintain.
- **The per-tranche token/cost ledger** (the archived ledgers, `tranche-model.md` §12) — every role reports its tokens at the end of its turn (PR body, verdict comment, or planning report); the per-task Archivist is the sole writer, appending one row per role-turn at close-out; re-entry appends another row; the tranche total is `sum(rows)`, derived at read time, never stored. Same philosophy as derived task status: don't store the aggregate, sum the immutable entries. See `tranche-model.md` §12.
- An orchestration tool's runtime event logs, if one is used

**"Append-only" means:** new entries go at the end; existing entries are not rewritten to match new understanding; status transitions are new entries referencing old ones; the log grows, never shrinks. If you want to edit an existing entry, you are almost certainly writing a new entry that supersedes it.

**Exception:** filling `Superseded by:` / `Ratified by:` on an existing entry (and flipping its `Status:` to match) is permitted — narrow forward-reference edits that preserve the append-only intent.

---

## Section 14: Label Vocabulary

Labels are a Class 2 (forge) concern. This section is the **single source of truth** for the label system: the closed set, what each label means, who applies it and when, and whether it is mandatory.

### The vocabulary is code-owned

The label *names* below are not prose — they are read from `harness/processes/vinaya-strict/tools/task-contract/forge/labels.ts`, the pure-data `LABELS` list every gate, script, CLI and the Brain surface constructs and matches through (one list, read by both the logic and the docs, so the two cannot drift). No call site writes a label string as a literal; `label()`, `trancheLabel()`, `matchesLabel()` and `hasLabel()` are the only sanctioned surface. This table is that list, rendered.

### The `vinaya/` namespace

Every label the mechanism reads lives under the **`vinaya/`** product namespace — `vinaya` is the model's internal name, retired as this repo's public-facing product name. The grammar is three separators, each with one job:

| Separator | Separates | Example |
|---|---|---|
| `/` | the **product** from everything it owns | `vinaya/blocked` |
| `:` | the **namespace** from its value | `vinaya/tier:1` |
| `-` | the **words** inside a name | `vinaya/needs:brief-correction` |

So `vinaya/tranche:<slug>-v1` reads as: the Vinaya product, the `tranche` axis, the `<slug>-v1` value. The namespace is what lets every Vinaya label be filtered as one group in a repo it shares with an adopter's own labels — which is the whole reason a product namespace exists. In a `gh` command or a script the name needs quoting (`"vinaya/tier:1"`); in a search URL the `/` encodes as `%2F`.

GitHub caps a label name at **50 characters**, and `vinaya/tranche:` spends 15 of them before the slug starts. `trancheSlugLengthError()` enforces the remainder where a tranche label is first applied (`open-issue.ts`), so an over-long slug fails with a readable message instead of an opaque `gh` 422.

### The governing principle: a label only exists where the forge can't tell you natively

The forge already tells you, for free, whether a branch exists, a PR is open, a review was requested, and a merge happened — so **status is derived, never labeled** (the `No status:* labels` rule). A label earns a place in the vocabulary *only* when it marks something the forge cannot show you natively: impact (tier), a block that has no branch/PR fact behind it, a routing of "who must answer," or a deliberate override. If the forge can answer it, it is not a label.

The same principle retired two label families outright: the six `status:*` labels (status is derived) and the thirteen `project:*` labels (project is a **field** — see the two rules below). Both were deleted from the forge, not renamed: a namespaced version of either would have preserved exactly the contradiction the rule exists to remove.

### "Mandatory" has two shapes

- **Always-mandatory** — present on every task, exactly once. (`vinaya/tier:*` and `vinaya/type:*`.)
- **Conditional-mandatory** — present **if and only if** the condition it signals is true. The obligation runs both ways: it MUST be added when the condition becomes true, and it MUST be removed when the condition becomes false. A stale `vinaya/needs:principal-input` on a resolved Issue is as much a violation as a missing one — a conditional label is a **live signal, not a sticker**.

The only genuinely **optional** labels are `vinaya/override:docs` and `vinaya/waiver:docs`, because both are escape hatches — forcing either would be a contradiction.

### The closed set

No label outside this table may be applied to a task Issue or its PR. (The Archivist drift cron flags out-of-vocabulary labels.)

| Label | On | Marks (what the forge can't say) | Who applies / when | Mandatory? |
|---|---|---|---|---|
| `vinaya/tier:0` / `vinaya/tier:1` / `vinaya/tier:3` | Issue (+ mirrors the PR-body `Tier:`) | Impact tier — drives required docs (§9) and whether it merges at a ratification window. The forge has no concept of "impact." | **Planner** sets it at Issue cut (plan-time estimate). The **PR-body `Tier:`** is the binding value at merge; the Developer corrects the field if execution reveals a different tier, and re-syncs the label. | **Always-mandatory** — exactly one per task |
| `vinaya/type:build` / `vinaya/type:chore` / `vinaya/type:docs` / `vinaya/type:feat` / `vinaya/type:fix` / `vinaya/type:perf` / `vinaya/type:refactor` / `vinaya/type:revert` / `vinaya/type:style` / `vinaya/type:test` | Issue | What kind of change the task is — the same ten commit-type names `roles/developer.md`'s commit conventions use, applied to the Issue instead of the commit. The forge has no concept of a task's shape. | **Planner** sets it at Issue cut. | **Always-mandatory, checked at Issue creation only** — `open-issue.ts` requires exactly one on every `create`; it never re-checks the label on a later `edit`, so this is forward-only from this axis's own merge without retroactively refusing an edit to an Issue that predates it (no backfill) |
| `vinaya/blocked` | Issue | A block that has **no forge fact** behind it ("waiting on an answer" isn't visible from branch/PR state). | Developer/Planner when a task is blocked on an escalation; **removed** the moment it unblocks. | Conditional-mandatory |
| `vinaya/backlog` | Issue | Marks deliberate unplanned-ness — the Issue belongs to no tranche and is excluded from dispatch, a fact no forge field shows. | Planner/Principal when an Issue is consciously left unplanned; **removed** when a Planner promotes it into a tranche. | Conditional-mandatory |
| `vinaya/incoherent` | Issue | A `COMPLETED` close with **no merged-PR link** — the forge shows "closed" but cannot show *whether the one law was honored* (done iff a merged `Closes #N`). Marks the anomaly for a human to resolve; Vinaya never auto-reopens. | Detected by `verify-coherence` (A1) / surfaced in the Brain; applied when the incoherence is found, **removed** when a human clears it (link the merge, or re-close `NOT_PLANNED`). | Conditional-mandatory |
| `vinaya/needs:execution-input` | Issue | Routes an open escalation to the **Planner** (§7). | Developer at escalation; removed when answered. | Conditional-mandatory |
| `vinaya/needs:strategy-input` | Issue | Routes to the **Planner** — a design-path question, not an execution one. | Developer at escalation; removed when answered. | Conditional-mandatory |
| `vinaya/needs:principal-input` | Issue | Routes to the **Principal** — the surface the Principal scans to see what is waiting on them. | Developer at escalation; removed when answered. | Conditional-mandatory |
| `vinaya/needs:brief-correction` | Issue/PR | The Archivist's "this brief is malformed" flag (§3, §12). | Archivist (automation); removed when the brief is fixed. | Conditional-mandatory |
| `vinaya/override:docs` | PR | Suppresses the verify-docs gate for one PR (§12) — honored identically in `--pr` and `--push` mode (previously dead code in push mode). | **Principal only**, deliberately. | **Optional** (escape hatch) |
| `vinaya/waiver:docs` | PR | Honors a C5 doc-coverage finding PR-wide (§15) — but ONLY when this label's own labeling timeline event was actored by a configured principal; the forge can say a label was added, but not by whom in a way CI trusts without a dedicated actor check, so this row exists to mark that the actor-verification layer, not the label add, is what carries the authority. | **Principal only**, applied outside any agent session — enforced by the labeling event's actor check, not by a hook: no session hook stops an agent applying the label with the Principal's shared credential, so an agent-applied label carries no authority. | **Optional** (escape hatch) |

### Two rules that are easy to get wrong

1. **Project is a field, not a label.** A task's project(s) live in the `Project:` field (Issue body + PR body), resolved against `.vinaya/projects.md` — **never** as a label. (Multi-valued, registry-validated; a label can't carry that cleanly, and it would collide with the "no planning metadata on Issues" rule.) If you reach for a "project label," stop — set the `Project:` field. The thirteen `project:*` labels that predated this rule were **deleted** from the forge, and every reader — `list-tasks.ts`, `issue-validation.ts`'s `declaredProjects`, the Brain backlog — now derives project from the body field alone.

2. **Tier is a field *and* a synced label, and the field wins.** The PR-body `Tier:` is the **source of truth** (it's what `verify-docs` reads, it lives in the reviewed PR body, it has history). The `vinaya/tier:*` label is a **mandatory projection** of it onto the Issue so the board is scannable (filter `vinaya/tier:3` to see what needs a ratification window). They MUST agree; the Archivist asserts `label == field` and flags a mismatch. Ordering: the **Planner sets the label at cut** as a plan-time estimate; the **field is the execution-time truth at merge**. If they disagree, the field is right and the label is corrected — never the reverse.

### Why no other labels

Everything teams commonly reach for is already covered without a label: *status* (derived from the forge), *priority/estimates/points* (planning metadata — lives in the company's tool, rejected on Issues by §2 + CI), *project* (the `Project:` field), *assignee* (a native forge field, and assignment is the `todo` transition). Adding a label for any of these would re-introduce a second, drifting source of truth for a fact the model already has a home for. The vocabulary stays small on purpose.

---

## Section 15: Coherence Seam — Doc Coverage (`.vinaya/doc-owners`)

The seam between **code change** and **the doc that explains the surface that just moved**. made bidirectional doc coherence an obligation (read before planning, update as DoD) makes the **output side mechanically verifiable** so the Reviewer judges *correctness of the covered doc*, not its presence. The Developer↔Reviewer seam for coverage is enforced by `verify-docs`; the seam for correctness remains the Reviewer's job (Section 3 + `contracts/developer-reviewer.md`).

### The single source of truth: `.vinaya/doc-owners`

One CODEOWNERS-shaped file at the repo root of the Vinaya model:

- Each non-blank, non-comment line is `<code-glob>  <doc-pointer>` (whitespace-separated).
- `#` starts a comment to end of line; blank lines are ignored.
- **Glob syntax is deliberately simple** — only `*` (sequence not containing `/`) and `**` (any sequence including `/`) are special; every other character is literal. Next.js dynamic-route segments like `[username]` match without escaping.
- **Pointer forms:** in-repo path; in-repo `path#anchor`; or a `https://…` URL.
- **The file is optional.** Its absence is dormancy, not failure — see below.

The file is a Class 1 artifact (repo file, git-tracked) and changes via the normal PR flow. Edits to `.vinaya/doc-owners` are themselves Tier 3 when they reshape the seam (e.g. broadening enforcement to a new package); routine additions of a single binding for an already-bound family follow the surrounding work's tier.

### The bind-or-waive rule (enforced by C5 in `harness/processes/vinaya-strict/checks/standalone/verify-docs.ts`)

For each changed code file in the PR, glob-match against every binding. Per **matched** binding, exactly one of these must be true at PR-open:

| Branch | What satisfies the gate |
|---|---|
| **Strong-pass** | The in-repo pointer is in the PR diff. |
| **URL-ack** | The pointer is a URL **and** the PR body carries `Doc-ack: <pointer> — <note>` whose `<pointer>` exactly matches the binding's URL. |
| **Neutral-edit** | The pointer is in-repo, absent from the diff, **and** the PR body carries `Doc-neutral: <pointer> — <note>` whose `<pointer>` exactly matches the binding's doc, **and** the diff of every matched code file is comment/whitespace-only (see below). In a run given a body — the pull request's CI run — both the declaration and the evidence are required, and either alone fails. In a run given no body — the commit hook and the push hook — the evidence alone passes, and the check prints a warning that the declaration is owed in the pull request body. |
| **Waiver** | The pull request carries the `vinaya/waiver:docs` label, AND the actor of that label's most recent labeling timeline event is a configured principal (`isPrincipal`, `@attalabs/process-vinaya`'s waiver-label module — matched **case-insensitively**, since GitHub logins are; an exact-match test fails closed but invisibly, stranding a real principal's action for a reason nothing states). PR-wide, not per-binding — one verified label satisfies every fired binding in the PR. Label presence alone is never sufficient; there is no PR-body waiver field. |

If none of the above hold, C5 fails the PR. A binding whose in-repo pointer **does not exist on disk** is a distinct *dangling* failure (fix the binding or add the doc) — never silently ignored, because a dangling pointer is the failure mode the seam was built to prevent.

### The Neutral-edit branch — an honest path for nothing-owed changes

The bind-or-waive rule is purely path-based: any edit to a bound file fires its binding, including comment fixes and mechanically-equivalent refactors that owe no doc update. Before this branch existed, a Developer facing one of these had exactly two honest options — write a no-op doc edit to satisfy strong-pass (which is what "correctness of the covered doc" in the table above exists to catch as a BLOCKER), or ask a principal for a `vinaya/waiver:docs` label on a change that isn't actually contested. Neither fits a change nothing is owed for.

`Doc-neutral: <pointer> — <note>` (`evaluateC5`, `@attalabs/process-vinaya`'s doc-owners module) closes that gap **without weakening bind-or-waive's default** (silence is still always a failure) and **without touching waiver machinery** (the label stays a principal-only, forge-authenticated escape for genuinely contested cases). It is deliberately not self-serve: the declaration is necessary but not sufficient. `evaluateC5` also reads the unified diff of every code file the binding matched and requires **every** added/removed line, once trimmed, to be blank or a comment-line prefix (`isMechanicallyNeutralDiff`) — a Developer cannot type the field over a real behavior change and have it pass. A declaration whose diff fails that check is a distinct failure, `C5 doc-neutral-unverified`, not a silent pass-through.

This is bounded scope, by design: "mechanically neutral" here means comment/whitespace-only, not an open-ended semantic-equivalence judgment (reordering, dead-code removal, or a refactor that preserves behavior but changes tokens all still require strong-pass, URL-ack, or a waiver). The evidence stays diff-visible in both the PR body (the declaration + its `<note>`) and, mechanically, in the diff itself — a reviewer can judge both without re-deriving the claim from nothing, which is what keeps this branch honest under an agent that wants to pass the gate.

`isMechanicallyNeutralDiff` selects its comment markers **per source-language file extension**, not a single flat prefix table — a marker is only ever treated as comment-only if no legitimate construct in that language can start a trimmed line with it. TS/JS/JSX keep only `//`, because `*`, `#`, `/* `, `*/`, and `--` are all real collisions in those languages (a generator method `*gen() {`, a private class field `#count = 0`, a block-comment-close hiding trailing code, a pre-decrement statement) — a bare per-line prefix scan misclassified all of these as comment-only in an earlier revision (code review, task 4). A shebang line (`#!…`) is never neutral even in a shell file, since it changes what interpreter runs the script. A file extension the table doesn't recognize gets no safe marker at all, so it can never be classified neutral — fail-closed under uncertainty, not an attempt at full per-language comment/string-region parsing.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/doc-owners.ts contains:if (!bodyGiven && evidenced()) { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/doc-owners.ts contains:return env.PR_BODY !== undefined || env.PR_BODY_FILE !== undefined -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/checks/bin/check-doc-coverage.ts contains:for (const message of owedNeutralNotes(result)) { -->
The rule has two halves, split on whether the run was given a pull request body at all — either body variable present in the environment, an empty one included (`prBodyGiven`). The commit hook and the push hook set neither, so they are runs given no body, whether or not a pull request is open; there the evidence alone lets a comment/whitespace-only change through, and the check prints a warning, the evaluator's note, saying the `Doc-neutral:` line is owed in the pull request body. Without that half, an honest comment-only change to a bound file is refused at its first commit and can never reach a pull request that could carry the declaration. The pull request's CI run is given a body, and there the declaration and the evidence are both required, so nothing merges without both.

`--pr` and `--push` (ring 0) share the identical `evaluateC5` call — the Neutral-edit evidence check is one predicate evaluated at both enforcement points, never two implementations that could drift.

### Dormancy (silent no-op)

Two cases produce **no output and no error** — not a "pass" message, nothing at all:

1. `.vinaya/doc-owners` is absent.
2. The file exists but no binding's glob matches any changed code file.

The seam has no opinion until the repo teaches it one. This is what makes the gate safe to ship to repos that have not yet adopted the seam, and what lets a repo grow coverage incrementally one binding at a time.

### Orthogonality to the tier system

The tier system (Section 9) is class-level — "what kind of work is this, and what docs does that kind of work require?" The coherence seam is per-change — "this specific edit moved this specific surface; the doc bound to that surface must move with it." A Tier 0 PR that edits a bound code surface MUST satisfy C5; a Tier 3 PR that touches no bound code surface satisfies C5 trivially. Both gates run on every PR; both must pass.

### `Doc-ack:` and `Doc-neutral:` — the PR-body fields; the waiver is a label, not a field

`Doc-ack:` and `Doc-neutral:` are **PR-body fields**, parsed from the body text — *not* GitHub labels. Both live alongside `Tier:` in the canonical PR body (form in `roles/developer/reference.md` § PR body — canonical form).

- `Doc-ack: <pointer> — <note>` — acknowledgment for URL bindings. Unaffected — an acknowledgment, not a bypass.
- `Doc-neutral: <pointer> — <note>` — declares a fired in-repo binding's doc is not owed because the matched code diff is comment/whitespace-only. Never sufficient alone — see the Neutral-edit branch above; `evaluateC5` cross-checks the actual diff before honoring it.

The waiver itself is **not** a PR-body field. removed `Doc-waiver:` entirely — the escape hatch is the `vinaya/waiver:docs` label instead (Section 14), added to the closed label set specifically because a waiver must be a forge-authenticated act (an actor-verified labeling timeline event), and a body field can never carry that verification — anyone who can edit the body can type any string.

The separator between `<pointer>` and `<note>` in `Doc-ack:` and `Doc-neutral:` is **flexible**: em-dash `—`, en-dash `–`, or a plain ASCII hyphen `-` (with surrounding whitespace) are all accepted by `verify-docs`. The em-dash form remains canonical in templates and prose, but a human typing `Doc-ack: <pointer> - <note>` on a US keyboard parses identically. Required whitespace around the ASCII hyphen disambiguates it from hyphens that legitimately appear inside pointers (e.g. `.vinaya/doc-owners`, `.claude/skills/ui-components/SKILL.md`); writers do not need to think about it as long as they put a space on each side.

### Where this leaves the Reviewer

The Reviewer no longer carries the cognitive load of remembering *which* doc lives at *which* surface — `verify-docs` does that. The Reviewer's doc-coupling job (`roles/reviewer.md`, item 6) shrinks to **judging correctness of the covered doc**: did the doc update actually reflect the code change, or is it a no-op edit to silence the gate? A passing C5 plus an incorrect doc update is still a BLOCKER. (+ together: coverage is mechanical; correctness is the Reviewer's.)

### What is explicitly out of scope for

- **One-time staleness audit** of existing skills/specs to seed the initial bindings — backlog T4.
- **Decision-number reservation** (the failure mode that caused the recent→ renumber) — backlog T2.

**Planner §7 auto-derivation from `doc-owners`.** No longer out of scope — `harness/processes/vinaya-strict`'s `deriveSection7` mechanically matches a task's intended surface globs against `doc-owners` bindings at dispatch time; the union of matched pointers is the floor for §7. This is a Planner-dispatch-act aid only, invoked upstream of this section's C5 gate — it does not change what C5 enforces at PR time. See `roles/planner.md`'s "Docs to keep coherent" field and `contracts/planner-developer.md`.

These are tracked as backlog Issues on the forge, not a repo file; this section governs only the seam itself.

---

## Section 15b: Coherence Seam — Plan↔Forge Coverage (`harness/processes/vinaya-strict/checks/standalone/verify-coherence.ts`)

The seam between **the tranche plan** (a Milestone plus its `vinaya/tranche:*`-labeled task Issues) and **the forge's live facts** (GitHub Issue state / PR merge events). makes this seam deterministically verifiable: a stateless oracle that detects drift without LLM calls, runnable in CI.

### The oracle: `harness/processes/vinaya-strict/checks/standalone/verify-coherence.ts`

Sibling to `verify-docs.ts`, both in `harness/processes/vinaya-strict/checks/standalone/`. Runnable standalone on this repo's toolchain as `bun harness/processes/vinaya-strict/checks/standalone/verify-coherence.ts` and in CI (`GITHUB_TOKEN` required). The `coherence` check (`vinaya-check coherence`) is its branch-scoped sibling, shipped in the CLI: on a `task/<slug>/<n>` branch it runs A1, A2, A3, T1, T2, T3, D1, R1, L1, L3 and L5 over that branch's own tranche only, with A2 and L5 blocking like the rest, and L2 and L4 as warnings; it also runs L5 over every other open Milestone titled exactly a tranche slug, printing those findings as warnings that never change its exit code, because a task pull request can neither cause nor cure another tranche's archival. A forge read A2 or the branch tranche's L5 depends on that fails, fails the check as `severity:infra`, never as a pass. Zero LLM calls; stateless — each run is a fresh read of forge + files.

**Both CLI shims are CWD-independent by design** — each `chdir()`s to the repo root immediately on load (before any file-system or git call). This is load-bearing, not cosmetic: `apps/vinaya/web`'s `/api/coherence` route spawns `verify-coherence.ts` as a subprocess without an explicit `cwd`, inheriting the Next.js server's own working directory rather than the repo root — every bare `existsSync`/git-shell-out call would otherwise silently resolve against the wrong base (confirmed live: false M1 `manifest-dangling` findings for files that plainly exist). Direct CLI/CI invocation already ran from the repo root, so the bug was invisible until the Brain's subprocess spawn surfaced it.

**Vinaya's own CLI tools + check logic live entirely inside `harness/processes/vinaya-strict` — never in the monorepo's generic `scripts/` folder.** `harness/processes/vinaya-strict/checks/standalone/verify-docs.ts` and `verify-coherence.ts` are thin CLI shims: resolve args/env, read git diff/PR body/forge facts, call the pure, exhaustively-tested evaluators in `harness/processes/vinaya-strict/tools/` (`file-classify.ts`, `status-block.ts`, `doc-owners.ts`, `manifest-validity.ts`, `pr-tier.ts`, and the A/T/D/L coherence checks in `coherence-checks.ts`), then format output. The principle: Vinaya is a black box to the host monorepo — the only sanctioned crossing point is `.github/workflows/*.yml`, because that exact path is a GitHub Actions platform requirement, not a Vinaya choice. Every workflow step now reads `bun harness/processes/vinaya-strict/checks/standalone/<script>.ts`, invoking Vinaya's self-contained tools from outside, never embedding Vinaya logic inside the monorepo's own `scripts/`. `scripts/` at repo-root holds only genuinely monorepo-generic tooling unrelated to Vinaya (docs-index generation, UI-convention checks). This is the same pattern `parseTranche`/`deriveTranche` already established for the Brain. Behavior is unchanged by either move (golden-file verified); only the internal file organization changed, so this repo's `doc-owners` binding on the two scripts is satisfied by this note, not by a behavioral rewrite.

**Three inputs:**
1. **Forge facts** — GitHub Issue state + PR merge events via `fetch-forge-facts.ts` (`@octokit/graphql` + `timelineItems(CLOSED_EVENT)`). Same adapter the Brain uses; not forked.
2. **Tranche plan** — `loadTrancheFiles` (`verify-coherence.ts`). For every tranche NOT touched by the current PR's own diff (the repo-state side of every comparison — a plan PR's own diff still reads from its head ref, per the T2 point-of-power relocation note below), `id`/`issue` per task are derived from the forge (a Milestone + `vinaya/tranche:<slug>`-labeled Issues — the forge-state modules' `trancheFromIssues`, the pure half of `deriveTrancheFromForge`), falling back to a pre-cutover tranche's file (`tranche-model.md` §4) via `parseTranche` (`@attalabs/process-vinaya`) if forge derivation fails. **The sweep enumerates before it fetches:** every tranche is listed first (any pre-cutover file, then Milestones), then the Milestone index is read once for the whole run and each tranche's labeled Issues exactly once, `FORGE_FETCH_CONCURRENCY` (4) in flight — bounded rather than a `Promise.all` over every tranche, because an unbounded fan-out of `gh` calls is the burst shape GitHub's secondary rate limits penalise. L4 and L5 then read that same Milestone index and those same Issue lists rather than re-querying for the `milestone` field a `Tranche` drops. Deriving per tranche instead re-pulled the whole Milestone list once per slug and serialised every Issue query behind the last, which is what let this sweep's cost grow with the repo until it outran the timeout its own regression test allows; the derivation and therefore the verdict are identical either way. `dependsOn`/`conflictsWith` come from each task Issue's own body, forge-native for every active tranche; the pre-cutover file-merge code path (`tranche-model.md` §4) is kept but permanently dormant. **The general (unscoped) sweep additionally enumerates every open AND closed Milestone** (`indexTrancheMilestonesAsync`, one `state=all` read serving the active list, the archived list, and every per-slug Milestone fact) not already found via directory listing — with the directory now permanently empty of active files, this closes the gap that would otherwise make the sweep blind to every tranche, silently. That read is **paginated**: Milestones are append-only, so a single 100-item page bounds a repo's accumulated history rather than its query, and silent truncation of the enumeration authority drops whole tranches out of every check with nothing to notice. **Forge unavailability is reported, never thrown and never passed over.** In `--json` mode this sweep's stdout is consumed as a single parseable document, so an unreachable forge has to arrive as a finding rather than as a stack trace over an empty one — and it may never arrive as a pass. Three shapes, all `FORGE` at `severity:infra`: a lost Milestone index with nothing local left to enumerate refuses the whole run and states that no check evaluated anything; a lost index with pre-cutover files still enumerable **withholds L4 and L5** — that index is their only active-tranche authority, and an empty list reads to both as "no drift" — and reports the withheld pair; a per-tranche Issue-list read that fails with no pre-cutover file to stand in names the omitted slugs. What the three share is this tree's own rule: a check that did not run may not be reported as a check that passed. A task Issue whose `vinaya/tranche:<slug>` label was never removed after being dropped/consolidated out of the topology table reappears via forge derivation even though its row is gone — the fix is removing the stale label at the source, not filtering in code. (`readFromHead`'s guard inside `loadTrancheFiles` was rewritten from `prContext !== null && prContext.touchedFiles.has(relPath)` to `prContext?.touchedFiles.has(relPath) ?? false` for `noOptionalChain` lint hygiene — same pattern as the internal-organization note above: behavior is unchanged, both forms are `boolean`-typed and identical on every input, so this binding is satisfied by this note rather than a behavioral rewrite.)
3. **Decision logs** — consulted via N/M checks (delegated to T2).

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/derive-from-forge.ts contains:return trancheFromIssues(slug, issues, known ?? milestoneFactsForIssues(milestones ?? [], slug, issues)) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/list-tasks.ts contains:source.listTasks({ labels: [trancheLabel(slug)], state: 'all' }) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/fetch-milestone.ts contains:return { goal: goalFromMilestones(milestones, slug), lifecycle: lifecycleFromIssues(issues) } -->
`deriveTrancheFromForge` reads a tranche's Milestone and labeled task Issues through the tracker for the repository it was asked about. It uses the Issue list for both lifecycle and tasks, including their declared projects. An exact-title legacy Milestone retains its goal. For other tranches, the Milestone's matching intent supplies the goal and the labeled Issues distinguish planned, active and complete.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/fetch-open-issues.ts contains:source.listTasks({ state: 'open', labels: [trancheLabel(slug)] }) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/fetch-open-issues.ts contains:const noResponse = carriesNoResponseCode(cause) || isGitHubConnectionFailure(cause) -->
`readOpenIssuesByLabel` uses the tracker's open Issue list. The brief renderer receives a failed read with its reason and can retry a request that got no response. The readiness wrapper preserves its existing empty-map fallback and can report the reason through its callback.


**Check catalog:**

| Check | Fail class | What it asserts |
|---|---|---|
| A1 | `closed-without-merge` | Every closed task-Issue has a merged closing PR, excluding `stateReason: 'not_planned'` closes (`dropped` — a valid terminal state, not a failure) and excluding an Issue hand-closed directly by a recognized Principal with `stateReason: 'completed'` — a second, narrower "done" path for a dependency whose technical premise dissolved |
| A2 | `archived-without-provenance` | That closing PR carries an Archivist `### Vinaya provenance` comment, required from 30 minutes after the merge. A merge younger than that, or one whose time reads at most 30 minutes in the future (a clock that is behind), does not fail; an unknown merge time does |
| A3 | `auto-close-misfire` | Every Issue whose closing PR merged is itself closed (**the headline check** this oracle was built to catch) |
| T1 | `phantom-issue-ref` | Every topology row's Issue ref resolves to a real Issue |
| T2 | `orphan-task` | Every open Issue labeled `vinaya/tranche:X` appears in X's topology. **Blocks CI only for a plan PR** (its diff touches that tranche's plan) as of see "T2 branch scoping" below |
| T3 | `tbd-in-active-tranche` | No `#TBD` rows in an active tranche |
| D1 | `dispatched-on-unmet-deps` | An open-PR task has all `depends-on` Issues closed |
| R1 | `missing-rationale-field` | Every open task Issue's body carries all eight planner-developer rationale fields (`checkIssueRationale`), and every project its line-anchored `Project:` field names has a registry row (`checkProjectsRegistered`, resolving names through the same `projectsFromBody` parser the task derivation uses; dormant when the repo has no project registry). A `Project:` field that is present but resolves to **no** name (prose, a parenthetical, an empty value) also fails: an unparseable declaration is not the same as no declaration, and the check may not pass on a name it never received. A `Project:` line inside code — a balanced fence OR a ≥4-column-indented block — is an example, not a declaration, and is not read; a body whose FENCES do **not** balance fails closed, because an unterminated fence swallows the foot field and the read cannot be trusted (an indented block has no equivalent unterminated state — it always ends by definition, so it stays a pass like any other example). Still NOT closed, and out of this check's scope: a `Project:` line inside an HTML comment outranks the real one, since a comment is not code |
| L1 | `stale-active-tranche` | Active tranche with zero open Issues → should archive |
| L2 | `premature-archive` | Archived tranche with any open Issue → investigate |
| L3 | informational | Active tranche count (does not affect exit code) |
| L5 | `tranche-not-archived` | Active tranche whose every task Issue is closed → archive. Blocking forge-native analogue of L1, for a tranche that is a Milestone plus labeled Issues |
| N/M | delegate | Decision-number + manifest integrity (delegate to T2) |

**A2's provenance-detection mechanism:** `fetchProvenance` (in `harness/processes/vinaya-strict/checks/forge/fetch-provenance.ts` — moved out of `verify-coherence.ts` so the Brain's dispatch-readiness badge shares the single implementation with `verify-coherence.ts`/`verify-dispatch.ts`, then extracted to the shared package; behavior unchanged) resolves the *most recent* `ClosedEvent` per Issue (`timelineItems(last: 1, ...)`, not `first: 1`) — a reopened-then-reclosed Issue's real closer is the last event, not the first. When the resolved event has no PR `closer` at all — confirmed for Issues closed via an explicit `gh issue close`, where GitHub's `closer` field never populates even though a real merged PR did the work — `fetchProvenance` falls back to the Issue's `CROSS_REFERENCED_EVENT` timeline items (populated for *any* PR mentioning `#<issueNum>`, not only an unresolved `Closes #N` link — necessary because the real closing PRs for this null-closer case frequently never carried a `Closes #N` link at all, which is exactly why they needed an explicit close). Each merged candidate's body/comments are checked for a provenance block whose own `Issue:` field names this Issue — required because an unrelated cross-referenced PR can legitimately carry genuine provenance for a *different* task.

**Output contract (locked — changes require a new D-entry):**
```json
{ "check": "A3", "status": "fail", "failures": [{ "issue": 174, "tranche": "example-tranche", "task": "3", "reason": "...", "grandfathered": false }] }
```
Exit non-zero on any `fail`. `info` and `pass` checks do not affect exit code. `severity:infra` emitted when GITHUB_TOKEN is unavailable in CI.

**Grandfather cutoff — `COHERENCE_ENFORCED_FROM = '2026-07-01'`:**

Legacy incoherences that predate the cutoff are emitted as `status: "info"` (visible in the report) rather than `"fail"` (which blocks CI). Rationale: pre-existing repo-wide debt from tranches predating the cutoff cannot be retro-fixed, so a hard gate on those findings would make every new PR un-mergeable.

| Check | Terminal event date used for grandfather test |
|---|---|
| A1 (`closed-without-merge`) | Issue `closedAt` |
| A2 (`archived-without-provenance`) | Closing PR `mergedAt` |
| A3 (`auto-close-misfire`) | Closing PR `mergedAt` |
| T3 (`tbd-in-active-tranche`) | Proxy: any task in the tranche with `closedAt`/`mergedAt` before cutoff |

A finding is `grandfathered: true` when its terminal event is strictly before `COHERENCE_ENFORCED_FROM`. When ALL findings for a check are grandfathered the check status is `info`; if any finding is post-cutoff the status is `fail`.

**R1's grandfather is a different shape — an explicit Issue-number list, not a date.** An Issue body carries no reliable "authored under which rationale grammar" timestamp to proxy against, so R1 does not use `COHERENCE_ENFORCED_FROM`. Instead `R1_GRANDFATHERED_ISSUES` (`@attalabs/process-vinaya`'s coherence-checks module) is a data-declared `Set<number>`, populated once at/R1 implementation time with exactly the open task Issues that failed `checkIssueRationale` against the live forge. New/edited task Issues cannot land on this list — they are refused at the ring-0 gate (`bin/open-issue.ts`) before they ever reach the forge — so the list is a closed, one-time accounting of pre-gate debt, not a standing exemption mechanism.

**T3 branch scoping:** When `BRANCH` or `GITHUB_HEAD_REF` env matches `task/<tranche>/<n>`, T3 only checks tasks in `<tranche>`. This prevents a PR against one tranche from being blocked by `#TBD` rows in an unrelated tranche. CI sets `BRANCH` explicitly in the `coherence-gate` job (matching the `closes-n-gate` job's pattern) rather than relying on the implicit `GITHUB_HEAD_REF` runner default, so this scoping behaves identically in CI and locally.

**T2 branch scoping:** `checkT2` takes the same `ciTrancheSlug` parameter as T3, mirroring its scoping exactly — when set, only the PR's own tranche's open-Issue/topology gap is reported. The forge fetch behind T2 (`fetchOpenIssuesByLabel`) stays repo-wide regardless of scoping, so `--json`/audit mode (no `BRANCH` set) still surfaces every tranche's gaps — only the CI-blocking failure computation is scoped.

**T2 point-of-power relocation — supersedes half of the placement above.** Tranche-scoping alone was not sufficient: it still let T2 block *any* PR — task or plan — within the gap's tranche, including an in-flight task PR that could neither have caused the plan gap (it never touches the plan) nor cure it (only a plan PR can add the missing task) — the wrong PR to block for a gap it structurally cannot fix. `runCoherenceChecks` now accepts an `isPlanPr` flag (computed in CI from `PR_TOUCHED_FILES` via the same `touchesAnyTopology` predicate the single-plan-PR guard uses); `scopeT2ToPlanPr` (`@attalabs/process-vinaya`'s coherence-checks module) demotes a failing T2 to `status: 'info'` whenever `isPlanPr` is `false` — every task-PR CI run, `--json`/audit mode, and `daily-drift` alike. `checkT2`'s own assertion logic is untouched; only the CI-blocking decision moved. A plan PR that itself creates or fails to close a topology gap is still blocked exactly as before.

**T3 forge-unavailable carve-out:** A `#TBD` entry whose tranche's forge snapshot fetch failed entirely (`snapshotsBySlug` never had that tranche's slug — no token, no repo, or a genuine per-tranche fetch failure) cannot be evaluated against the grandfather-by-proxy logic, because every task in that tranche has `facts: undefined`. Rather than letting that silently evaluate to `grandfathered: false` (which would fail CI purely because of a forge outage, not because the row is genuinely un-grandfathered), `checkT3`'s 4th parameter (`forgeUnavailableSlugs`) marks these rows `grandfathered: true` with a distinct reason ("forge data ... unavailable — cannot evaluate"). This never suppresses T3 for tranches whose forge data *is* available — only the specific forge-fetch-failed case gets the carve-out.

**Forge-facts fetch is parallelized across tranches.** The loop populating `snapshotsBySlug` (each tranche's `fetchForgeFacts` call) used to run sequentially — one tranche's round-trip after another — which was fast enough when introduced but degrades linearly as more milestones open; by the live-API cutover plus organic milestone growth it reached ~60s wall time with 6 active tranches, tipping over `verify-coherence.test.ts`'s CLI-invocation timeout. It now fires every tranche's `fetchForgeFacts` call concurrently via `Promise.all` and merges results synchronously afterward — same per-tranche query shape (`fetchForgeFacts` still batches one tranche's tasks into a single GraphQL round-trip, unchanged), same `snapshotsBySlug`/`forgeUnavailableSlugs`/`anyForgeUnavailable` semantics, purely a concurrency change with no behavioral difference in what's queried or how results are interpreted.

### What is explicitly out of scope for

- **The Brain rendering** of oracle output (Vb — depends on Va).
- **M manifest-integrity** checks — **completed (T2)**: `checkManifestValidity` implemented in `verify-docs.ts`, wired into the coherence oracle. The numbering checks that shipped alongside it were removed with the numbered record they policed.
- **CI gate wiring** — **completed**: `.github/workflows/forge-lifecycle.yml::coherence-gate` now wires the oracle as a blocking CI gate. Was explicitly deferred.

---

## Section 15c: Coherence Seam — Surfaced-Doc Manifest (`verify-docs.ts` full mode, check C6)

The seam between **the surfaced-doc manifest** (which `vinaya-strict/` docs a `DiagramModel` node points at — the public set) and **the doc-nav tree** the docs engine (`harness/processes/vinaya-strict/artifacts/docs/`) builds from them. makes "what counts as a surfaced doc" a single, data-driven definition instead of two competing ones — this check (C6) and Vinaya's `/docs` loader both consume it.

### The manifest: `harness/processes/vinaya-strict/tools/docs/surfaced-manifest.ts`

**Model-backed, not path-based**: a doc is surfaced iff a `DiagramModel` node points at it. `modelBackedDocPaths(model)` derives the allowlist — the same node→doc mapping `read-more.ts` uses: gate/check → `enforcement.md`, role → `roles/<id>.md`, contract → `contracts/<id>.md` (`action`/`ring` nodes back no doc). `isSurfacedDoc(relPath, frontmatter, surfacedPaths)` consults that set; a per-file `surfaced: true|false` frontmatter flag is the only override, winning in either direction. The set is passed in — the module imports only the `DiagramModel` **type**, so the process package stays zero-I/O (the doctrine is read, and the model derived, by each caller). This **replaced** the earlier ordered path-exclusion rules outright; a second competing rule is the failure mode the manifest exists to prevent.

### The check: `harness/processes/vinaya-strict/checks/docs/docs-coherence.ts`

Pure, given the parsed file list under `vinaya-strict/` and the model-backed surfaced set (`modelBackedDocPaths`, passed in — deriving it reads doctrine, which this module never does):
- **Reachability** — every surfaced doc's slug is reachable in the nav tree the docs engine would build for the surfaced set. This mirrors the real parent/child resolution `apps/vinaya/web/src/lib/docs/nest-doc-children.ts` performs when building the Brain's live `/docs` nav: a doc whose `parent:` frontmatter points at a nonexistent or excluded slug is silently dropped from that nav's flat list — reachable neither at the top level nor as anyone's child. That silent-drop is the exact defect this check exists to catch; the Brain's file itself is read-only reference, never imported or edited by this check.
- **Dangling parent** — the more specific diagnostic naming exactly which `parent:` reference is broken.
- **Dangling link** — every relative `.md` link between two surfaced docs resolves to another surfaced doc.

Wired into `verify-docs.ts` full mode. Full mode is a repo-wide structural sweep, not yet CI-gated (only `--pr` mode runs in CI — as the `Tier-appropriate documentation gate` step of the Vinaya gate suite job in `.github/workflows/forge-lifecycle.yml` — today) — it runs on demand and locally, per the advisory/enforced gradient in Section 12.

### What is explicitly out of scope for C6

- **The Brain's actual `/docs` nav rendering** — validated by re-reading the same manifest, not modified. The Brain's docs loader is separately updated to filter by this manifest.
- **Content correctness of a doc** — the Reviewer's job, same boundary as every other mechanical gate in this file.
- **CI wiring of full mode itself** — pre-existing full-mode scope (F1/F2/N/M/completeness scoreboard), unchanged by this addition.

---

## Section 15d: Coherence Seam — Dispatch Readiness (`verify-dispatch`)

The seam between **a task's dispatch preconditions** (row-existence, Issue-existence, dependency/conflict forge state, prior-tranche archival) and **the prose entry-gate items** `roles/developer.md` and `contracts/planner-developer.md` currently ask every Developer (and, upstream, the Planner's dispatch act) to re-derive by hand. (2026-07-13, removed prior-task/row-adjacency archival from this list — it was superseded, not one of the preconditions still enforced.) makes these preconditions mechanically re-checkable in one command, applying the same founding principle as Sections 15/15b/15c: *any fact that is knowable by querying git/the forge/the filesystem in seconds must never be asserted as prose an agent has to remember or re-derive.*

### The composed gate: `harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts`

Sibling to `verify-docs.ts`/`verify-coherence.ts`, same thin-CLI-shim discipline: resolves args, fetches git/forge state, and calls the pure evaluators in `harness/processes/vinaya-strict/tools/` (`dispatch-gate.ts`, `leftover-detection.ts`, `baseline-capture.ts`, `premise-check.ts`). No check logic lives in the `bin/` file.

**The default-mode composite ships as the `dispatch-readiness` check** (`vinaya-check dispatch-readiness`, branch-scoped) — see `enforcement.md`'s dispatch row for how it resolves the prior-tranche-archival predicate. The `--premise`/`--simulate`/`--check-baseline` modes below have no shipped `vinaya` equivalent yet.

**Usage (this repo's toolchain)** — five independent invocation forms, not a sequence:
- Default mode: `bun harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts <tranche> <n>`
- Default mode, resuming existing work: `bun harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts <tranche> <n> --existing-work` — commits already ahead of main never refuse dispatch (the review-loop driver passes it before every Developer turn)
- Premise re-assertion: `bun harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts <tranche> <n> --premise <body-file>`
- Simulate mode: `bun harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts <tranche> <n> --simulate <body-file>`
- Baseline compare: `bun harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts <tranche> <n> --check-baseline <file>`

**Default mode composes two checks:**

1. **`checkDispatchReadiness` (`src/dispatch-gate.ts`)** — one `{ ready, blockers }` verdict from: Issue-existence + phantom-reference detection; the Planner-rationale gate (`checkIssueRationale`, reused, not re-implemented); every `depends-on` edge's PR-merged state — OR a dependency Issue hand-closed directly by a recognized Principal (the repository's configured `principals`, read from its default branch — the gate's checks refuse when none is configured), with `stateReason: 'completed'` — a second, narrower "done" path for the documented exception where a dependency's technical premise dissolved and no PR was ever going to land; every `conflicts-with` edge's open/in-flight state; and, per project named in the task's `Project(s)`, whether a prior active tranche for that project is fully closed but unarchived. (2026-07-13: the immediately-prior task's three-predicate row-adjacency archival bar — Issue closed, PR merged, provenance block present — was removed as a blocking predicate; automated post-merge provenance posting made the signal it protected moot. `DispatchGateInput.priorTask` still exists as a dormant field for caller compatibility, but the gate no longer reads it.) As of the forge-native cutover, the task's own row/Issue is derived live from the forge (the forge-state modules' `deriveTrancheFromForge` — a Milestone + `vinaya/tranche:<slug>`-labeled Issues), not read from a repo file on a freshly-fetched `origin/main` — there is no separate "fetched" copy of the forge to go stale.
2. **`classifyLeftover` (`src/leftover-detection.ts`)** — `clean | resume | stop` from the task branch's remote existence, local worktree existence, and commits already ahead of `origin/main` (this is the one remaining check in this seam that genuinely needs a freshly-fetched `origin/main` — `verify-dispatch` still runs `git fetch origin main --quiet` for it). `stop` blocks dispatch — Step 0 never creates a commit, so any commit ahead of main is real prior work that re-running Step 0 would orphan.

Exit 0 iff `checkDispatchReadiness` reports `ready: true` AND the leftover verdict is not `stop`; exit 1 otherwise, printing every failing predicate by name — mirroring the message family of `coherence-checks.ts`'s A1/A2/T2/etc.

**`--premise <body-file>`** re-asserts every `Premise:` pin in the given body file (`parsePremiseBlock` + `checkPremises`, `src/premise-check.ts`) against the current on-disk state — the Developer's mechanized re-check of `contracts/planner-developer.md`'s premise obligation, immediately before Step 0. A failed premise means the surface moved since the brief was rendered; the Developer stops and re-digs rather than executing against a stale mental model.

**`--simulate <body-file>`** dry-runs the exit gates *before* work starts — `verify-brief`, `verify-docs --pr`, and push-mode C5 (via `PR_BODY_FILE`), all against the intended body file. Because no diff exists yet at this point, premise **coverage** (which needs the real changed-file list) is not evaluated here — only that the `Premise:` block parses to at least one assertion. Full premise-coverage enforcement happens post-diff, in `verify-task.ts` (below) and, in the future, `verify-docs --pr` itself.

**`--check-baseline <file>`** compares current finding counts (`verify-docs --full` and `verify-coherence`) against a previously captured baseline file, failing if any tool's count regressed past its baseline entry or a tool could not run (`compareToBaseline`, `src/baseline-capture.ts`). The finding count belongs to this comparison alone: default mode neither counts nor prints it, so a count to compare against later comes from the comparison, which prints the current counts, also against an empty file (`[]`). The standing contract is **"no worse than the captured baseline,"** never a blocking "must be green" bar (live-fire: a brief once asserted "verify-docs full mode must be green" as a pre-flight condition without ever running it — full mode carried 44 pre-existing, unrelated findings and had never been green).

### `verify-task.ts` — the Developer's exit composite

`harness/processes/vinaya-strict/checks/standalone/verify-task.ts` wraps the Developer's own pre-PR verification list (`roles/developer/reference.md` § Verification before reporting done) into one command and one summary: typecheck, lint, tests, build (all scoped to `@attalabs/process-vinaya` — a full monorepo application build is the deployment pipeline's job, per `enforcement.md` Ring 1), `verify-docs --pr`, and — against the PR's actual diff — both `checkPremiseCoverage` (a real code surface with zero premise coverage fails) and a premise re-check. No check here is a second implementation; every step shells out to the same command CI runs, or calls the same pure `@attalabs/process-vinaya` evaluator directly.

### Forcing mechanisms

Mechanizing both `verify-dispatch` and `verify-task` was not enough, but neither was *forced* — an agent could simply not invoke them. Task 25 closes that gap for both:

- **`.husky/pre-push`** now runs `verify-dispatch` itself on a `task/*/*` branch's first push (before its PR exists), via the thin shim `harness/processes/vinaya-strict/checks/standalone/check-first-push-dispatch.ts` and the pure evaluator `checkFirstPushDispatchGate` (`src/first-push-dispatch-gate.ts`). Genuine `NOT READY` refuses the push, printing the failing predicate; once a PR exists, later pushes skip the check (dispatch was already validated once — re-blocking mid-task on a sibling's later state change would strand in-flight work). The gate parses the `dispatch-readiness: READY|NOT READY` line specifically, not verify-dispatch's combined exit code — that exit code also folds in `classifyLeftover`'s `stop` verdict, which fires on ANY branch with commits already ahead of `origin/main` (true of every push after the first on a task legitimately mid-flight). Reading the combined exit code would have false-blocked every such push; this was caught live on this task's own second pre-PR push. Fail-open (loud) is two-layered: a `gh auth status` reachability probe runs before trusting any `verify-dispatch` output at all (a degraded/misconfigured `gh` auth state can make its individual `gh issue view`/`gh pr list` calls silently return empty without tripping verify-dispatch's own repo/token check — also caught live, while testing this gate), plus a backstop check for verify-dispatch's own `severity:infra` marker.
- **`open-pr.ts`** now runs `verify-task` itself for task branches, via the pure `gatePlanForBranch(branch)` (`bin/open-pr.ts`) which selects `['verify-brief', 'verify-docs', 'closes-n', 'verify-task']` for a task branch and the original `['verify-brief', 'verify-docs']` — byte-identical, fixture-asserted — for everything else. Invoked wholesale rather than partially re-implemented (per this seam's "no check here is a second implementation" rule, above); `verify-docs --pr` therefore runs twice on a task-branch PR-open, an accepted ~4s overlap with a warm turbo cache.

Both land at ring 0 only — no ring-1 (CI) or ring-2 (audit) backstop yet, the same accepted shape `enforcement.md`'s pairing matrix already carries for the branch-ID check. Building that backstop is a separate, future task.

### Known limitations (accepted, non-blocking for this seam)

- **Cross-tranche `depends-on`/`conflicts-with` edges** (e.g. a topology cell reading `other-tranche #NNN` rather than a bare same-tranche task id) resolve via a direct `#NNN` extraction when present; an edge that resolves to neither a same-tranche task id nor an embedded `#NNN` is treated conservatively — unresolved `depends-on` blocks dispatch (safer default: don't silently proceed), unresolved `conflicts-with` does not block (a conflict only matters if a PR is known to exist and be open). Both are visible, documented defaults, not silent gaps.
- **Prior-tranche archival** resolves "the previous tranche for project P" as any other active tranche — candidate slugs come from the tranche labels whose derived lifecycle is active (an open Milestone titled with the slug, or, with no such Milestone, at least one open Issue), and each candidate's task/project touch is forge-derived, not file-parsed — whose forge-derived task list touches P and currently has zero open task Issues (a `vinaya/tranche:<slug>` label scan, one batched call per candidate) — the same criterion Section 15b's L1 check uses, applied per-project rather than per-tranche.
- **Forge calls are per-task-bounded, not repo-wide-batched** — `verify-dispatch` evaluates one task's dependency/conflict/prior-task set (typically under ten Issues/PRs), a fundamentally different scale than the coherence oracle's whole-tranche sweep (Section 15b), so individual `gh` CLI calls are used rather than a GraphQL batch — the §11 "batched forge calls only" constraint targets N+1 patterns over many issues, not a single task's small, bounded fact set.

### What is explicitly out of scope for

- **Automatic dispatch** — `verify-dispatch` reports readiness; it does not open worktrees, branches, or PRs. A human or automation layer still decides when to dispatch.
- **Wiring `checkPremiseCoverage` into the already-CI-wired `verify-brief.ts`/`checkBriefSections` aggregate** — that gate runs at PR-open time against a body with no guaranteed diff-derived surface-file list yet in every calling context; retrofitting a new blocking requirement into an existing CI-enforced gate, repo-wide, is a bigger decision than this seam's stated surface. `checkPremiseCoverage` is exported and enforced via `verify-task.ts` instead, which always has a real diff to check coverage against.
- **A `Tokens:` field gate** — `Tokens:` is not currently gated anywhere in `brief-validation.ts`; this task does not invent new gating scope for it (see the honest-conformance-sentinel note in this task's PR body).
