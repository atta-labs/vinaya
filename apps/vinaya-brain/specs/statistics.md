# Statistics

Status: draft

Statistics is the Brain screen that says what the Log adds up to. It answers ten questions, plus a comparison of stated confidence with the review outcome and whether the Advisor helps. Each answer is a figure, or unknown with the reason, and says how many runs it rests on.

## What it never shows

- A figure the Log does not hold. An answer the records cannot give reads "Not known", with the reason, and the foot of the board counts the reasons not known.
- A cause. Answers describe what the Log recorded; they never say one choice caused another.
- A half-counted figure. While runs are still being read, no figure shows.
- A run that has not ended, or one that names no task, plan task or phase. Both are counted as left out, never used.
- Vibe issues, the work a person and an agent do together in a chat session, among the answers. Their review runs are counted beside the coverage and stand behind none of the answers; they have a view of their own (see Vibe issues below). A run a test file wrote into the Log is left out and counted beside them. Merged work that recorded no run is in no count, and the page says so.
- The time answer's whole is each run's start to its own end, pauses and the wait for the merge included; a run the sweep closed is left out of it. Its pauses are read over the runs that paused, with their number, since most runs never pause.
- Runs that did not go green because a later run of the same task took over are named as such on the first card.

## The board

At `/statistics`. From the top:

- **Bar.** One bar under the header, which stays at the top while the page scrolls: the title, how many runs were used and since when, **Loop tasks** or **Vibe issues** (drawn only when there are vibe issues), the topics (All, Outcome, Reviews, Checks, Time and cost), the menus, and the view switch at its end: **Overview** or **List**. Up to 1200px wide the kind and the topics are menus too; up to 700px the bar has two rows, the title with the view switch and the menus side by side. The period (last 7, 30 or 90 days, or all time; 30 days by default) is a menu; a page that offers no choice says its period in words. In the Brain the header's Settings picks the one repository and the one workflow (the process: Vinaya strict, Superpowers or GSD; Vinaya strict by default); a page with no such choice, the public site's, offers no workflow choice, or shows the process as chips. Processes are never mixed: every answer counts one repository's runs of one process. A project menu is drawn only when the picture lists projects: it lists the projects named by the chosen repository's runs in the period, with "All projects" first and the default. A run's project is its recorded project names, else the row of the repository's `.vinaya/projects.md` whose path is the longest whole-folder prefix of the folder it ran in; "All projects" keeps every run, those whose project is unknown too.
- **The address.** The period, process and project are kept as the `period`, `process` and `project` search parameters, and the layout as `view`, `kind`, `topic` and `question`, each left out at its default.
- **Overview.** A panel per topic with its question, and a card per answer, three to a row when the board is over 1100px wide, two from 700px, one below; the widths are the board's own, not the screen's.
- **List.** Every question with its figure on one side, under its topic; the picked one in full beside it: the figure, its coverage and note, every bar, every reason something is not known, its table when it says more than the bars, and **Open answer**. In a window from 1024px wide each side scrolls on its own and the page stays still; what the figures rest on follows the answer in its column.
- **A card.** The question, the figure and what it counts ("Not known" when the Log cannot give it), one bar in parts, and one line built from the answer's own data. The whole card opens the answer, its question being the link, with a chevron beside it. A card with no figure draws the bar as a dashed outline.
- **About these numbers.** What was read: runs read and used, and how many were left out and why. What ran: the Vinaya releases, engines, loops and loop rules of the runs used, every version when there are three or fewer, else the first, the last and how many, with the number of runs that recorded none. Under both, how many answers from how many processes, the reasons not known (each counted once, however many runs it touches), and whether escapes (reverts and incidents) are recorded.

A run counts under a process only when its records name that workflow: a Vinaya run by its process name `vinaya`, or, in a summary kept before the name was summarized, by its process version. A Superpowers run records the process name `superpowers` and a GSD run `gsd`, so those two filters find their runs; a run with any other name, or with neither a name nor a version, counts under no process.

## Does the Advisor help?

