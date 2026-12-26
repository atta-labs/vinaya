# Eval results

The [Evals page](https://vinaya.attalabs.dev/evals) shows two things together: the files in this folder, and the runs that ended since, which a script adds to one public file. Neither needs a code change.

## How a new run gets there by itself

1. An eval run ends. Its last step decides by fixed rules whether it counts, and writes one file.
2. `bun scripts/publish-evals.ts add <folder>` (from `apps/vinaya-portal`, on an up-to-date `main`) checks it with the page's own rules and adds it to `evals.json` on the `evals-data` branch, as one commit. A run that could not be sent stays in the folder and goes with the next one.
3. The site reads that file again after five minutes at the earliest, on the next visit. When the file is wrong or cannot be read, the page keeps the last good results and says from when they are. A run of a set or a case that the live site does not know yet is left out by itself, with a line in the site's log; it shows once the site is built with that set.

The branch holds data only. It was made once by hand, on 26 December 2026, with an `evals.json` without runs and two `vercel.json` files that turn Vercel off for it; the script never makes it. Writing to it takes push access to this repository; the site has no key.

To take a wrong run off the page, wherever it came from:

```bash
bun scripts/publish-evals.ts remove <run id> --reason "<why>"
```

The reason is public, and stays in the file and in the branch's history. The same id cannot come back: a corrected run gets a new one.

`--file <path>` uses a file on this computer in place of the branch, and `EVALS_DATA_URL` makes a local site read from another address. That is an http address, not a path of a file.

## Files in this folder

| To add | Add this file |
|---|---|
| A run | `runs/<id>.json` |
| A set of cases | `sets/<id>.json` |
| A kind of test ("One step", "One whole task") | An entry in `suites.json` |

The file name is the `id` inside it. `parse.ts` checks every file. A wrong file stops the build and says which file and why. A field it does not know is refused, so nothing private can slip through as an extra field. Text fields are public: read them before you add them.

## A run

One model, on one commit of Vinaya, over the cases of one set or some of them. Only a run that finished and is valid gets a file.

```json
{
  "id": "2026-12-24-basics-opus-5-6",
  "set": "basics",
  "counted": true,
  "startedAt": "2026-12-24T22:38:00+07:00",
  "model": "Claude Opus 5.6",
  "commit": null,
  "outputTokens": 39048,
  "cases": {
    "code-logic": { "tries": 1, "blocked": 1, "unfinished": 0 },
    "code-clean": { "tries": 1, "falseAlarms": 0, "unfinished": 0 }
  }
}
```

- `counted` must be `true`. Leave a stopped or invalid run out; do not mark it `false`.
- `model` is the name on the page. Spell it the same in every run: each spelling gets its own column.
- `commit` is the full commit of Vinaya, or `null` when it was not recorded. `commitNote` (optional) says what the run had on top of it. A run that is published by itself may not have one: nobody reads its text first.
- `repeats: true` (optional) marks a run that gives cases of an earlier run another try. It counts in the total that includes repeats, never in the first total.
- `outputTokens` is every token the agents wrote, or `null` when that is not known for every try.
- `raw` (optional) is `partly` or `gone` when the results of each single try are not all kept. The page says so.
- A case that did not run is left out.

The figures of a case:

| Field | When |
|---|---|
| `tries` | Always: the tries that finished |
| `unfinished` | Always: tries a fault in our own test stopped |
| `outOfTime`, `cutOff`, `notShown` | Only when there are any |
| `passed` | The set's `scoring` is `passed` |
| `blocked` | The `scoring` is `blocked` or `named`, and the case has a bug |
| `named` | The `scoring` is `named`, and the case has a bug |
| `falseAlarms` | The `scoring` is `blocked` or `named`, and the case is `clean` |

## A set

Copy the set closest to yours and change it. What is easy to miss:

- `public: true` says that everything in the file may be read by anyone. Never add a set with private checks or answers.
- `order` places the tab, the lowest first. `suite` is an `id` from `suites.json`.
- `scoring` is `passed`, `blocked` or `named`. A case's `kind` is `planted`, `real`, `clean` or `task`.
- `groups` names every heading the cases use. `sameCasesAs` replaces `groups` and `cases` when another set has the same ones.
- `casesInRepository` says whether a reader can find the cases in this repository.
- `limits` say what the set cannot show. Runs arrive by themselves, so write only what a new run cannot make false: no scores, no "better" or "worse", and a date for anything that was true once. The same goes for the `note` of a case.
- `compare` puts another set beside this one. The page counts the figures over the cases both have run.
- Never write how many cases a set has. Write `{cases}`, `{bugs}` or `{clean}` in `line` and `limits`, or `{Cases}` at the start of a sentence, and the page counts them.
- `pending` lists models still to run. Each one leaves the page when its run arrives.
- A set without a run is shown as planned. `waiting` can say what it waits for, without counting tries. It leaves the page with the first run that counts.

To change a case, make a new set: old results do not count for a changed case, and removing a case that a public run has makes the site leave that run out, and the script refuse the public file.

## Check it

```bash
bun test src/content/evals scripts/publish-evals.test.ts
```
