# Adapters — Vinaya

Summary: What the Vinaya process uses for each generic service and adapter, and the GitHub vocabulary they speak: Issues and Milestones, labels that carry single facts, nine derived statuses.
Parent: Integration
Badges: GitHub reference adapter · claude or codex · Never the forge for the Log

## About Vinaya's adapters

This page answers the generic [Adapters](/docs/dev-process/adapters) for the Vinaya process.

Vinaya names requirements and policy. Adapters perform external operations; they do not authorize them.

## How it works

```steps
### The harness authorizes
Every write to the tracker or the code host is prepared and authorized by the harness first.

### The adapter performs or observes it
The adapter makes the comment, label, branch, pull request, publication or merge, or observes that it happened.

### The harness reconciles
The result comes back and is reconciled, so an uncertain write is never taken as done.
```

## Vinaya's adapters

| Generic service or adapter | Vinaya use |
| --- | --- |
| Tracker service | GitHub Issues and Milestones; Linear and Jira are planned |
| Forge service | GitHub, for revisions, checks, branches and pull requests |
| Agent | Claude Code or Codex, set in `dispatch` and changeable per run, each signed in with its subscription |
| Reviewer | Fresh Code reviewer and Security agents |
| Evidence producer | Registered checks, CI and imported observations |
| Log | The local copy and the address in `logs`. Never GitHub. See [Delivery](/docs/features/log/delivery) |

Comments, labels, branches, pull requests and merges go through the two services, after the harness has authorized them.

## The GitHub vocabulary

- **Tracker.** Issues and Milestones. Status is derived on demand, never stored, from Issue state, branch presence, pull request state, review decision and the blocked label.
- **Labels carry single facts, never status:** tranche, tier, blocked, backlog, needs, waiver, type and vibe.
- **Nine derived statuses:** backlog, todo, in-flight, in-review, changes-requested, merged, blocked, dropped, incoherent.

## Configuration

The agent runtime is set under `dispatch`, and the Log under `logs`. See [The file and its keys](/docs/features/configuration/the-file-and-its-keys).

## What's next

```cards
- [Loader](/docs/process/integration/loader) How Vinaya is loaded
- [Adapters](/docs/dev-process/adapters) The generic services and adapters
- [Issue kinds](/docs/process/thinking/issue-kinds) Planned, backlog, vibe
- [The Operator](/docs/process/executing/the-operator) The tools that drive the forge writes
```
