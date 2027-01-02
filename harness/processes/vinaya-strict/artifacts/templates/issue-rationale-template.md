---
sidebar_title: "Template: Issue rationale"
---
# Template — Issue rationale (the Planner's eight fields)

> Vinaya terms used below (tranche, brief, dispatch, spec, plan, gate) are defined in the [glossary](../../doctrine/glossary.md).

**Copy the block below the divider into the task Issue's body and replace every `[…]` placeholder with real content.** This is the shape the Issue gate (`task_issue_create`/`task_issue_edit`) and `vinaya-check coherence`'s R1 check parse: a header block, a `## Summary` section (required of a new task), a `## Objectives` section, all eight producer fields of the `doctrine/contracts/planner-developer.md` contract in bold-inline form (`**<Field>** — …`; the `### <Field>` heading form is equally valid, except for **Dependency rationale**, which is bold-inline only), then the judgment sections the brief render fills its surface map, Parts, Test plan and stop conditions from. The contract and `thinking/planner/reference.md` §§ "The Planner's rationale" and "Rationale grammar" remain the source of truth for what each field must *contain* — this file packages the shape; it does not lower the reasoning bar. A field filled with boilerplate is still a malformed rationale, even though it parses. A conformance test fills every placeholder below with a minimal task and runs the result through the Issue gate, so this shape and the gate cannot drift apart.

**Two forms, one block.** The block below is the **full form**, the one every tranche task Issue (labeled `vinaya/tranche:<slug>`) carries: all eight rationale fields. A **single-fix Issue** — one with no `vinaya/tranche:*` label, dispatched by `vinaya task run --issue <n>` — carries the **single-fix form**: the same block with three fields deleted, because each is tranche prose that no gate checks and the brief render does not need:

| Field | Full form (tranche task) | Single-fix form (no tranche label) |
|---|---|---|
| Boundary, with its `Pinned files:` | required | required |
| Sizing | required | omitted |
| Project(s) + blast radius | required | omitted — the `**Project:**` header field and `## Surface` carry the blast radius; a fix that reaches a shared package no declared project owns still needs a second project or a `blast-radius-ack:` line |
| Dependency rationale | required | omitted — the render states that the Issue declares no edge; write it only if the fix does have a `Depends-on` or `Conflicts-with` edge |
| Traps to avoid | required | required |
| Suggested agent-class | required | required — dispatch reads the agent class from it |
| Stop-and-escalate | required | required |
| Docs to keep coherent | required | required |

Every other section — the header block, `## Summary`, `## Objectives`, `## Documentation`, `## Premises`, `## Surface`, `## Parts`, `## Test plan`, `## Stop conditions`, `## Check decisions` — is the same in both forms, under the same grammar. A single-fix Issue's title takes the commit-type form `Type(scope): Description`, which the brief render reuses as the pull request's title. Facts about the code go in `## Premises`, where the gate checks them, never in prose.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/issue-sections.ts contains:export const SUMMARY_WORD_LIMIT = 80 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/forge-write.ts contains:newTask: deps.newTask ?? milestoneSource?.kind === 'create', -->
**The summary.** A new task carries exactly one visible `## Summary`: plain sentences, at most 80 words, counted as the text between spaces. The gate refuses a create, a plan check and a publication whose summary is missing, repeated, empty, folded away, longer or not plain sentences. A task already published without one is not refused for that when it is edited, when its brief is frozen or when a run repairs it; a summary it is given must still be plain sentences within the limit.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/forge-write.ts contains:if (agents.length > 1) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/forge-write.ts contains:if (models.length > 1) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/forge-write.ts contains:requires an `**Agent:**` line. -->
The `**Agent:**` and `**Model:**` header lines are optional and each may appear once. A model requires an agent.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/forge/forge-write.ts contains:[checkIssueRepairs(input.body), 'repairsLine'] -->
The `**Repairs:**` header line is optional and may appear once. It names the reported Issues this task repairs, as `#<number>` separated by commas, and holds nothing else; delete it from the block when the task repairs none. When a plan repairs one report in several tasks, every one of those task Issues carries the line: the report closes after the last of them is merged, and a task without the line does not hold it open.

---

[TITLE — the Issue title, repeated: tranche slug, task number, an em dash, then the outcome title]

