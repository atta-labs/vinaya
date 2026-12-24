# Vinaya Brain — overview

Summary: Vinaya Brain learns from how your software gets made. It reads the Log of every run, shows what is happening in Mission Control and measures it in Statistics. Finding what keeps costing the team, proposing fixes and a named person approving them are planned.
Parent: Vinaya Brain
Badges: Reads the Log · Four parts · Approval planned

## About Vinaya Brain

Every run of every agent, on every machine, writes the [Log](/docs/features/log). Vinaya Brain reads that Log, shows what is happening in [Mission Control](/docs/features/studio/mission-control) and measures it in [Statistics](/docs/features/studio/dashboard-and-statistics). Working out what keeps costing the team and proposing fixes are planned.

There are two products over one Log. Vinaya Harness runs the agents. Vinaya Brain learns from what ran.

The Brain works for [Vinaya Harness](/docs/process) and for any team's own loop that writes the Log through the [Log SDK](/docs/features/log/sdk).

## The four parts

```cards
- [See: Mission Control](/docs/features/studio/mission-control) Every run in flight now: its task, stage, round and agent, and the last thing that happened.
- [Measure: Statistics](/docs/features/studio/dashboard-and-statistics) Cost per task, time per stage, rounds and bottlenecks, per agent and per check.
- [Learn: Findings](/docs/features/studio/findings) Planned. The patterns that keep costing the team: how often, what they cost, when first and last seen, and the records behind them.
- [Improve: Proposals](/docs/features/proposals) Planned. Fixes to instructions, checks, settings or roles, each with its evidence and expected effect.
```

Every answer says how much data it used and what is unknown. Answers describe what the Log recorded; they never claim that one thing caused another.

[Telemetry](/docs/features/telemetry) is the engine under Statistics: it reads what the Log stores and counts it.

## How it works

```steps
### Runs write the Log
Each run records its checks, reviews, decisions and stops as it happens. The Brain adds nothing to a run; it only reads.

### The Brain shows and measures
Mission Control follows the runs in flight. Statistics count the finished ones.

### Patterns become findings (planned)
A failure that repeats across runs becomes a finding, with what it costs and the Log records that prove it.

### A finding becomes a proposal (planned)
The Council, the Brain's agent loop, turns a finding into one proposed change.

### A named person approves (planned)
Nothing changes without that approval. A switch that lets the factory go on without it is planned too. An approved proposal is planned like any other work and goes through the same gates. Once merged, it is a new workflow version.

### The loop closes (planned)
The next runs write the Log under the new version, and the Brain measures whether the change helped.
```

```callout-note
The Council is a harness agent, not a process role. The Operator only operates; it never reads the record or proposes changes.
```

## Built today and planned

| Part | Today |
| --- | --- |
| Mission Control | Built, as a local app |
| Statistics | Built, as a local app |
| Findings | Defined, not built |
| Proposals and the Council | Defined, not built. Today a person reads the record and decides changes by hand |

## What's next

```cards
- [Mission Control](/docs/features/studio/mission-control) The live view of work in flight
- [Statistics](/docs/features/studio/dashboard-and-statistics) The measures and the questions they answer
- [Findings](/docs/features/studio/findings) Recurring patterns and their evidence
- [Proposals](/docs/features/proposals) From a pattern to an approved change
- [Log SDK](/docs/features/log/sdk) Connect your own loop to the Brain
```
