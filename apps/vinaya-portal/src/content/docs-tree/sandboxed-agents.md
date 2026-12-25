# Sandboxed agents

Summary: Coding agents run with a task workspace and permissions scoped to their role.

The Developer works in a separate git worktree. The selected runtime, Claude Code or Codex, and its sandbox determine what the agent can access. A worktree separates the task's changes. Sandbox and tool permissions constrain access to files and services.

See [The loop](/docs/process/executing/the-loop) for when agents run and [Log delivery](/docs/features/log/delivery#sandboxed-agents) for how records leave a sandbox.
