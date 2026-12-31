# Vinaya Brain — overview

Summary: Vinaya Brain learns from how your software gets made. It reads the Log of every run, shows what is happening in Mission Control, measures it in Statistics, lists what keeps repeating and proposes a change for a person to decide.
Parent: Vinaya Brain
Badges: Reads the Log · Four parts · Five screens

## About Vinaya Brain

Every run of every agent, on every machine, writes the [Log](/docs/features/log). Vinaya Brain reads that Log, shows what is happening in [Mission Control](/docs/features/brain/mission-control) and measures it in [Statistics](/docs/features/brain/statistics). It lists what keeps costing the team in [Findings](/docs/features/brain/findings), and shows what investigations proposed in [Proposals](/docs/features/proposals). A fifth screen, Configuration, shows every setting of your repository in plain words; it is the one screen that also reads a file from GitHub, your public `vinaya.config.json`. The commands `vinaya findings` and `vinaya council` do the work of Learn and Propose in the terminal.

There are two products over one Log. Vinaya Harness runs the agents. Vinaya Brain learns from what ran.

The Brain works for [Vinaya Harness](/docs/process) and for any other workflow that writes the Log. A workflow always connects to the Log, through the [Log SDK](/docs/features/log/sdk), never to the Brain. What happened in a run, the Brain reads only from the Log.

## The four parts

```cards
- [See: Mission Control](/docs/features/brain/mission-control) Every run in flight now: its task, stage, round and agent, and the last thing that happened.
- [Measure: Statistics](/docs/features/brain/statistics) Ten questions about cost, time, rounds, reviews and checks, answered from the Log.
- [Learn: Findings](/docs/features/brain/findings) The patterns that keep costing the team: how often, what they cost, when first and last seen, and the runs behind them.
- [Improve: Proposals](/docs/features/proposals) One proposed change for one finding, with its evidence. A person accepts or dismisses it.
```

Every answer says how much data it used and what is unknown. Answers describe what the Log recorded; they never claim that one thing caused another.

[Telemetry](/docs/features/telemetry) is the engine under Statistics and findings: it reads what the Log stores and counts it.

## How it works

```steps
### Runs write the Log
Each run records its checks, reviews, decisions and stops as it happens. The Brain's screens add nothing to a run; they only read.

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
| Findings | Built: a screen, and the command `vinaya findings` |
| Proposals and the Council | First version built: a screen that shows the proposals, and the command `vinaya council`, for one finding at a time. Checking whether a change helped is planned |
| Configuration | Built: a screen that only reads |

Open the screens with `vinaya brain`, on your own machine or on one server for your team. See [Run Vinaya Brain](/docs/features/brain/run).

## What's next

```cards
- [Mission Control](/docs/features/brain/mission-control) The live view of work in flight
- [Statistics](/docs/features/brain/statistics) The measures and the questions they answer
- [Findings](/docs/features/brain/findings) Recurring patterns and their evidence
- [Proposals](/docs/features/proposals) From a pattern to an approved change
- [Log SDK](/docs/features/log/sdk) Connect your own loop to the Brain
```
