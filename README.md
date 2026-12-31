<!-- logo: figlet "ANSI Shadow" — regenerate with:  figlet -f "ANSI Shadow" "VINAYA" -->
```
██╗   ██╗██╗███╗   ██╗ █████╗ ██╗   ██╗ █████╗
██║   ██║██║████╗  ██║██╔══██╗╚██╗ ██╔╝██╔══██╗
██║   ██║██║██╔██╗ ██║███████║ ╚████╔╝ ███████║
╚██╗ ██╔╝██║██║╚██╗██║██╔══██║  ╚██╔╝  ██╔══██║
 ╚████╔╝ ██║██║ ╚████║██║  ██║   ██║   ██║  ██║
  ╚═══╝  ╚═╝╚═╝  ╚═══╝╚═╝  ╚═╝   ╚═╝   ╚═╝  ╚═╝
```

<div align="center">

# The software factory for engineering teams

**Define · Build · Merge · Learn · Propose**, then the cycle repeats.

[![npm](https://img.shields.io/npm/v/@attalabs/vinaya?label=%40attalabs%2Fvinaya&color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@attalabs/vinaya)
[![License: FSL-1.1-ALv2](https://img.shields.io/badge/license-FSL--1.1--ALv2-555555)](apps/cli/LICENSE)
![Works with Claude Code](https://img.shields.io/badge/Claude_Code-D97757)
![Works with Codex](https://img.shields.io/badge/Codex-000000)

[Website](https://vinaya.attalabs.dev) · [Docs](https://vinaya.attalabs.dev/docs/start) · [Changelog](apps/cli/CHANGELOG.md)

</div>

Vinaya runs your coding agents from a document to merged code. Claude Code or Codex builds each
task, fresh agents review it, and your repository's checks run on every change. Every run is recorded,
so the factory can show what keeps going wrong and propose a fix.

It runs on your machine or your own server, on the agent subscription you already have. There is no
hosted service.

## How the factory works

| Stage | What happens | What you do |
|---|---|---|
| **1. Define** | A Planner agent reads the code and turns the work into tasks, each a GitHub Issue. An independent agent reviews the plan. | Approve the plan, or let the configuration approve it. |
| **2. Build** | A Developer agent works in its own git worktree. A code reviewer and a security reviewer, both fresh each round, judge the commit until they approve or the run stops. | Answer when a run pauses for you. It names the reason and who must act. |
| **3. Merge** | After both approvals the pull request is ready for you, and the required checks run in CI. | Merge it, or let Vinaya merge once every condition holds. |
| **4. Learn** | Runs are measured, and problems that repeat become findings. | Read them. |
| **5. Propose** | A read-only agent looks for the cause of one finding and proposes one change. | Accept or dismiss it. |

An accepted proposal is new work for Define. Accepting one is always your decision.

Three settings in `vinaya.config.json` let the factory go on without you:

| Setting | When it is set | Default |
|---|---|---|
| `planning.autoApprove` | `vinaya build` approves a plan that passed its check and its review, and starts building it | On in a new project; off when the key is absent |
| `factoryMode` | Vinaya merges a pull request once every condition holds | Off |
| `council.automatic` | Vinaya starts investigations of findings by itself, up to a daily limit you set | Not set |

Vinaya reads them from the default branch only, so a pull request cannot turn one on for itself. None of
them removes a check or a review. [How the factory works](https://vinaya.attalabs.dev/docs/start/factory)
has more on each stage.

### From a document to merged code

`vinaya build` takes a document through the line. Give it a problem, a feature idea or a spec in a text
file:

```bash
vinaya build spec.md --agent claude        # or codex: plan it, review the plan, stop
vinaya build --approve <fingerprint>       # publish the tasks and start building them
```

In a new project the first command is enough: `vinaya init` writes `planning.autoApprove` as `true` into
the `vinaya.config.json` it creates, and `false` turns it off. A project that already has that file keeps
what it says, and turns the setting on by adding the key.

With the setting on, the first command corrects its own plan when the check or the review finds a problem,
moves your checkout forward if the default branch moved and that is safe, then publishes the tasks and
starts them. With `factoryMode` on as well, the document goes to merged code without a planned stop. The
command still stops when a finding needs a person or the plan stays blocked. Your GitHub login must be on
the `principals` list.

If the agent reaches its usage limit, the command waits for the reset and goes on by itself. When the
reset time is not known, it stops and names the command that continues it.

Its limits today: it builds one task at a time, and your checkout must start at the newest commit of the
default branch. The command is new. So far it has taken small documents to merged code in this repository.
[The guide](https://vinaya.attalabs.dev/docs/process/guides/from-a-document) has the steps and refusals.

## Quick start

You need the tools under [Requirements](#requirements) and a GitHub repository with a clean working
tree.

**1. Install Vinaya on a new branch.** The installed hooks refuse commits on the default branch.

```bash
git switch -c install-vinaya
npm install -g @attalabs/vinaya
vinaya init
```

`vinaya init` shows every file it will write and asks before writing. To only see the changes, run
`vinaya init --dry-run`.

**2. Name who decides.** Add your GitHub login to `vinaya.config.json`. Vinaya reads this key from the
default branch and accepts no approval without it.

```json
"principals": ["your-github-login"]
```

Then commit, push, and merge the branch:

```bash
git add -A
git commit -m "Chore: install Vinaya"
git push -u origin install-vinaya
```

Expect the review check to be red on this one pull request. Vinaya trusts no reviewer until
`principals` is on the default branch.

**3. Plan one small change.** On the updated default branch, open Claude Code, run `/vinaya planner` and
describe the change. Read the plan and approve it. Vinaya creates the Issue. With Codex, write the change
in a text file and use [`vinaya build`](#from-a-document-to-merged-code) for this step and the next.

**4. Build it.**

```bash
vinaya task run --issue <number> --agent claude    # or codex
```

The run ends with a pull request ready to merge, or with a pause that says why.

**5. Watch it.** `vinaya brain` opens Mission Control in your browser.

To remove Vinaya, run `vinaya eject` and commit the result. It shows what it will remove, asks first,
and lists any GitHub labels it created for you to delete by hand.

Other ways to start: [a feature with product specs](https://vinaya.attalabs.dev/docs/process/guides/from-a-goal)
or [a group of related tasks](https://vinaya.attalabs.dev/docs/process/guides/from-a-tranche).

### Run many tasks

```bash
vinaya batch run --all --dry-run           # list the open tasks and which would start now
vinaya batch run --all --agent claude      # work through every published plan
vinaya batch status --all                  # show where each task stands
vinaya pause                               # start and merge nothing on this computer
vinaya pause --lift                        # go on
vinaya task continue                       # after a restart, continue what was cut off
```

A batch starts tasks in the order their dependencies allow, one at a time unless you raise
`batch.maxCapacity` and pass `--capacity`. No task starts while the computer is short of disk space or
memory. A run that loses its connection goes on by itself when it is back. So does one that meets a usage
limit with a known reset, or whose agent was signed out, once you sign in again.
[Batches](https://vinaya.attalabs.dev/docs/process/executing/batches) has the details.

### Build it live with one agent

For a change you want to steer yourself, work with your agent on a branch and commit. Then
`vinaya vibe ship --agent claude` writes the Issue from the finished change. After your approval it opens
the pull request and runs both reviewers. [The vibe guide](https://vinaya.attalabs.dev/docs/process/guides/vibe-issue)
shows each step.

## What you get

**[Vinaya Harness](https://vinaya.attalabs.dev/harness)** covers Define, Build and Merge. It holds the
agent roles, the review loop and the checks. Tasks run on Vinaya Engine, which saves a checkpoint so a
stopped run continues where it left off. You can also move a task from Claude Code to Codex, or back,
and keep its progress.

**[Vinaya Brain](https://vinaya.attalabs.dev/brain)** covers Learn and Propose. `vinaya brain` opens its
five screens:

- **Mission Control** shows every task in flight, its round, and who must act.
- **Statistics** answers questions about cost, time, reviews and checks. It says when an answer is unknown.
- **Findings** lists what keeps repeating and the time it lost, with the runs behind it.
- **Proposals** shows what each investigation proposed, with the evidence for and against it.
- **Configuration** shows every setting in plain words, with the value you use now. It reads one public file
  from GitHub, your repository's `vinaya.config.json`, with no credential.

The screens only read. You act with commands: `vinaya council investigate <finding>` looks into one
finding, `vinaya council next` takes the one that lost the most time when `council.automatic` is set, and
`vinaya council decide <proposal>` records your answer. `vinaya findings` prints the findings in the terminal.

A team can share one Brain on its own server. `vinaya brain install --host-name <name>` keeps it running
there. It reads your Log server, and
[your own proxy provides HTTPS and the login](https://vinaya.attalabs.dev/docs/features/brain/run).

You can see [our own Brain live](https://vinaya.attalabs.dev/live), and
[how the agents score on tests with known answers](https://vinaya.attalabs.dev/evals).

**[Vinaya Log](https://vinaya.attalabs.dev/docs/features/log)** connects the two. It records each run as
OpenTelemetry data on your machine, and sends a copy to your own address if you set one. If you already
have a workflow, the [Log SDK](packages/log-sdk/README.md) records its runs in the same format. The SDK
only records: it does not run your workflow or check it.

Claude Code and Codex sessions are recorded with no code changes. `vinaya init` adds the hooks, and Codex
asks you to trust them first. [Without the rest of Vinaya](https://vinaya.attalabs.dev/docs/start/log-only),
the SDK's own command adds them.

## How the work stays trustworthy

Work is checked at three points, whoever wrote it:

| Ring | When | What it does |
|---|---|---|
| **0** | Commit and push | Git hooks refuse a bad change on your machine, with the exact error. |
| **1** | Pull request | GitHub runs the checks again in CI, plus the ones that need a pull request, such as review validity. |
| **2** | After merge | Audits report drift, such as a push straight to `main`. |

No agent may rule on a pause, waive a check or merge on its own authority. Rulings and waivers are always
yours. With the merge switch, `factoryMode`, on, Vinaya itself merges once every condition holds. A review
counts only for the code it judged. You can [add your own checks](https://vinaya.attalabs.dev/docs/process/gates),
and a built-in check can only be replaced openly, in the configuration file.

Two limits to know:

- A red check blocks the merge button only if your branch protection requires it. `vinaya init` prints
  a command with the recommended settings and never runs it.
- Vinaya can prove that a review happened and is current. It cannot prove that the review was good.

## Requirements

| | |
|---|---|
| **System** | macOS or Linux. On Linux, agents need `bwrap` for their sandbox; Claude Code also needs `socat`, and Codex must be 0.162.0 or later. |
| **Runtime** | Node.js 22.13 or later. Bun on the `PATH` to run tasks. |
| **Agent** | Claude Code or Codex, signed in with your subscription. Vinaya does not use API keys. |
| **Code and Issues** | GitHub, with the GitHub CLI (`gh`) signed in. |

`vinaya doctor` checks the setup and changes nothing.

## Status

| | |
|---|---|
| **Shipped** | Install, upgrade and removal<br>Plan review, the build and review loop, and moving a task between Claude Code and Codex<br>`vinaya build`, batches over one plan or every plan, pause and continue<br>The switches for plan approval and merge<br>Vibe work with `vinaya vibe ship`<br>The Log, its SDK, and recording of Claude Code and Codex sessions<br>Vinaya Brain with five screens, on your machine or a team's server<br>Investigations and proposals, by command or automatic |
| **Partial** | `vinaya build` runs one task at a time<br>A batch runs on one computer, and cannot be cancelled as a whole<br>Proposals stay on the machine that made them, and nothing checks yet whether an accepted change helped<br>Planning inside a Codex session needs [its tool servers added by hand](apps/cli/specs/self-hosting.md) |
| **Planned, not built** | A switch for accepting proposals, and one setting for every switch<br>GitLab, Linear and Jira |

Vinaya is before 1.0. The [changelog](apps/cli/CHANGELOG.md) marks changes in behavior.

## Repository map

| Path | What it is |
|---|---|
| [`apps/cli`](apps/cli) | The `vinaya` command, published as `@attalabs/vinaya` |
| [`apps/vinaya-brain`](apps/vinaya-brain) | The web app that `vinaya brain` opens |
| [`apps/vinaya-portal`](apps/vinaya-portal) | The website and docs |
| [`apps/log-server`](apps/log-server) | A reference Log server you can deploy to Cloudflare |
| [`harness/kernel`](harness/kernel) | The generic machinery: agents, checks, sandbox, Log and telemetry |
| [`harness/processes/vinaya-strict`](harness/processes/vinaya-strict) | The Vinaya process: roles, review loop, checks and doctrine |
| [`packages/vinaya-engine`](packages/vinaya-engine) | Vinaya Engine: runs each step as an agent process, with checkpoints |
| [`packages/log-sdk`](packages/log-sdk) | The Log SDK, published as `@attalabs/vinaya-log-sdk` |
| [`packages/test-selection`](packages/test-selection) | Finds the tests a change needs, published as `@attalabs/test-selection` |
| [`docs/adr`](docs/adr) | Architecture decision records |

## Development

Vinaya is built with Vinaya: its own hooks and CI checks run on every change here. You need Bun and
Node.js.

```bash
bun install
git config core.hooksPath .vinaya/hooks    # turn on the git hooks in your clone
bun run build
bun run typecheck
bun run format-and-lint
bun run test
```

Work on a branch. To run the command line from source, use `bun apps/cli/src/index.ts <command>`. If
you work here with an agent, start with [`AGENTS.md`](AGENTS.md).

## License

The published packages are source-available under the
[Functional Source License](https://fsl.software) (FSL-1.1-ALv2). You can use and modify them, including
inside your company. You cannot offer them to others as a competing commercial product or service. Each
version becomes Apache-2.0 two years after its release.

`@attalabs/vinaya` 0.34.0 and earlier are Apache-2.0. Code outside the published packages is all rights
reserved. The [package license](apps/cli/LICENSE) and the [repository license](LICENSE) hold the exact
terms, and they win over this summary.

<div align="center">

Built by [Dani Estevez](https://github.com/daniboomerang) · an [AttaLabs](https://attalabs.dev) product

</div>
