# Mission Control

Mission Control is Studio's landing screen. It is a live board with one row per task, and it answers one question first: does anything need you?

## What it never shows

- An agent's reasoning, or a finding's text. For findings it shows counts and severity only.
- A step's file or command, anywhere but a task's terminal lines. The board, the story, the feed and the live WebSocket never carry one.
- A value it does not know. Unknown is shown as unknown, never guessed.
- An emoji. Every icon is a line icon from one icon set.

## States

Every task is in exactly one of eight states. The board sorts them in this order:

1. **Needs you** — a loop paused for a decision only a person can make. The row shows why, how long it has waited, and the exact command to run.
2. **Presumed dead** — no sign of life for ten minutes, and no exit.
3. **Stopped itself** — the loop stopped by its own rules. The row shows the reason as a plain sentence.
4. **Needs a look** — the loop paused for a reason Studio does not recognise. The row shows the last decision, word for word, and its now-line reads the reason as the same plain sentence when one is known.
5. **Running** — the loop is working.
6. **Ready to merge** — the loop ended ready.
7. **Merged** — the loop's own record says the pull request was merged. Studio never asks the forge: a task is merged only when the loop wrote that record.
8. **Closed** — the loop's own record says the pull request was closed without merging.

A merged or closed task stays on the board for one hour after that record, then leaves it.

## Where the picture comes from

The board is read from the Log's OpenTelemetry records: a run's records say what the loop is doing, and the board holds nothing the records do not say. A task is known by the work reference its run's records carry, and a record that names none belongs to the task its run was first seen on. A fact no record carries is shown as unknown.

Each round shows its seats: the Developer, code review, security, and any other seat by the name it was recorded under. A seat is **not started**, **working**, **done**, **changes requested**, **needs a person** or **no word back**, as its agent's records and its review verdict say.

The pull request carries its own state: **in review**, **approved** by every reviewer of the newest round, **merged**, or **closed** without merging.

The story carries the Log's narration and the server clock's silence warnings. It carries no reasoning, no finding text and no raw attribute: a step's file or command, a finding's place and a reason's text never reach the board. A step's file or command reaches the browser only on the task's terminal lines, below.

## Silence

Silence is a state. A task that has said nothing for five minutes turns amber. At ten minutes it is presumed dead. Every record of a run, the two-minute sign of life the run writes by itself included, moves the task's last sign. Studio works silence out on its own clock, so a task can change state while no record arrives, and a record's arrival alone never turns a task amber or dead.

When the clock sees amber, the feed adds “Quiet for 5 min · last sign <time>”, with the last sign in UTC to the second or “unknown”. When it sees presumed dead, the feed adds “No sign of life for 10 min · presumed dead”. Both are warning lines. Each identity comes from the task and the time it crossed that threshold. The server remembers an emitted warning after its line ages out of the feed.

## The top of the board

- **Header.** The board's own line carries the repository and the pause-motion switch, with no heading and no branch. The live dot and the time of the last update sit in the page header, beside the repository filter ([`studio.md`](studio.md), "Screens"). The dot is lit only when the Log itself is live; an open connection alone never lights it. When the connection drops the header reads "reconnecting · last update" with that time, the rows stay, and ages keep counting.
- **Counts bar.** Six counts, in this order: need you, running, stopped itself, presumed dead, needs a look, ready to merge. Merged and closed tasks have no count. Only "need you" has a bright background; at zero it reads 0 in grey.
- **Waiting on you.** A strip of chips that appears only when a task needs a person: a ruling owed, presumed dead, or stopped itself. There is one chip per such task, oldest wait first, with unknown waits after known ones (then repository launch order, then task number). A chip carries the task's `owner/repo` and label, the recorded reason as a plain sentence (for example "stopped: round limit"; a code with no fixed sentence reads as recorded, and a missing one reads "reason not recorded") and how long it has waited, read from the time the wait began, never from the last sign; an unknown start reads "unknown". A task that needs a look has a count and no chip. Choosing a chip focuses that task's row; it runs nothing.

The page only counts and orders what the server sent: it never works a state or a silence out itself, and a change the server pushes (a task turning amber or presumed dead) moves the counts, the strip and the rows with no event and no reload.

## The row

From left to right:

- **State.** One line icon. Hovering it names the state.

  | State | Icon |
  | --- | --- |
  | Running | three animated dots |
  | Needs you | an outlined raised hand |
  | Presumed dead | a crossed-out signal |
  | Stopped itself | a stop square |
  | Needs a look | a question mark |
  | Ready to merge | a ticked circle |

