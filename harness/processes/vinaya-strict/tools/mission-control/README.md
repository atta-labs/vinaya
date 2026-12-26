# Mission Control's reading

The reading turns a repository's Log into one picture of every task. It reads only the Log, never the forge. Two pure functions move a picture, and nothing else does:

- `reduceRecord(picture, event)` reads one record of the Log's OpenTelemetry model: the record as the log SDK's reader handed it (`OtelRecord`), its position in the Log, and the time it was received. This is the reading the board is built on; the earlier event lines are not read.
- `tick(picture, now)` lets time pass with no event arriving, adds still-in terminal lines and silence warnings, and returns the changed tasks and the tasks that left the picture.

None reads a clock, the disk or the network, and none imports a Node built-in itself. The record reading takes every span, event and attribute name from the log SDK's own catalogue (`SPAN_NAMES`, `EVENT_NAMES`, `ATTRIBUTE_NAMES`), never as a copied string, and words its story with the SDK's narration. The types are in `picture.ts`, the functions in `reading.ts`.

## What a record gives the picture

A record belongs to a task by the work reference it is stamped with, or, when it carries none, by the run it belongs to: the task the run's first record named. A work reference is a bare task number (`#12` or `12`) or an Issue qualified by its repository (`owner/repo#12`); a qualified reference counts only when its repository is the repository stamped on the record itself, and a reference of another repository or a malformed one names no task. A vibe task is written on separate traces, its session and each of its review runs, all stamped with the same qualified Issue, so they read as one task: the title, the reviewer models and the recorded exit come from the review run's own records (its start, end and exit), the pull request and the merge from the session's forge records. A start of either run joins the task and never begins it over, so a review started after a merge on the session's trace leaves one merged row, which leaves the board an hour after the merge record like any other. A record of a run with neither is read past. A started run names its seats (the Developer first) and each seat's model; the reviewer roles are the seats other than the Developer.

- **A round** opens with its started record and closes with its span, which gives the round's outcome and its own wall time. Checks read, the Developer's stated confidence and the review verdicts set the round's checks, confidence and reviewers.
- **A seat** starts working with its agent's started record. Its agent span ends it: done, needs a person when the turn ended in an escalation, no word back when the turn ended with an error. A reviewer's recorded verdict is its seat's state: done when it approved, changes requested otherwise, no word back when it did not review. A seat the run listed and the round has not started is not started; a seat the run did not list is added after the listed ones, by the name it was recorded under.
- **A pause** opens with its started record and ends with its span. A recorded person asked opens a handoff, and its span ends it. The stop rules, a cancel and the run's exit set the stop and exit signals the state rules read. A loop run's stop is cleared only by a started round. A decision the board shows for needs a look is the recorded word: the pause's reason, or the exit's kind and error type.
- **A vibe review's end** — the run span of a vibe-stamped run — replaces what an earlier review's end set, since a review writes no round: the newest review decides. Ready sets the ended-ready signal and clears the stop; stopped sets the stop and clears ended-ready. Like the other end signals it is a watermark, so a review end recorded before the newest end of the task and delivered after it changes nothing.
- **The pull request** is the change the records are stamped with, or the one the change opened record names. Its web address comes from that opening record alone and is `null` when absent.
- **Merged and closed** come only from `change merged` and `change closed` records: the loop's own, which the loop writes after a run, and, for a merge, the one the archivist's post-merge job records for every task's pull request, on its own trace and joined to the task by its work reference, stamped with the merge's own time; a revert and an incident are read past. The picture never asks the forge. A merged or closed task leaves the picture an hour after that record, and the picture keeps its runs, up to the latest `LEFT_RUNS_KEPT` (500) runs of tasks that left, the oldest dropped first: a later record of the same run, such as the exit written just after the merge or the run's start read after its end, is read past, so the task never comes back as ready. A new run of the task, on its own trace, comes back.

A task whose run starts again on a different run (a new run of the same task) starts over: its rounds, pull request and signals are the new run's.

## Order and repeats

