# harness/kernel/adapters/agents

Adapters for coding agents. Belongs to the "Any Process, One Harness" project.

## Subscription limits

`subscription-limits.ts` gives the limits of a subscription as one kind of reading for both agents. It reads and returns; it saves nothing.

<!-- VINAYA:CLAIM: harness/kernel/adapters/agents/subscription-limits.ts contains:export function readClaudeLimitLine( -->
<!-- VINAYA:CLAIM: harness/kernel/adapters/agents/subscription-limits.ts contains:send({ id: 2, method: 'account/rateLimits/read' }) -->
- **Claude Code** (`readClaudeLimitLine`): from one `rate_limit_event` line of its stream, every window (`fastWeeklyPace` as one more), each part of the week, and the line's own time (`written_at`), or Vinaya's clock when the line has none; `takenAtFrom` says which.
- **Codex** (`readCodexLimits`): the installed program is asked through `codex app-server` with `initialize` and `account/rateLimits/read`. No prompt is sent and no turn of a model starts. Codex reads the person's own login; Vinaya only names its directory and passes on no API key. The program is ended after the answer, or after 19 seconds without one.

A reading holds windows (name, percentage from 0 to 100, reset time in seconds since 1970, status), parts of the week, and the time it was taken. A Codex window is named by its length: `five_hour`, `seven_day`, else its minutes. Codex gives no status and no parts of the week.

**Never kept:** an identifier of an account, a session, a line or a part of the week, and a credit balance. A part of the week and a Codex subscription carry a label instead, an HMAC of the identifier under a key the caller gives (a secret of this computer): the same identifier and key give the same label, and the label does not give the identifier back. Of a field the reader does not know it keeps the name and the type of the value, and the value only when that is a number or a boolean; not even then for a name that speaks of an id, account, session, balance or credit. A name that is no plain word is replaced by its label.

**Neither source is a published format.** A missing, changed or broken line or answer gives no reading and one of the fixed sentences of `LIMIT_REASONS`, which never holds text from either agent. No reading is ever a zero or an earlier figure in place of a missing one.

**A Claude Code reading does not say which subscription it belongs to**: the line names none, so its `subscription` is `null`.

## The capability contract

A role's `grants.yaml` declares what the role may do. It never names a vendor's tools; each adapter maps the declaration to its own built-ins. The schema is `RoleContract` in `manifest.ts`:

```yaml
role: <role name>                         # any role name a process launches
models: { claude: <id>, codex: <id> }     # the one per-vendor field: a model id names one vendor's model
capabilities:
  read_files: allow | deny
  run_commands: deny | { default?: allow, allow: [<prefix>…], deny: [<prefix>…] }
  write_files: deny | [<root>…]           # ${WORKTREE}-style placeholders allowed
  network: [<domain>…]
  web_fetch: allow | deny
  web_search: allow | deny
  subagents: allow | deny
  plan_tool: allow | deny
  view_image: allow | deny
mcp_tools: { <server>: [<tool>…] }
hooks: { background_shell, force_push, no_verify, default_branch_commit, write_scope }
sandbox: enabled
```

Command rules are vendor-neutral command prefixes:
- `"git push"` refuses `git push …`.
- A trailing `*` also matches a longer first word: `"sudo*"` refuses `sudoedit`.
- `"find ... -exec"` matches the flag anywhere after the prefix, including `--flag=value` and a short flag with its value attached.

The Claude adapter renders a rule as `Bash(<prefix>:*)`, or `Bash(<prefix>*)` for the trailing-`*` form. The Codex adapter renders a prefix rule as an execpolicy `prefix_rule`, except an allow rule of a role with a writable root: Codex runs a command such a rule matches outside its sandbox. The flag-anywhere form is not a prefix, so on Codex the generated hook enforces it alone.

`resolveRoleGrants` turns a contract into the per-vendor tables the generators read (`RoleGrants`). Those tables are derived and never written by hand. **Any built-in that no allowed capability names is denied.**

### Claude Code (`claude-code/capabilities.ts`)

| Capability | Claude built-ins it allows | Also |
|---|---|---|
| read_files | Read, Grep, Glob, LSP, Skill | |
| run_commands | Bash, KillShell, Monitor | The `allow` and `deny` rules become `Bash(…)` permissions. `default: allow` adds a bare `Bash` allow. |
| write_files | Edit, Write, NotebookEdit | The roots become the sandbox's `filesystem.allowWrite`. |
| plan_tool | TodoWrite, TaskCreate, TaskGet, TaskList, TaskUpdate | |
| subagents | Agent, Task, TaskOutput, TaskStop, Workflow | |
| web_fetch | WebFetch | |
| web_search | WebSearch | |
| view_image | (none: Read reads images) | |
| any mcp_tools | ToolSearch, which loads deferred MCP tool schemas | One `mcp__server__tool` allow per tool. |

`network` becomes the sandbox's domain allowlist.

The launch offers exactly the allowed built-ins, by name: `--tools Read,Grep,…`, and `--tools ""` when none is allowed, since a launch without the flag offers Claude's default set. A built-in the pinned catalog (`CLAUDE_BUILTINS`) does not list is therefore never offered, even though no deny rule names it. The deny rules stay. `--tools` governs built-ins only: the MCP tools of `--mcp-config` and the `StructuredOutput` tool `--json-schema` adds are offered alongside it, and `ToolSearch` (allowed with any MCP tool) loads the deferred MCP schemas.

### Codex (`codex/capabilities.ts`)

| Capability | Codex built-ins it allows | Also |
|---|---|---|
| read_files | exec_command, write_stdin | Codex reads through its shell. See below. |
| run_commands | exec_command, write_stdin | The rules become execpolicy `prefix_rule`s and hook rules. |
| write_files | apply_patch | A permission profile that reads the whole disk, writes these roots and refuses inside them the places that make git start a program. `deny` gives a `read-only` sandbox. |
| plan_tool | update_plan | |
| subagents | spawn_agent, resume_agent, wait_agent, close_agent | send_input is never granted. |
| web_fetch | web_fetch | |
| web_search | web_search | |
| view_image | view_image | |

`network` becomes the network proxy's domain list.

### Reviewers: a read-only shell

A reviewer (`read_files: allow`, `run_commands: deny`, `write_files: deny`) reads but never writes, and that holds on both vendors twice over.

1. **Sandbox.** No writable path: Claude's `allowWrite` is empty, and Codex runs `sandbox_mode = "read-only"` with no `writable_roots`. No write tool is granted: Claude Write/Edit/NotebookEdit, Codex apply_patch.
2. **Rules.** Claude has no shell at all. Codex has a shell limited to the reading-only commands, and the write-capable forms of those commands are refused (`find -exec/-execdir/-ok/-delete/-fprint*/-fls`, `git -c`, `git diff|log|show --output/--ext-diff/--textconv`, `rg --pre`). A role with no writable root may not redirect output into a file (`>`, `>>`, `N>`, `&>`, inside a subshell too), on both vendors' hooks. `2>&1` and `/dev/null` stay allowed.

The Codex reviewer keeps the shell because it mirrors how the standalone loop runs Codex reviewers, and `read_source` alone cannot show the diff or the checkout.

When a role has `read_files: allow` and `run_commands: deny`, its Codex shell may run only `CODEX_READ_ONLY_COMMANDS` (cat, head, tail, rg, grep, ls, find, wc, git diff/log/show/status; no sed, whose `w`/`e` script commands write files and run commands). `CODEX_READ_ONLY_FORBIDDEN` holds the forge, commit, install and host commands, and is always refused. The Claude side of the same role gets no shell and reads with Read/Grep/Glob. `manifest.ts` exports both lists under vendor-neutral names, `READ_ONLY_COMMANDS` and `READ_ONLY_FORBIDDEN`, for code outside the adapters, such as a trace reader telling a reading command from any other.

### Parity

`normalizedCapabilities` (`policy.ts`) and the parity test derive what a role can effectively do on each vendor from what was generated:

- **read_files**: Claude Read; Codex shell.
- **run_commands**: Claude Bash; Codex shell beyond the reading-only commands.
- **write_files**: write tools plus a writable root (and, for Codex, a `write` entry in its permission profile).
- **plan**, **view_image**, **web_fetch**, **web_search**, **subagents**.

The test requires both vendors to agree for every role and for every combination of capabilities.

Developer write grants include both `GIT_COMMON_DIR` and the realpath of Git's
exact `GIT_DIR` (`rev-parse --path-format=absolute --absolute-git-dir`). On macOS,
Codex requires the linked worktree's own metadata directory as an explicit
writable root to stage and commit. Claude receives the same exact path. Engine
v2 refreshes generated role configs after worktree creation, before its sandbox
probe; an unresolved `GIT_DIR` contributes no root. Standalone dispatch resolves
the same directory after its driver creates the worktree.
