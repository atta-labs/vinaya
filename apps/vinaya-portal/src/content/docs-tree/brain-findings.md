# Vinaya Brain: Findings

Summary: A finding is a pattern that repeats across runs, with how often it happens, what it costs and the runs behind it. You read them on a screen or with a command.

## About findings

A finding is evidence of a problem. It is not evidence of its cause. `vinaya findings` counts what the [Log](/docs/features/log) recorded and lists what keeps repeating. No agent is involved, and the same runs always give the same findings.

The Findings screen of `vinaya brain` shows them as a list or as cards, and opens each one with the runs behind it. The command below prints them in the terminal.

## List the findings

```bash
vinaya findings
```

It reads your machine's copy of the Log and, when one is set, your Log server. It changes nothing.

| Option | What it keeps |
| --- | --- |
| `--project <name>` | Runs of this project |
| `--process-version <version>` | Runs of this process version |
| `--model <model>` | Runs where any seat used this model |
| `--host <host>` | Runs started on this machine |
| `--tranche <name>` | Runs of this tranche |
| `--since <date>`, `--until <date>` | Runs started in this window |
| `--json` | Prints everything as one JSON document |
| `--all` | Prints every finding in full; without it, the text is a short list of the first ten |

## What it looks for

| Finding | Counts |
| --- | --- |
| A check that refuses tool calls | Refusals by the same check for the same reason |
| Pauses | Pauses with the same reason and cause |
| Rulings | The same kind of ruling on the same kind of pause, over several tasks |
| A check that does not pass | Check runs where it did not pass |
| A refused write | Pull request texts that a check refused |
| A kind of review finding | Rounds where the same category stays open |
| A task over its limit | Tasks with too many rounds or too many minutes |
| A severe run | Runs with a revert, an incident or a blocking finding from the security reviewer. One is enough to be listed, once there are enough runs to list any finding |

Each finding shows its count, what it is out of when that is known, the runs and tasks behind it, what it cost in rounds, stops and minutes, and when it was first and last seen.

## Honest numbers

- **A rate needs a base.** When the Log does not say what a count is out of, you see the count alone.
- **Unknown stays unknown.** A pause with no recorded cause is listed as `unknown`.
- **Too few runs give no findings.** Below the smallest number of runs, the command says so.
- **It never says that anything got better or worse.**

## Configuration

Set the limits with the `findings` key in `vinaya.config.json`. See [The file and its keys](/docs/features/configuration/the-file-and-its-keys#findings).

## What's next

```cards
- [Proposals](/docs/features/proposals) Look for the cause of a finding
- [Statistics](/docs/features/brain/statistics) The ten questions
- [Log](/docs/features/log) The record behind every finding
```
