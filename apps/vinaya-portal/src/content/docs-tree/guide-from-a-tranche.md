# Deploy medium work — guide

Summary: Ship one feature or a medium project as a single tranche: several tasks in parallel, no milestone above them.
Parent: Guides
Badges: Medium work · Planner · Operator

## Before you start

- Vinaya is installed in the repository. See [Get started](/docs/start/get-started).
- The work is one feature or engineering need, small enough to plan in one go.

## The flow

```flow-diagram
medium
```

## Steps

```steps
### Plan the tranche
In your agent, run `/vinaya planner` and describe the feature. The Planner reads the code, cuts the work into tasks and declares dependencies and conflicts. A Plan reviewer judges the whole draft, and you approve the exact plan it approved. Only then is each task written as a GitHub Issue carrying the tranche label.

### Choose where it lands
Today every task lands on `main`. An integration branch, to test the whole feature together first, is planned. See [Parent and integration branches](/docs/process/executing/parent-and-integration-branches).

### Run the tasks
Run the whole tranche with `vinaya batch run <tranche> --agent <claude|codex>`. It starts each task when it is ready, in parallel up to the capacity you allow. Or run `/vinaya operator` to have an agent start single tasks. To run one task yourself, use `vinaya task run <tranche> <n>`.

### Rule and merge
Answer any pause that is yours with `vinaya pr rule`, or `vinaya task rule` before there is a pull request. Merge each pull request when it is ready, unless the [merge switch](/docs/process/executing/batches#merge) is on. Then Vinaya does.
```

## What you get

- One reviewed pull request per task.
- Each task closed on merge, and the tranche closed when its last task lands. There is no milestone to close.

## What's next

```cards
- [From a document](/docs/process/guides/from-a-document) One command plans a document, and starts its batch once you approve
- [Deploy backlog issues](/docs/process/guides/from-one-issue) A single fix, no tranche
- [Tranches and tasks](/docs/process/thinking/tranches-and-tasks) How a tranche is shaped
```

## The whole process

Every flow on one diagram, from product work to merge and back.

```whole-diagram
```
