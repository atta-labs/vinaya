# Mission Control

Mission Control is the screen Studio opens on, at `/mission-control`. It is a live board with one row per task, and it answers one question first: does anything need you?

## What it never shows

- An agent's reasoning, or a finding's text. For findings it shows counts and severity only.
- A step's file or command, anywhere but a task's terminal lines. The board, the story, the feed and the live WebSocket never carry one.
- A value it does not know. Unknown is shown as unknown, never guessed.
- An emoji. Every icon is a line icon from one icon set.

## States

Every task is in exactly one of eight states. The board sorts them in this order:

1. **Needs you** — a loop paused for a decision only a person can make. The row shows why, how long it has waited, and the exact command to run.
2. **Presumed dead** — no sign of life for ten minutes, and no exit.
3. **Stopped itself** — the loop stopped by its own rules, or a vibe task's newest review ended stopped. The row shows the reason as a plain sentence.
4. **Needs a look** — the loop paused for a reason Studio does not recognise. The row shows the last decision, word for word, and its now-line reads the reason as the same plain sentence when one is known.
5. **Running** — the loop is working.
6. **Ready to merge** — the loop ended ready, or a vibe task's newest review ended ready.
7. **Merged** — a change merged record says the pull request was merged. Studio never asks the forge: a task is merged only when a merged record names it. A loop run that watches its pull request writes one, and the archivist's post-merge job records the merge of every task's pull request too, on its own trace joined to the task by its work reference, so a task reviewed outside a loop run and merged by a person still reaches Merged; a task with both records shows one merge, at the merge's own time.
8. **Closed** — the loop's own record says the pull request was closed without merging.

A merged or closed task stays on the board for one hour after that record, then leaves it. A later record of the same run, such as the driver's exit written just after the merge, never brings it back while Studio still remembers that run; it remembers the latest 500 runs of tasks that left the board, the oldest forgotten first. A new run of the task brings it back. A board opened more than an hour after a merge never shows that task.

## Where the picture comes from

The board is read from the Log's OpenTelemetry records: a run's records say what the loop is doing, and the board holds nothing the records do not say. A task is known by the work reference its run's records carry, and a record that names none belongs to the task its run was first seen on. A reference is a task number or an Issue qualified by the repository the record is stamped with (`owner/repo#N`); a vibe task's review run and session run carry the same qualified Issue and are one row, showing the title, reviewer models and exit its records recorded and nothing they do not. A vibe task is reviewed by separate review runs, so the newest review decides whether it is ready to merge or stopped itself: a review that ends ready after one that ended stopped makes it ready, a review that ends stopped after one that ended ready makes it stopped, and a review end delivered behind a newer one changes nothing. A merged or closed record alone adds no row: a task the board holds no other record of is not shown, and it appears, already merged or closed, once another record of it arrives. A fact no record carries is shown as unknown.

Each round shows its seats: the Developer, code review, security, and any other seat by the name it was recorded under. A seat is **not started**, **working**, **done**, **changes requested**, **needs a person** or **no word back**, as its agent's records and its review verdict say.

The pull request carries its own state: **in review**, **approved** by every reviewer of the newest round, **merged**, or **closed** without merging.

The story carries the Log's narration and the server clock's silence warnings. It carries no reasoning, no finding text and no raw attribute: a step's file or command, a finding's place and a reason's text never reach the board. A step's file or command reaches the browser only on the task's terminal lines, below.

## Silence

Silence is a state. A task that has said nothing for five minutes turns amber. At ten minutes it is presumed dead. Every record of a run, the two-minute sign of life the run writes by itself included, moves the task's last sign. Studio works silence out on its own clock, so a task can change state while no record arrives, and a record's arrival alone never turns a task amber or dead.

When the clock sees amber, the feed adds “Quiet for 5 min · last sign <time>”, with the last sign as the clock to the second in the machine's own time zone, followed by the zone's name, or “unknown”. When it sees presumed dead, the feed adds “No sign of life for 10 min · presumed dead”. Both are warning lines. Each identity comes from the task and the time it crossed that threshold. The server remembers an emitted warning after its line ages out of the feed.

## The top of the board