- **Title.** As wide as the longest title, up to a maximum. A longer title ends in an ellipsis, and hovering it shows the full title. A run with no recorded title reads "Task". Choosing the title opens the task's drawer, where the tracker link sits in the head. Underneath sit the repository's `owner/repo`, the task number, the model and the machine the newest record came from, as `owner/repo · #number · model · machine`, with the group and milestone when recorded. A model or machine the record did not name reads "model unknown" or "machine unknown". The model is the one the agent's turn recorded as its response model; for a Codex turn it is read from Codex's own session record for that turn, and a turn Codex recorded no model for has none. The machine is a short readable name taken from the record's `os.type` resource attribute (`darwin` reads `mac`, `linux` reads `linux`, `win32` reads `windows`, any other value as recorded), never the hashed `host.id`; a record with no `os.type`, such as one converted from the older event format, reads "machine unknown". Every task is named with its `owner/repo`, whether the board holds one repository or several. A **Sources (n)** control lists recorded document paths as text when opened. The list includes the paths the Issue documentation source rule classifies as repository paths or web URLs.
- **Rounds.** Columns headed R1, R2 and on, each shown as agent glyphs. Three fit by default; more scroll sideways with the newest round in view, and the state icon and title stay where they are.
- **Pull request.** Dim while in review, lit once every reviewer approved, ticked when merged and crossed when closed without merging. A merged or closed row stays one hour after the time of that record (`prStateSince`, never the last sign) and then leaves the board.
- **Now-line.** Where the task stands now.
- **Last sign.** Says what it counts, by the task's state. A running task shows the time since it last said anything. A task waiting on a person reads "waiting" and the time since the wait began. A presumed-dead task reads "silent" and the time since it last said anything. A task ready to merge reads "ready" and the time since it ended ready. A merged or closed task reads "merged" or "closed" and the time since that record. A time that is not known reads "unknown", never zero. Amber when the server flags the task amber, red when its state is presumed dead; the page never counts the silence itself.

The board follows the header's repository filter: with one repository chosen, the counts bar, the waiting chips, the rows and the feed show only that repository's tasks, and with all repositories they show every task.

A task's link, group, milestone and sources are shown as the run recorded them at its start, never as the task's current state.

## Agent glyphs

Each seat is drawn with its own agent icon, and its state is drawn around the icon:

| Seat | Drawn as |
| --- | --- |
| Developer | the Developer's agent icon |
| Code review | the reviewer's agent icon |
| Security | the security reviewer's agent icon |
| Any other seat | a plain mark, with the seat's name underneath |

Hovering a seat, and assistive technology, read the seat and its state in words, such as "Developer: working".

Colour and the ring around the icon tell the state, and each state also has its own shape (ring weight, dashing, fill, a strike-through or a raised badge) and a text name on hover, so none depends on colour alone:

| State | Look |
| --- | --- |
| Not started | dim thin ring |
| Working | bright ring, slow pulse |
| Done | solid green fill |
| Changes requested | red, dashed ring |
| Needs a person | amber fill with a raised badge |
| No word back | grey dotted ring, struck through |

Only two things move on the board: the working glyph and the running dots. A pause-motion switch stops them both, and so does a reduced-motion preference.

## The feed

One live feed, shared by the whole board, with two views only: **Following** and **Attention only**. Its head reads "LIVE · n tasks", counting the tasks shown under the current repository filter.

