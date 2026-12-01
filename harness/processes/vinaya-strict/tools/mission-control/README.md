# Mission Control's reading

The reading turns a repository's Log into one picture of every task. It reads only the Log, never the forge. Three pure functions move a picture, and nothing else does:

- `reduceRecord(picture, event)` reads one record of the Log's OpenTelemetry model: the record as the log SDK's reader handed it (`OtelRecord`), its position in the Log, and the time it was received. This is the reading the board is built on.
- `reduce(picture, event)` reads one line of the earlier Log: the line the Log's normaliser produced for it, its position, and the time it was received. It stays until the board's sources move to records, and gives the same picture for a run it can read.
- `tick(picture, now)` lets time pass with no event arriving, and returns the tasks whose state or amber warning changed and the tasks that left the picture.

None reads a clock, the disk or the network, and none imports a Node built-in itself. The record reading takes every span, event and attribute name from the log SDK's own catalogue (`SPAN_NAMES`, `EVENT_NAMES`, `ATTRIBUTE_NAMES`), never as a copied string, and words its story with the SDK's narration. The types are in `picture.ts`, the functions in `reading.ts`.

## What a record gives the picture

A record belongs to a task by the work reference it is stamped with (its task number), or, when it carries none, by the run it belongs to: the task the run's first record named. A record of a run with neither is read past. A started run names its seats (the Developer first) and each seat's model; the reviewer roles are the seats other than the Developer.

- **A round** opens with its started record and closes with its span, which gives the round's outcome and its own wall time. Checks read, the Developer's stated confidence and the review verdicts set the round's checks, confidence and reviewers.
- **A seat** starts working with its agent's started record. Its agent span ends it: done, needs a person when the turn ended in an escalation, no word back when the turn ended with an error. A reviewer's recorded verdict is its seat's state: done when it approved, changes requested otherwise, no word back when it did not review. A seat the run listed and the round has not started is not started; a seat the run did not list is added after the listed ones, by the name it was recorded under.
- **A pause** opens with its started record and ends with its span. A recorded person asked opens a handoff, and its span ends it. The stop rules, a cancel and the run's exit set the stop and exit signals the state rules read. A decision the board shows for needs a look is the recorded word: the pause's reason, or the exit's kind and error type.
- **The pull request** is the change the records are stamped with, or the one the change opened record names.
- **Merged and closed** come only from the loop's own `change merged` and `change closed` records, which the loop writes after a run; a revert and an incident are read past. The picture never asks the forge.

A task whose run starts again on a different run (a new run of the same task) starts over: its rounds, pull request and signals are the new run's.

## Order and repeats

Order is the event's position, never the time it was received. The caller delivers events in ascending position order; the reading keeps only the highest position read, so an event at or below it is treated as already read, and a late event at a lower position is counted as repeated, not read. An event at a position already read changes nothing but the picture's repeat count, so a reconnection that sends events again gives the same picture. A line the normaliser could not read is skipped and counted, never guessed. The same events in the same position order always give the same picture.

## Which tasks it shows

By line, a task enters the picture with its first `dev_review_loop` record. Its dispatch and handoff records then add to it. Gate runs, usage observations and other families are read past, so an Issue with no loop record has no task. By record, a task enters with any record of a run that names its task. Queued tasks are not shown. A merged or closed task is shown for one hour after the loop's record of its end, then leaves the picture: a tick at or after that hour removes it, and a task already that old when it is read is not kept.

## The eight states

Every task is in exactly one state. Screens list them in this order:

1. **Needs you** — a handoff to a person is open, or the loop paused for a reason a person must answer.
2. **Presumed dead** — the last sign of life is ten minutes old or more, and no exit was recorded after it.
3. **Stopped itself** — a stop condition other than green was met, with its condition as the reason.
4. **Needs a look** — the loop paused for a reason the reading does not recognise, or its driver exited with nothing recorded that explains why. It carries the loop's last decision word for word.
5. **Running** — the last sign of life is under ten minutes old, and no exit was recorded after it.
6. **Ready to merge** — the loop ended ready: a green stop, a ready journal, or a finished driver.
7. **Merged** — the loop's own record says the pull request was merged. Nothing else competes with it, and nobody acts.
8. **Closed** — the loop's own record says the pull request was closed without merging.