- **Header.** The board has no heading and no branch of its own. The page header carries, in one line, the name, the repository filter, the screens, the pause-motion switch, the live dot and the colour-scheme switch ([`studio.md`](studio.md), "Screens"). The dot is lit only when the Log itself is live; an open connection alone never lights it. Its words are its hover title and what assistive technology reads, never shown text: "live · <time>", and when the connection drops "reconnecting · <time>", the rows stay, and ages keep counting.
- **Counts bar.** Six counts, in this order: needs you, running, stopped itself, presumed dead, needs a look, ready to merge. Merged and closed tasks have no count. Only "needs you" has a bright, warning-coloured background; at zero it reads 0 with no fill. Each count is a switch: pressing it shows only the rows in that state, with a line under the pressed count, and pressing it again shows every row. The counts themselves always count every task. A count of zero is no switch: it reads 0 and cannot be pressed, and a pressed count that falls to zero lets go, so the board is never filtered down to nothing. While no task has been received and the Log has not been read in full, each count reads “—”, and assistive technology reads “running: not known”: a zero is shown only once it was counted. There is no separate strip of waiting tasks: the needs-you count and the rows themselves say who waits on you.

The page only counts and orders what the server sent: it never works a state or a silence out itself, and a change the server pushes (a task turning amber or presumed dead) moves the counts, the strip and the rows with no event and no reload.

## The row

From left to right:

- **State.** One line icon inside a round frame. Every state has the same frame — a ring in the state's colour over a faint wash of it, dashed for Presumed dead — as every seat's glyph sits in its hexagon, so the state column reads as one set. Hovering it names the state.

  | State | Icon |
  | --- | --- |
  | Running | a heartbeat on a line, a pulse in the theme's accent running along it |
  | Needs you | a person, in amber, with a slow ping going out from the frame |
  | Presumed dead | the same heartbeat in red, in the dashed frame: one last beat weakens to a flat line, then a dot runs along the flat line, left to right, again and again |
  | Stopped itself | a red octagon, the rule sign, with a bar across it |
  | Needs a look | an amber eye that glances aside and blinks |
  | Ready to merge | a green merge mark, its branch dashed because it has not joined yet, with a tick |
  | Merged | the same merge mark in the theme's fifth chart colour (purple), its branch joined, with the tick |
  | Closed | a grey closed pull request mark |

  Each icon is drawn in its state's one colour; only Running's pulse takes the accent. The drawer's head and the task page show the same icon in the same colour, with the state's name beside it. Running and Presumed dead are one drawing, alive and not, and Ready to merge and Merged are one drawing, before and after the merge. Still, each icon shows its resting drawing: Running its heartbeat with no pulse, Presumed dead the flat line, Needs you the person with no ping, Needs a look the open eye.