Order is the event's position, never the time it was received. The caller delivers events in ascending position order; the reading keeps only the highest position read, so an event at or below it is treated as already read, and a late event at a lower position is counted as repeated, not read. An event at a position already read changes nothing but the picture's repeat count, so a reconnection that sends events again gives the same picture. A record the log SDK's reader could not read never reaches the reading; its caller counts and declares it. The same events in the same position order always give the same picture.

## Which tasks it shows

By line, a task enters the picture with its first `dev_review_loop` record. Its dispatch and handoff records then add to it. Gate runs, usage observations and other families are read past, so an Issue with no loop record has no task. By record, a task enters with any record of a run that names its task, except in two cases, where the row would have no title, no rounds and no pull request. The picture holds such a task off the board (`held`), with everything read of it:

- **An end record alone.** The task joins the board, already merged or closed, when another record of it arrives, since the Log may hand over the end written by another writer of the run before the run's start. A held end leaves an hour after its record like any other.
- **An agent session's own records alone.** These are the records the Claude Code and Codex hooks write under their own names (`claude-code`, `codex`): the session's start and end, its agents' turns and steps, the commit it saved. A session marked with a task keeps the mark after the task is merged, so these records say that a chat goes on, not that the task does. The task joins the board, with everything held so far, at the first record any other writer makes of it: a run's start or any other record of a review or loop run, its pull request opened, merged or closed. From then on the session's records are read into the row as usual. The picture holds the newest `HELD_SESSION_TASKS_KEPT` (100) such tasks by last sign. A held task is in no list, count or change the reading returns.

The second case has a cost. A reader that opens on the newest part of the Log may miss a live vibe task's review and pull request records because they are older than that part. Such a task stays off the board, though its session is at work, until a new record of another writer arrives.

The end record of a task on the board is read as usual. Queued tasks are not shown. A merged or closed task is shown for one hour after the loop's record of its end, then leaves the picture: a tick at or after that hour removes it, and a task already that old when it is read is not kept.

## The eight states

Every task is in exactly one state. Screens list them in this order:

1. **Needs you** — a handoff to a person is open, or the loop paused for a reason a person must answer.
2. **Presumed dead** — the last sign of life is ten minutes old or more, and no exit was recorded after it.
3. **Stopped itself** — a stop condition other than green was met, with its condition as the reason; for a vibe task, its newest review ended stopped.
4. **Needs a look** — the loop paused for a reason the reading does not recognise, or its driver exited with nothing recorded that explains why. It carries the loop's last decision word for word.
5. **Running** — the last sign of life is under ten minutes old, and no exit was recorded after it.
6. **Ready to merge** — the loop ended ready: a green stop, a ready journal, or a finished driver; for a vibe task, its newest review ended ready.
7. **Merged** — the loop's own record says the pull request was merged. Nothing else competes with it, and nobody acts.
8. **Closed** — the loop's own record says the pull request was closed without merging.

A pause is an event and death is silence, so a paused loop is never presumed dead. A pause the loop answers itself, such as a driver restarting on newer code, leaves the liveness rules in charge. The reasons a person must answer, and those the loop answers itself, come from the Log narration's own table, plus the person-needed set in `picture.ts` (`PERSON_NEEDED_PAUSE_CODES`): the loop's own `developer_turn_<kind>` pause codes, written when it pauses on a Developer turn result.

A pause recorded with the cause `forge-rate-limit` is one the loop answers itself, whatever reason code it names: GitHub's request limit is used up, and the run goes on once GitHub resets it. Such a task stays running under the liveness rules above, its line says so, and the stop for a person that a decided pause records just before it does not hold it: that stop's line leaves the story when the pause is read. The task's terminal lines are the shell follower's and keep it. A pause with no cause or another one is read by its reason code.

## Time

The driver records a heartbeat at most every five minutes, and an open run's writer records a sign of life itself after two minutes with nothing written. Every record of a run, the sign of life included, moves its task's last sign; only a tick moves silence, so a record's arrival alone never turns a task amber or dead. At a tick, a running task silent for five minutes or more shows its amber warning. Silent for ten minutes or more, twice the heartbeat interval, with no exit recorded, it is presumed dead. Before the first tick there is no silence.

