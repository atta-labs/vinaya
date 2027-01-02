# harness/kernel/adapters/agents/codex

What is specific to running a role on Codex: its tool table, configuration, sandbox, login and output reading. The launch itself is in the review loop's `dispatch.ts`. Belongs to the "Any Process, One Harness" project.

[The isolation spec](../../../isolation/isolation.md) owns how each agent is confined; [the capability contract](../README.md#the-capability-contract) says how grants map to built-ins.

| File | What it does |
| --- | --- |
| `auth.ts` | Copies the person's Codex login into the generated `CODEX_HOME` of a run, and checks it. |
| `capabilities.ts` | Which Codex built-ins each capability turns on, and the commands of a reading-only shell. |
| `config.ts` | Generates a role's Codex configuration and permission profile, without credential variables. |
| `hooks-plugin.ts` | Builds and installs the local plugin through which Codex loads the command hooks. |
| `loop-narration-codex.ts` | Translates one Codex `--json` event into the same plain actions. |
| `sandbox.ts` | Builds Codex's sandbox configuration, decides whether a role can be confined, and reads the sandbox probe. |

## Another vendor

A new vendor supplies its own counterpart of the tool table, configuration, sandbox, login and output reading here. [A third agent vendor](../../README.md#a-third-agent-vendor) lists what a new one must provide and where vendors are registered: the names in `AGENT_VENDOR_NAMES` and the launch entries in `VENDOR_TABLE`.
