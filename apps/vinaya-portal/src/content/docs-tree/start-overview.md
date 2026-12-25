# Vinaya docs

Summary: Vinaya is a software factory. Document in, merged code out, then the factory learns from its own runs. These docs cover its two products, Vinaya Harness and Vinaya Brain.

## The software factory

The factory is Vinaya Harness and Vinaya Brain working as one line:

1. **Define** (Harness). The Planner turns a document into a plan of tasks, and an independent review checks it. See [From a document](/docs/process/guides/from-a-document) and [Thinking](/docs/process/thinking).
2. **Build** (Harness). Each task becomes a reviewed change. See [The loop](/docs/process/executing/the-loop) and [Batches](/docs/process/executing/batches).
3. **Merge** (Harness). The reviewed change lands. See [Merge](/docs/process/executing/batches#merge).
4. **Learn** (Brain). Runs are measured and recurring problems are found. See [Statistics](/docs/features/brain/statistics) and [Findings](/docs/features/brain/findings).
5. **Propose** (Brain). The Council proposes a fix to the way of working. See [Proposals](/docs/features/proposals).

Then the line iterates: an approved proposal is new work for Define.

### Stations and switches

A station is a point where the factory waits for a person or goes on alone. There are three: plan approval, merge and proposal approval. Each station gets its own switch, off by default and read from the default branch only, so a pull request cannot turn on its own switch. A switch never removes a check or a review. It only decides who acts once they are green.

Today one switch exists, the merge switch: [`factoryMode`](/docs/features/configuration/the-file-and-its-keys#factorymode).

One command takes a document through the line: `vinaya build`. It plans the document, has the plan reviewed and stops at plan approval, which always needs a person today. Once you approve, it publishes the plan and starts building it. Merging then follows the merge switch. See [From a document](/docs/process/guides/from-a-document).

```callout-note
Planned: the switches for plan approval and proposal approval, and one setting that turns every switch on.
```

## Vinaya Harness

Vinaya Harness covers Define, Build and Merge. It runs your coding agents through the workflow. Start with [Harness setup](/docs/start/get-started). The [Harness workflow](/docs/process) covers Ways of work, Thinking, Executing, Retrospecting, the agents, and the gates.

## Vinaya Brain

[Vinaya Brain](/docs/features/brain) covers Learn and Propose. It uses the Log to show work in flight in [Mission Control](/docs/features/brain/mission-control) and measure runs in [Statistics](/docs/features/brain/statistics). Commands find recurring problems and propose changes, and their screens are planned: see [Findings](/docs/features/brain/findings) and [Proposals](/docs/features/proposals). The Brain overview lists [what is built today and what is planned](/docs/features/brain#built-today-and-planned).

## The Log

The [Log](/docs/features/log) records what the Harness does and supplies the data Brain uses. See [Narration](/docs/features/log/narration), the [event contract](/docs/features/log/event-contract), and [delivery](/docs/features/log/delivery). To record events from your own workflow, start with [Log-only setup](/docs/start/log-only) and the [Log SDK](/docs/features/log/sdk).

## Configuration and reference

See [Configuration](/docs/features/configuration) for settings and trust, [CLI](/docs/start/cli) for commands, and [Dev Process](/docs/dev-process/overview) for the contract between the Harness and its workflow.
