/* The files the landing's Engine section shows, each a copy, word for word, of a file in this repository: Vinaya's own
   developer review flow, the grant files that say what its Developer and code reviewer may do, and the start of the
   Developer's doctrine. The landing shows the real files, so a change to one of them is copied here too. */

export type EngineFile = { key: string; name: string; path: string; text: string }

export const ENGINE_FILES: readonly EngineFile[] = [
  {
    key: 'flow',
    name: 'dev-review-v2.flow.yaml',
    path: 'harness/processes/vinaya-strict/loops/dev-review/v2/dev-review-v2.flow.yaml',
    text: `schema_version: "2.0"
id: vinaya-dev-review-v2
display_name: Vinaya developer review, version 2 (review locally, push once)
description: >-
  One task from prepared inputs to a reviewed pull request ready for merge, reviewing locally: the Developer pushes
  every commit as a storage push while no pull request is open, each round's gate is the local checks, and the
  reviewers judge the local commit. Once both approve, the ready push runs the selected tests, the pull request opens
  and CI runs once.
experimental: true
benchmarked: false
defaults:
  model: process-supplied
agents:
  - role: developer
  - role: code-reviewer
  - role: security-reviewer
steps:
  - { id: prepare-run, type: mechanical, action: vinaya.prepare-run }
  # An open pull request's mergeability is read here, first: a conflicting one records the conflict (its files and the
  # default branch's tip fetched for the repair) for the Developer's first turn.
  - { id: reconcile-external-state, type: mechanical, action: vinaya.v2-reconcile-external-state }
  - { id: prepare-sources, type: mechanical, action: vinaya.prepare-sources }
  # As in version 1, the Developer is listed before the decision that routes to it: true (no pull request is open
  # yet, or the open one conflicts) develops, false (one is open and mergeable) attaches at the proof step,
  # which carries an approved pair that still binds the candidate.
  - id: develop
    type: agent
    role: developer
    prompt_template: "Develop the task {{question}}."
    permission: developer/grants.yaml
    working_directory: "."
    max_turns: 200
    depends_on: [choose-start]
  - id: choose-start
    type: mechanical
    action: vinaya.choose-start
    depends_on: [prepare-sources]
    decision: { examine: reconcile-external-state, if_true: develop, if_false: prove-conflict-repair, max_revisions: 3 }
  # The Developer's turn is validated as in version 1, except that its staged pull request stands for an open one.
  - { id: validate-developer-output, type: mechanical, action: vinaya.validate-developer-output, depends_on: [develop] }
  - id: classify-developer-output
    type: mechanical
    action: vinaya.classify-developer-output
    decision: { examine: validate-developer-output, if_true: develop, if_false: prove-conflict-repair, max_revisions: 3 }
  # A turn that answered a conflict is proven before anything judges it: a published head that contains the
  # default branch's fetched tip (the tip is an ancestor of the head, so commits on top of the merge still count), no
  # unresolved index entry, a clean merge with the default branch fetched now, and a MERGEABLE pull request. Unproven goes back to the Developer; with no conflict owed the step passes.
  - { id: prove-conflict-repair, type: mechanical, action: vinaya.v2-prove-conflict-repair }
  - id: classify-conflict-repair
    type: mechanical
    action: vinaya.v2-classify-conflict-repair
    decision: { examine: prove-conflict-repair, if_true: develop, if_false: classify-approval-carry, max_revisions: 3 }
  # A proven repair is judged against the approvals the conflict was recorded with, by the pull request's own patch
  # (zero-context, from each head's own merge base with the default branch). Unchanged, the approvals carry: the ready
  # push and CI run on the repaired head with no review, scan or live check. Changed, the reviewers judge only the
  # interdiff against those approvals; with no approvals to carry, a fresh review. As with the Developer, the carried
  # step is listed before the decision that routes to it, and the ready push follows it.
  - id: carry-approvals
    type: mechanical
    action: vinaya.v2-carry-approvals
    depends_on: [classify-approval-carry]
  - id: classify-approval-carry
    type: mechanical
    action: vinaya.v2-classify-approval-carry
    depends_on: [classify-conflict-repair]
    decision: { examine: prove-conflict-repair, if_true: carry-approvals, if_false: run-mechanical-gates, max_revisions: 3 }
  # A local round: the local checks (\`check --all --local\`, judging the staged body), the premise against the staged
  # body, then the shared gate assessment. No mergeability poll and no CI wait: no pull request is open.
  - { id: run-mechanical-gates, type: mechanical, action: vinaya.v2-local-checks }
  - { id: check-premise, type: mechanical, action: vinaya.v2-check-premise }
  - { id: assess-gate, type: mechanical, action: vinaya.assess-gate }
  - id: classify-gate-result
    type: mechanical
    action: vinaya.classify-gate-result
    decision: { examine: assess-gate, if_true: develop, if_false: run-security-scan, max_revisions: 3 }
  - { id: run-security-scan, type: mechanical, action: vinaya.run-security-scan }
  - { id: dispatch-reviewers, type: mechanical, action: vinaya.dispatch-reviewers }
  - id: code-review
    type: agent
    role: code-reviewer
    prompt_template: "Review the task {{question}}."
    permission: code-reviewer/grants.yaml
    working_directory: ""
    max_turns: 100
    depends_on: [dispatch-reviewers]
  - id: security-review
    type: agent
    role: security-reviewer
    prompt_template: "Security-review the task {{question}}."
    permission: security-reviewer/grants.yaml
    working_directory: ""
    max_turns: 100
    depends_on: [dispatch-reviewers]
  # The round's selected tests run beside both reviewers, on the head they were dispatched against. The step exits zero
  # for every outcome (a red test is a finding the round's verdicts carry, not a failed branch); the join waits for it.
  - { id: run-round-tests, type: mechanical, action: vinaya.v2-run-round-tests, depends_on: [dispatch-reviewers] }
  - { id: validate-reviewer-outputs, type: mechanical, action: vinaya.validate-reviewer-outputs, depends_on: [code-review, security-review, run-round-tests] }
  - id: classify-reviewer-outputs
    type: mechanical
    action: vinaya.classify-reviewer-outputs
    decision: { examine: validate-reviewer-outputs, if_true: dispatch-reviewers, if_false: assess-round, max_revisions: 3 }
  - { id: assess-round, type: mechanical, action: vinaya.assess-round }
  - id: build-revision-handoff
    type: mechanical
    action: vinaya.build-revision-handoff
    decision: { examine: assess-round, if_true: develop, if_false: run-live-checks, max_revisions: 3 }
  - { id: run-live-checks, type: mechanical, action: vinaya.run-live-checks }
  - id: classify-live-result
    type: mechanical
    action: vinaya.classify-live-result
    decision: { examine: run-live-checks, if_true: develop, if_false: ready-push, max_revisions: 3 }
  # Both reviewers approved: the ready push runs the selected tests on the approved head (only what a refused one
  # failed plus what the fix affects, when it follows a refusal). Refused goes back to the Developer with the tests.
  # Reached from the live check's decision, or straight from carried approvals.
  - { id: ready-push, type: mechanical, action: vinaya.v2-ready-push, depends_on: [carry-approvals] }
  - id: classify-ready-push
    type: mechanical
    action: vinaya.v2-classify-ready-push
    decision: { examine: ready-push, if_true: develop, if_false: open-pull-request, max_revisions: 3 }
  # The pull request opens from the staged body, and storage pushes end for the worktree.
  - { id: open-pull-request, type: mechanical, action: vinaya.v2-open-pull-request }
  - id: classify-pr-opened
    type: mechanical
    action: vinaya.v2-classify-pr-opened
    decision: { examine: open-pull-request, if_true: develop, if_false: read-ci-once, max_revisions: 3 }
  # CI runs once on the approved head. Red goes back to the Developer with the failing checks.
  - { id: read-ci-once, type: mechanical, action: vinaya.v2-read-ci-once }
  - id: classify-ci-result
    type: mechanical
    action: vinaya.v2-classify-ci-result
    decision: { examine: read-ci-once, if_true: develop, if_false: check-publish-mergeability, max_revisions: 3 }
  - { id: check-publish-mergeability, type: mechanical, action: vinaya.check-publish-mergeability }
  - id: classify-publish-mergeability
    type: mechanical
    action: vinaya.classify-publish-mergeability
    decision: { examine: check-publish-mergeability, if_true: develop, if_false: publish-ready-for-merge, max_revisions: 3 }
  - { id: publish-ready-for-merge, type: mechanical, action: harness.publish }`
  },
  {
    key: 'developer',
    name: 'developer/grants.yaml',
    path: 'harness/processes/vinaya-strict/executing/developer/grants.yaml',
    text: `role: developer
# The role's capability contract. It names what the role may do, never a vendor's tools: each agent
# adapter maps it to its own built-ins (harness/kernel/adapters/agents/README.md), and denies every built-in
# no allowed capability names.
# Per vendor only because a model id names one vendor's model; process-supplied leaves it to the run.
models: { claude: process-supplied, codex: process-supplied }
capabilities:
  read_files: allow
  # Command rules are plain command prefixes: "git push" refuses \`git push …\`; a trailing * also matches a
  # longer first word ("sudo*" refuses \`sudoedit\`). Each adapter renders them in its own rule syntax.
  run_commands:
    default: allow
    allow: ["git worktree add", "git worktree list", "git fetch", "git pull", "git status", "git diff", "git log", "git show", "git add", "git commit", "git config", "git branch", "git checkout", "git merge", "git rebase", "bun install", "bun run", "bun test", "bun harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts", "bun harness/processes/vinaya-strict/checks/standalone/verify-docs.ts", "bun harness/processes/vinaya-strict/checks/standalone/verify-task.ts", "bun apps/cli/src/index.ts", "bun harness/processes/vinaya-strict/checks/check.ts", "bun harness/processes/vinaya-strict/tools/pr-report/bin/pr-report.ts", "bun harness/processes/vinaya-strict/loops/dev-review/bin/review-status.ts", "bun harness/processes/vinaya-strict/tools/pr-report/tokens/bin/tokens.ts", "npx --yes -p @attalabs/vinaya@"]
    deny: ["git push", "gh", "git commit --no-verify*", "git commit -n*", "git stash*", "git reset --hard*", "rm -rf*", "sudo*", "security", "launchctl", "defaults", "systemsetup", "networksetup", "pmset", "dscl", "crontab", "chsh", "git config --global", "git config --system", "sudo"]
  write_files: ["\${WORKTREE}", "\${SCRATCH}", "\${BUN_INSTALL_CACHE}", "\${GIT_COMMON_DIR}", "\${GIT_DIR}"]
  network: [github.com, api.github.com, raw.githubusercontent.com, codeload.github.com, objects.githubusercontent.com, registry.npmjs.org, api.anthropic.com]
  web_fetch: allow
  web_search: deny
  subagents: allow
  plan_tool: allow
  view_image: allow
mcp_tools:
  vinaya_dev_tools: [fetch_documentation, run_checks, repair_plan, publish_changes, open_pull_request, update_pull_request_body, refresh_evidence, read_pull_request]
hooks: { background_shell: true, force_push: true, no_verify: true, default_branch_commit: true, write_scope: true }
sandbox: enabled`
  },
  {
    key: 'reviewer',
    name: 'code-reviewer/grants.yaml',
    path: 'harness/processes/vinaya-strict/executing/code-reviewer/grants.yaml',
    text: `role: code-reviewer
# The role's capability contract. It names what the role may do, never a vendor's tools: each agent
# adapter maps it to its own built-ins (harness/kernel/adapters/agents/README.md), and denies every built-in
# no allowed capability names.
# Per vendor only because a model id names one vendor's model; process-supplied leaves it to the run.
models: { claude: process-supplied, codex: process-supplied }
capabilities:
  read_files: allow
  # No shell of its own: Claude reads with Read/Grep/Glob, Codex with reading commands only, under a
  # read-only sandbox.
  run_commands: deny
  write_files: deny
  network: [github.com, api.github.com, raw.githubusercontent.com, codeload.github.com, objects.githubusercontent.com, registry.npmjs.org, api.anthropic.com]
  web_fetch: allow
  web_search: deny
  subagents: deny
  plan_tool: allow
  view_image: allow
mcp_tools:
  vinaya_dev_tools: [read_source]
hooks: { background_shell: true, force_push: true, no_verify: true, default_branch_commit: true, write_scope: true }
sandbox: enabled`
  },
  {
    key: 'doctrine',
    name: 'developer/doctrine.md',
    path: 'harness/processes/vinaya-strict/executing/developer/doctrine.md',
    text: `---
sidebar_title: Developer
title: Developer
order: 3
role_id: developer
description: The coding agent that executes a brief — writes the change, opens the pull request, and answers for it.
actor: agent
ack-token: 1a2c7690
denied-tools:
  - author-own-brief
  - write-status
  - review-own-work
  - merge
  - settle-contested-architecture
  - skip-verification-hook
  - commit-report-only-file
performs:
  - write-the-code
  - write-the-tests
  - pass-typecheck-lint-hooks
  - open-the-pull-request
  - run-agent-test-plan-items
  - address-review-findings
refuses_when: >
  Input isn't a well-formed brief (missing tier/scope/stop-conditions);
  a dispatch gate is unmet (unmerged depends-on, an open conflicts-with PR);
  the task Issue is #TBD or blank; a named product's previous tranche is
  complete but not archived; the task's row doesn't exist yet in the
  tranche's forge-derived task list; or the Step 0 branch name doesn't
  literal-match the topology row. (2026-07-13: the prior task's
  provenance block is NO LONGER a refusal condition — superseded.)
summary: Ever had someone review their own work?
---
# Developer — Role Reference

**Read receipt — do this first.** \`vinaya doctrine --role developer --print\`'s output begins with a fixed acknowledgement token, one line, before anything else. Your first message in this session must repeat that exact token verbatim — e.g. \`ACK: <token>\` — so a transcript proves this doctrine was read, checked with one grep. The token lives only in this file's frontmatter, never in this paragraph, so editing this paragraph never invalidates a past session's proof. A session the review loop dispatched gives no receipt: the driver puts this role's short version and checklist in your prompt itself and reads only your turn's result or output files.

## The short version

You execute **one** brief, on **one** branch, and answer for it. You are the only role that writes code.`
  }
]