The twelfth answer, `Q12`, stands last under the **Outcome** topic and opens at `/statistics/advisor`. It reads the questions of pauses that the runs used recorded, as [`harness/kernel/telemetry/statistics.md`](../../../harness/kernel/telemetry/statistics.md) counts them. A question of a run that has not ended is counted once the run ends.

- **Figure.** The ready answers over the questions asked. A ready answer is a ruling whose check says it holds.
- **Bars.** Questions asked, of all questions; questions not asked by reason, of those not asked; answers by outcome, of the questions asked; checks by outcome, of the checks; ready answers by what a person did, with those without a recorded decision, of the ready answers; and the Advisor's and the checking agent's sessions by agent and model, of that agent's sessions, with their time and tokens (input, its cache reads included, and output). Each bar's words say what its share is of, and the card holds every bar.
- **Nothing recorded.** A period without a question reads "Not known", with "no question to the Advisor was recorded", and draws no bar. A share of nothing is not drawn.

The answer describes and does not say whether the Advisor is good. Its time and tokens are in no other answer. The demo Log holds no record of the Advisor, so its answer says that none was recorded; the fixed copy of real answers and the demo's fixed answers were taken without this question and leave it out.

## Vibe issues

A view of their own, picked with **Vibe issues**, offered only for Vinaya strict with no project chosen and only when a vibe issue was first reviewed in the period. It has Overview and List, and no topics. An issue belongs to the period of its first review and keeps every review it had, however long before that its work started. Eight cards, `V1` to `V8`, with no page of their own: how many issues were approved, reviews per issue, how the reviews ended, the time from the first review to the merge, the reviewers' tokens, the reviewers' models, the Developer's tokens and time, and the models that did the work. `V1` to `V6` read the run each review records, `V7` and `V8` the run each ship records of the work; a work run is never counted as a review. An issue with no record of its work, or with a ship that lacks a token count, is left out of the median and said to be. A merge is joined by the Issue number a merge record names, and only the live page reads those records: elsewhere the card says so.

A review ends with both approvals, with a reviewer who did not approve or did not finish (`review_refused`), or because the review itself stopped (any other error); why it stopped is not recorded. A median of an even count is the lower of the two middle values, as everywhere on the page.

Under the cards or the list, "Not recorded yet" names what the Log does not hold of this work, with the reason: the findings, work never shipped, the number of chat sessions, failed checks, and the area changed.

## States

- **Reading** — while the Log is read, the screen holds one thing in its middle: the Brain's mark at work, the words "Reading the Log" shown as an agent shows its work (three dots, a light along the words, the seconds waited) and, once known, how many records have been read, the day they are read from and how many runs have been read. Under them the agents make small talk: a joke typed at a time, newest on top, the older two fading. The jokes carry no time or task, so none reads as a record; assistive technology does not hear them, and with motion paused or reduced one stands still. No title, view switch, filter, figure or footnote stands round it. The first read of a Log server can take over a minute; later reads come from the kept summaries.
- **Empty** — every source was read, and there is no run to answer from. It names the process and the period ("No finished Superpowers runs in the last 30 days"); for Superpowers or GSD it says that a run counts only when its run start names that workflow, not only the agent that ran it. It links to how a workflow connects to the Log.
- **Could not be read** — no source was reached. It reads "Statistics could not be read", names each source and what came of it, and says that whether there are finished runs is not known. It shows no answer and no count, and never the Empty words.
- **Partly read** — a source was not reached, and the ones that were read hold no run to answer from. It reads "No finished run in what was read", and says that the missing source may hold runs that would be counted. It shows no count either.
- **A source not reached** — a warning naming the source and what was read instead; the answers from the sources that were read stay.

On the board, the last three offer **Try again**, which reads the Log again.

## One answer opened

At `/statistics/<answer>`, where `<answer>` is `q1` to `q10`, `confidence` or `advisor`; any other is not found. It keeps the board's filters. From the top: a way back to every answer, the number and question, one sentence on what it counts, the coverage counts as tiles, then a framed table with one row per key and the runs behind the picked key. An answer that could not be read, or has no run behind it, shows the board's state in its place.