A pause is an event and death is silence, so a paused loop is never presumed dead. A pause the loop answers itself, such as a driver restarting on newer code, leaves the liveness rules in charge. The reasons a person must answer, and those the loop answers itself, come from the Log narration's own table, plus the person-needed set in `picture.ts` (`PERSON_NEEDED_PAUSE_CODES`): the loop's own `developer_turn_<kind>` pause codes, written when it pauses on a Developer turn result.

## Time

The driver records a heartbeat at most every five minutes, and an open run's writer records a sign of life itself after two minutes with nothing written. Every record of a run, the sign of life included, moves its task's last sign; only a tick moves silence, so a record's arrival alone never turns a task amber or dead. At a tick, a running task silent for five minutes or more shows its amber warning. Silent for ten minutes or more, twice the heartbeat interval, with no exit recorded, it is presumed dead. Before the first tick there is no silence.

## What the picture holds for each task

- its title from the loop's start record, or none
- its state, its amber warning, its recorded reason and, for needs a look, the last decision
- its rounds: each agent's state, the Developer's stated confidence, the round's time, and each reviewer's verdict with its blocking and non-blocking finding counts and severities. A reviewer's findings are its own only when the record says which reviewer reported them, and its blocking count is its own whenever a record states it, including the per-reviewer `blockers` a verdicts read lists. Otherwise every reviewer in the round shares one mark and the round's counts.
- its seats: for each round, the seats in the order shown, each with one of not started, working, done, changes requested, needs a person, or no word back. The line reading records no seats, so its rounds hold none.
- its pull request number and the pull request's state: in review, approved by every reviewer of the newest round, merged, or closed without merging; none while the task has no pull request
- a short now-line, its last sign of life, who must act and the exact command to run
- its feed lines, in the Log narration's words, so a feed line and a terminal line about the same event say the same thing. No line carries an agent's reasoning or a finding's text. The narration reads each record only through `permittedRecord` in `reading.ts`: whole numbers, flags and words from a closed vocabulary. An escalation's class, a pause or stop reason the narration's table does not know, an error class, a role the Log does not know and any payload text are left out, so the one place the board's words differ from a terminal line is that a recorded escalation class is not printed.
- by record, the story's lines are the log SDK's own narration of a short list of records (the run's start, rounds, agents, checks read, verdicts, pauses, stop rules, exits, conflicts and the change's opening, merge and close), read only through `permittedNarratable` in `reading.ts`: whole numbers, flags, seat names of a safe shape and words from a closed vocabulary. A step's file or command, a finding's identity, severity text or place, a reason's text, an answer and a pause reason the narration's table does not know are left out, and a step is not in the story at all.
- what each feed line also holds: the source event's own stable identity (the normalised row's identity, kept internally and never sent as it is), the time it was received (`0` when the record had no readable time), whether the event is one a person has to answer (`personNeeded`, read from the same tables as the state rules), and the command as the task stood when the event was read, so an earlier line never borrows a later task command. A line already in the feed under the same identity is never added twice. The feed is bounded by the caller; it is never a full event log.
- when the current wait for a person began (`attentionSince`): the receipt time of the event that moved the task out of running. It is kept by every later event while the task keeps waiting, so a heartbeat, a repeated pause or a second handoff never restarts it; an answered wait ends it, and the next one starts at its own event. It is `null` for a running task and when that event had no readable time — never inferred from the last sign. A presumed-dead task's wait began when its silence crossed ten minutes, the line the shared clock owns.
- its tokens by role. A turn that recorded no usage stays unknown and is never counted as zero.
- its model and the machine it runs on
