# Telemetry — definition

Summary: The engine under Statistics and findings. It reads the Log of each run, keeps one summary per run on your machine, and answers questions from those summaries.
Parent: Vinaya Brain
Badges: vinaya stats · One summary per run · Ten questions, plus a confidence comparison · Unknown, never zero

## About Telemetry

Telemetry reads what the [Log](/docs/features/log) holds and counts it. It needs no configuration of its own: it reads the Log where your settings say it is.

Three commands use it:

| Command | What it gives |
| --- | --- |
| `vinaya stats` | The ten answers, plus the confidence comparison |
| `vinaya findings` | What keeps repeating. See [Findings](/docs/features/brain/findings) |
| `vinaya studio` | The same answers on a screen. See [Statistics](/docs/features/brain/statistics) |

## How it works

```steps
### Collect
It reads the local copy of the Log and, when `logs.otlp` is set, the Log server. Before that, `vinaya stats` reads each run's pull request on GitHub and writes the missing pull request events to the run's record, unless you give `--local`.

### Summarize each run once
One run becomes one summary: its outcome, rounds, times, agents, tokens, cost, checks, pauses and what happened to its pull request. A finished run is read again only when new records arrive for it.

### Keep the summary
Summaries are kept in `<runtimeDir>/statistics`, outside the repository. They stay when the run's records are cleaned up.

### Answer
Each question is a count over the summaries.
```

## Collect and print the answers

```bash
vinaya stats
```

| Option or outcome | Behaviour |
| --- | --- |
| `--json` | Prints the answers as one JSON object, by question |
| `--local` | Reads only this machine's copy. Neither the Log server nor GitHub is called |
| `--sweep` | Closes the open runs that nothing ended, and writes each end to the run's record. A paused run that waits for a ruling stays open |
| `--sweep --dry-run` | Lists the runs that `--sweep` would close, and closes none |
| The server cannot be reached | One line says so. The answers come from the summaries you already have |
| The credential is refused | One line names the variable to set, never its value |
| The summaries cannot be written | The command ends with exit code 1 and names the folder |

## Questions

| Key | Question |
| --- | --- |
| `q1` | How often do runs reach green, by model? |
| `q2` | How often do reviewers ask for changes? |
| `q3` | What does a unit of work cost? |
| `q4` | Where does the time go? |
| `q5` | Does the product catch anything? |
| `q6` | Which checks fail most often? |
| `q7` | Are checks deterministic? |
| `q8` | Which findings recur? |
| `q9` | Is the instruction version the problem? |
| `q10` | What change size converges? (bands: at most 3 files, 4 to 10, 11 or more; at least 5 runs in a band) |
| `confidence` | Does stated confidence predict the review outcome? |

A unit of work is the task a run names.

## Rules

- **Unknown, never default.** A figure the records do not hold is unknown, with a reason. It is never zero.
- **A total is known only when every part of it is.** If one agent's tokens are missing, the cost of that task is unknown.
- **Every answer states its coverage:** the runs read, the runs used, and the runs left out because they had not ended or named no task.
- **Every figure names its runs**, so you can open what is behind it.
- **Counts and names only.** A summary holds no prompt, no reply and no text of a finding.

## The earlier format

`vinaya-sync` reads records that were written before the Log moved to OpenTelemetry into a cache of its own. You need it only for that older record. See [The earlier format](/docs/process/events#the-earlier-format).

## Configuration

| Key | Effect |
| --- | --- |
| `logs.otlp`, `logs.readHeaders` | The Log server to read, and its read credential (`${VAR}` filled from the environment). The config check also needs `logs.url`; see [Run Vinaya Brain](/docs/features/brain/run#configuration) |
| `logs.folder` | The local copy to read |
| `runtimeDir` | Parent of the `statistics` folder |

## What's next

```cards
- [Log](/docs/features/log) The record Telemetry reads
- [Statistics](/docs/features/brain/statistics) The answers on a screen
- [Findings](/docs/features/brain/findings) What keeps repeating
- [Events](/docs/process/events) The records behind every figure
```
