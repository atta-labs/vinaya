# Logging — Vinaya

Summary: How the Vinaya process fulfils Dev Process logging: it writes through the Log SDK like any other loop, what it supplies, where its records go, and which record each generic event maps to.
Parent: Integration
Badges: Log SDK · OpenTelemetry · Generic mapping · Gaps named

## About Vinaya's logging

This page answers the generic [Logging](/docs/dev-process/logging) for the Vinaya process. Vinaya writes its Log through the [Log SDK](/docs/features/log/sdk), the same package any other loop uses. Every record is in the [event reference](/docs/process/events).

Vinaya's event types are fixed. Configuration says where events go and lets a team add its own [custom events](/docs/features/log/custom-events) (`logs.events`); it cannot change Vinaya's. Every part of [Vinaya Brain](/docs/features/brain) reads these records, and only these.

## What Vinaya supplies, and what it does not

| Concern | Who |
| --- | --- |
| Record names and meaning | The Log's contract, fixed |
| Where records go (`logs`) | The team, in Configuration |
| Identities and values for each record | Vinaya |
| Check results | Each run of Vinaya's 37 checks writes one `checks.ran`, and one `checks.notPassed` for each check that did not pass |
| Planning and close-out | No record of their own yet |

## Where events go

- Every record is written to the run's local copy first, by default under `<runtimeDir>/logs/`. It is then sent to the address in `logs.otlp`, if there is one.
- Never to GitHub: no Issue or pull-request comment, no CI artifact.
- Never control state: the Log never authorizes or resumes a run.
- A secret-shaped value is redacted, and a home path rewritten, before an event is written. See [Redaction and trust](/docs/features/log/redaction-and-trust).

## What every record carries

| Generic field | In the Log |
| --- | --- |
| `event_id`, `timestamp` | `vinaya.event.id`, the record's time, and `vinaya.seq` for the order |
| `run_id`, `attempt`, `correlation_id` | The trace, `vinaya.run.id`, `vinaya.attempt`, and the span the record sits in |
| `process_id`, `process_version` | `vinaya.process.name`, `vinaya.process.version`, plus the runner and the flow |
| `intent_version`, `policy_version` | `vinaya.input.brief`, `vinaya.input.objectives`, `vinaya.input.ruling`, `vinaya.input.policy`, on reviewer turns |
| `intent_id` | `vinaya.work.ref`: the task |
| `change_id`, `head_revision` | `vinaya.work.change` and `vinaya.work.commit` |
| `actor` | `vinaya.seat` |
| `source_system` | The machine (hashed), its operating system, and whether it ran in CI |
| provenance strength | `vinaya.provenance` and `vinaya.trust` |

## The mapping

| Generic family | Vinaya's record |
| --- | --- |
| `run.started / resumed / paused / cancelled` | `run.started`, `run.resumed`, `run.paused`, `run.cancelled` |
| `run.completed / failed / exhausted` | `run.ended`, `run.stopRuleMet`, `run.exited` |
| `execution.started / completed / failed` | `agent.sent`, `agent.returned`, `agent.failed` |
| `execution.usage` | `usage.recorded` |
| `change.produced / revised` | `change.saved`, `change.pushed`, `change.opened` |
| `gate.evaluated` | `checks.ran`, `checks.notPassed` |
| `evidence.completed` | `checks.read`, `checks.local`, `checks.ci` |
| `review.completed`, `review.finding_recorded` | `review.verdicts`, `review.findingsCompared` |
| `decision.recorded` | `round.ended` |
| `handoff.raised / resolved` | `person.asked`, `person.answered` |
| `human.intervened` | `person.answered`, and `command.completed` for the Operator's calls |
| `effect.committed / reconciled` | `action.verified` |
| A process's own event | A declared custom event |
| Liveness, for Mission Control | `run.alive`, after two minutes with no other record |

## Generic families without a record of their own

| Generic family | In Vinaya |
| --- | --- |
| `intent.created / amended` | No record of its own |
| `evidence.invalidated`, `review.invalidated`, `decision.invalidated` | Not written; the controller decides what is stale |
| `review.requested` | `agent.sent` for a reviewer |
| `process.version_selected` | No record of its own; the version is on every record |
| Close-out | No record of its own |

## Configuration

Set the address and any custom events under `logs` in `vinaya.config.json`. See [Log](/docs/features/log).

## What's next

```cards
- [Events](/docs/process/events) Every record and what it holds
- [Logging](/docs/dev-process/logging) The generic logging contract
- [Statistics](/docs/features/studio/dashboard-and-statistics) How the record is counted
- [Conformance](/docs/process/integration/conformance) When Vinaya conforms
```
