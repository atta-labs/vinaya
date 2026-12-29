# From a document — guide

Summary: Give the build command a document. It plans the work, has the plan reviewed against the document and stops. Once you approve the plan, it publishes the tasks and starts building them.
Parent: Guides
Badges: Document · Planner · Plan review · Batch

## Before you start

```callout-note
This command is new. Its first half has run on a real document: plan, review, stop for approval. A full run from a document to merged code has not happened yet.
```

- Vinaya is installed in the repository. See [Get started](/docs/start/get-started).
- The work is written down in one text file, plain text or Markdown: a problem, a feature idea or a spec. The file can be inside the repository or outside it.
- Your checkout is at the newest commit of the default branch, with no uncommitted changes to tracked files. The document itself may have uncommitted changes.
- To approve the plan, you are a named Principal: your GitHub login is in `principals` in `vinaya.config.json` on the default branch.

## Steps

````steps
### Plan the document
```bash
vinaya build <document> --agent <claude|codex>
```

A Planner on that agent reads the document and the code, and cuts the document into the tasks of one tranche. Vinaya then checks the whole plan and runs one round of [plan review](/docs/process/thinking/tranches-and-tasks#plan-review).

### Read the plan
The command stops and prints the tasks in order, what the plan leaves out and why, and the plan's fingerprint. Nothing is published yet.

### Approve it
```bash
vinaya build --approve <fingerprint>
```

The fingerprint names that exact plan. Vinaya records your approval, publishes each task as a GitHub Issue and starts the tranche's [batch](/docs/process/executing/batches) in the background, on the agent that planned it.

If a published Issue was changed, so that it is no longer the text you approved, the command names the task and the Issue and stops. No batch starts. Make the Issue equal to the approved text again, then run the same command: it publishes nothing twice and goes on. Other warnings from publishing are printed and stop nothing.

### Follow the batch
```bash
vinaya batch status <tranche>
```

The batch builds the tasks one at a time. Answer any pause that is yours with `vinaya pr rule`, or `vinaya task rule` before there is a pull request.

When a task is paused and nothing else can move, the batch ends. After your ruling, that task's own run continues, but later tasks do not start by themselves. Run the same `vinaya build --approve <fingerprint>` command again: it publishes nothing twice and starts the batch again.
````

## The document is the scope

The whole document becomes the agreed scope of the plan. The Plan reviewer reads the document itself, not the Planner's summary of it. It checks that each item belongs to exactly one task or is listed as left out.

An item that needs a product decision the document does not make is meant to be left out, with that decision as the reason. Read the "Left out of the plan" list before you approve.

## The tranche name

The tranche is named after the file, in lower case with hyphens. `-v1` is added unless the name already ends in a version.

| File | Tranche |
| --- | --- |
| `Export lists.md` | `export-lists-v1` |
| `checkout-v3.txt` | `checkout-v3` |

The code host limits how long the tranche's label may be. A long name is cut before its version, and the command prints the shortened name. If another plan already holds that name, the command refuses and no Planner starts.

## When the plan has a blocking finding

With automatic plan approval on (`planning.autoApprove`), the command corrects the plan by itself. A Planner revises it from the findings, and the revised plan is checked and reviewed again. For each round it prints how many findings there are, that the Planner revises, and the result. It stops and prints the findings that are left when the [limit on review rounds](/docs/process/thinking/tranches-and-tasks#plan-review) is used up, when a finding needs a decision from a person, or when the Planner leaves the plan unchanged. If a revision is interrupted, run the same command again.

With it off, the command stops and prints every finding, with no fingerprint. It does not revise the plan by itself.

Have the stored plan revised in your agent with `/vinaya planner`, naming the tranche, then run the first command again. The revised plan is checked and reviewed again. A plan that did not change is not reviewed a second time. The [limit on review rounds](/docs/process/thinking/tranches-and-tasks#plan-review) applies here too.

## Running it again

A document is planned once. Running the first command again on the same document continues the step that stopped, or says where the plan stands:

| The plan | What the command does |
| --- | --- |
| No plan was stored | Starts the Planner again |
| Stored, not reviewed yet | Checks and reviews it |
| Waiting for approval | Prints the tasks and the same fingerprint |
| Approved, not fully published | Prints the approve command to run again |
| Published, batch not started | Prints the approve command to run again |
| Batch started | Prints the batch's process id and the status command |

If publishing or the batch start fails, run the approve command again. No Issue is published twice.

The agent of the first plan is kept. Naming the other agent later does not change it.

If the document changed after it was planned, the build looks at the stored plan. When the plan does not pass its check and has no review round, approval or Issue, the same command lets the Planner correct it from the new text. In every other case the build refuses: restore the text, or save it under another file name.

## Merge

How a task is merged follows the [merge switch](/docs/process/executing/batches#merge), the `factoryMode` key. With it on, the batch merges each approved, green pull request. With it off, each task ends ready to merge, and you merge it.

Plan approval needs a person unless `planning.autoApprove` is on in the default branch's configuration.

## When it refuses

When the first command refuses the document or the checkout, no Planner starts.

| Command | Refuses when |
| --- | --- |
| First | The file is missing, empty or not a text file |
| First | The file name has no letter or digit to name a tranche by |
| First | A Planner is already working on this document |
| First | The file name is too long and its shortened name is taken |
| First | The tranche name is already taken by another document, a stored plan or Issues on GitHub. Give the file another name |
| First | The document changed after it was planned and the stored plan cannot be corrected from it (see [Running it again](#running-it-again)). Restore the text, or save the new text under another file name |
| First | The Planner failed or stored no plan. Run the command again |
| First | The plan has a blocking finding, or its review could not run |
| Planning and publishing | The checkout is not at the newest commit of the default branch, or has uncommitted changes to tracked files other than the document |
| Approve | No plan waits under that fingerprint. The command lists the plans that wait |
| Approve | The plan changed after its fingerprint was printed |
| Approve | Your GitHub login is not a named Principal |
| Approve | It runs inside an agent session that Vinaya started |
| Approve | Publishing was refused, or the batch did not start |
| Approve | A published Issue differs from the approved text |

A refusal exits with code `3`, and a wrong command line with code `2`.

## What's next

```cards
- [Batches](/docs/process/executing/batches) How the tasks run, wait and merge
- [Tranches and tasks](/docs/process/thinking/tranches-and-tasks) How a plan is cut and reviewed
- [Deploy medium work](/docs/process/guides/from-a-tranche) Plan a tranche with the Planner yourself
- [Pauses and rulings](/docs/process/executing/pauses-and-rulings) How to answer a pause
```
