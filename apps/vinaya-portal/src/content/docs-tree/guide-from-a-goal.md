# Deploy complex work — guide

Summary: Ship a product outcome that spans several features: one milestone, several tranches, many tasks, built in parallel and merged by you.
Parent: Guides
Badges: Complex work · Architect · Planner · Operator

## Before you start

- Vinaya is installed in the repository. See [Get started](/docs/start/get-started).
- The product work is specified upstream, for example as projects in Linear or epics in Jira.
- You are the Principal: you approve the plan, rule when a run pauses for you, and merge.

## The flow

```flow-diagram
feature
```

## Steps

```steps
### Turn the product work into a milestone
In your agent (Claude Code or Codex), run `/vinaya architect`. Describe the outcome and the projects behind it. The Architect declares one Goal as a GitHub Milestone and names its tranches. You decide the parts together.

### Plan every task
Run `/vinaya planner` and ask it to plan every part of the milestone. The Planner reads the real code first, then drafts each task with its objectives, Surface, checked facts and test plan, and declares dependencies and conflicts. A Plan reviewer judges the whole draft. You approve the exact plan it approved, and only then is each task written as a GitHub Issue. Every Issue passes the [Issue checks](/docs/process/gates/ring1-issue-checks) as it is written.

### Run the tasks
Run `/vinaya operator`. The Operator starts each ready task through the loop: a Developer works in a sandbox, two fresh reviewers judge the work, and once both approve, the pull request opens and CI runs. Independent tasks run in parallel; dependent ones wait. See [The loop](/docs/process/executing/the-loop).

To run a whole tranche without starting each task, use `vinaya batch run <tranche> --agent <claude|codex>`. See [Batches](/docs/process/executing/batches).

### Answer when a run pauses for you
A run that needs a decision pauses and says who must act. The loop waits out usage limits and retries a failed connection by itself. When something on the machine is missing, the pause goes to the person who owns the machine. A policy or scope question is yours: answer it with `vinaya pr rule`, or `vinaya task rule` before there is a pull request. See [Pauses and rulings](/docs/process/executing/pauses-and-rulings).

### Merge
Each pull request ends ready for merge, with every gate green and both reviews current. You merge, unless the [merge switch](/docs/process/executing/batches#merge) is on. Then Vinaya does.
```

## What you get

- One reviewed pull request per task, each landed on its parent branch.
- Each task closed on merge, each tranche closed when its last task lands, and the milestone closed when its tranches have. See [Retrospecting](/docs/process/retrospecting).
- Every act in the [Log](/docs/features/log), live in [Mission Control](/docs/features/studio/mission-control).

## What's next

```cards
- [Deploy medium work](/docs/process/guides/from-a-tranche) One feature, no milestone
- [Thinking](/docs/process/thinking) How work is shaped before execution
- [Executing](/docs/process/executing) The loop, batches and the Operator
- [Roles](/docs/process/roles) Who does what
```

## The whole process

Every flow on one diagram, from product work to merge and back.

```whole-diagram
```
