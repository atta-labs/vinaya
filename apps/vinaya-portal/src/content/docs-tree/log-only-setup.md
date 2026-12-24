# Log-only setup

Summary: Keep your existing workflow and record its runs in the Vinaya Log.

Start with the [Log SDK guide](/docs/features/log/sdk). There are two ways in:

- **You work in Claude Code or Codex.** Run `npx vinaya-log install claude-code` or `npx vinaya-log install codex` in the project. Every session is then recorded with no code.
- **You have your own loop.** Install `@attalabs/vinaya-log-sdk` and call it where a run starts and ends, a round starts, an agent is sent or returns, and usage is known.

The SDK records the activity and your workflow continues to run it. Your runs then show in [Vinaya Brain](/docs/features/brain). Vinaya's loop does not run your workflow, and Vinaya's gates do not apply to it: they come only with the [Harness](/docs/start/get-started).

Records stay on your machine until you choose an address for them. See [Delivery](/docs/features/log/delivery), and the [event contract](/docs/features/log/event-contract) when you need the shape of a record.