When a tick observes amber or presumed dead, the feed gets one warning at that state's threshold. Its identity comes from the task and the threshold time. The reading remembers emitted thresholds even after the feed drops their lines. While a stage stays open, the tick makes each elapsed five-minute step available as a provisional terminal line, using the shell follower's words. Its identity comes from the opening record and the step. When a stage changes or ends, the reading keeps the steps through the record's time in a cursor range. A correction to a provisional suffix changes the terminal revision, and a terminal page expands only the lines it serves.

## What the picture holds for each task

- its title from the loop's start record, or none
- its tracker address, tracker name, group, milestone and documentation source paths from the run's start record. Missing values are null and missing paths form an empty list. A new run's start supplies its own values.
- its state, its amber warning, its recorded reason and, for needs a look, the last decision
- its rounds: each agent's state, the Developer's stated confidence, the round's time, and finding counts by severity and by blocking, non-blocking or unclassified. When the verdicts record includes finding seats, each reviewer counts only findings that name that seat. Unnamed findings count toward the round. Older verdicts without the seat list keep the previous attribution, with the round's counts assigned to a lone reviewer or shared by multiple reviewers.
- its seats: for each round, the seats in the order shown, each with one of not started, working, done, changes requested, needs a person, or no word back.
- its pull request number, recorded address (`prUrl`), and the pull request's state: in review, approved by every reviewer of the newest round, merged, or closed without merging
- when the pull request state began (`prStateSince`): the time of the loop's merged or closed record, and none while the pull request is neither merged nor closed. A later record of any other kind never moves it
- a short now-line, its last sign of life, who must act and the exact command to run
- its story lines, in the Log narration's words, so a story line and a terminal line about the same record say the same thing. No line carries an agent's reasoning or a finding's text. The story's lines are the log SDK's own narration of a short list of records (the run's start, rounds, agents, checks read, verdicts, pauses, stop rules, exits, conflicts and the change's opening, merge and close), read only through `permittedNarratable` in `reading.ts`: whole numbers, flags, seat names of a safe shape and words from a closed vocabulary. A step's file or command, a finding's identity, severity text or place, a reason's text, an answer and a pause reason the narration's table does not know are left out, and a step is not in the story at all.
- what each feed line also holds: its stable identity (the Log SDK's record identity for a recorded line), the record's position and receipt time (`0` when the record had no readable time), whether the event is one a person has to answer (`personNeeded`), and the command as the task stood when the event was read. A silence warning has no Log position or command. The browser gets a hash of the identity. The feed keeps the newest 200 entries.
- its terminal lines, each with an append cursor, source record name and Log position. A still-in line points to the stage's opening record. The terminal keeps its newest 5000 lines, including still-in lines, and counts the ones it dropped.
- when the current wait for a person began (`attentionSince`): the receipt time of the event that moved the task out of running. It is kept by every later event while the task keeps waiting, so a heartbeat, a repeated pause or a second handoff never restarts it; an answered wait ends it, and the next one starts at its own event. It is `null` for a running task and when that event had no readable time — never inferred from the last sign. A presumed-dead task's wait began when its silence crossed ten minutes, the line the shared clock owns.
- its tokens by role, and each round's own tokens by role, summed from that round's agent spans only (a span naming no round counts in the task's totals alone). A turn that recorded no usage stays unknown and is never counted as zero; a record read again at a position already read adds nothing.
- when the current run started (`startedAt`: the run's started record's own time, never the time the reading first saw the task) and its round limit (`roundLimit`, from the started record's round-limit attribute). Both are `null` when the record carries none, and a new run's start replaces them.
- when the task ended ready (`readyAt`): the time of the record that first turned the ended-ready signal from false to true. A later record repeating the signal never moves it; it is `null` while the task is not ready and is cleared by a new run.
- each seat's agent turn: its start (the agent's started record) and its end (the agent span's end). A turn still running has a start and no end; a seat never seen has neither (`null`).
- each story line's length (`lengthMs`): for a line made from an ended span, its start to its end; `null` for a point event or a span whose times are unreadable.
- the total time waited on a person (`waitedMs`): the sum, over every wait that ended in the current run, of the wait's start to the record that ended it. The wait still open is not in it, and a new run starts it at zero.
- its model and the machine it runs on
