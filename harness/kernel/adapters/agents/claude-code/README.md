# harness/kernel/adapters/agents/claude-code

What is specific to running a role on Claude Code: its tool table, configuration, sandbox, login and output reading. The launch itself is in the review loop's `dispatch.ts`. Belongs to the "Any Process, One Harness" project.

[The isolation spec](../../../isolation/isolation.md) owns how each agent is confined; [the capability contract](../README.md#the-capability-contract) says how grants map to built-ins.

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

## Another vendor

The transcript readers here serve token reports for Claude Code. [A third agent vendor](../../README.md#a-third-agent-vendor) lists what a new one must provide and where vendors are registered: the names in `AGENT_VENDOR_NAMES` and the launch entries in `VENDOR_TABLE`.