- **The table.** Each answer names its own columns. Q1's are started, green, paused, escalated, the rounds each green run took (as one bar split into round 1, round 2, and round 3 or later, with the counts) and the median time to green. Pressing a row picks it. The table lays itself out by its own width: below 700px a row becomes a block of labelled values two to a line, and a table of one value column keeps each key and its value on one line.
- **Runs behind.** The picked key's runs: each run's state (green, escalated, paused, stopped), its title, repository and work reference, process and version, rounds and time, and a link to its Mission Control task page. A run the sweep ended says so, with the sweep's reason, and is never shown as paused.

## Where the figures come from

The Brain counts nothing itself. It reads each repository's Log the way `vinaya stats` does ([`harness/kernel/telemetry/statistics.md`](../../../harness/kernel/telemetry/statistics.md)): `collectSummaries` reads the same Log source Mission Control follows (the log server's records route, or the repository's local Log folder), summarises each run once into the repository's statistics store under `<runtimeDir>/statistics`, and the twelve questions are answered by `STATISTICS_QUESTIONS` over those summaries. A finished run whose files did not change is not read again.

The translator (`presentStatisticsPicture` and `presentStatisticsDetail`, in the shared package `@vinaya/statistics-reading`; `src/server/statistics/present.ts` re-exports it) turns those answers into the picture the components draw: it filters the runs by period and process, writes every figure and every unknown reason in plain words, and lists the runs behind each key. It is a pure function of the summaries, the filters and the clock.

- **Freshness.** A repository never has two reads running at once: a request joins the running one. A finished read's age counts from its end: under 15 seconds it is served as it is, from 15 seconds to 10 minutes it is served at once while one new read runs behind it, and after that the new read is waited for. A read behind that fails keeps the last good one until it is 10 minutes old.
- **Credentials.** A Log server is read with the repository's `logs.readHeaders`, resolved on the server; a missing credential is reported by name, never by value, and never leaves the server.

## The endpoint

`/api/statistics` — an HTTP `GET` behind the launch session and the same Host and Origin checks as every route ([`brain.md`](brain.md)). Its search parameters are `repository` (an `owner/repo` of this launch), `period`, `process`, `project` (a project name; with none, all projects) and `answer`. It reads exactly one repository and one process: with no `repository` it reads the launch's first by `owner/repo`, and with no `process` Vinaya strict; the picture's filters say which it read, and the picture carries each process's run count for the chips. Without `answer` it answers the board's picture; with one, that answer opened. A repository the launch does not have reads the first too, the same rule the header follows, so the page and the header always name the same repository; an unknown answer is not found, and so is any read while the launch has no repository. Any method but `GET` or `HEAD` is refused. Every answer is JSON with `Cache-Control: no-store`.

## Shared components and data

The board, the opened answer, the states and a short list of every question (`StatisticsQuestionList`: each question under its topic with its figure, pressed to pick one) live in the shared UI library, `@vinaya/ui`, and draw only the picture they are given. Their links come from the page. A page that opens answers in place passes `onOpenAnswer` to the board and `onBack` to the opened answer instead.

Statistics' data with no React in it — the filters, the picture, the reply the endpoint sends, fixed page links, and a fixed copy of real answers — is its own package, `@vinaya/statistics`.

