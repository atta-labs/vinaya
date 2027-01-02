# harness/kernel/tools

The tools agents and the Operator call, the servers that offer them, and the checks of who may call which. Belongs to the "Any Process, One Harness" project.

[Capabilities and contracts](../../processes/vinaya-strict/loops/dev-review/dev-review-capabilities-contracts.md) owns the agents' tools and grants. [The isolation spec](../isolation/isolation.md) says where they run.

| File | What it does |
| --- | --- |
| `tool-catalog.ts` | The contracts of the Developer and reviewer tools. |
| `role-grants.ts` | Which tools each dispatched role may call. |
| `dev-tools-server.ts` | The driver-run tool server of a dispatched agent. |
| `dev-tools-names.ts` | That server's name and the dispatch capability argument. |
| `dev-tools-registration.ts` | Registers the server in each agent's configuration. |
| `mcp-protocol.ts` | The MCP wire protocol, shared by the tool servers. |
| `json-schema-check.ts` | Checks a value against a JSON schema. |
| `fetch-documentation.ts` | The `fetch_documentation` tool. |
| `read-source.ts` | The `read_source` tool, the reviewers' way to read a required source. |
| `source-provider.ts` | Prepares a brief's required sources before a Developer turn. |
| `failed-check-log.ts` | The type of one failed check and its log tail. |
| `catalog/task-tools.ts` | The names, inputs and results of the task tools. |
| `host/broker.ts` | Refuses an effect request the caller is not allowed to make. |
| `host/seat-host.ts` | Serves exactly one named set of tools for each server launch. |
| `host/router.ts` | Picks the task tool that answers a request in free text. |
| `host/dev-tools-host.ts` | Runs the dev-tools server in the driver, on a local socket. |
| `host/dev-tools-bridge.ts` | The part inside the agent's sandbox that relays to that socket. |
| `host/dev-tools.ts` | The longest a dev-tools call may run. |
| `host/touched-path.ts` | Normalizes a path a change touched. |
