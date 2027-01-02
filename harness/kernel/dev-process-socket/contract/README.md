# harness/kernel/dev-process-socket/contract

The schema every process definition satisfies (`process.schema.json`): `id`, `version`, `roles`, and exactly one of `flow` or `flows` (Flow files by key, with an optional `default_flow`). Belongs to the "Any Process, One Harness" project.

## What a process definition may say

Sequence, yes: which step runs next, what fans out, where a decision sends the run. Predicates, never: what counts as clean, whether two things are still equal, when a loop has stopped making progress, which class of problem an escalation is. A definition that absorbs conditions becomes a programming language with no type checker, debugger or tests.

A Flow step's decision names the step it examines, where each outcome routes, and a ceiling on revisions. The condition itself is code: the process registers it under the deciding step's id, and the runtime hands it to the executor.

<!-- VINAYA:CLAIM: packages/vinaya-engine/src/flow/flow-schema.ts contains:export const StepDecisionSchema = z.object({ -->
<!-- VINAYA:CLAIM: harness/kernel/loops/runtimes/engine/run-process.ts contains:decisionPredicates: { ...options.bindings.decisions }, -->

## What a process provides

A process may also declare `provides`, naming everything else it supplies. Every value is a path inside the process folder:

- `roles` — every role by name. Each declares its `doctrine`; a launched role (a folder listed in `roles`, matched by the folder's last segment) also declares its `grants` and `output_schema`; a role with its own tools folder declares `tools`.
- `checks`, `policies`, `config_section` — the module that supplies the check registry, the broker, worker-boundary, tool-grant and router policies, and the configuration section.
- `integration` — the one module that implements `ProcessIntegration` (`process-integration.ts`).

```yaml
id: sample
version: 1.0.0
flow: flow.yaml
roles:
  - roles/worker
provides:
  roles:
    worker:
      doctrine: roles/worker/doctrine.md
      grants: roles/worker/grants.yaml
      output_schema: roles/worker/output.schema.json
    planner:
      doctrine: planner/doctrine.md
      tools: planner/tools
  checks: checks.ts
  policies: policies.ts
  config_section: config-section.ts
  integration: integration.ts
```

`process-integration.ts` is the TypeScript interface the `integration` module implements. Each member is typed by the kernel slot it fills: `checks` by `installCheckRegistry`; `policies` by `createBroker`, `createWorkerBoundary`, `createTaskToolRouter` and the dev-tools host's `toolGrants`; `config` by `installConfigProvider` plus the process's configuration section; `log` by `installDefaultLogSinkFactory` and `registerDeferredLogSinkFactory`. The kernel imports no process module; a composition root imports the integration.
