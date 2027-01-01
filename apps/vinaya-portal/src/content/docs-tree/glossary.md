# Glossary — reference

Summary: Plain definitions for the words the Vinaya docs use in a specific sense. Each entry stands on its own.
Parent: Reference

## Terms

**Architect** — The role that turns product work into a Goal: it declares a GitHub Milestone and names the tranches that serve it, and it edits, adopts, closes and deletes Milestones. See [Goals and milestones](/docs/process/thinking/goals-and-milestones).

**Archivist** — The role that closes a task after its pull request merges, recording what shipped and why. See [Task close](/docs/process/retrospecting/task-close).

**Backlog Issue** — A stand-alone fix with no sibling to plan against: a short body, every fact about code as a checked fact, one or two objectives. Planned by a Planner, without a tranche. See [Issue kinds](/docs/process/thinking/issue-kinds).

**Batch** — One command that runs every task of a tranche: it starts what is ready, holds the rest with a reason, and merges when the merge switch is on. See [Batches](/docs/process/executing/batches).

**Brief** — The complete work order for one task, written before anyone codes it: objectives, checked facts, Surface, required sources, parent branch and test plan. Despite the name, it is not short.

**Change** — The exact proposed code revision: base, head and patch. See [Process contract](/docs/dev-process/process-contract).

**Checked fact** — A statement about code written as an excerpt the parent branch must contain, so the harness can check it. A sentence about code that is not a checked fact is rejected when the Issue is written.

**Checkpoint** — The record Vinaya Engine keeps of where a run is, so a stopped run goes on where it stopped.

**Contested finding** — A blocking finding the Developer believes is wrong. It names the file and line that show it, and the next fresh reviewer decides.

**Council** — The part of Vinaya Brain that turns a finding into a proposal. Its first version is one read-only agent, started with `vinaya council`. It is not a process role. See [Proposals](/docs/features/proposals).

**Decision** — The controller's outcome for a round: revise, pause, fail, cancel, exhaust, or ready for merge.

**Dev Process** — The contract between the Harness and its workflow. The Vinaya process is the workflow that fulfils it. Running a team's own workflow on the Harness is not offered today. See [Dev Process](/docs/dev-process/overview).

**Dispatch** — Handing a work order to whoever will execute it, an agent or a person, so the work starts. A task is dispatchable once its prerequisites hold.

**Evidence** — Checks run on an exact Change and their results: tests, CI, mechanical gates, source-delivery receipts.

**Execution** — Work performed by an actor against an Intent: a Developer turn, a review, a planning pass.