**Tier:** [TIER — 0, 1 or 3]
**Project:** [PROJECT — the registered project names this task touches, comma-separated, matching the blast radius stated in the "Project(s) + blast radius" field below]
**Type:** [TYPE — the commit-type word this task belongs to: build, chore, docs, feat, fix, perf, refactor, revert, style or test]
**Agent:** [AGENT — the approved coding agent's identifier]
**Model:** [MODEL — a model name for the chosen agent]
**Repairs:** [REPAIRS — the reported Issues this task repairs, as #<number> separated by commas; delete this whole line when it repairs none]

## Summary

[SUMMARY — for the person who approves the task: what changes for the person who uses the product and why it matters. Name a step for the person only when the task needs one besides the approval and the merge, such as a check by hand or a setting; when there is none, say nothing about steps, because this same text stands on the plan that waits for approval and on the pull request that waits for its merge. Plain sentences, at most 80 words, with no file or function names. It is not the contract: the objectives alone are.]

## Objectives

O1. [OBJECTIVE — one observable outcome this task makes true, as a sentence, with no file path; the dispatch act's render maps it to files.]
O2. [SECOND OBJECTIVE — numbered contiguously from O1, one line per objective, as many as this task genuinely has.]

## Documentation

- [SOURCE — an in-repository path, or an official public documentation URL that answers an unauthenticated fetch, the task must read] — [MECHANISM — what that source governs in this task] ([CITED OBJECTIVES — the objective ids it informs, e.g. O1])

[DOCUMENTATION NOTE — one bullet per source; every link the task gives belongs here. A task no external or in-repository source governs replaces the bullets with the single line `None`.]

## Planner's rationale

**Boundary** — [BOUNDARY — what this task is and what it is NOT: what was deliberately split out, where the edges sit.] Pinned files: [PINNED FILES — every real file the task touches, each backticked, each under a `## Surface` `in:` glob; the brief render pins these and refuses a Boundary that names none.] Out: [OUT — what was deliberately left out, including any importer of a pinned file that stays outside the Surface.]

**Sizing** — [SIZING — that the task passed the four "too big?" tests (one verification story; one agent can hold it; bounded file surface; single failure mode), or how a larger candidate was split when it failed one. Name the single verification story.]

**Project(s) + blast radius** — [BLAST RADIUS — every project touched, each registered in `.vinaya/projects.md`; for a shared-package change, which consumers are in the blast radius and whether each needs re-verification only or actual edits.]

**Dependency rationale** — [DEPENDENCY RATIONALE — open with the edge declaration, each edge field in its own backtick span: `Depends-on: #<n>`; `Conflicts-with: #<n>` (`—` after the label when it has none); then, after the declaration, why each edge exists, naming the overlap on both sides, or the check that established there is none. Edges are read only from that opening declaration — a labeled span later in the prose declares nothing and the Issue gate refuses it.]

**Traps to avoid** — [TRAPS — concrete pitfalls the dig surfaced that would otherwise bite the executing agent, phrased as "do NOT do X; do Y instead".]

**Suggested agent-class** — [AGENT CLASS — high, mid or fast, with a one-line reason tied to this task's real difficulty.]

**Stop-and-escalate** — [STOP-AND-ESCALATE — conditions the Developer can decide from code, tests or tool output inside its own sandbox. A check that needs a live run, a subscription login or an observation only the Principal can make belongs in a `**[principal]**` Test plan line, never here. A contradiction with the Boundary is a stop condition only when the fix needs a protected administrative path the Surface does not cover, or a change of the task's objectives — never for a file inside the Surface, and never for a non-protected path outside it, which the Developer edits and publishes and the driver records.]

**Docs to keep coherent** — [DOCS — each spec, skill or doc this task will make incoherent, by its repository path, derived from reading them; for a surface no doc covers, the `no-doc-surface` sentinel followed by the reason.]

**Data sources** — [DATA SOURCES — one entry per objective, written `O1: reads <files>; writes <files>.`, each file in backticks and under a `## Surface` `in:` glob: where that objective's input data is read today and where it is written. A file that does not exist yet is one the Boundary pins; an input with no durable home today names the file that will hold it. Optional for the Issue write gate, required of a new task by the whole-draft check.]

## Surface

in: [SURFACE IN — directory-level globs this task touches, comma-separated, e.g. `lib`, `docs`; no file path. Files at the top of the repository are named by the single entry `*`, which covers them and no folder. A folder that does not exist yet is named like any other, and resolves once the Boundary pins a file inside it]
out: [SURFACE OUT — directory-level globs explicitly excluded from this task's surface, comma-separated]

## Parts

Part 1 (O1) — [PART OUTCOME — one observable outcome this Part makes true, naming outcomes and symbols, with no file path.]
Part 2 (O2) — [SECOND PART OUTCOME — numbered contiguously from 1, one line per Part, as many as this task genuinely has.]

## Test plan

[TEST PLAN NOTE — a fenced command list, one command per line, each naming the test file or `vinaya-check` it runs, its expected observable after a literal `→`, and after the observable the objective ids it proves in parentheses; plus any auth-gated or visual item the Principal checks as a principal checkbox line, whose objective ids sit in one code span such as `(O2)` in backticks. Every objective is proven by at least one line or item, and every line or item names at least one objective; a task has no sentinel form, so a pure-logic task names its test files as fenced lines. A principal line whose text begins `After merge:` is a check only possible once the change is merged and does not hold the merge.]

```
[COMMAND — a command the dispatched Developer can run, naming the test file or check it runs] → [EXPECTED — the observable it prints] ([TEST OBJECTIVES — the objective ids this line proves, comma-separated, such as O1, O2])
```

## Stop conditions

- [STOP CONDITION — the condition under which the executing agent stops and escalates rather than improvises]

## Check decisions

[CHECK DECISIONS — one line per registered check that covers a pinned file, written as the check's name in backticks, a colon, and a sentence saying how the change satisfies it. The brief carries this whole section, so the Developer reads each decision there.]

## Origin

[ORIGIN — where this task came from: Principal-directed, backlog item, incident follow-up — with dates and the records that motivated it.]