- **Demo.** At `/demo/statistics`, the real board on the demo Log (see [`brain.md`](brain.md)), each answer opened at `/demo/statistics/<answer>`: the same pages, endpoint, collect, answers and translation as a real repository, at the demo's endpoint, `/api/demo/statistics`. Only the Log is made up.
- **The live page.** The public site shows the board and the opened answers of Vinaya's own repository at `/live/statistics`, with the same translator. Its server has no checkout and no lasting disk, so it summarizes the runs from the Log server's records route in memory (`createLogRuns`, in `@vinaya/statistics-reading`). It covers the runs since Vinaya 0.49.0, and at most the last 30 days (`statisticsSinceMs`). A scheduled workflow asks the Statistics route ahead of visitors. The public page counts Vinaya strict runs under the projects they recorded.
- **Kept Statistics and Findings.** Each whole reading offers the all-projects Statistics board, each opened answer and both Findings periods (7 and 30 days) to the site's data cache. Each answer has one entry, which a later whole reading replaces; a reading saved within a second of the entry's last write leaves it. A new server looks in that one entry for the requested answer and can serve one read up to a day ago while a new reading and its writes finish in the background. The Statistics board and an opened answer name the age of kept figures (a kept board with no run is not served), and Findings shows when the answer was read, including the date when it was a different day for the visitor. Kept answers from the data cache are sent with `no-store`. A reading that has yet to finish or that fails saves no answers, and a site without the Log read credential serves no kept answer.
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/log-reading.ts contains:const KEEP_EVERY_MS = 5 * 60_000 -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/log-reading.ts contains:savedAt = clock() -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/log-reading.ts contains:reading.position >= reading.head -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/log-reading.ts contains:reading.head = end = Number(stated) -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/log-reading.ts contains:!reading.hasBufferedRecords() -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/log-reading.ts contains:!reading.lostBufferedRecords() -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/log-reading.ts contains:opened && (!recovering || isWhole(successor)) -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/log-reading.ts contains:const KEPT_MS = 24 * 60 * 60_000 -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/log-reading.ts contains:clock() - parsed.readAt <= KEPT_MS -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/log-reading.ts contains:if (!env[READ_TOKEN_VARIABLE]) return 'not-configured' -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/log-reading.ts contains:const kept = await waitForRefresh(loadKept()) -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/app/api/live/mission-control/route.ts contains:'cache-control': 'no-store' -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/app/api/live/status/route.ts contains:await liveReading().picture() -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/app/api/live/terminal/route.ts contains:await liveReading().terminal(Number(task), Number(after)) -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/app/live/_components/live-picture.tsx contains:held.current = holdRead(held.current, result) -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/standing.ts contains:held.picture.readAt > result.readAt ? held.picture : result -->
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/standing.ts contains:return { picture, failure: null, failures: 0 } -->
- **Kept Mission Control.** A server instance keeps the whole Mission Control picture, including its reading time, in the site's data cache when a reading reaches the end of the Log and has no records waiting behind a missing writer sequence. The end a reading must reach is the end the Log had when that read began: what arrives later is read by the next refresh, from where the reading stopped. It waits five minutes after a successful save before saving another. A server that has yet to read the Log can serve a readable picture up to a day old with `no-store` while its own reading and any save finish in the background. Serving a kept picture requires the Log read credential. The cache lookup and the Log read share the route's 25-second wait. A Log read that finishes first can answer immediately, and a cache miss or error leaves the route waiting for the Log. Status and terminal always ask the reading itself. When the page receives a picture read earlier than the one on screen, it keeps the newer picture and counts the reply as a successful read.
- **Mission Control after a quiet time.** The CDN treats a current picture as fresh for two seconds and can serve it for a further day while it asks the server for a new one. A picture returned while a refresh is slow or has failed keeps the short ten-second window after those two seconds. The page calls a picture live while the Log was read less than 15 seconds ago, counted on the server's clock, which the page asks for so that a visitor's own clock does not change the age. An older one, from a server that says it is following the Log, makes the board say it is catching up and the header show “being updated” with the picture's age, so a copy the CDN hands out while it asks for a new one never reads as live once it is that old. If the pictures stay old for 45 seconds after the visitor first sees an old one, the page says it is offline. A picture from a server that says it is not following the Log stays as read until it is 45 seconds old, then the page says it is offline.
- **The snapshot.** A copy of the real answers from Vinaya's own Log, taken with the same translator: every period and process picture, and every answer opened over the last 30 days with the first five runs behind each key. The public site's Statistics page shows it. It is generated, never written by hand, and says the date it was taken.
