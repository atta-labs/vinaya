# Software factory — definition

Summary: Vinaya is a software factory. Document in, merged code out, then the factory learns from its own runs. Vinaya Harness and Vinaya Brain are its two products.
Badges: Five stages · Three stations · One command

## The five stages

The factory is Vinaya Harness and Vinaya Brain working as one line:

1. **Define** (Harness). The Planner turns a document into a plan of tasks, and an independent review checks it. See [From a document](/docs/process/guides/from-a-document) and [Thinking](/docs/process/thinking).
2. **Build** (Harness). Each task becomes a reviewed change. See [The loop](/docs/process/executing/the-loop) and [Batches](/docs/process/executing/batches).
3. **Merge** (Harness). The reviewed change lands. See [Merge](/docs/process/executing/batches#merge).
4. **Learn** (Brain). Runs are measured and recurring problems are found. See [Statistics](/docs/features/brain/statistics) and [Findings](/docs/features/brain/findings).
5. **Propose** (Brain). The Council proposes a fix to the way of working. See [Proposals](/docs/features/proposals).

Then the line iterates: an approved proposal is new work for Define.

## Stations and switches

A station is a point where the factory waits for a person or goes on alone. There are three: plan approval, merge and proposal approval. Each station gets its own switch, off by default and read from the default branch only, so a pull request cannot turn on its own switch. A switch never removes a check or a review. It only decides who acts once they are green.

Today one switch exists, the merge switch: [`factoryMode`](/docs/features/configuration/the-file-and-its-keys#factorymode).

```callout-note
Planned: the switches for plan approval and proposal approval, and one setting that turns every switch on.
```

## One command

One command takes a document through the line: `vinaya build`. It plans the document, has the plan reviewed and stops at plan approval, which always needs a person today. Once you approve, it publishes the plan and starts building it. Merging then follows the merge switch. See [From a document](/docs/process/guides/from-a-document).

## What you can use now

- **The command.** `vinaya build` is new. Its first half has run on a real document: plan, review, stop for approval. A full run from a document to merged code has not happened yet.
- **The merge switch.** The `factoryMode` key. The [key's page](/docs/features/configuration/the-file-and-its-keys#factorymode) says what it does, on and off.
- **Findings and proposals.** Two screens of `vinaya brain`, and two commands, `vinaya findings` and `vinaya council`. See [what is built today and what is planned](/docs/features/brain#built-today-and-planned).

## What's next

```cards
- [From a document](/docs/process/guides/from-a-document) The command, step by step
- [Vinaya Harness](/docs/process) The workflow behind Define, Build and Merge
- [Vinaya Brain](/docs/features/brain) What learns and proposes
- [Merge](/docs/process/executing/batches#merge) How the merge switch works
```