- **Title.** As wide as the longest title, up to a maximum width, so the rounds sit right after it. A longer title ends in an ellipsis, and hovering it shows the full title. A run with no recorded title reads "Task". Choosing the title opens the task's drawer, where the tracker link sits in the head. Underneath sit the repository's `owner/repo`, the task number, the model and the machine the newest record came from, as `owner/repo · #number · model · machine`, with the group and milestone when recorded. A model or machine the record did not name reads "model unknown" or "machine unknown". The model is the one the agent's turn recorded as its response model; for a Codex turn it is read from Codex's own session record for that turn, and a turn Codex recorded no model for has none. The machine is a short readable name taken from the record's `os.type` resource attribute (`darwin` reads `mac`, `linux` reads `linux`, `win32` reads `windows`, any other value as recorded), never the hashed `host.id`; a record with no `os.type`, such as one converted from the older event format, reads "machine unknown". Every task is named with its `owner/repo`, whether the board holds one repository or several. **Sources (n)** names how many document paths were recorded, and hovering it lists them; the row never opens inline. The list includes the paths the Issue documentation source rule classifies as repository paths or web URLs.
- **Rounds.** Columns headed R1, R2 and on, centred, three at least and one per round past that, with a broken dashed line between neighbouring columns, each holding the round's agent glyphs: the Developer, a short rule, then the reviewers stacked one above the other, so a round column stays narrow. A round the task never reached shows a dot. The rounds area is at least three rounds wide and takes all the room the other columns leave. Each round column has one fixed width, and the room after the last round stays empty up to the PR column; when there are more rounds than fit, the rounds scroll sideways together in every row, by trackpad or by the arrows that appear in the header beside the hidden rounds, while the task, PR, now and last-sign columns stay put. The table scrolls sideways as one when it is wider than the page. The board picks its layout from its own width: from 1180px the full table; from 900px a compact table, with the title capped lower, a narrower now-line and the rounds area at least two rounds wide; below 900px (a phone, a narrow window) the table becomes a list of stacked rows: the state, the task and the last sign on top; under the task the rounds, each headed with its own R1, R2 and on, scrolling sideways in that row alone, with the pull request, headed PR, fixed at their right; then the now-line. The counts bar scrolls sideways, and each feed line puts its time and task above its mark and text.
- **Pull request.** The pull request mark in a ring: dashed while there is none, dim while in review, green once every reviewer approved, purple (the theme's fifth chart colour) when merged, as the merged state icon is, and grey when closed without merging; the ring is a thin, soft border with no fill. A merged or closed row stays one hour after the time of that record (`prStateSince`, never the last sign) and then leaves the board.
- **Now-line.** Where the task stands now, in a narrow measure: a long line wraps to two rows, and the room left over falls after it.
- **Last sign.** Says what it counts, by the task's state. A running task shows the time since it last said anything. A task waiting on a person reads "waiting" and the time since the wait began. A presumed-dead task reads "silent" and the time since it last said anything. A task ready to merge reads "ready" and the time since it ended ready. A merged or closed task reads "merged" or "closed" and the time since that record. A time that is not known reads "unknown", never zero. Amber when the server flags the task amber, red when its state is presumed dead; the page never counts the silence itself.

The board follows the header's scope menu: the counts bar, the rows and the feed show only the chosen repository's tasks. Repositories are never mixed on the board. The board reads tasks the way Vinaya strict runs them, so with another workflow chosen it shows no board and says that Mission Control does not show that workflow's tasks yet.

A task's link, group, milestone and sources are shown as the run recorded them at its start, never as the task's current state.

## Agent glyphs

Each seat is drawn with its own agent icon, tinted by its state, with nothing drawn around it:

| Seat | Drawn as |
| --- | --- |
| Developer | the Developer's agent icon |
| Code review | the reviewer's agent icon |
| Security review | the security reviewer's agent icon |
| Any other seat | a plain mark, with the seat's name underneath |

Hovering a seat, and assistive technology, read the seat and its state in words, such as "Developer: working".

The icon's tint tells the state, the whole icon in one colour, accent included, with a dashed line as a second cue where a colour alone could be confused, and a text name on hover:

| State | Look |
| --- | --- |
| Not started | dim |
| Working | full ink, slow pulse |
| Done | green |
| Changes requested | red, dashed |
| Needs a person | amber |
| No word back | grey, dashed |

Only these move on the board: the working glyph and the state icons of Running, Presumed dead, Needs you and Needs a look. A pause-motion switch stops them all, and so does a reduced-motion preference.

## The feed

One live feed, shared by the whole board, with two views only: **Following** and **Attention only**. The feed shows the same tasks as the board: under the header's repository filter, and, while a count is pressed, only that state's tasks, the head then ending with the state ("LIVE · 2 tasks · running"). Choosing a line's task number narrows the feed to that task's lines, and a chip in the head names the task; choosing the number or the chip again shows every task's lines. A chosen task that leaves the feed lets go, so the feed never narrows to nothing. Its head reads "LIVE · n tasks", counting the tasks shown under the current repository filter; when the feed holds one repository only, the head names it once, "LIVE · owner/repo · n tasks". It says LIVE only while lines can still arrive (the Log live, with or without a declared limit); otherwise it opens with the standing instead, "CONNECTING", "CATCHING UP", "DISCONNECTED" or "CREDENTIAL REFUSED", and counts tasks only when it holds some. The head ends its title with the zone's name (for example "Asia/Bangkok"), the zone of every line's time. The feed opens in a drawer from the right, over the board, up to 760px wide and the window's full height; it is closed when the board opens. A terminal button at the right end of the counts bar opens and closes it, and so does the close control in the feed's own head. The feed and a task's terminal are drawn by one log component, and their toggles (the feed's views and chosen task, the terminal's failures) are one chip. When the log is 480px wide or more each line reads on one row — time, task, mark, text — with the time and task columns only as wide as their widest entry, so the words keep the rest of the row; in a narrower one the time and task sit above the mark and text. A page can also place the feed inline (`LiveFeed`). The board's table follows the room the board itself has, not the window's width.

- **A line.** Newest at the top, so a new line appears where the reader already looks. Each line carries its time (the clock to the second, in the zone the head names, or "unknown"), its task, one mark and a few plain words. The task reads `owner/repo #number` when the feed holds several repositories, and `#number` alone when it holds one, since the head names that one. The task's story supplies the Log's narration and the server clock's silence warnings. The story identity lets the page show each line once across snapshots, even when distinct lines have the same words.
- **The marks.** A chevron for starting, working and information lines, a tick for done, a cross for failed, a warning triangle for waiting, paused and blocked, and an outlined raised hand for a line a person has to answer, whatever its kind. Every mark is a line icon with a text name on hover and for assistive technology; never an emoji.
- **Following.** The default view. It keeps the newest line in view at the top as lines arrive and lets go as soon as the reader scrolls down into older lines, so a new line never pulls the reader back up. Scrolling back to the top, or choosing Following again, follows again.
- **Attention only.** Shows only the warning lines and the person-needed lines. A person-needed line also carries the next command as it was recorded for that event, and no other line shows a command.
- **Opened late.** The feed holds the recent stretch the board read. When a repository declares that it began mid-history, or a task's story is at its bound, the feed says, after its oldest line, that older lines are not shown.
- **No line to show.** The feed says why: “No story lines yet.” while the Log is live, “Nothing needs attention.” when only the Attention view is empty, and otherwise the standing, such as “Disconnected; no lines received.”
- **Never in the feed.** An agent's reasoning, a finding's text, one line per check, cost as a headline, a time axis, a raw attribute or a secret.

## The drawer

Choosing a row's title opens a drawer beside the live board. The board and drawer keep updating. The close button and Escape both close the drawer.

- **Head.** Three left-aligned lines: `owner/repo · #number · model`, the task title, and where it stands; at the right, an outlined **Open task page** button and, beside it, the close control. The number links to the recorded tracker address in a new tab and has an outward arrow when the address is a web URL without a username or password. Otherwise the number is plain text. Where it stands is the task's state and its pull request's, each as the row's icon with its name (“Running”, “In review”, “No pull request”), then “pull request <number>” when one is recorded: a link in a new tab when its recorded address is usable, plain text otherwise. A number recorded with no state shows alone. **Open task page** opens the task's own page, which holds the machine, the tranche and the rest.
- **Needs you.** When a person has to act, a box headed **NEEDS YOU · WAITING** shows the age of the current wait, the reason and the recorded command. Its note reads “Vinaya Brain only reads. Run it from a checkout of <owner/repo>; the row moves on when the loop picks it up.” The note names the task's own repository.
- **Story.** Entries are listed in the order of their recorded times, newest at the end; an entry with no recorded time keeps the place it arrived in. Each entry shows its clock time (with the zone's name on hover), a mark, the Log's words in the mark's colour, and the recorded duration when there is one. An unknown time reads “unknown”. Under the story sit the rounds table and the usage figures, so the first view holds the whole picture.
- **Rounds.** Each round shows its duration (start time on hover) and the Developer's stated confidence, with a dash when no confidence was recorded. Each reviewer has a column with its verdict mark and a few words on one line — “Approved”, the blocking count (“1 blocking”), or “Changes requested” when that count is unknown, and “Not reviewed” — with its verdict, blocking total and findings by severity on hover. A recorded reviewer seat without a verdict reads “unknown”. Shared findings have no severity counts in individual columns.
- **Usage.** Three figures side by side: the run's duration, the sum of its completed waits and any current wait, and total tokens. If a current wait has no recorded start, the total wait reads “unknown”. For a run that ended ready, the duration stops at the recorded ready time. If that time is missing, the duration reads “unknown”. A known token subtotal ends in “+” if part of the total is unknown. Missing values read “unknown”.

## The task page

Each task has its own page under the shared Studio header, at `/mission-control/task/<owner>/<repo>/<number>`. The breadcrumb reads **Mission Control / owner/repo / task number** and links back to the board with the header's repository selection. The title and state sit above a line with the repository, task number, pull request, model, machine, start time, running time and current round out of the limit. The task and pull request link to recorded addresses. A recorded pull request number with no address appears as a plain number.

The page says where its source stands, by the standings of [the live list](#the-live-list). While it holds the task and the standing is not live, the facts stay and a line above them names the standing. Without the task, it says why:

- **“Reading this task”** — connecting or catching up.
- **“Disconnected; this task was not received”** — whether the task is running is not known.
- **“This task could not be read”** — the Log refused the read credential.
- **“This task is not in what was read”** — the Log source declares a limit, so the task may exist all the same.
- **“This task is not on the board”** — the Log was read in full: the run has recorded no event yet, or the task was merged or closed more than an hour ago.

Once the page has stopped reconnecting by itself, it offers **Reconnect**.

When a task needs a person, **WAITING ON YOU** shows how long it has waited, when the wait began, the reason and the recorded command. The note reads “Vinaya Brain only reads. Run it from a checkout of <owner/repo>; this page moves on when the loop picks it up.”

The round cards sit in one row that scrolls sideways when it is wider than the page, as the board's round columns do. Each round card shows its start, length and outcome. Each seat is one row of three lines, the same height for every seat in every card so the cards line up: its glyph, name and verdict; its turn start and end, and length; and its detail — the Developer's stated confidence, or a reviewer's blocking total and findings by severity as separate counts where recorded — kept as an empty line when there is none. The seat control also names its state for assistive technology. Unreached rounds through the limit are dimmed cards as tall as the others, reading “Round N” and “Not started yet” at their centre. Choose a seat to scroll the live **Terminal** below to the first visible line for that seat and round. The jump uses the recorded turn start, or the run start if that is the only start recorded, and stops looking at the recorded turn end when available. When both start times are unknown, the jump still uses the first visible line for the seat and round. The terminal stays where it is if no line matches.

The panels beside the rounds and terminal show elapsed turn time by role and time spent waiting on you, including the current wait. They show tokens by role and round, with “unknown” for missing counts. The task's token total includes turns recorded without a round and marks a known subtotal with “+ unknown” when usage is incomplete, including when a round's usage is missing. Stated confidence is shown by round, with “not asked in round one” when there is no first-round value. The facts list the repository, machine, model, round limit and merge time. The merge entry reads “not yet, per the Log” until the loop records a merge. Every time Mission Control shows is read in the time zone of the machine Studio runs on: the server decides it where it reads the Log and serves it with the repository and task views, so the screens never choose a zone of their own, and a payload that names none reads as UTC. The Log's records keep their UTC instants.

## The terminal

A task's terminal is what `vinaya task status --follow` prints for it, read by Studio from the same records.

- **One translation.** The record reading keeps each task's terminal lines apart from its story, in record order: every step's start and finish, every stage change and every other record the Log narrates. Both the reading and the shell follower turn a record into a line through the one translation in `harness/processes/vinaya-strict/tools/record-lines.ts` (`translateRecord`), so for the same records they show the same words and the same marks. A step's words are the agent line's own wording; every other record's words are the Log's narration; a stage change reads as the follower's banner words (the round, the stage and, for a paused stage, the reason and who must act), without the stage's typical length on the shell's machine. A run's start and a cancellation print no line, as in the shell.
- **A line.** Its number in the task's terminal order, the source record's name and position in the Log, its time, its mark (working, done, failed, waiting or round), its seat (the recorded seat's title, `Agent` for a step whose seat no record names, `Loop` for the loop's own lines), its round when recorded, its words and, for a failed step, the first error line it recorded. A step's seat is its own recorded seat, else the seat of the agent it runs under.
- **A stage that stays open.** The server adds “Still in <stage> (round <n>) after <age>” at each five-minute step, using the shell follower's wording. The line points to the stage's opening record. Its time and identity come from that start and the five-minute step. Ordinary records append after checkpoints the clock has added. A stage-ending record can correct the provisional suffix through its recorded time.
- **What it never carries.** An agent's reasoning, a finding's text, a credential or the launch secret. Every text has its control characters escaped as the shell view escapes them, the repository's own folder taken out of it, and is cut at 500 characters.
- **Bounds.** A task keeps its newest 5000 terminal lines. Older lines are dropped and counted, and a reader asking from before them is told how many are left out, never answered as if complete.
- **Two places.** The same terminal opens in the drawer's fourth tab, **Terminal**, and below the rounds on the task page. The drawer keeps the newest 200 lines, with no note under them. The task page shows every line Studio serves.
- **Reading.** The terminal is drawn by the same log as the board's live feed, so the two read alike: newest line at the top, each line on one row — the time to the second in the served zone, the seat and round, a mark named on hover, the words — when the log is 720px wide or more, and the time, seat and round on their own row above the mark and words when it is narrower, so a long seat name never takes half the row. (The feed, whose task numbers are short, reads on one row from 480px.) The words include recorded step counts, such as `+4 −2` for an edit or `+4` for a create that recorded only additions. A failed step shows `exit <code> · <error line>` beneath its words when both were recorded. With only the error line recorded, it shows that line alone.
- **Filters.** One row of controls, all one height: a **seats** menu (Developer, Code review, Security review, Loop — tick one or more; the button reads "All seats", the one seat or "n seats"), a **round** menu (**All rounds** or one round), the **Failures (n)** toggle, which shows how many of the lines held here failed, and a find box for part of a file name or command. Clear the filters to see every line held here.
- **Following.** The newest line stays in view at the top while you follow. Scroll down to read earlier lines and a back-to-live button appears over the lines; nothing else marks it. Lines still arrive while you read. Scroll back to the top to follow again, or use the back-to-live button, which returns you to the top and counts the lines that arrived while you read; with none yet it reads “Back to live” alone.
- **Opening a record.** Choose a line to see its record name, seat, round, outcome and position in the Log. **Took** shows the elapsed time printed on a finished or failed step. A detail the line does not carry reads “unknown”.
- **Updates.** While open, the terminal asks for lines after the last one it read every two seconds and reads the next page immediately when more are waiting. It says when older lines were left out. It also says where its own reading stands, above the lines, or in their place when there are none: “Reading the terminal”, “This task is not in the picture Studio holds.”, “The terminal could not be read.” or “No line recorded yet.” A failed read keeps the lines already shown, says they are the last ones read, and is tried again by itself.

## How events reach the page

1. **One source per repository** is read as the repository's Log grows: its Log server's records route, or the run copies in its Log folder.
2. **One pure reading** turns the records into a picture of every task. Every page shares that one picture.
3. **A thirty-second clock** reads the picture again, so silence becomes amber and then presumed dead even when no event arrives.
4. **One WebSocket** carries the picture to the page: the whole picture when the page connects, then only the tasks that changed. It lives on `/api/mission-control/live`. The Studio server answers that upgrade itself; Next's hot-reload socket stays Next's, and the two never share a handler. A WebSocket is chosen over server-sent events because the page also sends over the same connection, and the host already owns the listener.

## The repository picture service

One server-owned service holds one shared picture per selected repository. It owns the repository's one source of OpenTelemetry records, read through the Log SDK's reader (`createReader`), and the one clock; every browser reads the same picture, so a second browser never opens the source again. It knows nothing of HTTP or React. The board is built only by the record reading: the earlier event lines are not read.

- **One source per repository.** The repository's configuration chooses it (`studio.md`, Repositories): the records route of its Log server when `logs.otlp` is set, otherwise its Log folder. A repository never reads both, and a source that cannot be read is never replaced by the other.
- **Opening a log server.** The service asks the records route (`<logs.otlp.url>/records`) for its newest position, the `vinaya-log-last-seq` header, starts at that position less a stretch (5000 records by default, never below the beginning), and pages forward 1000 records at a time with `vinaya-log-next-after` until a page brings fewer, through the Log SDK's OTLP source (`createOtlpSource`). Every request carries the read headers, resolved on the server; never the ingest headers. A start above the beginning is declared opening-limited, saying that older records are not shown: a task whose run start or early rounds come before it keeps what its records show, and the rest is unknown. A route that states no newest position or no next position cannot be opened or followed, and says so.
- **Opening a log folder.** The service lists the repository's Log folder for run copies (`<run>~<writer>~<index>.<signal>.jsonl`), reads the 50 most recently written runs, each through the Log SDK's folder source (`createFolderSource`) and its own reader, and interleaves them by recorded time without changing each run's own order. Older runs are declared opening-limited, saying how many are not shown. Every later listing adds the runs that started since, read from their start.
- **Following.** Every two seconds the service reads every source again from exactly the position each reader kept. A record already applied, by its identity, adds nothing: a record the route serves twice, a read retried after a failure, and a reopening leave the picture as it was. A read that fails after some pages succeeded applies those pages, then states the failure; the next read starts at the failed page, so nothing read is lost. Every request refuses a redirect rather than following it, so the read headers never reach another address.
- **Time.** Every record takes the time it was recorded, never later than Studio's own clock, whether it is read while opening or while following. A followed record with no readable recorded time takes the local receipt time; after a failed read, until the source is caught up again, it takes no time at all. An unreadable recorded time is unknown freshness, never a sign of life. A record recorded before a task's newest end signal (the driver's exit, the loop's stop, its ended-ready record or a pause) does not clear that signal, so a record delivered late never makes a finished or stopped task read as running, presumed dead or waiting again, and never moves the task's last sign later than its newest recorded time; a record recorded after the signal clears it. Only the thirty-second clock moves silence.
- **Bounds.** 200 feed entries and 5000 terminal lines per task, each dropping its oldest and the terminal counting what it dropped; 500 remembered runs of tasks that left the board, the oldest forgotten first; 100000 remembered record identities, 10000 tasks and 1000 rounds per task. When one of these last three runs out the source stops being read, the picture is kept, and coverage is declared capacity-limited, never live or complete.
- **Source failures.** A failure is stated for its repository alone, with its cause, and never shown as an empty board: a configuration with no usable source, a read credential with no value in the environment, a refused credential (the variable to set is named, never its value), an unreachable server or a route answering an error, and a Log folder that does not exist yet or cannot be listed (its path is never in the words). A failed opening is tried again on every read until it succeeds; a failed read while following shows the repository reconnecting and keeps its picture. Records a reader could not read, and gaps in a writer's records, are declared as coverage limits. Closing stops the clock and the reads.

## The live list

The board is a minimal live list: one row per task, built from the picture the live WebSocket carries. A row shows, left to right, the state icon, the recorded title with the task's label underneath (the repository's name and the task number, so the same task number in two repositories stays two rows) and its model, the round glyphs, the pull request icon, the one line saying what is happening, and how long ago the task last said anything. A run with no recorded title reads "Task". A value the Log does not carry reads "unknown", never zero or blank.

Rows follow the board's state order, then the repository's launch order, then the task number. The page never works a state out from events: the state, the quiet flag and the now-line come from the server, which moves silence on its own clock. Ages are the one thing the page advances itself, once a second, from its own clock.

The page always says which of these it is, and a connected socket alone never means the Log is live:

- **Connecting** — before the first picture arrives.
- **Catching up** — the Log is still being read; the rows shown are not yet the whole picture.
- **Live** — the source's last read succeeded and no limit is declared.
- **Disconnected** — the browser's socket dropped, or the Log source reconnecting, stopped or unreachable. The last rows stay, labelled; they are never replaced by an empty board.
- **Source-limited** — live, but the Log source declares a limit (for example a folder opening that left older runs out, or a server opening that began mid-history). The limits are named, and no claim is made that the list is whole.
- **Credential refused** — the Log source reported a missing or refused read credential. The protocol carries the source's own words, so this reads them for "credential", "unauthorized", "forbidden", 401 or 403.
- **Live, no task on the board** — only when the Log has been read in full, is live, declares no limit and leaves no task on the board.

When the board has no row to show, under any state, it drops the table and its head and shows the state's message centred in the room between the counts bar and the footer. It never takes a Log it has not read for an empty one:

- **Read in full, no task** — “No task is on the board.”, adding that a task appears as soon as its run records its first event and leaves one hour after it is merged or closed.
- **Every task has left** — “Every task received has left the board.”, when the page received tasks and the last of them has outlived its hour.
- **Any other standing** — the standing and that no task was received, such as “Disconnected; no tasks received.”; for a source-limited Log, that the source cannot vouch that there are none.

With a few rows the rows sit at the top and the footer stays at the window's foot.

When several repositories disagree, the worst standing is the headline, and each repository's own standing is listed under it. The header's live dot always names the standing. The board's own connection section, with its detail line, each repository's standing and the reconnect control, shows only when there is something to explain: while it reads **Live** or **Live, no task on the board** the section is absent, because the dot already says it.

## Shared components and the mock engine

The board, the drawer, the terminal and the task page live in the shared UI library, `@vinaya/ui`, and draw only what they are given: the picture, the page's clock, and where links lead (`links`: the task page's address and the terminal's reader). A page that leaves out the task page shows no "Open task page" link; one that leaves out the terminal reader shows no Terminal tab. Studio passes its live connection, its own task page and its terminal endpoint. The task page takes the task, the clock, its terminal reader, where its breadcrumb leads back to and, when the page has one, its source's standing; without a standing it says neither why a task is missing nor that its facts may be old. Studio wraps it with its endpoint and the board's chosen repository, and a landing page can pass the mock's.

Mission Control's data with no React in it — the wire format, the picture, the seats' titles and the mock engine — is its own package, `@vinaya/mission-control`, so the server, the page and the components read the same types, and no server imports a UI library.

The **mock engine** plays a made-up picture for a demo or a landing page: one repository, five tasks, each replaying its own script on its own loop of a few minutes — a task merging, one waiting for a ruling, one whose reviewers ask for changes before approving, one ready to merge, and one that stops itself at its round limit. It is a pure function of the clock, so every page asking at the same moment draws the same board, and the first render draws the picture at one fixed moment on the server and in the browser alike. Its tasks carry what a real run records: sources, a decision for the one waiting, reviewer findings by severity, stated confidence and usage, and terminal lines with the tool steps between beats. Its terminal reader returns the lines the script has written. The public site's Mission Control page shows it. `useMockMissionControl()` gives `LiveList` everything it needs. Nothing in the mock reads a Log, and a page shows it only where it says it is a demo. Studio's own demo at `/demo/mission-control` does not use it: it reads the demo Log through the live socket (see [`studio.md`](studio.md)).

## The live endpoints

- **`/api/mission-control/live`** — the WebSocket above, open only to a page holding the launch session. A host with no picture service answers one fixed greeting frame, `{"type":"hello"}`, and carries no repository data; Studio's own start registers the live endpoint below in its place.
- **`/api/mission-control/terminal?owner=<owner>&repo=<repo>&task=<n>&after=<cursor>`** — one task's terminal lines after the cursor, an HTTP `GET` behind the same launch session and the same Host and Origin checks as every other route: a request without the session is refused, and one with a foreign Host or Origin too. It answers the lines numbered after the cursor in record order, at most 500 a page, with `next` (the cursor to ask from next), `more` (whether lines after this page are already held) and `leftOut` (how many lines after the cursor the task's bound dropped). An unknown repository (found by its `owner/repo`, never a launch-order id) or task is not found, a malformed address is refused, and a host with no picture service knows no task. It reads the one shared picture service and never opens a source of its own. Terminal lines never travel on the live WebSocket.

## The live protocol

Every frame is JSON and names `"v":1`. The page rejects any other version or any unknown type.

- **Server frames.** `snapshot` carries every repository and every task and starts a new *generation*. `task` carries one whole changed task, keyed by repository and task. `status` carries a repository's connection and coverage. `keepalive` carries nothing. A `task` or `status` frame names the generation of the snapshot it follows; a page ignores one from any other generation. A page replaces tasks whole and never patches them.
- **Repository ids.** A repository is named on the wire by its `owner/repo`, the same after any restart and in any launch order, and carries no branch. Its local folder never leaves the server.
- **What a task carries.** An explicit allowlist, built field by field: number, title, the tracker address and name, group, milestone and source paths from the run's start, state (one of the eight), amber, reason, decision, pull request and its state (in review, approved, merged or closed; `null` while there is no pull request) with the time that state began (`prStateSince`: the time of the merged or closed record, `null` while it is neither), the one line saying what is happening, last sign, who acts, the command, model, the recorded machine (a bounded readable name from the record's `os.type`, `null` when unknown), the reviewer roles the policy named (at most 16), when the current wait for a person began (`attentionSince`, `null` when the task is not waiting or the time is unknown), when the current run started (`startedAt`, the run's started record's own time) and its round limit (`roundLimit`), when the task first ended ready in the run (`readyAt`, `null` while it is not ready), the total time waited on a person over the waits that have ended in the run (`waitedMs`, `0` for a new run; the open wait is not in it), a bounded story whose entries made from a span also carry the span's length (`lengthMs`, `null` for a point event), each round's outcome, checks, agents, its seats (each seat's recorded name, at most 16, with its state and its agent turn's start and end, `null` when unseen), confidence, the round's own tokens by role (at most 16 roles, from that round's agent turns only), reviewers' outcomes, blocking counts and whether each verdict's findings are the reviewer's own or shared with the round (`shared`, sent as it is recorded, never inferred from a count), finding counts, and token sums. Missing start values are `null` or an empty list. Recorded gate payloads, finding text, reasoning, loop identities, run ids, local filesystem roots, credential headers and the launch or session secret never reach the page. Display text is cut at 500 characters except for the recorded work fields, which retain their full values. A repository sends at most 10000 tasks.
- **The story.** The newest 50 entries of a task, oldest first. Each entry carries an opaque identity hashed from the source record's identity or the silence warning's identity. The hash is the same on every snapshot, replacement and reconnect. Each entry carries its time (`null` when unknown), kind, text, whether a person has to answer it (`personNeeded`, worked out by the server) and the command recorded for that event, which a later event never rewrites. The Log's narration uses permitted facts only. The clock's silence warnings use the threshold time and carry no command. The page checks each field and its bound, and drops the socket on a frame that fails.
- **Findings.** The round and each attributed reviewer carry counts by severity and by blocking, non-blocking or unclassified. The page accepts non-negative safe integer counts and up to 64 severity names per set, each up to 64 letters, digits or separators and starting with a letter.
- **Pull request address.** `prUrl` is the address from the change-opened record, or `null` when no usable address was recorded. The wire accepts HTTP and HTTPS addresses of up to 2048 characters without embedded credentials.
- **Terminal pages.** Each line carries `recordName` (up to 500 characters, empty when the Log name was empty) and `position` (a non-negative safe integer), including clock lines that refer to the stage's opening record. Cursors are at most 15 digits. A changed `revision` signals a correction to the provisional suffix.
- **The waiting age.** `attentionSince` is the time the event that opened the current wait was received, kept through heartbeats, repeated records and reconnects. Amber at five minutes and presumed dead at ten minutes belong to the server's one clock alone; a paused or stopped task is never silent, and a presumed-dead task's wait begins at the ten-minute line. The associated warning lines travel in the story with the same opaque identities across replacements and reconnects.
- **Keep-alive.** The server sends a `keepalive` every twenty seconds. It proves the socket and nothing else: it is never a sign of life of any task and never moves silence. A page that hears nothing for fifty seconds drops the socket.
- **Reconnecting.** The page keeps its last picture and the time of its last update while it reconnects, after 1, 2, 4, 8, 15 and then every 30 seconds, for at most twenty attempts; then it stops until asked again. The first frame of every connection is a fresh snapshot that replaces the page's state. A reconnect sends nothing: the session cookie is the only credential, and the launch token is never sent again.
- **Slow pages.** A page whose socket holds more than 1 MiB unsent has its frames dropped and gets a fresh snapshot once it drains; past 4 MiB it is closed and reconnects.
- **What the page may send.** One frame, `resync`, which answers with a fresh snapshot. Any other frame, or one over 256 bytes, closes the connection. Nothing a page sends runs a command.
- **`/api/mission-control/tasks`** — the minimum live task list, an HTTP `GET` answering `{"tasks":[]}` until the picture is wired in.

No endpoint stores or describes task topology: which task depends on which, and in what order they run, stay with the repository's Issues.