**factoryMode** — The key of the merge switch, and of that switch alone. Planned: one setting that turns all switches on. See [Merge](/docs/process/executing/batches#merge).

**Factory switch** — The setting that decides whether a station waits for a person or goes on alone. Off by default, and read from the default branch only. It never removes a check or a review. Today only the merge switch exists; the other two are planned.

**Finding** — In Vinaya Brain, a pattern that repeats across runs, with its count and the runs behind it. In a review, one problem a reviewer reports. See [Findings](/docs/features/brain/findings).

**Forge** — Where a repository's code lives and a change becomes mergeable: branches, pull requests, checks and merge. GitHub today. See [Forge](/docs/process/forge).

**Frozen brief** — The brief as it was when the task was dispatched, its facts re-checked and pinned. It is never edited; a change becomes a new Intent version with a reason.

**Gate** — A check that refuses an action until a condition holds. It never relies on someone remembering a rule. See [Gates](/docs/process/gates).

**Generic gate** — One of the twelve questions every process must answer, such as "is the evidence current?". Seventeen of Vinaya's checks implement them. See [Process contract](/docs/dev-process/process-contract).

**Goal** — A product outcome and the tranches that serve it. It lives as a GitHub Milestone, and it is optional.

**Governed** — A record that Vinaya Harness wrote itself, because the act passed through it.

**Integration branch** — A branch that is the parent of several Issues, used to test their work together before it merges into its own parent. Planned.

**Intent** — What is to be achieved, with its constraints, scope and acceptance conditions. In Vinaya, the frozen brief plus its objective and ruling versions.

**Log** — The record of every act in a run, as OpenTelemetry records. Kept on the machine, sent to the address you choose, and never to GitHub. See [Log](/docs/features/log).

**Log SDK** — The package a team adds to its own loop so its runs are recorded. It records only and never acts. See [Log SDK](/docs/features/log/sdk).

**Merge switch** — The `factoryMode` key. With it on, Vinaya merges an approved, green pull request with no person. See [Merge](/docs/process/executing/batches#merge).

**Mission Control** — The Vinaya Brain screen that shows every task in flight. See [Mission Control](/docs/features/brain/mission-control).

**Operator** — The role that runs work: it starts, watches, resumes and cancels tasks, and tells you when someone must act. It presents a pause and never rules on it. It has no shell and never repairs the environment. It never plans, codes, approves or merges. See [The Operator](/docs/process/executing/the-operator).

**Parent branch** — The branch an Issue's work forks from and merges back into. Today that is always `main`; other parents are planned.

**Pause** — A run stopping and naming who must act: the controller itself for a wait, the person who owns the environment for a problem on the machine, the Planner for a missing source, the Principal for a decision. See [Pauses and rulings](/docs/process/executing/pauses-and-rulings).

**Plan review** — The judgment of a whole draft plan before any Issue exists. A Plan reviewer answers six fixed questions with evidence. See [Plan review](/docs/process/thinking/tranches-and-tasks#plan-review).

**Plan reviewer** — The role that judges a plan it did not write, in a fresh read-only session.

**Planner** — The role that reads the code first, cuts work into tasks, and drafts each as an Issue with its facts, scope and relations.

**Principal** — A person accountable for what merges, named in `principals`. There is no built-in one. Approves the plan, rules when a run stops, works live on vibe issues, and merges releases. Merges vibe issues unless `vibeAutoMerge` is on, and every other pull request unless the merge switch is on.

**Proposal** — One change that the Council suggests for one finding. A person accepts or dismisses it. See [Proposals](/docs/features/proposals).

**Provenance** — A durable record, left on a merged pull request, that the work was reviewed and closed out, not just merged.

**Reported** — A record that a loop outside the harness wrote through the Log SDK. No gate ever trusts it.

**Review** — An assessment of an exact Change against an exact Intent and the review policy. Vinaya runs two, Code and Security, each fresh.

**Ring** — Where and when a gate runs: Ring 0 on your machine, Ring 1 on the pull request, Ring 2 after merge.

**Round** — One pass of the loop: the Developer works, the local checks run, the reviewers judge, the controller decides.

**Ruling** — The Principal's answer to a pause. It counts only when it comes from someone on the Principal list. Every ruling carries one kind. See [Pauses and rulings](/docs/process/executing/pauses-and-rulings).

**Ruling kind** — The one kind every ruling names, from a closed list of eleven: continue, fresh-run, answer, send-back, rerun, cancel, dismiss-finding, plan-form-fix, widen-surface, change-objectives and waive. It is checked when the ruling is posted.

**Run** — One task driven from its frozen brief to an outcome, under a pinned process and policy version.

**Scope ruling** — A ruling of kind widen-surface, change-objectives or waive. It makes the reviews given before it stale. So does a send-back ruling, which is not a scope ruling. A ruling with no kind counts as a scope ruling.

**Software factory** — What Vinaya is: Vinaya Harness and Vinaya Brain working as one line. Document in, merged code out, then the factory learns from its own runs and proposes how to work better. Its stages are Define, Build, Merge, Learn and Propose. See [Software factory](/docs/start/factory).

**Station** — A point in the software factory where the line waits for a person or goes on alone. There are three: plan approval, merge and proposal approval.

**Statistics** — The Vinaya Brain screen, and the command `vinaya stats`, that answer ten questions from the Log. See [Statistics](/docs/features/brain/statistics).

**Surface** — The files and paths a task declares it may change. Paths beyond it are recorded and judged by the reviewers; protected paths are refused.

**Task** — One GitHub Issue: one frozen brief, one branch, at most one pull request, one parent branch.

**Telemetry** — The engine under Statistics and findings. It keeps one summary per run and counts them. See [Telemetry](/docs/features/telemetry).

**Tracker** — Where the work lives: Issues, milestones and rulings. GitHub Issues today. See [Tracker](/docs/process/tracker).

**Tranche** — A named set of related tasks with declared dependencies and conflicts, planned and tracked together. Finished when every task in it has merged.

**Tranche Archivist** — The role that closes a tranche when its last task is done.

**Vibe issue** — Work done live by the Principal and one agent, with no plan up front. When it is done, a light Issue is written from the finished change, and it goes through the same gates and both reviewers. See [Vibe issue](/docs/process/executing/vibe-issue).

**Vinaya Brain** — The product that reads the Log: it shows, measures, finds and proposes. See [Vinaya Brain](/docs/features/brain).

**Vinaya Engine** — What runs every task. It keeps a checkpoint per run. See [What runs a task](/docs/process/executing/the-loop#what-runs-a-task).

**Vinaya Harness** — The product that runs your agents through the process, with every act checked and recorded. See [Vinaya Harness](/docs/process).

**Worktree** — A separate, isolated copy of the repository's files on its own branch, so one task's edits never collide with another's.

## Derived statuses

A task's status is never stored. It is read from the forge each time: the Issue, its branch, its pull request, the review decision and the blocked label.

| Status | Means |
| --- | --- |
| `backlog` | Deliberately left out of every tranche (`vinaya/backlog` label); never derived inside a tranche |
| `todo` | Issue open, no task branch yet |
| `in-flight` | Its task branch exists; no pull request yet |
| `in-review` | A pull request is open |
| `changes-requested` | The pull request's review decision is changes requested |
| `merged` | The pull request merged; the only way a task is done |
| `blocked` | Carries the `vinaya/blocked` label; wins over every other status |
| `dropped` | Closed as not planned, with no merge |
| `incoherent` | Closed as completed with no merged pull request; needs a person to look |
