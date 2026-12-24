# Vinaya Brain — overview

Summary: Vinaya Brain learns from how your software gets made. It reads the Log of every run, shows what is happening in Mission Control, measures it in Statistics, lists what keeps repeating and proposes a change for a person to decide.
Parent: Vinaya Brain
Badges: Reads the Log · Four parts · Two screens, two commands

## About Vinaya Brain

Every run of every agent, on every machine, writes the [Log](/docs/features/log). Vinaya Brain reads that Log, shows what is happening in [Mission Control](/docs/features/studio/mission-control) and measures it in [Statistics](/docs/features/studio/dashboard-and-statistics). Two commands go further: `vinaya findings` lists what keeps costing the team, and `vinaya council` looks for the cause of one finding and proposes a change.

There are two products over one Log. Vinaya Harness runs the agents. Vinaya Brain learns from what ran.

The Brain works for [Vinaya Harness](/docs/process) and for any other workflow that writes the Log. A workflow always connects to the Log, through the [Log SDK](/docs/features/log/sdk), never to the Brain. The Brain reads only the Log.

## The four parts

```cards
- [See: Mission Control](/docs/features/studio/mission-control) Every run in flight now: its task, stage, round and agent, and the last thing that happened.
- [Measure: Statistics](/docs/features/studio/dashboard-and-statistics) Ten questions about cost, time, rounds, reviews and checks, answered from the Log.
- [Learn: Findings](/docs/features/studio/findings) The patterns that keep costing the team: how often, what they cost, when first and last seen, and the runs behind them.
- [Improve: Proposals](/docs/features/proposals) One proposed change for one finding, with its evidence. A person accepts or dismisses it.
```

Every answer says how much data it used and what is unknown. Answers describe what the Log recorded; they never claim that one thing caused another.

[Telemetry](/docs/features/telemetry) is the engine under Statistics and findings: it reads what the Log stores and counts it.

## How it works

```steps
### Runs write the Log
Each run records its checks, reviews, decisions and stops as it happens. The Brain adds nothing to a run; it only reads.

### The Brain shows and measures
Mission Control follows the runs in flight. Statistics count the finished ones.

### Patterns become findings
A failure that repeats across runs becomes a finding, with what it costs and the runs that show it. No agent is involved: it is a count.

### A finding becomes a proposal
The Council starts one read-only agent on one finding. It looks for the cause, cites its evidence and proposes one change, or says that no cause was established.

### A person decides
Nothing changes without a person. An accepted proposal is planned like any other work and goes through the same gates. A switch that lets the factory go on without a person is planned.

### The loop closes (planned)
The next runs write the Log under the new version, and the Brain measures whether the change helped.
```

```callout-note
The Council belongs to Vinaya Brain. It is not a process role. The Operator only operates; it never reads the record or proposes changes.
```

## Built today and planned

| Part | Today |
| --- | --- |
| Mission Control | Built: a screen |
| Statistics | Built: a screen, and the command `vinaya stats` |
| Findings | Built: the command `vinaya findings`. The screen is planned |
| Proposals and the Council | First version built: the command `vinaya council`, for one finding at a time, with proposals kept on your machine. The screen, and checking whether a change helped, are planned |

Open the screens with `vinaya studio`, on your own machine or on one server for your team. See [Run Vinaya Brain](/docs/features/studio).

## What's next

```cards
- [Mission Control](/docs/features/studio/mission-control) The live view of work in flight
- [Statistics](/docs/features/studio/dashboard-and-statistics) The measures and the questions they answer
- [Findings](/docs/features/studio/findings) Recurring patterns and their evidence
- [Proposals](/docs/features/proposals) From a pattern to an approved change
- [Log SDK](/docs/features/log/sdk) Connect your own loop to the Brain
```
