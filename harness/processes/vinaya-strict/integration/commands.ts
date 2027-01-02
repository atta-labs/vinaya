export type CommandStatus = 'shipped' | 'planned'

export type CommandFlag = {
  flag: string
  description: string
}

/**
 * What a command needs beyond the dispatched Developer's sandbox: `forge` — a
 * forge credential (it reads or writes the forge); `default-branch` — a
 * checkout of the default branch; `operator-seat` — the Operator's own seat
 * (it starts, rules on or releases work). A command that needs none declares
 * `[]`.
 */
export type CommandNeed = 'forge' | 'default-branch' | 'operator-seat'

export type Command = {
  name: string
  /** What this command needs beyond the sandbox — required, so a command added without the declaration fails to typecheck and its exhaustiveness test. */
  needs: readonly CommandNeed[]
  description: string
  flags?: CommandFlag[]
  /** Left out of the general help; the command runs and answers its own `--help` as any other. */
  hidden?: true
  /**
   * Long-form description paragraphs, rendered only by surfaces that have room
   * for them (the web command reference does; `printHelp()` renders
   * `description` alone and ignores this). Backticked runs are inline code.
   */
  details?: readonly string[]
  status: CommandStatus
}

export const COMMANDS: readonly Command[] = [
  {
    name: 'build',
    needs: ['forge', 'default-branch', 'operator-seat'],
    description: 'Turn a document into a checked and reviewed plan, then publish it and start its batch once approved',
    flags: [
      { flag: '--agent <claude|codex>', description: 'Vendor that plans the document and runs the batch' },
      {
        flag: '--model <model>',
        description: 'Model of the Planner and the batch; the plan review takes planning.reviewModel'
      },
      { flag: '--approve <fingerprint>', description: "The reviewed plan's fingerprint that the Principal approves" }
    ],
    details: [
      'Run `vinaya build <document> --agent <claude|codex> [--model <model>]` with the path of a text file: a problem, a feature idea or a spec. The checkout must be at the remote default branch’s tip, with no uncommitted change to a tracked file other than the document. The command dispatches a Planner on that vendor with the Planner tool server minus `plan_approve` and `plan_publish`. The Planner reads the code, cuts the document into the tasks of one tranche and stores the plan draft. The tranche is named after the file, with `-v1` added unless the name ends in a version. A name whose tranche label would be longer than the code host allows is cut before the version suffix and printed; when the shortened name is taken, the command refuses and names the limit before any Planner starts.',
      'The command then writes the document into the draft as its agreed scope, runs the whole-plan check and runs one plan review round. The reviewer reads the document itself and answers whether each item of it is assigned to exactly one task or listed as left out. A blocking finding stops the command, which prints every finding and no fingerprint. Otherwise it prints the tasks in order, what the plan leaves out and the draft’s fingerprint, and stops. Nothing is published.',
      'With `planning.autoApprove` on in the default branch’s configuration, the first run does not stop after the review: it records the configuration’s approval, publishes the Issues, starts the batch and prints that the configuration approved the plan and on which round. It needs a forge login on the Principal list and refuses to go on inside an agent session Vinaya dispatched. When it does not go on by itself it stops as it does with the key off, or prints the findings, and says why. After a failed step, run the same command again: it continues from there.',
      'With the key on, a blocking finding of the whole-plan check or of the review is corrected first: a Planner without `plan_approve` and `plan_publish` revises the stored plan from the findings, keeping the document as the agreed scope, and the plan is checked and reviewed again. Each round prints how many findings it has, that the Planner revises and the result. The corrections stop at the limit of plan review rounds without progress, a correction of a whole-plan check finding counting too, and the command prints the findings that are left. It stops without revising when a finding needs a person, and without a new review when the Planner leaves the plan unchanged. A revision that was interrupted continues with the same command.',
      'With the key on, the remote default branch may move while the plan is written and reviewed. Before the command publishes, it then fetches that branch, moves the checkout to the new tip by a fast-forward, prints both commits and goes on; the plan’s premises are checked against the new tip before any Issue is written. It moves the checkout only when the checkout is on the default branch, carries no uncommitted change to a tracked file other than the document, has no commit the default branch lacks, and the new commits do not touch the document. Otherwise, and when git refuses the move, it moves and publishes nothing and says why. With the key off, and with `--approve`, a checkout that is not at the tip is refused and never moved.',
      'Run `vinaya build --approve <fingerprint>` as a configured Principal to record the approval, publish the plan’s Issues and start the tranche’s batch in the background, as `vinaya batch run <tranche> --agent <claude|codex> --background` does, with the vendor of the first run. The approving run refuses inside an agent session Vinaya dispatched. When publishing or the batch start fails, run the same command again: no Issue is published twice. Merging is the batch’s own: with `factoryMode` on it merges each green pull request, and with it off the tasks end ready to merge.',
      'Running the command again for the same document never plans it twice. It continues the step that stopped, or prints where the plan stands: waiting for approval with its fingerprint, published, or with its batch started. When the whole-plan check refuses a stored plan that has no review round, approval or Issue, running the command again lets the Planner correct it: one Planner revises the stored plan from the findings and the document as it reads now, from the default branch’s tip, also when the document changed, with the key off and with the correction limit used up. The check then runs again; a plan that passes goes on to the review, and one that does not stops with the findings, unless the key is on and the correction limit is not used up, when further corrections follow. Any other blocking finding the command did not correct itself is corrected by a coding agent with the Planner role, after which the same command checks the plan again, or the document is saved under another file name; an unrevised plan is not reviewed a second time. A changed document is otherwise refused: restore its text, or save it under another file name.'
    ],
    status: 'shipped'
  },
  {
    name: 'vibe check',
    needs: [],
    description: 'List every fast failure of a branch at once: changed-file lint, registered checks and type check',
    flags: [{ flag: '--committed', description: 'Judge the last commit alone, leaving uncommitted files out' }],
    details: [
      'Run `vinaya vibe check` in any worktree. It commits the worktree’s content to a private commit object, built with a temporary index file: changed tracked files and untracked files git does not ignore, never a submodule. It prints which uncommitted files it included. Your files, index, branch and commits stay as they are. With `--committed` it judges the last commit alone.',
      'The private commit is checked out in a throwaway detached worktree with its own install. There, Biome lints the files changed since the default branch, the registered checks run with `--all --local`, and `turbo typecheck --affected` runs, each to its end, so a failing step never hides a later one. A check that needs an open pull request is printed as skipped, not passed. A repository without Biome or Turbo has that step printed as skipped. The worktree is removed on every exit, a signal included.',
      'Each step prints its measured time. No test runs: the tests run in CI. The command exits 1 when any step failed.'
    ],
    status: 'shipped'
  },
  {
    name: 'vibe ship',
    needs: ['forge'],
    description:
      'Turn a finished pair-programming branch into a planned Issue, a frozen brief and an open pull request',
    flags: [
      {
        flag: '--agent <claude|codex>',
        description: 'Planner vendor that drafts the Issue, or the agent that reviews an update'
      },
      {
        flag: '--adds <sentence>',
        description: 'An outcome sentence an update adds to the Issue, given once per new behavior'
      },
      {
        flag: '--approve <fingerprint>',
        description: "The checked draft's fingerprint, or an update's, that the Principal approves"
      }
    ],
    details: [
      'Run `vinaya vibe ship --agent <claude|codex>` from a committed branch, in any worktree of the repository, that is ahead of the default branch. A branch whose Issue is already published is updated instead, as the last paragraph says, and no Planner starts. Otherwise it runs the steps of `vinaya vibe check --committed` on the commit to ship and stops with every finding when one fails; an uncommitted file beside that commit changes nothing in the answer. Otherwise it dispatches a Planner on that vendor with the Planner tool server minus `plan_approve` and `plan_publish`. The Planner writes only a title that names its type, a few lines on what changed and why, and one to three outcome sentences. The command composes the rest of the light vibe Issue from the branch diff: the Project line from the registered projects of the changed paths, the Surface from the changed paths’ directories, the Boundary’s pinned files from the changed files, the `vinaya/vibe` label and the draft’s head. It stores the draft through the Planner tool server and stops as soon as the draft passes the whole-draft check with no blocking finding. A vibe Issue is a short record of the finished change, gated by that check and by the pull request’s own checks and code review, so nothing reviews its plan. The command prints the draft’s fingerprint, the Issue title and body, and the command that continues.',
      'Run `vinaya vibe ship --approve <fingerprint>` as a configured Principal to record the approval and publish the Issue. The command freezes the brief from a throwaway detached checkout at the remote default branch tip, pushes the branch as `task/issue-<n>`, fills the evidence with `vinaya-pr-report` and opens the pull request with `vinaya-pr create`. When the default branch lets a ready push leave its tests to required CI, that push runs every check and the type check and leaves the selected tests to the required check; the Test plan and Evidence then name that check as pending on the pushed commit. Without that setting the tests run locally. It then marks the current session Log run with the Issue and the `vibe` workflow, runs the review, and ends saying whether the required checks on the pushed commit are green, red or still running, and that the pull request is not ready to merge while they are not green. No checkout of yours is switched, fast-forwarded or required to be clean.',
      'When a step after publishing fails, the command names the step and the Issue; run `vinaya vibe ship --approve <fingerprint>` again to resume from that step without approving or publishing again. While no commit of this ship has reached the code host, for example after a refused install or a refused push, that run ships the branch’s last commit: commit the fix and run it again. A commit the Issue does not describe yet passes the fast checks first, a failing one stopping with every finding and nothing written; then the Issue’s Surface folders, pinned files and Project line follow it, its frozen brief is superseded and the record on the Issue lists what was added. The first approval covers it, except when it newly changes a protected administrative path: the command then stops before any write and continues only with `--approve` and the fingerprint it printed. Once a commit reached the code host, every later run finishes with that commit. A task branch that cannot be read, or that holds a commit the ship did not record, stops the command with nothing pushed. The approving run refuses inside an agent session Vinaya dispatched, so only the Principal runs it.',
      'With `vibeAutoMerge` on in the default branch configuration, a ship whose reviews pass waits up to an hour for the checks on the pushed commit and merges the pull request under the holds of factory mode; otherwise it says why it did not merge. A refused review never merges, and `vibeAutoMerge: false` in `vinaya.config.local.json` holds it off on one computer.',
      'Run `vinaya vibe ship --agent <claude|codex>` again on a branch whose vibe pull request is open to update that pull request: the Issue, its frozen brief, the pushed commit, the marked parts of the pull request text and its Evidence are brought level with the branch’s last commit, and the review runs with that agent. Each `--adds <sentence>` adds one outcome sentence to the Issue; a sentence the Issue already holds adds nothing, and without `--adds` the outcomes stay. A file in a folder the first ship did not touch joins the Surface, and the command and the record on the Issue name that folder. An update asks for no approval, except when the branch newly changes a protected administrative path: it then stops before any write, names each path and prints a fingerprint, and `vinaya vibe ship --approve <fingerprint>` continues it. Each step is decided from what the code host shows, so a stopped update is finished by running the same command again without repeating a step. A branch that does not descend from the pushed commit, a closed or merged pull request, a caller who is not a configured Principal and an agent session Vinaya dispatched are refused, each with what to do. Text you wrote outside the marked parts stays, and uncommitted files neither block the update nor enter it.'
    ],
    status: 'shipped'
  },
  {
    name: 'vibe review',
    needs: ['forge'],
    description: 'Run the code and security reviewers on an open vibe pull request',
    flags: [
      { flag: '--agent <claude|codex>', description: 'Reviewer vendor for both roles' },
      {
        flag: '--full',
        description: 'Judge the whole pull request even when an approval pair covers an earlier commit'
      }
    ],
    details: [
      'Run `vinaya vibe review <pr> --agent <claude|codex>` on an open pull request with a `task/issue-<n>` head branch and a frozen Issue brief. Both roles judge the same pull request head using the review loop’s staged inputs and reviewer prompts.',
      'When both newest verdicts approve an earlier commit, the reviewers judge only what is new: the change between the pull request’s own patch at that commit and at the head, with no line the default branch alone brought in, beside the two approvals; they can still read every file of the head, and their verdicts name it. That holds only when both approvals are clean under today’s policy and name one commit the head descends from, no newer scope ruling exists, they name a brief a configured Principal froze for the Issue, and every outcome they judged is still there, word for word and in the same order. An outcome added since is judged in full, and each outcome the change touches is judged again. Otherwise, and with `--full`, the whole pull request is judged. The command prints which kind of review ran and why, and after a review of the change one comment on the pull request names the commit it started from.',
      'When both reviews approve a configured Principal can publish the verdict pair. Where the default branch’s configuration registers an `atta-labs/secret-scan` check, the scan must also pass on that head; where it registers none, no scan is waited for and the security comment says that no secret scan is registered. The command re-reads both comments through the merge gate. Otherwise it reports the findings or the reason it refused publication. Reviewer runs are logged against the Issue under the `vibe` workflow.'
    ],
    status: 'shipped'
  },
  {
    name: 'help',
    needs: [],
    description: 'Show this help text',
    status: 'shipped'
  },
  {
    name: 'version',
    needs: [],
    description: 'Print the CLI version',
    flags: [{ flag: '--json', description: 'Enveloped JSON output (schema: 1)' }],
    status: 'shipped'
  },
  {
    name: 'init',
    needs: [],
    description: "Install Vinaya's git hooks, CI workflow, and starter config (diff-and-confirm, non-destructive)",
    flags: [
      { flag: '--dry-run', description: 'Print what would be written without installing anything' },
      { flag: '--diff', description: 'Print every line of every change, not only the list of files' },
      { flag: '--yes', description: 'Skip the confirmation prompt' }
    ],
    details: [
      'It detects your repo, lists the files it will write, and waits for your confirmation before installing anything; `--diff` prints every line of every change. `--dry-run` prints the same and installs nothing. When it has installed, it prints the steps you take next, in order, with a commit message its own hook accepts. Nothing ever runs automatically on package install.',
      'It installs one CI workflow that runs `vinaya-check --all --diff-only`, alongside your existing workflows — refusing to overwrite rather than touching foreign content already at that path. Git hook stubs invoke the `vinaya` binary directly; if a hook already exists, it appends a delimited managed block, shown verbatim by `--diff`, rather than overwriting it.',
      "`vinaya.config.json` is seeded with a starter ruleset extracted from Vinaya's own battle-tested gates, not invented defaults. Issue and PR templates carrying the brief schema are added alongside your own; tier and `needs:*-input` labels are created only if they don't already exist — your existing labels are never modified.",
      'Two empty folders — `vinaya/checks/` and `vinaya/roles/` — are scaffolded alongside the config, each held open by a placeholder file (git does not track empty directories). `vinaya new noop-check` and `vinaya new role` write their real output into these folders later; both placeholders are recorded in the ownership manifest, so `eject` removes them exactly like everything else `init` created.',
      'The generated workflows reach the `vinaya` binary through `npx @attalabs/vinaya`, with no build step — unless your repo vendors the CLI itself (a workspace member declaring the name `@attalabs/vinaya`), in which case `npx` would resolve to that unbuilt local member instead of the registry. `init` detects that at generation time and writes workflows that build and run your own copy by path instead, so your CI exercises the code in the pull request. `upgrade` and `doctor` make the same determination, so regenerating is stable.',
      'The recommended branch-protection command is printed for you to run yourself — it is never applied, and your PATH is never touched. `eject` removes exactly the managed block it owns, or a whole file only if `init` created it.'
    ],
    status: 'shipped'
  },
  {
    name: 'init product',
    needs: [],
    hidden: true,
    description: 'Register a project in .vinaya/projects.md in an already-initialized repo',
    flags: [
      {
        flag: '--path <path>',
        description: "The project's home folder — declared, not derived. Defaults to the repo root."
      }
    ],
    details: [
      'Writes (or appends to) `.vinaya/projects.md`, the registry a task’s `**Project:**` field and the Statistics project filter are read against, and adds the project to `projects` in `vinaya.config.json`. Idempotent: re-running with the same name updates nothing.',
      'Reaches no forge and needs no GitHub remote or credentials: the registry row is a pure local file write, and it is deliberately NOT recorded in the ownership manifest, so `eject` does not reverse adopter-declared data.',
      "Creates no label. Project is a field, not a label: a task Issue declares its project in the body's `**Project:**` field, and a `project:*` label is ignored wherever one still exists."
    ],
    status: 'shipped'
  },
  {
    name: 'new check',
    needs: [],
    description: 'Scaffold a custom check into ./scripts/vinaya-checks/',
    details: [
      'Takes the REGISTRATION KEY, not a bare name: `vinaya new check <yourname>/<id>` writes `./scripts/vinaya-checks/<id>.ts` and prints the namespaced `checks` entry to paste. It refuses a bare, un-namespaced name — `vinaya check` refuses its entire run over a key it cannot resolve, so scaffolding one would brick every check invocation in the repo — and refuses a core check id, since registering one REPLACES that core gate and a scaffolded stub is never what an adopter means by that.'
    ],
    status: 'shipped'
  },
  {
    name: 'new noop-check',
    needs: [],
    description: 'Scaffold an explicit no-op into vinaya/checks/ that silences a core check',
    details: [
      'Takes a CORE check id — the opposite of what `new check` accepts, which refuses one. `vinaya new noop-check <core-check-id>` writes `vinaya/checks/<id>.ts`, an explicit, contract-satisfying no-op (always exits `0`, emits no findings, carries a comment marking the silencing as intentional) and prints the `checks` entry that REPLACES the named core check with it. This is the only sanctioned way to silence a core check.'
    ],
    status: 'shipped'
  },
  {
    name: 'new role',
    needs: [],
    hidden: true,
    description: 'Scaffold an additive role contract into vinaya/roles/',
    details: [
      'Takes the REGISTRATION KEY: `vinaya new role <yourname>/<id>` writes `vinaya/roles/<id>.md` — a structurally-valid role contract stub (the six frontmatter keys plus `title`/`order`, and a non-empty "## The short version" section) whose own `role_id` is set to `<id>` — and prints the `roles` entry to paste. It refuses a bare, un-namespaced key: that shape resolves as an OVERRIDE of a core role, a complete replacement of that role\'s contract and a real governance decision this scaffolder does not make for you.'
    ],
    status: 'shipped'
  },
  {
    name: 'pause',
    needs: ['forge', 'operator-seat'],
    description: 'Pause every project on this computer: no task run starts and no pull request is merged until lifted',
    flags: [
      { flag: '--reason <text>', description: 'Why this computer is paused, shown by every refusal' },
      { flag: '--lift', description: 'End the pause; a configured Principal only' }
    ],
    details: [
      'Run `vinaya pause`, with `--reason <text>` to say why. It writes one record in the parent of the repository’s runtime folder, so the pause still holds after a restart and covers every repository whose runtime folder lies there: by default, every project on this computer. It needs no network. A second `vinaya pause` keeps the first record and prints it.',
      'While this computer is paused no task run starts, by any way, and Vinaya merges no pull request from it. A batch waits and shows each task it would start as held. A run already going goes on. It does not stop a single role a person launches by hand, `vinaya vibe ship`, or a merge a person or another computer makes.',
      '`vinaya pause --lift` ends the pause, for a configured Principal only; the login comes from the forge credential. Neither pausing nor lifting works inside an agent session Vinaya started. A record that cannot be read counts as a pause, and a Principal can lift it.'
    ],
    status: 'shipped'
  },
  {
    name: 'batch run',
    needs: ['forge'],
    description: 'Validate a published tranche, or take every published plan, and run its batch on this host',
    flags: [
      { flag: '--agent <claude|codex>', description: 'Required agent vendor for the batch' },
      { flag: '--model <model>', description: 'Optional model for the batch' },
      { flag: '--effort <low|medium|high|xhigh>', description: 'Optional reasoning effort for the batch' },
      { flag: '--capacity <n>', description: 'Batch capacity, defaulting to one and capped by batch.maxCapacity' },
      {
        flag: '--background',
        description:
          'Start the batch in its own session, with no parent in this terminal, and print its process id, its log file and how to stop it'
      },
      {
        flag: '--all',
        description: 'Take every published plan of this repository instead of one tranche'
      },
      {
        flag: '--dry-run',
        description: 'With --all, only print which task would start now; start, merge, post and record nothing'
      }
    ],
    details: [
      'Run `vinaya batch run --all --agent <claude|codex>` to run one batch over every published plan: it starts the tasks the dry run lists, the next one when a place is free, takes plans published while it runs, and does not end when nothing is left to start, a task pauses or a task is cancelled. It merges only the runs it started itself, and only with `factoryMode` on; every other run merges its own pull request. Only one runs for a repository on this computer: while it does, `vinaya batch run <tranche>` for a tranche without an unfinished batch starts no second batch, and is refused, or with `--background` answers with the running one. The name `all-plans` is reserved for it.',
      'Run `bun apps/cli/src/index.ts batch run --all --dry-run` to list every open task of every published plan with its plan, task number, Issue, whether it would start now and, when not, why. The oldest Issue comes first and tasks would start in that order, up to `--capacity` places less the loops already working on this computer. It takes no tranche name and needs no `--agent`.',
      'Run `vinaya batch run <tranche> --agent <claude|codex>`. It prints the batch record as JSON, then keeps dispatching the tranche tasks until every task is merged, cancelled or paused. It exits 0 when all are merged, 3 when any is paused, 4 when none is paused and any is cancelled, and 1 when the batch cannot move.',
      'While this computer is paused (`vinaya pause`) the batch starts no task and continues none: it shows each task it would start as held with who paused, when and why, merges nothing, does not end, and goes on by itself after the lift.',
      'An identical request returns the existing record. Different options for the same live tranche batch are refused with its batch ID. With `--background` the command returns once the batch is running and prints its process id and log file; while a batch process of the tranche is live, a second start in the background prints the same ones and a second start in the foreground is refused.'
    ],
    status: 'shipped'
  },
  {
    name: 'batch status',
    needs: ['forge'],
    description: 'Show the disposition of every task in a batch',
    flags: [
      { flag: '--all', description: 'Show the batch over every plan' },
      { flag: '--json', description: 'Print the same rows as JSON' }
    ],
    details: [
      'Run `vinaya batch status <tranche>` from the repository checkout that holds the batch record.',
      'Run `vinaya batch status --all` for the batch over every plan: every open task of every published plan and every task it started that is not merged yet, with the plan of each. It writes nothing.'
    ],
    status: 'shipped'
  },
  {
    name: 'task run',
    needs: ['forge', 'operator-seat'],
    description: 'One command from a planned Issue to a reviewed pull request — exactly one developer started',
    flags: [
      {
        flag: '--runner vinaya-engine',
        description:
          'Name the Engine runner for this invocation (its earlier name `atta-engine` is accepted too); absent uses config, whose only runner is vinaya-engine, which needs Bun on the PATH. `standalone` is refused: that runner was removed, and deleting the flag runs the task on the Engine'
      },
      {
        flag: '--agent <claude|codex>',
        description: 'Vendor for the developer and both reviewers this run dispatches'
      },
      {
        flag: '--model <model>',
        description: "Model the developer runs on; absent, the Issue's suggested agent-class, else the vendor default"
      },
      {
        flag: '--effort <level>',
        description:
          'Reasoning effort of every agent turn of the run, one of low, medium, high or xhigh; absent, a fresh run takes medium and a continued run keeps the effort its pause holds'
      },
      {
        flag: '--quiet',
        description:
          "Hide the detail lines (an agent's prose, full commands, failed-result tails) on the live terminal; the driver log file keeps them"
      },
      {
        flag: '--widen-surface <glob,...> --reason <text>',
        description:
          "Continue a pre-pull-request escalation whose Developer asked for `widen_surface`: supersede the frozen brief with the globs added to `## Surface`, record that as the escalation's resolution, grade the widened Issue through the write gate, then start the run"
      }
    ],
    details: [
      'The Engine is the only runner: `task run` starts the Engine runner with Bun, so it needs Bun on the PATH, streams its output and returns its exit code. `runner` in config and `--runner` accept `vinaya-engine` and its earlier name `atta-engine`; `standalone` is refused before the Issue is assigned or any file is written, saying that runner was removed and that deleting the setting or flag runs the task on the Engine. The published package carries the Engine runner as a built program and a checkout starts its source file. When that program is absent or Bun is not on the PATH, the run is refused with one message naming the cause and what to install, and exits 3, before it is prepared or a background controller launched; no other runner is offered. Engine Log events use the local folder only; logs: false disables all Log destinations.',
      // VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/task-run-engine.ts contains:export function removedRunnerRefusalReason(
      'A task with no runner record, or a record that cannot be read, is an Engine task for start, `task status`, `task_resume`, `task_cancel` and `task switch`. A task whose record names the removed standalone runner is refused by start, resume and switch with a message naming the task and saying its run cannot be continued; `task status` still lists it and says the same, and the record is never rewritten.',
      // VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/task-run.ts contains:async function widenSurfaceBeforeRun(
      "`--widen-surface` is the Planner's one command for a widen-surface escalation, and refuses before any write when the held pause is not one (no pause, a pause with a pull request — whose continuation is the ruling on that pull request — or a round whose Developer asked for no `widen_surface`), when a driver is still alive for the task, when the escalation's resolution is already consumed (a replay — the Surface is never widened twice), or when the widened body fails the write gate, whose findings name the field to edit first. The escalation packet's permitted next actions name this command with the globs the Developer asked for, and `task_resume` refuses such an escalation naming it.",
      // VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/task-run.ts contains:export async function runTask(
      'Prepares the frozen brief and resolves the task, branch and model once, then starts the Engine (`runTaskEngine`). Preparation starts no agent; the run reads the frozen brief off the Issue and is the only place a developer is ever dispatched from a fresh task, so exactly one developer is started by construction.',
      'A brief already frozen on the Issue is reused, never re-posted — the second `task dispatch`/`task brief` call this composes around does not fail the whole run, it just skips straight to running the loop. A task whose Issue refuses preparation (a missing brief section, an unmet dispatch gate) is refused before any agent starts, with nothing posted.',
      "Refuses when the frozen brief's developer branch already has an open pull request AND a driver is still live for it — a driver that crashed or was killed leaves its PR behind, and this command is the one that revives it, in any state, pause held or not.",
      'While this computer is paused (`vinaya pause`) the run is refused, in the foreground and with `--background`, before anything is prepared; the refusal says who paused, when, why and how to lift it.',
      'A task whose Issue carries the label `vinaya/blocked` is refused the same way, before anything is prepared; the refusal names the label, who set it and when. The run can start once the label is gone. Labels that cannot be read refuse the run.',
      "The exit code is the Engine run's own; a usage or argv error exits `2` and a refusal before the Engine starts exits `3`. A pause the run cannot continue by itself names the `vinaya task run` command for this task's own branch — `<tranche> <n>` for a tranche task, `--issue <n>` for a backlog one."
    ],
    status: 'shipped'
  },
  {
    name: 'task continue',
    needs: ['forge', 'operator-seat'],
    description: 'Continue every batch and task run of this repository that a restart or a kill cut off',
    flags: [
      { flag: '--list', description: 'Only show what was cut off and what would be done with each; start nothing' }
    ],
    details: [
      'Run `vinaya task continue` after a restart of the computer. It finds each batch whose process record and each single run whose driver lock are still there with no live process, prints one line for each with what it will do, then starts them in the background one after the other: batches first, each with the options its record holds, then single runs with the agent, model and effort of their newest checkpoint. The next one starts only after the one before has recorded itself as running, and only while the computer has room, which it waits for and says so.',
      'It starts nothing that waits for a ruling, was cancelled, is held by a pause of the computer or the label `vinaya/blocked`, has a merged pull request or a closed Issue, or is still running, and names each with the reason; a run whose agent cannot be read is named with the command that continues it. A run a found batch dispatched is left to that batch. It exits 1 when something could not be read or did not come up, else 0; a second call while one is running starts nothing.'
    ],
    status: 'shipped'
  },
  {
    name: 'task switch',
    needs: ['forge'],
    description: "Change a task's agent or model and start its run again in the background",
    flags: [
      { flag: '--issue <n>', description: 'Address the task by its Issue number instead of `<tranche> <n>`' },
      { flag: '--agent <claude|codex>', description: 'Vendor the task continues on' },
      { flag: '--model <model>', description: 'Model the task continues on' }
    ],
    details: [
      'Refuses, changing nothing, while a run is working a turn of the task, naming its pid. A run that only waits at a pause is stopped first; if it has not exited after 30 seconds, the switch refuses. A checkpoint the Engine can continue stays where it is, and the run goes on from it with its round, findings and approvals; on another agent the Developer starts a fresh session. Only a checkpoint it cannot continue (cancelled, completed, out of rounds, unreadable or naming no agent) is moved into a timestamped `switched-*` folder of the task’s run directory, never deleted. The branch, its commits and its pull request are untouched, and the next run starts from them.',
      'While this computer is paused (`vinaya pause`) the switch is refused, changing nothing: no waiting run is stopped and no checkpoint moved.',
      'A task whose Issue carries the label `vinaya/blocked` is refused the same way, changing nothing, until the label is gone.',
      'The command then starts the run itself, as `task run --background` does; if that start fails, it prints the command to run. It writes one driver-log line naming the from and to agent, the from and to model, and where the checkpoint went. A held pause is rewritten to name the new agent. `run-engine --resume` refuses an agent other than the one the held pause names, and its refusal names this command. A task recorded on the removed standalone runner is refused, changing nothing, saying its run cannot be continued.'
    ],
    status: 'shipped'
  },
  {
    name: 'task status',
    needs: ['forge'],
    description:
      'Every open task with a frozen brief, its pull request, and whether its loop is running, paused, or published',
    flags: [
      { flag: '--json', description: 'Enveloped JSON output (schema: 1)' },
      {
        flag: '--follow',
        description:
          "Tail the task's driver log live, with its detail lines, on either the `<tranche> <n>` form or `--issue <n>`"
      },
      { flag: '--quiet', description: 'With `--follow`, hide the detail lines; the log file is unchanged' }
    ],
    details: [
      'Read-only: one `gh issue list` for every open task Issue across every tranche (title/label resolved through the same `resolveTaskIssueRef` `list-tasks.ts` already uses), the open pull request per branch, and the driver pid record / pause record / publish effect markers under `<outboxRoot>/dev-review-loop/<task>/` — never a `ps` scan, never a re-parse of posted verdict comments to decide `published`.',
      "`running` names the driver's pid (its pid record); `paused` names the reason from the pause record; `published` means the newest round's reviewer and security verdict effect markers both read `posted`; `no driver` is the fallback when none of the above holds.",
      "`vinaya task status <tranche> <n>` narrows to one task and adds the last round's held or published verdict lines (`round-<n>-reviewer.md`/`round-<n>-security.md`, whichever their outbox carries) plus the exact `vinaya task run` command that continues it when paused.",
      'The table, here and in the status tool, adds one line for each open task whose Issue carries the label `vinaya/blocked`: which task, who set it and when, or that who set it could not be read. The `--json` rows are unchanged.'
    ],
    status: 'shipped'
  },
  {
    name: 'pr rule',
    needs: ['forge', 'operator-seat'],
    description:
      'Post a Principal ruling on a PR, marked, versioned and typed with one kind — never mistaken for a review verdict',
    flags: [
      {
        flag: '--kind',
        description:
          'The ruling kind, exactly one of continue, fresh-run, answer, send-back, rerun, cancel, dismiss-finding, plan-form-fix, widen-surface, change-objectives, waive'
      },
      { flag: '--file', description: 'Path to the ruling file to post as a PR comment' },
      { flag: '--json', description: 'Enveloped JSON output (schema: 1)' }
    ],
    details: [
      // VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/verdict-extraction.ts contains:function firstFiveLines(comment: string): string {
      "Refuses before posting when the file's first line reads as an escalation (`ESCALATE:`), or when the file carries verdict grammar anywhere `extractCodeReviewVerdict`/`extractSecurityReviewVerdict` would treat as a candidate — a `VERDICT:` line past the extractor's own first-five-line window still counts, since the whole-body candidate test is what disqualifies the file, not merely a clean read.",
      'Marker numbers (`<!-- vinaya:principal:ruling:<pr>-<k> kind=<kind> -->`) are counted on the forge at post time from `gh pr view --json comments`, never derived from a local file — two rulings racing to the same number are a known, undocumented-lock case. The command writes the marker and the kind; a file that carries its own ruling marker is refused. Only send-back, widen-surface, change-objectives, waive and a legacy ruling with no kind undo earlier approvals; every other kind lets the run continue with its approval intact.'
    ],
    status: 'shipped'
  },
  {
    name: 'task rule',
    needs: ['forge', 'operator-seat'],
    description:
      'Post a Principal ruling on a task Issue before any pull request exists, marked, versioned and typed with one kind',
    flags: [
      {
        flag: '--kind',
        description:
          'The ruling kind, exactly one of continue, fresh-run, answer, send-back, rerun, cancel, dismiss-finding, plan-form-fix, widen-surface, change-objectives, waive'
      },
      { flag: '--file', description: 'Path to the ruling file to post as an Issue comment' },
      { flag: '--json', description: 'Enveloped JSON output (schema: 1)' }
    ],
    details: [
      'The same validation as `pr rule`: a bare Issue number, exactly one kind from the closed vocabulary, the Principal authorization check, and the verdict-grammar and pre-authored-marker refusals, all before any write. The marker (`<!-- vinaya:principal:ruling:<issue>-<k> kind=<kind> -->`) is counted on the forge at post time from `gh issue view --json comments`.'
    ],
    status: 'shipped'
  },
  {
    name: 'config list',
    needs: ['forge'],
    description: 'List every setting by group with its value and where it comes from',
    flags: [
      { flag: '--changed', description: 'Only the settings whose value differs from the default' },
      { flag: '--json', description: 'Enveloped JSON output (schema: 1)' }
    ],
    details: [
      "It reads the checkout's files and the default branch's copy of `vinaya.config.json`, and changes nothing. When the default branch cannot be read it says so, shows this checkout's own values for the settings that are read there, and marks them `not trusted`.",
      'A header value of the Log, a literal value in a check’s `env` and the query of a Log address are printed as `<redacted>`, as text and as JSON. The user and password of a Log address are left out.'
    ],
    status: 'shipped'
  },
  {
    name: 'config get',
    needs: ['forge'],
    description: 'Explain one setting: its value, source, default, lock and any own value that was not used',
    flags: [{ flag: '--json', description: 'Enveloped JSON output (schema: 1)' }],
    details: [
      'Run `vinaya config get <name>` with a name `vinaya config list` prints. It reads and redacts as `config list` does.'
    ],
    status: 'shipped'
  },
  {
    name: 'config set',
    needs: ['forge'],
    description: 'Change one setting, after showing the difference and asking',
    flags: [
      { flag: '--own', description: 'Write your own file, vinaya.config.local.json, instead of the team’s' },
      { flag: '--yes', description: 'Write without asking; needed where there is no terminal' },
      { flag: '--json', description: 'Enveloped JSON output (schema: 1)' }
    ],
    details: [
      'Run `vinaya config set <name> <value>`. The value is read as JSON where the setting accepts it, else as plain words. It shows the lines the change removes and adds, asks, then writes `vinaya.config.json`, or with `--own` your own file. It writes the working copy only and commits nothing.',
      'It is refused inside an agent’s run, and for a value or a file the settings library refuses. A refusal prints its reason and exits 2. A change nobody could confirm exits 1.'
    ],
    status: 'shipped'
  },
  {
    name: 'config unset',
    needs: ['forge'],
    description: 'Remove one setting from a file, after showing the difference and asking',
    flags: [
      { flag: '--own', description: 'Remove it from your own file instead of the team’s' },
      { flag: '--yes', description: 'Write without asking; needed where there is no terminal' },
      { flag: '--json', description: 'Enveloped JSON output (schema: 1)' }
    ],
    details: [
      'Run `vinaya config unset <name>`. The setting then takes what the other files and the default give. It shows, asks, writes and refuses as `config set` does.'
    ],
    status: 'shipped'
  },
  {
    name: 'doctor',
    needs: ['forge'],
    description: 'Diagnose hook, workflow, and config health — report only, never mutates',
    flags: [{ flag: '--json', description: 'Enveloped JSON output (schema: 1)' }],
    details: [
      'Carries the same env-declaration diagnostic `vinaya-check` warns with — permanently, at `info` severity, not just ahead of the spawn-default flip — plus a `warn`-severity lint over suspicious `env` literal forms (a stray `"true"`/`"false"` string, or a high-entropy literal that reads like a leaked secret committed to config).',
      'Also carries the two permanent `checks`-classification diagnostics: a config key that REPLACES a core check (`warn`), and a bare un-namespaced key that is REJECTED (`error`, naming the rename requirement). These are the reason a config `vinaya-check` now refuses outright is still diagnosable — the refusal runs nothing, so `doctor` is the surface that explains why.'
    ],
    status: 'shipped'
  },
  {
    name: 'stats',
    needs: [],
    description:
      "Collect this repository's run summaries from its Log and print the eleven Statistics answers, each figure or the word unknown with its reason",
    flags: [
      { flag: '--json', description: 'Print the answers as one JSON object keyed by question' },
      { flag: '--local', description: "Collect the Log's local copy only; the Log server is not called" }
    ],
    details: [
      "Collects from the local copy and, when `logs.otlp.url` is set, from the Log server (read with `logs.readHeaders`) into the statistics store under the repository's runtime folder, then answers from the store, which keeps every summary it has collected.",
      'A server that cannot be reached or refuses the read credential does not stop the command: one line names the failure, and for a refused credential the variable to set, never its value; the answers come from what the store holds and the exit code is 0. A store that cannot be written exits 1, naming its folder.'
    ],
    status: 'shipped'
  },
  {
    name: 'findings',
    needs: [],
    description: "Show damage after merge and the biggest losses of time observed in this repository's run summaries",
    flags: [
      {
        flag: '--json',
        description: 'Print the period and all its findings with exact minutes, thresholds and coverage'
      },
      { flag: '--all', description: 'Print every finding in full and lift the default seven-day window' },
      { flag: '--project <name>', description: 'Keep runs that name this project' },
      { flag: '--process-version <version>', description: 'Keep runs of this process version' },
      { flag: '--model <model>', description: 'Keep runs where any seat used this model' },
      { flag: '--host <host>', description: 'Keep runs started on this host' },
      { flag: '--tranche <name>', description: 'Keep runs of this tranche' },
      { flag: '--since <date>', description: 'Keep runs started at or after this date or time' },
      {
        flag: '--until <date>',
        description: 'Keep runs started at or before this date or time; a date alone means the whole day'
      }
    ],
    details: [
      "Collects from the Log's local copy and, when `logs.otlp.url` is set, from the Log server (read with `logs.readHeaders`) through the statistics layer, then computes the findings. Every finding is observed, never a diagnosis.",
      "Read only: it never runs the forge facts sync and never writes an Issue, a comment, a Log event or a repository file; the only file it writes is the statistics layer's local summary store. The `findings` key of `vinaya.config.json` sets the thresholds.",
      'The text shows damage after merge first, then up to five losses of time, the largest first, followed by the security stops, immediate agent refusals and the number of remaining findings.',
      'The default period is the seven days ending at the newest matching run start. Dates set another period, and `--all` without dates covers all matching runs.',
      'The coverage report names each source read, a source that could not be read and why, and the time range covered.',
      'Each finding shows its valid mark and its state (open, planned, merged and too early to tell, fixed, came back, quiet or dismissed), told from every recorded run whatever the period; the `--json` document also carries its linked tasks and history.',
      'A finding with stored council proposals also shows the id and decision of the newest one, in the text and in the `--json` document; a decision never hides or changes a finding.'
    ],
    status: 'shipped'
  },
  {
    name: 'findings judge',
    needs: [],
    description: 'Record under your Git user name whether a finding is real or noise',
    flags: [
      { flag: '<key>', description: 'The key `vinaya findings` shows for the finding' },
      { flag: '--real', description: 'The finding is a real problem' },
      { flag: '--noise', description: 'The finding is noise; give exactly one of `--real` and `--noise`' },
      { flag: '--reason <text>', description: 'Why; required' }
    ],
    details: [
      'The key has to name a finding over all recorded runs. The judgement is written to the Log and kept in the statistics store at once, also with recording off. It is refused without a Git user name, and ends with an error when the store cannot be written.',
      'It reads and writes no Issue, changes no code and starts no run.'
    ],
    status: 'shipped'
  },
  {
    name: 'findings plan',
    needs: [],
    description: 'Link a task to a finding by its Issue number',
    flags: [
      { flag: '<key>', description: 'The key `vinaya findings` shows for the finding' },
      { flag: '--task <issue number>', description: "The task's Issue number; the Issue is not read" },
      { flag: '--proposal <id>', description: 'A council proposal of this finding, whose cause the task repairs' }
    ],
    details: [
      'More than one task can be linked. The key has to name a finding over all recorded runs, and a proposal of another finding is refused. The link is stored under your Git user name, written to the Log and kept in the statistics store.',
      'It reads and writes no Issue, changes no code and starts no run.'
    ],
    status: 'shipped'
  },
  {
    name: 'findings dismiss',
    needs: [],
    description: 'Dismiss a finding, with a reason, under your Git user name',
    flags: [
      { flag: '<key>', description: 'The key `vinaya findings` shows for the finding' },
      { flag: '--reason <text>', description: 'Why; required' }
    ],
    details: [
      'Writes one record to the Log and keeps it in the statistics store. `vinaya findings reopen` opens the finding again.'
    ],
    status: 'shipped'
  },
  {
    name: 'findings reopen',
    needs: [],
    description: 'Open a finding again; the task links made before no longer count',
    flags: [
      { flag: '<key>', description: 'The key `vinaya findings` shows for the finding' },
      { flag: '--reason <text>', description: 'Why; required' }
    ],
    details: [
      'Writes one record under your Git user name to the Log and keeps it in the statistics store. Whether the finding was judged real or noise stays as it was.'
    ],
    status: 'shipped'
  },
  {
    name: 'lessons find',
    needs: ['forge'],
    description:
      'Find the mistakes that keep coming back in the reviews of merged pull requests, with two read-only agent sessions, and keep them as lessons',
    flags: [
      {
        flag: '--changes <number>',
        description: 'How many of the newest merged pull requests to read; 100 when absent'
      },
      {
        flag: '--agent <claude|codex>',
        description: 'The agent that runs both sessions; the `dispatch.agent` key, else Claude Code'
      }
    ],
    details: [
      "Reads the remarks of the verdict comments and of the lists of repaired remarks, from Principals' comments only. One session proposes lessons from them; a second, which does not see the first one's remarks, looks for each again. A lesson is kept when both named remarks from at least three of the same pull requests.",
      'It keeps lessons on this computer and changes nothing in the project. A result thrown away, a failed session, too few reviews or an unreadable code host keep nothing and exit 1. A paused computer starts no session.'
    ],
    status: 'shipped'
  },
  {
    name: 'lessons list',
    needs: ['forge'],
    description: 'Print lessons in use, their latest review counts, and proposals kept on this computer',
    status: 'shipped'
  },
  {
    name: 'lessons show',
    needs: [],
    description: 'Print one kept lesson with its pull requests; starts no session',
    flags: [{ flag: '<id>', description: 'The id `vinaya lessons list` shows' }],
    status: 'shipped'
  },
  {
    name: 'lessons decide',
    needs: ['forge'],
    description: 'Accept or reject a kept lesson, or draft the removal of a lesson in use',
    flags: [
      { flag: '<id>', description: 'The id `vinaya lessons list` shows' },
      { flag: '--accept', description: 'Adopt the lesson; refused for one about the paperwork, or past ten lessons' },
      { flag: '--reject', description: 'Turn the lesson down; a later search does not propose it again' },
      {
        flag: '--remove',
        description: 'Print a removal document and the build command for a lesson on the default branch'
      },
      { flag: '--reason <text>', description: 'Why; required' }
    ],
    details: [
      'Keeps the decision under your Git user name with the date, on this computer. It changes no file of the repository and starts no build.'
    ],
    status: 'shipped'
  },
  {
    name: 'council investigate',
    needs: [],
    description:
      'Investigate one finding with a fresh read-only agent session and print the stored proposal: the cause or that it is not established, its citations, what speaks against it, and the change proposed',
    flags: [
      { flag: '<finding key>', description: 'The key `vinaya findings` shows for the finding' },
      {
        flag: '--agent <claude|codex>',
        description: 'The agent that runs the investigation; the `dispatch.agent` key, else Claude Code'
      },
      { flag: '--model <model>', description: "The model to run; absent, the agent's own default" }
    ],
    details: [
      "Reads the findings as `vinaya findings` does, hands the agent the Log records of the newest runs behind the finding (at most `council.maxRuns`, 20 when absent) and a read-only copy of the repository, and stores one proposal under the repository's runtime folder, outside the repository. It writes the proposal's Log record and keeps it in the statistics store.",
      'A key that is not observed is refused by name and starts no session. An investigation that stores no proposal prints its reason and exits 1. It writes no Issue, no comment and no code, and starts no run.'
    ],
    status: 'shipped'
  },
  {
    name: 'council next',
    needs: ['forge'],
    description:
      'Investigate the finding that lost the most time, when one is due, within the daily limit; turned on by the `council.automatic` setting of the default branch',
    details: [
      'Picks the finding of lost time that cost the most in the last seven days since it was last looked into, and investigates it as `council investigate` does, with the agent and model of `council.automatic`.',
      'It is due when the set number of tasks merged since its last start, or when one finding lost the set minutes since then. When it is not due, or the setting is absent, the computer is paused, the daily limit is reached or another `council next` runs, it says why, starts no session and exits 0. It exits 1 when the setting or the records cannot be read, or an investigation stores no proposal.'
    ],
    status: 'shipped'
  },
  {
    name: 'council list',
    needs: [],
    description:
      'List every council proposal of the files and the statistics store, newest first, with its id, finding key, date, whether a cause was established and its decision, then the outcomes of the Advisor; read-only',
    details: [
      "Reads the proposal files under the repository's runtime folder and the records the statistics store holds, joined by id, and writes nothing. It collects nothing itself: `vinaya findings` brings the store up to date.",
      'After the proposals it lists the outcomes the Advisor keeps on this computer, with how many are rulings that hold, how many of those a person judged and how many of the judged ones were accepted.'
    ],
    status: 'shipped'
  },
  {
    name: 'council show',
    needs: [],
    description:
      'Print one council proposal or one outcome of the Advisor whole, with its decisions or judgements; read-only',
    flags: [{ flag: '<id>', description: 'The id `vinaya council list` shows' }],
    status: 'shipped'
  },
  {
    name: 'council decide',
    needs: [],
    description:
      'Record that a council proposal or an outcome of the Advisor is accepted or dismissed, with a reason, under the Git user name',
    flags: [
      { flag: '<id>', description: 'The id `vinaya council list` shows' },
      { flag: '--accept', description: 'Accept it; exactly one of --accept and --dismiss is needed' },
      { flag: '--dismiss', description: 'Dismiss it' },
      { flag: '--reason <text>', description: 'Why; required' }
    ],
    details: [
      "Stores the decision, the repository's Git user name and the date on the proposal file, writes its Log record and keeps it in the statistics store; a proposal held only in the store gets the record and no file. Earlier decisions are kept and the last one counts. Refused without a Git user name. It changes no code and starts no run.",
      'An accepted proposal is turned into work by a person, like any other.',
      'A judgement of an outcome is kept in its file alone, writes no Log record and posts no ruling. It is refused while the command that asks still works.'
    ],
    status: 'shipped'
  },
  {
    name: 'council send',
    needs: [],
    description: 'Write the Log record of every local council proposal and decision that has none yet',
    details: [
      'Keeps each record it writes in the statistics store, so a second run writes nothing. With recording off it says nothing was sent and exits 1; it also exits 1 when the store cannot be read or written, or a proposal file cannot be read.'
    ],
    status: 'shipped'
  },
  {
    name: 'council advise',
    needs: ['forge'],
    description:
      'Answer the question a paused task holds with a checked ruling, or say why a person must decide; turned on by the `council.advisor` setting of the default branch',
    flags: [{ flag: '<issue>', description: 'The Issue number of the paused task' }],
    details: [
      'One fresh read-only session of the agent `council.advisor` names answers the question, over a copy of the code at the commit the pause names, the frozen brief, the question, the rulings since the brief and what was kept of the run. A ruling is then judged by one more fresh read-only session on the other agent.',
      'A live run that waits on the question starts this command by itself. It posts nothing, resumes nothing and changes no pause: for a ruling that holds it prints the file with the text and the `vinaya task rule` or `vinaya pr rule` command a person can run. The outcome is kept in one file of this computer; asked again for the same question it prints that and starts no session.',
      'Without the setting, at the daily limit, with the computer paused, for a question that offers `widen_surface` or for a pause with no accepted question, it says why, starts no session and exits 0. It exits 1 when the setting, the brief or the commit cannot be read, or when the outcome is neither a ruling that holds nor a decision left to a person.'
    ],
    status: 'shipped'
  },
  {
    name: 'doctrine',
    needs: [],
    description:
      "Print the absolute path of the bundled doctrine's front door (doctrine/skills/vinaya/SKILL.md) on this machine",
    flags: [
      {
        flag: '--role <name>',
        description: 'Resolve to a specific role file (roles/<name>.md) instead of the front door'
      },
      {
        flag: '--template <name>',
        description: 'Print a template the package ships (templates/<name>-template.md) instead of the front door'
      },
      {
        flag: '--print',
        description:
          "Emit the resolved file's body (frontmatter stripped) instead of its path — the one-hop mode every generated skill and slash command invokes. A role file whose frontmatter carries an `ack-token` emits that token as the output's own first line."
      },
      { flag: '--json', description: 'Enveloped JSON output (schema: 1) — `{ root, entry }`' }
    ],
    details: [
      'The committed root `AGENTS.md` pointer names the `@attalabs/vinaya` package, never a filesystem path — where the package sits is a property of each machine, not of the repo, and the pointer is committed for every clone. This command is the read-time resolution step the pointer hands the reader: it resolves the installed package\'s own bundled `vinaya-strict/` wherever the CLI physically sits and prints the front door\'s absolute path, so `cat "$(vinaya doctrine)"` opens the doctrine on any machine at any version.',
      "In a repo that vendors the CLI, the bundled copy is a gitignored pack-time artifact, so the command falls back to the monorepo's own `harness/processes/vinaya-strict/` — the same directory `bundle-doctrine` copies from. Exits 1 with a corrective message when neither location holds a doctrine."
    ],
    status: 'shipped'
  },
  {
    name: 'upgrade',
    needs: [],
    description: 'Regenerate hooks, workflow, and config to the current contract version (diff-and-confirm)',
    flags: [
      { flag: '--dry-run', description: 'Print what would change without regenerating anything' },
      { flag: '--diff', description: 'Print every changed line, not only the list of files' },
      { flag: '--yes', description: 'Skip the confirmation prompt' }
    ],
    details: [
      'When `claude` is a selected agent vendor, also retrofits the Claude Code `Stop` hook (`.claude/hooks/track-transcript.sh`, `.claude/settings.json`) the same way `init` installs it on a fresh repo — for a repo that ran `init` before this hook existed, closing the gap that left token rows reading `—/—/—` with no operator ever told to re-run `init`. Merges that Stop hook and the Vinaya Log hooks into `.claude/settings.json` (and the Log hooks into an existing `.codex/hooks.json`), keeping every other setting and hook and replacing a Log hook of an earlier version rather than adding a second; appends to a foreign Stop-hook script rather than replacing it (managed-block, same discipline as the git hooks).'
    ],
    status: 'shipped'
  },
  {
    name: 'eject',
    needs: [],
    description: 'Remove every Vinaya-installed artifact, restoring the repo to stock',
    flags: [
      { flag: '--dry-run', description: 'Print the full removal diff without removing anything' },
      { flag: '--yes', description: 'Skip the confirmation prompt' }
    ],
    status: 'shipped'
  },
  {
    name: 'brain',
    needs: [],
    description: "Build and open this repository's own Brain, with nothing downloaded",
    details: [
      "Inside a checkout of this repository it runs the Brain app from its source for development; from an installed CLI it runs the standalone Brain that `prepack` built from this repository's source and shipped in the package. When neither is present it refuses, saying the package is missing the Brain.",
      "The Brain listens on the loopback address only, whatever `HOSTNAME` the caller sets. It uses port 3008, or 3108 when 3008 is taken; an explicit `--port` is used exactly or refused. Once the port answers, the command opens your browser on the Brain's address, and prints that address once when the browser cannot be opened.",
      "With `--serve` and one or more `--host-name <name>`, it starts the Brain's server in team mode instead, meant to sit behind the team's own proxy, which serves it over HTTPS and holds the login: still on the loopback address, answering only those host names, on port 3008 or exactly `--port`, refused rather than moved when that port is taken. Team mode makes no one-time link, opens no browser, and prints one line naming the address it listens on and the host names it serves. It runs only from an installed package's production bundle; from a checkout of this repository it exits `2`. `--serve` with no `--host-name`, `--host-name` without `--serve`, or a host name that is not a lower-case DNS name with an optional port exits `2` naming the fault.",
      "`brain install --host-name <name> [--port <n>] [--repo <path>]...` keeps team mode running across reboots: on Linux it writes a systemd user unit, on macOS a launchd agent, that runs `npx --yes @attalabs/vinaya@<the exact version running the command> brain --serve` with the same flags from the folder it was run in, restarts it on failure, and reads its environment from `brain-service.env` under the user's config folder. The file is created empty with owner-only permissions when missing, and no value is ever written to it, the unit or the agent (the macOS agent runs `/bin/sh` to read the file, then the command). It then enables and starts the unit or loads the agent, and prints the variable names the repository's `logs.readHeaders` needs in that file and, on Linux, the `loginctl enable-linger` line for starting at boot. From a checkout of this repository, on another platform, or with arguments `--serve` refuses it exits `2` naming the fault and writes nothing. `brain remove` stops and removes what install wrote and leaves the environment file."
    ],
    flags: [
      { flag: '--port <n>', description: 'Use exactly this port, or refuse when it is taken' },
      {
        flag: '--serve',
        description: "Run in team mode behind the team's own proxy: a fixed port, no browser, no one-time link"
      },
      {
        flag: '--host-name <name>',
        description:
          "A host name the team's proxy forwards to the Brain in team mode; repeatable, needs --serve, and is the one required flag of `brain install`"
      },
      {
        flag: 'install | remove',
        description:
          'Keep the Brain in team mode running across reboots as a systemd user unit (Linux) or launchd agent (macOS), taking the same --host-name, --port and --repo; remove stops and removes it and keeps its environment file'
      }
    ],
    status: 'shipped'
  }
]