- **A line.** Newest at the bottom. Each line carries its time (UTC, to the second, or "unknown"), its task (the repository's `owner/repo` and task number), one mark and a few plain words. The task's story supplies the Log's narration and the server clock's silence warnings. The story identity lets the page show each line once across snapshots, even when distinct lines have the same words.
- **The marks.** A chevron for starting, working and information lines, a tick for done, a cross for failed, a warning triangle for waiting, paused and blocked, and an outlined raised hand for a line a person has to answer, whatever its kind. Every mark is a line icon with a text name on hover and for assistive technology; never an emoji.
- **Following.** The default view. It keeps the newest line in view as lines arrive and lets go as soon as the reader scrolls up, so a new line never pulls the reader back down. Scrolling to the end, or choosing Following again, follows again.
- **Attention only.** Shows only the warning lines and the person-needed lines. A person-needed line also carries the next command as it was recorded for that event, and no other line shows a command.
- **Opened late.** The feed holds the recent stretch the board read. When a repository declares that it began mid-history, or a task's story is at its bound, the feed says that older lines are not shown.
- **Never in the feed.** An agent's reasoning, a finding's text, one line per check, cost as a headline, a time axis, a raw attribute or a secret.

## The drawer

Choosing a row's title opens a drawer beside the live board. The board and drawer keep updating. The close button and Escape both close the drawer.

- **Head.** The repository's `owner/repo`, the task number, model, machine, the tranche when recorded, and the task title. The number links to the recorded tracker address in a new tab and has an outward arrow when the address is a web URL without a username or password. Otherwise the number is plain text. **Open task page** opens the task's own page.
- **Needs you.** When a person has to act, a box headed **NEEDS YOU · WAITING** shows the age of the current wait, the reason and the recorded command. Its note reads “Vinaya Brain only reads. Run it from a checkout of <owner/repo>; the row moves on when the loop picks it up.” The note names the task's own repository.
- **Story.** Each entry shows its time in UTC, a mark, the Log's words and the recorded duration. An unknown time or duration reads “unknown”.
- **Rounds.** Each round shows its time, duration and the Developer's stated confidence, with a dash when no confidence was recorded. Each reviewer has a column for its own verdict, severity counts and separate blocking total. A recorded reviewer seat without a verdict reads “unknown”. Shared findings have no severity counts in individual columns.
- **Usage.** Shows the run's duration, the sum of its completed waits and any current wait, and total tokens. If a current wait has no recorded start, the total wait reads “unknown”. For a run that ended ready, the duration stops at the recorded ready time. If that time is missing, the duration reads “unknown”. A known token subtotal ends in “+” if part of the total is unknown. Missing values read “unknown”.
- **Foot.** “Counts and severity only. Vinaya Brain never shows a finding's text or an agent's reasoning.”

## The task page

Each task has its own page under the shared Studio header. The breadcrumb reads **Mission Control / owner/repo / task number** and links back to the board with the header's repository selection. The title and state sit above a line with the repository, task number, pull request, model, machine, start time, running time and current round out of the limit. The task and pull request link to recorded addresses. A recorded pull request number with no address appears as a plain number.

When a task needs a person, **WAITING ON YOU** shows how long it has waited, when the wait began, the reason and the recorded command. The note reads “Vinaya Brain only reads. Run it from a checkout of <owner/repo>; this page moves on when the loop picks it up.”

Each round card shows its start, length and outcome. Each seat shows its glyph, turn start and end, and length. The seat control also names its state for assistive technology. The Developer's turn includes its stated confidence. Reviewer verdicts show the blocking total and findings by severity as separate counts where recorded. Unreached rounds through the limit are dimmed and read “not started · only if sent back”. Choose a seat to scroll the live **Terminal** below to the first visible line for that seat and round. The jump uses the recorded turn start, or the run start if that is the only start recorded, and stops looking at the recorded turn end when available. When both start times are unknown, the jump still uses the first visible line for the seat and round. The terminal stays where it is if no line matches.

The panels beside the rounds and terminal show elapsed turn time by role and time spent waiting on you, including the current wait. They show tokens by role and round, with “unknown” for missing counts. The task's token total includes turns recorded without a round and marks a known subtotal with “+ unknown” when usage is incomplete, including when a round's usage is missing. Stated confidence is shown by round, with “not asked in round one” when there is no first-round value. The facts list the repository, machine, model, round limit and merge time. The merge entry reads “not yet, per the Log” until the loop records a merge. Times are shown in UTC.

## The terminal

A task's terminal is what `vinaya task status --follow` prints for it, read by Studio from the same records.

- **One translation.** The record reading keeps each task's terminal lines apart from its story, in record order: every step's start and finish, every stage change and every other record the Log narrates. Both the reading and the shell follower turn a record into a line through the one translation in `harness/processes/vinaya-strict/tools/record-lines.ts` (`translateRecord`), so for the same records they show the same words and the same marks. A step's words are the agent line's own wording; every other record's words are the Log's narration; a stage change reads as the follower's banner words (the round, the stage and, for a paused stage, the reason and who must act), without the stage's typical length on the shell's machine. A run's start and a cancellation print no line, as in the shell.
- **A line.** Its number in the task's terminal order, the source record's name and position in the Log, its time, its mark (working, done, failed, waiting or round), its seat (the recorded seat's title, `Agent` for a step whose seat no record names, `Loop` for the loop's own lines), its round when recorded, its words and, for a failed step, the first error line it recorded. A step's seat is its own recorded seat, else the seat of the agent it runs under.
- **A stage that stays open.** The server adds “Still in <stage> (round <n>) after <age>” at each five-minute step, using the shell follower's wording. The line points to the stage's opening record. Its time and identity come from that start and the five-minute step. Ordinary records append after checkpoints the clock has added. A stage-ending record can correct the provisional suffix through its recorded time.
- **What it never carries.** An agent's reasoning, a finding's text, a credential or the launch secret. Every text has its control characters escaped as the shell view escapes them, the repository's own folder taken out of it, and is cut at 500 characters.
- **Bounds.** A task keeps its newest 5000 terminal lines. Older lines are dropped and counted, and a reader asking from before them is told how many are left out, never answered as if complete.
- **Two places.** The same terminal opens in the drawer's fourth tab, **Terminal**, and below the rounds on the task page. The drawer keeps the newest 200 lines and reads “last 200 lines · all on the task page” at the foot. The task page shows every line Studio serves.
- **Reading.** Both places show the oldest lines at the top, with the time in UTC to the second, a mark named on hover, the seat, the round and the words. The words include recorded step counts, such as `+4 −2` for an edit or `+4` for a create that recorded only additions. A failed step shows `exit <code> · <error line>` beneath its words when both were recorded. With only the error line recorded, it shows that line alone.
- **Filters.** Pick one or more seats (Developer, Code review, Security or Loop), choose a round or **All**, turn on **Failures only**, or type part of a file name or command into the find box. The failures toggle shows how many of the lines held here failed. Clear the filters to see every line held here.
- **Following.** The newest line stays in view while you follow. Scroll up to read earlier lines and the terminal says “Not following · you scrolled up”. Lines still arrive while you read. Scroll to the newest line to follow again, or use the back-to-live button, which counts the new lines and returns you to the end.
- **Opening a record.** Choose a line to see its record name, seat, round, outcome and position in the Log. **Took** shows the elapsed time printed on a finished or failed step. A detail the line does not carry reads “unknown”.
- **Updates.** While open, the terminal asks for lines after the last one it read every two seconds and reads the next page immediately when more are waiting. It says when older lines were left out, when the task is missing or when a read failed. A failed read keeps the lines already shown.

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
- **Bounds.** 200 feed entries and 5000 terminal lines per task, each dropping its oldest and the terminal counting what it dropped; 100000 remembered record identities, 10000 tasks and 1000 rounds per task. When one of these last three runs out the source stops being read, the picture is kept, and coverage is declared capacity-limited, never live or complete.
- **Source failures.** A failure is stated for its repository alone, with its cause, and never shown as an empty board: a configuration with no usable source, a read credential with no value in the environment, a refused credential (the variable to set is named, never its value), an unreachable server or a route answering an error, and a Log folder that does not exist yet or cannot be listed (its path is never in the words). A failed opening is tried again on every read until it succeeds; a failed read while following shows the repository reconnecting and keeps its picture. Records a reader could not read, and gaps in a writer's records, are declared as coverage limits. Closing stops the clock and the reads.

## The live list

The landing screen is a minimal live list: one row per task, built from the picture the live WebSocket carries. A row shows, left to right, the state icon, the recorded title with the task's label underneath (the repository's name and the task number, so the same task number in two repositories stays two rows) and its model, the round glyphs, the pull request icon, the one line saying what is happening, and how long ago the task last said anything. A run with no recorded title reads "Task". A value the Log does not carry reads "unknown", never zero or blank.

Rows follow the board's state order, then the repository's launch order, then the task number. The page never works a state out from events: the state, the quiet flag and the now-line come from the server, which moves silence on its own clock. Ages are the one thing the page advances itself, once a second, from its own clock.

The page always says which of these it is, and a connected socket alone never means the Log is live:

- **Connecting** — before the first picture arrives.
- **Catching up** — the Log is still being read; the rows shown are not yet the whole picture.
- **Live** — the source's last read succeeded and no limit is declared.
- **Disconnected** — the browser's socket dropped, or the Log source reconnecting, stopped or unreachable. The last rows stay, labelled; they are never replaced by an empty board.
- **Source-limited** — live, but the Log source declares a limit (for example a folder opening that left older runs out, or a server opening that began mid-history). The limits are named, and no claim is made that the list is whole.
- **Credential refused** — the Log source reported a missing or refused read credential. The protocol carries the source's own words, so this reads them for "credential", "unauthorized", "forbidden", 401 or 403.
- **Live, no tasks** — only when the Log has been read in full, is live, declares no limit and holds no tasks.

When several repositories disagree, the worst standing is the headline, and each repository's own standing is listed under it.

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
