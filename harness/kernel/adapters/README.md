# harness/kernel/adapters

Adapters between the harness and the systems it works with: coding agents (`agents/`), the code host (`code-host/`) and the task tracker (`tracker/`). Belongs to the "Any Process, One Harness" project.

Specs: [the capability contract](agents/README.md#the-capability-contract) and [isolation](../isolation/isolation.md) for the agents, [the code host](code-host/README.md), and [the tracker contract](tracker/tracker.md).

## A third agent vendor

Claude Code and Codex are the two agents a role can run on. No single interface or registry covers a vendor: the code names the two in several places. What a third one must add, as far as the code shows:

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/task-contract/agent-model.ts contains:export const AGENT_VENDOR_NAMES = ['claude', 'codex'] as const -->
- **Its name**, in `AGENT_VENDOR_NAMES` (`harness/processes/vinaya-strict/tools/task-contract/agent-model.ts`), the list of agents a dispatch accepts.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/dispatch/dispatch.ts contains:const VENDOR_TABLE: Record<AgentVendor, VendorSpec> = { -->
- **A launch entry**, in `VENDOR_TABLE` (`loops/dev-review/dispatch/dispatch.ts` of the same process): the program, its arguments for a first run and a resume, readers of usage, model and session id from its output, a line renderer, and models by class.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/driver/sign-in-refusal.ts contains:export const SIGN_IN_COMMANDS: Record<AgentVendor, string> -->
- **Sign-in commands**: the command that signs it in and the one that reports its status (`loops/dev-review/driver/sign-in-refusal.ts`).
<!-- VINAYA:CLAIM: harness/kernel/adapters/agents/manifest.ts contains:models: { claude: string; codex: string } -->
- **Grants**: a model key in `RoleContract`, a catalog of its built-ins, a table from capabilities to them, and its place in `RoleGrants` and `resolveRoleGrants` (`agents/manifest.ts`).
- **A configuration generator** that turns those grants into a `GeneratedAgentConfig`, as `generateClaudeSettings` and `generateCodexConfig` do, with the command hooks.
- **Confinement**: its own sandbox's configuration, the decision whether a role can be confined, and a probe (`agents/sandbox-probe.ts`). [The isolation spec](../isolation/isolation.md) owns what that must hold.
- **Login** handling that gives a run its own login without handing credentials to its commands.
<!-- VINAYA:CLAIM: harness/kernel/adapters/agents/agent-stream.ts contains:const TRANSLATORS = { claude: translateClaudeEvent, codex: translateCodexEvent } as const -->
- **Output reading**: a translator in `agents/agent-stream.ts` and its result and session id shapes in `agents/structured-result.ts`.
<!-- VINAYA:CLAIM: harness/kernel/adapters/agents/own-config-paths.ts contains:return [] -->
- **Its own configuration paths** in `agents/own-config-paths.ts`. A name that file does not know gets no protected path.

Beyond these, `dispatch.ts` and other files branch on `'claude'` and `'codex'` by name, and write the pair out as a type. Search for `'codex'` to find them.

## Coding agents: shared files

All are in `agents/`.

| File | What it does |
| --- | --- |
| `agent-line.ts` | Formats the one-line account of what an agent is doing, and the metadata on a driver-log record. |
| `agent-stream.ts` | Turns either agent's output stream into those lines, and hands each step to an observer. |
| `agent-vendors.ts` | The three keys `vinaya init --agents` selects among (`skills`, `claude`, `gemini`). It is not the list of agents a role can run on. |
| `launch-env.ts` | The parent environment variables an agent process is given. |
| `manifest.ts` | Reads a role's grants file and resolves it into each vendor's tool table. |
| `own-config-paths.ts` | The places of each agent's own configuration in a worktree, which a Developer may not write. |
| `sandbox-probe.ts` | Runs one command in the agent's real sandbox to see that the sandbox works (Linux only). |
| `structured-result.ts` | Recovers an agent step's final structured result and session id from its output. |
| `subscription-limits.ts` | Reads the subscription limits of Claude Code and Codex. |
| `variables.ts` | The real paths behind the `${...}` placeholders of a grants file. |
| `fixtures/generated-capabilities.ts` | Test support: reads from a generated configuration what a role can do. |
| `fixtures/guard-answers.ts` | Test support: the stored allow and refuse answers of the generated command guard. |

## Claude Code

All are in `agents/claude-code/` ([note](agents/claude-code/README.md)).

| File | What it does |
| --- | --- |
| `auth.ts` | Where Claude Code's login is (its folder or macOS Keychain entry), and the token login of container mode. |
| `capabilities.ts` | Which Claude Code built-ins each capability turns on, and the form of a command rule. |
| `claude-code-transcript.ts` | Reads token use from a Claude Code session transcript. |
| `loop-narration-claude.ts` | Translates one Claude Code stream event into plain actions. |
| `metering-io-guard.ts` | Guarded file reads for the transcript reader's callers. |
| `sandbox.ts` | Builds Claude Code's sandbox settings, decides whether a role can be confined, and reads the sandbox probe. |
| `settings.ts` | Generates a role's Claude Code settings, including the credential files it may not read. |
| `transcript-summary.ts` | The token summary every transcript reader produces, and the `Tokens:` line made from it. |

## Codex

All are in `agents/codex/` ([note](agents/codex/README.md)).

| File | What it does |
| --- | --- |
| `auth.ts` | Copies the person's Codex login into the generated `CODEX_HOME` of a run, and checks it. |
| `capabilities.ts` | Which Codex built-ins each capability turns on, and the commands of a reading-only shell. |
| `config.ts` | Generates a role's Codex configuration and permission profile, without credential variables. |
| `hooks-plugin.ts` | Builds and installs the local plugin through which Codex loads the command hooks. |
| `loop-narration-codex.ts` | Translates one Codex `--json` event into the same plain actions. |
| `sandbox.ts` | Builds Codex's sandbox configuration, decides whether a role can be confined, and reads the sandbox probe. |

## Code host

All are in `code-host/github/`.

| File | What it does |
| --- | --- |
| `gh.ts` | Runs `gh` for REST reads and writes and Issue lists. |
| `gh-path.ts` | Adds the folder that holds `gh` to `PATH` when it is missing. |
| `resolve-repo.ts` | Finds the repository. |
| `github-token.ts` | Finds a token. |
| `github-rate-limit.ts` | Recognizes a rate-limit refusal and says when it lifts. |
| `forge-read.ts` | Reads Issue and pull request text under a size limit. |
| `forge-snapshot.ts` | Writes and reads the copy of a pull request and its Issue that a CI run takes. |
| `forge-facts-queries.ts` | Reads the tasks of a label with their branches and pull requests. |
| `task-pull-request-queries.ts` | Reads the pull requests that closed or mention several Issues. |
| `task-state-queries.ts` | Reads Issue states, comments and pull requests. |
| `branch-task-queries.ts` | Reads the tasks behind a checked-out branch. |
| `task-read.ts` | What reading one task needs beside the tracker. |
| `task-address.ts` | Keeps the pull request body the tracker's request returned. |
| `open-pull-requests.ts` | Reads open pull requests and their files. |
| `pull-request-comments.ts` | Posts, reads and updates pull request comments. |
| `pull-request-rest.ts` | REST comments and label history of a pull request. |
| `milestone-pull-requests.ts` | Reads what is attached to a Milestone. |
| `extract-issue.ts` | Reads the Issue a pull request body closes. |
| `strip-code.ts` | Removes or masks code blocks in a body. |

## Tracker

All are in `tracker/`.

| File | What it does |
| --- | --- |
| `tracker.ts` | The tracker contract. |
| `memory-tracker.ts` | A tracker held in memory. |
| `resolve-tracker.ts` | Builds the tracker of a named repository. |
| `tracker-conformance.ts` | The tests every tracker adapter must pass. |
| `github-issues/github-tracker.ts` | The tracker contract on GitHub Issues. |
| `github-issues/issue-assignment.ts` | Decides whether a task run assigns its Issue to the person. |
| `github-issues/task-commands.ts` | Writes a task with a person's own `gh issue` options, and removes a trial task. |
