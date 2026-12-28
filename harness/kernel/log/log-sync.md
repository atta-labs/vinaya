# Reading the Vinaya Log — sources, the cache and the dataset

Status: draft

The Vinaya Log is written one line per event (`log.md`). Reading it back — to answer questions about how work went — is a separate path with its own contracts, all in `harness/kernel/log/sync/`: a **source** that pages stored lines out of wherever the log was delivered, one **normaliser** that turns each line into a dataset row or a quarantine record, a **cache** that holds the rows between reads, and a **dataset** that a query reads. Every one of them is pure policy (`surface.md` "The rule"); the effects that open a folder, call a server or open a database file live in `apps/cli/src/lib`.

The sender's queue contract, `LogStore` (`harness/kernel/log/store.ts` — append, read a page, acknowledge), is a different thing and stays separate: it is how events leave a process, not how a reader gathers them.

## The normalised row

`normalizeStoredLine(raw, origin)` (`normalize.ts`) turns one stored line into **exactly one** of:

- a **row** (`DatasetRow`, `row.ts`) — the line validated under a schema version this build knows (`1`, `2`, `3` or `4`);
- a **quarantine record** (`QuarantineRecord`) — the line names a schema version this build does not know, or fails validation under the one it names, or is not JSON at all. It holds the reason, the raw text with the same redaction every read applies (a secret in a line that failed validation never reaches a cache), the identity when one can be read, the schema version when one can be read, and the sha256 of the raw text. It produces no row.

Validation, version handling and redaction are `classifyStoredLine`'s (`store.ts`), called with an empty home directory; the normaliser only maps its three outcomes (`ok` to a row, `unknown_version` and `invalid` to quarantine). There is no second validator.

A row carries, as columns:

| Column | From | Present in |
| --- | --- | --- |
| `identity` | `meta.event_id`; for schema 1, `<run_id>:<seq>` | every schema |
| `schema`, `kind`, `event` | the line | every schema |
| `time` | `meta.ts` | every schema |
| `runId`, `seq` | `meta.run_id`, `meta.seq` | every schema |
| `workRef` | `meta.work.ref` | schema 3 and 4 |
| `actor` | `meta.actor_id` | schema 2, 3 and 4 |
| `cliVersion`, `doctrine`, `host`, `repo` | `meta.vinaya`, `meta.doctrine`, `meta.host`, `meta.repo` | every schema |
| `flowId`, `flowVersion` | `meta.flow.id`, `meta.flow.version` | schema 3 and 4 |
| `provenance` | `meta.provenance` | schema 2, 3 and 4 |
| `trust` | see "The low-trust rule" | — |
| `issue`, `pr`, `round`, `commit`, `role`, `objectivesVersion` | `subject.issue`, `.pr`, `.round`, `.sha`, `.role`, `.objectives_version` | every schema |

and, beside the columns:

- `header` — the line's `meta` and `subject` exactly as validated, so a header field with no column (lineage, input versions, runtime, the rest of `work`) is never lost;
- `payload` — every field of the event outside `meta`, `subject`, `kind` and `event`: the family body, as JSON;
- `contentHash` — the sha256 of the line as the read boundary serialises it after redaction (`classifyStoredLine`'s `postLine`), so the same event read from two places hashes the same;
- `origin` — the source id and the line's position in it.

The `doctrine` column holds `meta.doctrine` as the sender's sink recorded it through the `doctrineIdentity` dependency of `harness/kernel/log/log-sink.ts` — `doctrine@<id>` from a source checkout under the process's rule, the package version otherwise.

`kind` and `event` are plain text and the body is untyped JSON. Nothing on this path switches over the family or the event name, so a family added later — a consumer's own declared `custom` events included — is stored and read back without a code change here. The same holds for an event a family adds or stops recording: a `gate` `summary` (a check run's counts, failing check names and total time) and the single `effect` `verified` line a forge write records become rows like any other, their fields in `payload`.

**Identity is the event's, never its position.** Two sources can hold the same event — a folder and the server it was forwarded to — so a row's position in its source is provenance (`origin`), never part of its identity or its hash.

## The unknown rule

Schema `4` retains its process and runner objects in the validated `header`;
these identities add no dataset columns. The sync tests use current-schema
fixture lines when exercising arrival order and trailing cursors.

A field a line's schema never had reads as **unknown**, never as a default. A schema 1 line has no `event_id`, no actor, no work reference, no flow and no provenance; a schema 2 line has no work reference and no flow. Each such column is `null` **and** named in the row's `unknown` map with the reason (`a schema 1 header has no actor_id`). A column not named in `unknown` carries the line's own value — `null` included, when the writer recorded that it had nothing to say (a schema 3 line whose caller named no work reference). A subject field the line simply omits (`pr`, `round`, `sha`, `objectives_version` are optional in every schema) reads `null` and is not unknown.

Nothing is defaulted to `0`, `''` or `false`.

`Measured<T>` (`measured.ts`) is the same rule for an answer: `{ known: true, value }` or `{ known: false, reason }`. A question the log cannot answer — because a field is unknown, a gap covers the period, or a line is quarantined — returns the reason rather than a number that looks measured.

## The low-trust rule

A row written by a CLI older than `0.33.0` (`LOW_TRUST_BELOW_VERSION`, `row.ts`), or by a line whose `meta.vinaya` is not a readable version, has `trust: 'low'` whatever its header declares: attribution before that version was not recorded reliably. Versions compare numerically by major, minor and patch; a pre-release of `0.33.0` counts as below it (`isLowTrustVersion`). Every other row's `trust` is the provenance its header declares — `parent_attributed`, `env_correlated`, `self_reported` or `unavailable`. A schema 1 row from a version at or above the threshold declares no provenance, so its `trust` is unknown.

## The three contracts

All three are types in `harness/kernel/log/sync/contracts.ts`, which the log client's folder and server sources (`harness/kernel/log/client/`) import directly; the contracts are pure policy, and each source is the one place that does its own I/O.

**Source** (`LogSource`) — where stored lines come from, a log folder or a log server. `id` is stable across runs for the same place and keys everything stored about it. `readPage(cursor, limit)` returns at most `limit` lines, each with its opaque position, the cursor to resume from (`null` when nothing followed), and every **gap** the source knows it cannot fill: a stretch rotated away, expired from a server's retention, or rejected on receipt, with its bounds and — as a `Measured` count — how many lines it lost. A gap is reported, never skipped silently. Reading never writes to the source.

**Cache** (`LogCache`) — where normalised rows live between reads. `put` is idempotent by identity:

- a new identity is inserted;
- the same identity with the same `contentHash` is a duplicate and adds nothing;
- the same identity with a different `contentHash` keeps the **first** row, adds no second row, and records one **edit** (`RowEdit`: the kept hash, the offered hash, where it was read) per distinct offered content.

A quarantine record is keyed by the hash of its raw text. The cache also stores each source's cursor and every recorded gap, recording the same gap twice keeps one, and every one of them reads back exactly as written.

**Dataset** (`Dataset`) — what a query reads: every row exactly once, ordered by `time` then `identity`; every gap, in the order recorded; every quarantined line, in the order first stored. The ordering is fixed so two backends holding the same content give identical answers.

## The shared cache contract

The cache's behaviours are written once, as a list of cases (`cacheContractCases`, `cache-contract.ts`) that throw on the first broken expectation and import no test framework. Every backend's own test runs every case against a fresh instance of that backend. `createMemoryCache` (`memory-cache.ts`) is the in-memory backend — no I/O, no clock — that passes them and that every reader is tested against; a durable backend passes the same list.

## The durable cache

`createSqliteCache` (`harness/kernel/log/client/log-cache-sqlite.ts`) is the `LogCache` a real `sync` run and the Brain hold between reads: a `node:sqlite` database file, `cache.sqlite`, inside a directory the caller gives, passing the same shared cache contract above.

**Lazy load.** `node:sqlite` is loaded with `createRequire`, inside `createSqliteCache` itself — the one place in the CLI that ever loads it. No other file imports it, so a command that never opens a cache pays nothing for it, a Node below the CLI's own floor still runs every other command, and the module's one-time experimental warning prints to standard error exactly where Node puts it — never silenced.

**Schema version.** The file's own `PRAGMA user_version` names the schema it was written under. Opening a file written by a newer version than this build knows refuses outright, naming the file and both versions. An older (including a brand-new, still-`0`) version runs every migration step between it and the build's current version inside one transaction before anything else touches the file — so a cache that outlives a release still opens, and a migration never loses a row.

**Transaction per page.** A write transaction opens lazily on the cache's first `put`/`recordGap` since its last commit, and commits only when `setCursor` is called (or the cache is closed) — mirroring `syncSource`'s own call shape (`put`/`recordGap` per line of a page, `setCursor` once after the run's pages are stored). A process killed before the next `setCursor` leaves the database at the previous commit; the next `syncSource` run resumes from the cursor that was actually stored and safely replays the lost span, since `put` is idempotent by identity.

**Locking.** `PRAGMA busy_timeout` makes a second process's write wait for the first to finish rather than racing it; past that wait it fails with a message naming the file, never silently overwriting. `journal_mode = WAL` lets a reader proceed from the last committed snapshot while a writer holds the lock.

**Refusal.** A directory that does not exist or cannot be written, and a file that is not a SQLite database, both fail with a message naming the path and leave whatever was there untouched.

**Indexed columns.** The rows table carries indexes on `kind`+`event`, `runId`, `workRef` and `time` — the columns a question reads by — and a row's `payload` reads back as parsed JSON, never a string.

## The server source

`createServerLogSource` (`harness/kernel/log/client/log-sync-server-source.ts`) is the `LogSource` that reads a log server over its wire contract (`apps/log-server/specs/server.md` § 5): the read route (`GET events?after=&limit=`, paged by `seq`, bounded at 1000 lines a request — the server's own maximum), the stats route (the server's head position and stored event count) and the rejected route (why lines were refused). It takes `fetch` itself, the destination's events URL and the raw `logs.readHeaders` as constructor arguments — never a resolved destination — so a fake `fetch` proves every behaviour with no network. On the wire, an empty page's response header repeats the `after` that was asked for (§ 5); the source translates that into this contract's own `next: null` ("nothing followed", above) rather than passing the repeated position through, so a caller that stops on `next === null` actually stops.

**Credential.** The read credential is `logs.readHeaders`, always separate from the ingest credential (`logs.headers`): the server refuses the ingest token on a read route (§ 5), and this source's dependencies hold no code path that could reach it. A `${VAR}` reference unset in this process's environment is caught before any request leaves it; a server-reported `401` on any route is the same case. Either way the failure names the `${VAR}` to set and never the resolved value.

**What the server retains.** `retention()` reads the stats route and states the server's head (`last_seq`) and stored event count as a `Measured<number>` pair, plus the gap between them: rows are never deleted on this server (`apps/log-server/specs/server.md` § 4), so a stored count below the head is a gap, never a deletion.

**Look-back.** `lookback(cursor, span)` reads the `span` positions immediately before `cursor` with the same read route, by computing its own start position (`cursor - span`, clamped at zero) rather than a second route. `readPage` and `lookback` together report every row read so far on the instance, so a run's own cost is visible against the server's daily read allowance (`apps/log-server/specs/server.md` § 2).

**Lost events.** `rejected()` reads the rejected route and reports its reasons and counts as a diagnostic. A server with no rejected route (a `404`, predating this route) is reported `available: false`, never as zero lost events.

**Failure.** A page, a look-back, a retention read or a rejected read each fail with a reason naming one of: a refused credential, an unreachable server, a timeout, or a server error — never losing the caller's position, so a retry resumes from the same cursor.

## The folder source

`createFolderLogSource` (`harness/kernel/log/client/log-sync-folder-source.ts`) is the `LogSource` that reads a log folder's own layout — `<folder>/<owner>-<repo>/<work>.ndjson`, rotated once at 8 MiB into a single overwritten `<work>.1.ndjson` slot (`log-sink.ts`). It is scoped to one repository: the directory it lists is the same one `outboxPathFor` (imported from the sink, never re-derived) already names for that repository, so a sibling repository's own files sharing the same folder root are never opened, listed or touched.

**The stream.** Each `.ndjson` file directly inside that one directory, apart from a `.1.ndjson` rotation slot, is a stream, named by its file's own basename — the work reference the sink used, or the literal `none` for work with no tracker item, read like any other. A stream appearing or disappearing between runs is discovered fresh on every `readPage` call; nothing is cached between calls beyond the cursor below.

**The cursor.** Opaque JSON: a map from stream name to the byte offset read so far into what is, at rest, the LIVE file, and a sha256 fingerprint of that live file's own first complete line. The fingerprint is what tells a rotation from a truncation once the same byte offset can name different bytes: a live file smaller than the recorded offset, or one whose first line no longer hashes to the recorded fingerprint, has rotated.

**Complete lines only.** The sink's append writes a line and its trailing newline in one write, but a reader can still observe a half-written one while the writer is mid-write. A line with no `\n` yet — always the last bytes read — is never returned as a line and never quarantined; the cursor stops short of it, so the next run reads it once it is whole.

**Rotation, followed.** Once a rotation is detected, the source reads the rotated slot from the recorded offset onward — *if* the slot's own first-line fingerprint still matches what was recorded, proving the slot holds that same generation's unread tail — then continues into the new live file from its own start. A slot that no longer matches (overwritten by a second rotation before this reader reached it) or does not exist at all (a bare truncation, not a rotation the sink performed) is a **retention gap**: a `SourceGap` naming the stream and the offset it trailed off at as its lower bound, no upper bound and no count — the overwritten bytes are gone, and only the sink itself could have counted them at the moment of rotation. Reading still continues into whatever is live now; the loss is reported, never fatal.

The slot's own unread tail is drained in full in that one `readPage` call, never split across a page boundary and resumed later — the one exception to a page's own `limit`, so a single call can return more than `limit` lines when a rotation is mid-drain. The slot is bounded (the live file it was rotated from never exceeded `OUTBOX_MAX_BYTES`, 8 MiB), so the read itself is still bounded; the alternative — resuming a partial slot drain on a later call — would need a third cursor state tracking "mid-slot," which a page the size of a whole rotation generation already makes unnecessary.

**Look-back.** `lookback(cursor, span)` — this source's own extension over the `LogSource` contract, mirroring the server source's identically-named method above — re-reads, independently of the stored cursor, the last `span` complete lines of each stream the cursor already knows, with their CURRENT on-disk content: an edited line comes back edited, and a stream whose live file has vanished returns nothing for the identities the cache holds inside that span, rather than inventing an empty record or throwing. It never advances or mutates the cursor; it is a side read, not a resumption point.

**Refusal.** Every file this source opens — a live file, a rotated slot — is opened `O_NOFOLLOW`, so a symlink is refused atomically rather than raced against a separate `lstat`; the open descriptor is then confirmed a regular file before anything is read. The same open also carries `O_NONBLOCK`, so a FIFO planted at a stream's path is skipped rather than hanging the open call indefinitely waiting for a writer — the same pairing the sink's own append open uses. Neither check throws: a symlinked, FIFO or other non-regular entry is simply excluded from the stream listing, or, for a rotated slot, treated as a missing slot — a retention gap, not a crash. This source never writes, renames or deletes anything in the folder it reads.

<!-- VINAYA:CLAIM: harness/kernel/log/client/log-sync-folder-source.ts contains:export function createFolderLogSource(deps: FolderSourceDeps): FolderLogSource { -->
<!-- VINAYA:CLAIM: harness/kernel/log/client/log-sync-folder-source.ts contains:lookback(cursor: SourceCursor | null, span: number): Promise<SourcePage> -->

## Following a Log live

A source answers "what is stored after this cursor?" once. A **follower** (`LogFollower`, `harness/kernel/log/client/log-follow.ts`) keeps answering it: `follow(from, sink)` hands its caller each stored line of one repository's Log as it arrives, after the position `from` (the matching source's own cursor, `null` for the beginning), in position order, each as the source's own `SourceLine` — its raw text and its position. Nothing reads a line's contents beyond its position: turning lines into facts is the reader's job. The returned handle gives the cursor to resume from (after every line handed over so far), `stop()`, and `done`. Every state the follower enters — `connecting`, `live`, `catching-up`, `waiting-to-reconnect`, `stopped` — is reported to the sink in order, a wait with its reason and length, and `stopped` is always the last. The two implementations share this one interface, so a caller treats a log server and a log folder alike, and each carries the same `id` as its matching source.

**The server follower.** `createServerLogFollower` takes the destination's events URL, the raw `logs.readHeaders` and the environment that resolves them, the WebSocket constructor and `fetch` — every effect injected, nothing read from configuration. It opens the live route (`apps/log-server/specs/server.md` § 5) at the address `liveUrlFrom` derives from the events URL, the same way the stats URL is derived, with `after` set to its last position. The read token travels as the second subprotocol, `bearer.<token>`, after `vinaya-log.v1` — never in the URL — because a browser's and Node's standard WebSocket cannot set an `authorization` header; the server never echoes it back. The token comes from the read headers' `authorization: Bearer` value, and a `${VAR}` unset in the environment stops the follower for good with the variable named, before any connection. The read headers are the only credential it ever holds.

**No gap, no repeat.** The follower keeps the last position it handed over and drops any line at or below it, whichever way it arrives — so a line the server replays after a reconnect, or one both the read paging and the live replay carry, reaches the caller once.

**Resync.** When more than one page of events is waiting, the server sends `{"type":"resync","after":<seq>}` and closes with `1013`. That is the normal "page first" signal, never an error: the follower pages forward from its last position with the server source's own read paging (`readPage`, at the server's page bound) until a page comes back empty, then reopens the live route from its last position with no wait. A `1013` close without the message is treated the same way.

**Drops.** A connection that fails or closes for any other reason is retried from the last position handed over — never from zero — after a wait that starts at `initialMs` and doubles per failed attempt up to `maxMs` (by default 1 second and 60 seconds); a connection that opened resets the waits. A catch-up page that fails waits the same way and retries from the last position; a read credential the server refuses stops the follower for good, naming the variable and never the value. The wait itself is injected, so a test never sleeps on the real clock, and `stop()` ends a wait at once, closes an open socket and hands nothing over once it resolves.

**The folder follower.** `createFolderLogFollower` takes the folder root and repository the folder source takes, plus an injected file watch, and watches the one repository directory the folder source reads (`repoDirFor`, from the sink's own layout). It arms the watch first, then reads on with the folder source from its cursor until a page brings nothing new, so a line appended during that first read still raises a change; every later change reads on the same way. Each line therefore comes with the position the folder source already gives — the stream's name and the line's starting byte in the live file (`<work>:live:<byte>`) — and the handle's cursor is the folder source's own cursor. A torn last line is handed over once it is whole, never twice, and a rotation gap the folder source reports is passed to the sink's `gap`. A folder that cannot be watched, or a watch that fails, is retried with the same growing waits, from the same cursor.

<!-- VINAYA:CLAIM: harness/kernel/log/client/log-follow.ts contains:export function createServerLogFollower(deps: ServerFollowerDeps): LogFollower { -->
<!-- VINAYA:CLAIM: harness/kernel/log/client/log-follow.ts contains:export function createFolderLogFollower(deps: FolderFollowerDeps): LogFollower { -->

## The sync run

`syncSource(source, cache, options)` (`engine.ts`) is the one algorithm that moves a source's lines into a cache. It is pure policy: a function over the source and cache it is handed, with the clock (`now`) and the bounds passed in `options`, no I/O and no clock read of its own. It returns a `SyncSummary` and never throws for a lost, edited or quarantined line — it reports them.

**The cursor is the look-back anchor.** The cursor the cache stores for a source is not the head of what was consumed but a point that **trails** it by at most the look-back span. A run reads pages forward from that cursor, so the one read serves two ends at once: it resumes after a failure, and it re-reads the trailing look-back span every run. A forward-only cursor could never discover a line edited or deleted behind it; trailing the cursor is what makes every run re-read enough to find them.

**Store, then advance.** Each page's rows and quarantine records are stored in the cache before anything else happens; the cursor is advanced to the new anchor only once the whole run's pages are stored, and a run that fails part way leaves the cursor where it was. A failure therefore keeps every page stored before it and never advances past a line it did not store — the next run resumes from the last stored cursor and ends in the same cache as an uninterrupted run. The overlap a resumed or repeated run re-reads deduplicates by identity (the cache's `put`), so a replayed page leaves one row per identity.

**Edits and deletions.** Across the re-read span the run compares each line with what the cache holds. A held identity offered with different content is an **edit**, recorded beside the kept first row (`put` again). A held identity that lay inside the re-read span and the source no longer returns is a **deletion**, listed in the summary with its identity and origin. Neither removes or overwrites the stored row: the cache is derived evidence and a rebuild cannot recover a deleted source line.

**The deletion window is a span of source positions, never a span of event times.** Lines written by many machines arrive out of event-time order, so the event times a run reads interleave with those of rows it never re-read; any window of event times — with or without a margin — would call those rows deleted. The window is instead the span of positions the run actually re-read, judged against the origin position the cache already stores for each row, never against the order rows were stored in. A position is ordered within its stream by its trailing number — a server's sequence number, a folder stream's byte offset — and is compared with no other stream. Per stream the span opens at the earliest position where the run re-read a row the cache already held and runs to the furthest position it read: lines past the stored cursor are new, so a run that re-read nothing before its cursor has an empty window and reports no deletion, and a stream whose positions restarted (a rotated folder stream's fresh live file) opens no window on its new lines alone. A held row whose position lies outside the window was not re-read and is untouched.

**Gaps, never guessed.** The engine tells a deletion from a retention loss by asking the source, never by guessing. A span the source reports it cannot fill — rotated away, past retention, rejected, or a skip in its positions — is recorded as a **gap** with its bounds. A source whose head has fallen behind the stored cursor (it retained nothing from where the cache resumes) is itself recorded as a gap. A run that saw any gap reports no deletion for that run: a missing span is always a gap, never a deletion.

**Bounds.** A run is bounded, because a server's daily read budget is finite: it reads at most `maxPages` pages (default 50) of at most `pageLimit` lines (default 1000), and re-reads at most a `lookback` span (default 1000 positions). A run that stops on its page bound reports `moreAvailable` and leaves its cursor trailing the last stored page, so the next run continues. All three bounds are options of the run, not constants of the algorithm.

**The summary.** `SyncSummary` reports the run's pages read, rows stored, duplicates seen, edits, deletions, gaps and quarantined lines, whether the run completed (reached the source's end without a failure) and whether more is available, and the failure when one ended it early. Because the cache keeps no deletion record, the summary is where a deletion is reported.

## `vinaya-sync`

The one command a person types to fill, resume and rebuild the local cache. Its whole flow is one library function, `runLogSync` (`harness/kernel/log/client/log-sync.ts`) — the command file (`harness/processes/vinaya-strict/integration/bin/sync.ts`) only parses `--rebuild`/`--json` and calls it (`surface.md`: a command calls exactly one effects-layer function).

**Flow.** Resolves this repository's log destination exactly as the sink itself does (`resolveLogDestinationFrom`, attended for a human at a terminal, trust-anchor-gated for an unattended caller — never forced either way, unlike `log selftest`'s forced-unattended proof run). A folder destination is read through the folder source; a server destination is read through the server source, with `logs.readHeaders` (never the ingest `logs.headers`) substituted from the environment, and only when the same configuration names that server as its `logs.url` (`log.md`). Opens the durable cache under this repository's runtime directory, runs `syncSource` within its bounds, and prints the run's summary: pages read, rows stored, duplicates, edits, deletions, gaps, quarantined lines, and — for a server destination only — the server's own lost-event diagnostic (`rejected()`). `--json` prints the whole result as one enveloped JSON object; otherwise it prints as text on standard output, with a configuration problem or a stopped-early failure on standard error.

**Exit codes.** `0` when the run completed, or stopped cleanly on its own page bound (and says more is available — a run never treats its page bound as a failure or loops past it, since the bound protects a server's daily read allowance). `1` when the run failed part way through — a page already stored stays stored, and a second invocation resumes from the stored cursor. `2` for a usage or configuration problem, before anything is attempted: the repository's destination records nothing (`kind: 'none'`, the sink's own reason), or a server destination has no usable read credential — `logs.readHeaders` is unset, or its configuration does not name that server as `logs.url`, or one of its `${VAR}` references holds no value in this process's environment. A missing or unresolvable read credential names the `${VAR}` to set and never prints a value.

**The cache location.** `<runtime directory>/logs-cache/cache.sqlite` — `runtimeDirForRepoAsync`'s own per-repository directory (the same one the default log folder resolves under), never a path inside the repository or a log folder, so a sync never dirties a working tree.

**`--rebuild`.** Deletes `cache.sqlite` together with its write-ahead-log and shared-memory side files, `cache.sqlite-wal` and `cache.sqlite-shm` — those three names, nothing else the cache directory might hold — after the cache is closed, so the next open starts a fresh cache on macOS as on Linux, then syncs again from the beginning of what the destination still retains. An event already rotated out of a folder's single backup slot, or no longer retained by a server's own policy, cannot be recovered by a rebuild: it is reported as a gap in the first post-rebuild run's summary, the same as any other gap, never silently.

**Read-only.** The command reads the destination and writes only its own cache directory — never the folder, never the server (it only ever issues `GET` requests through the server source), and never the forge.

<!-- VINAYA:CLAIM: harness/kernel/log/client/log-sync.ts contains:export async function runLogSync(opts: SyncRunOptions, deps: LogSyncDeps = realLogSyncDeps()): Promise<number> { -->
<!-- VINAYA:CLAIM: harness/kernel/log/client/log-sync.ts contains:export const LOGS_CACHE_DIR_NAME = 'logs-cache' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/bin/sync.ts contains:export async function syncCommand(args: string[]): Promise<number> { -->

## The questions

A question is a pure function over a `Dataset` (`harness/kernel/telemetry/questions/`): no I/O, no clock, and no switch over the event families — it picks rows by comparing `kind` and `event` as text. Its answer is built from `Measured`, so a figure the log cannot state is unknown with the reason, never a number that looks measured.

**A unit of work is the work reference** (`workRef`). A row that names none cannot be attributed to a unit; it is left out of every unit figure and counted in the coverage.

**Every answer states its coverage** (`Coverage`, `questions/common.ts`):

- `rowsRead` — every row the dataset holds;
- `lowTrustLeftOut` — rows of the low-trust rule, left out of every figure and counted out loud, never mixed in;
- `unitUnknown` — trusted rows of the kinds the question reads whose unit is unknown;
- `rowsUsed` — the trusted rows of those kinds with a known unit, which the figures are built from;
- `gaps` and `quarantined` — what the dataset itself could not hold;
- `unknowns` — each figure the answer could not compute, with the reason.

An answer is descriptive. It reports what the log recorded and never that one choice caused another.

**The map.** `QUESTIONS` (`questions/index.ts`) holds one entry per question under its number — `q1` through `q10` — each with its number, its title and the function that answers it over a dataset, plus one further entry, `confidence`, for the confidence comparison below: a companion the spec names but does not number among the ten, so its own `number` reads `null`. A question not in the map is not yet answered.

**Human labels** (`HumanLabel`, `questions/labels.ts`) carry a fact the Log never captures on its own: a later reversal, an incident, a human's verdict that a gate's rejection was false. A label states its `kind` (`'false_rejection'`, `'reversal'` or `'incident'`), the unit of work it names and its `provenance` — freeform text naming where it came from. A label is an optional second argument to the question that reads it, never a row the Log stored; with none supplied, every figure that depends on one reads unknown with the reason `'no labels recorded'` (`NO_LABELS_REASON`), never zero. A gate rejection is not, by itself, evidence of a prevented bug, and no recorded escape is not evidence of zero escapes — a label is the only way either judgment enters a question's answer, and it always arrives from outside the Log.

### Question 1 — how often do runs reach green, by model?

`completionByModel`. For each model, over the units of work it took part in:

- **model** — the model a `dispatch` or a `role_attempt` line names. A unit that used two models counts under both. A unit none of whose lines names a model is reported as unknown, never attributed;
- **started** — units with such a line;
- **green** — units whose loop recorded the `green` stop condition; **paused** — units whose loop paused at least once (a unit can be both); **escalated** — units whose loop recorded the `escalated` stop condition;
- **roundsToGreen** — for the green units, how many went green in one round, in two, and so on, ascending;
- **timeToGreenMs** — the loop's own `time_to_green_ms` of each green unit, ascending, taken from the unit's last `journal_finalized` line. It is unknown, with the reason, when no unit went green or none recorded one; a green unit without one is named in `unknowns`.

### Question 2 — how often do reviewers ask for changes?

`reviewerStrictness`. Reads the loop's `verdicts_read` event of each round, never a dispatch's outcome — a dispatch records only that it completed. For each reviewer role the round names:

- **role** — read from the round's own per-reviewer entries (`reviewers`, one per role the loop held or expected a verdict from) where the event has them, and they win over everything else; otherwise from each finding's severity scale: `code-review` is `code-reviewer`, `security` is `security`. A finding with no scale, or a scale that names no role, names no role — it is never given one. The entries exist only on events recorded since they shipped, so the scale carries the history;
- **verdictsRead**, **approved**, **changesRequested** — with entries, a role's `approve` reads as approved and `changes_requested` as changes requested; `not_reviewed` is no verdict. Without entries, a role with a blocking finding asked for changes, and a role with findings but none blocking approved when the round's `all_approve` is true; any other role is given no verdict that round;
- **findings** — the findings and blockers of the rounds in which the role gave a verdict, by severity, split by that verdict (`'approved'`, `'changes_requested'`). A finding's `policy_treatment: 'blocking'` makes it a blocker; anything else does not. A finding is counted under the role its scale names, or, when the round has entries, only if that role has a verdict in it.

The coverage adds how far the rounds could be attributed: **roundsAttributed** (rounds in which at least one role was given a verdict), **roundsUnattributed** (rounds in which none was — for example an approved round with no findings and no entries), and **findingsUnattributed** (findings no role's verdict could carry). A role cannot be attributed a verdict the event does not support, so these counts are stated rather than guessed around.

The answer never scores whether a reviewer was *right* to approve or request changes — only what was decided and what was reported alongside it.

### Question 3 — what does a unit of work cost?

`usageByUnitAndRole`. Usage by unit of work and by role, with the totals for each role across units. Retries and failed attempts are part of the cost: a failed or timed-out dispatch, and every attempt of a role, counts.

Three kinds of record state usage, and each is counted by its own rule:

- a **`usage` observation** states its units (`input`, `output`, `cache`) and whether it is `cumulative` or `delta`. A cumulative observation is a running total, so per run and model only the **last** one stands for all of them — cumulative observations are never added to each other. Delta observations are **additions**, each one counted. A cumulative total and a delta are never added to each other;
- a **`dispatch`** line that ends a dispatch (`outcome_received`, `dispatch_failed`) and a **`role_attempt`** line each carry the usage of one attempt. A dispatch and the role attempt it ran share an effect id, so one attempt is one figure, taken from whichever line states it. These records have no cache count, so a cache total that includes one is unknown.

A figure is the sum of its terms and is **known only when every term states it**. When any term does not, the figure is unknown with the reason (`2 of 6 observations record no input`); it is never counted as zero. A stated zero is a number. A role is the `target_role` of a dispatch, otherwise the role the line itself names; a line that names none reads `unattributed`.

### Question 4 — where does the time go?

`timeByUnit`. For each unit of work, four durations, each built from intervals:

- **develop** — a developer dispatch, from its `dispatched` line to the `outcome_received` or `dispatch_failed` line that ends it (matched by effect id);
- **review** — the same for a `code-reviewer` or `security` dispatch. A dispatch of any other role is in neither;
- **check** — a check run's own total time (the `duration_ms` of its `gate` `summary` line), measured backwards from that line. The per-check `checked` lines are not used, so a run is not counted twice;
- **wait** — a pause, from the `paused` line to the `resumed` or `cancelled` line that ends it.

**Elapsed and summed are different things.** Work overlaps — two dispatches can run at once — so each duration is reported twice: `summedMs`, every interval's length added together, and `elapsedMs`, the length of the union of the intervals, which counts an overlap once. They are equal only when nothing overlapped. Neither is ever presented as the other.

A category with no complete interval is unknown, with the reason — nothing recorded, or intervals that never ended (a dispatch with no outcome line, a pause never resumed, a check run with no duration). A category with some complete intervals reports them and counts the ones it could not measure in `incomplete`. A duration is never zero unless a line states it.

### Question 5 — does the product catch anything?

`catchesAndEscapes(dataset, labels?)`. A **catch** is something the Log recorded directly: a `checkFailures` count (`gate` `checked` lines with `outcome: 'fail'`) plus a `findingsResolved` count (finding ids named in a `findings_compared` line's `resolved` list) — their sum is `catches`. An **escape** is not something the Log can ever record on its own — this task's own boundary is explicit that a gate rejection is not automatically a prevented bug and that no recorded escape is not proof of zero escapes — so `escapes` is unknown, with the reason `'no labels recorded'`, unless a `HumanLabel` of kind `'reversal'` or `'incident'` was supplied; a `'false_rejection'` label names the opposite case and is never counted as an escape. With labels supplied but none naming an escape, `escapes` is a stated zero, not unknown.

### Question 6 — which checks fail most often?

`checkOutcomes(dataset, labels?)`. For each check a `gate` `checked` line names, ascending by name: its **failures** (`outcome: 'fail'` lines), and **correctionTimesMs** — a run of one or more consecutive failures of that same check for the same unit of work is one episode, and its correction time runs from the *first* failure of that episode to the next `pass`, ascending; a later failure inside the same still-open episode never restarts the clock, nor counts as its own separate uncorrected failure. A check with no recorded failure reads `correctionTimesMs` as unknown with that reason; a check whose failures include an episode still open at the end of the data (no later `pass`) reads the episodes that did close as `correctionTimesMs`, and counts every failure of the still-open episode in `unknowns`, rather than folding either case into an empty but known list. By the convention Question 7 states below, a run ordinarily records a passing check only in its `summary` line, not as its own `checked` line — a standalone `checked` `pass` line is the exception this figure can use when one was in fact recorded, not something a check's absence of failures implies. Across the whole dataset, **ran**, **passed** and **skipped** are summed from every `gate` `summary` line's own count — these are a run's own totals, not attributable to one check, since a `summary` line never names which checks passed. **falseRejections** is a `'false_rejection'` label naming a unit this check failed for, counted; unknown with `'no labels recorded'` when no label was supplied at all, a stated zero when labels were supplied but none matches.

### Question 7 — are checks deterministic?

`determinism`. As far as this data can ever say: a run ordinarily records a passing check only in its `summary` line, not as its own `checked` line, so a pass and a fail of the same input essentially never appear side by side — and even on the rare line that does record a passing `checked` event (which Question 6's `correctionTimesMs` reads when present), that one observation is never enough to establish the dataset-wide property determinism actually is. `determinism` is therefore **always** unknown, with that reason, regardless of what the dataset holds. What the query does state: every `failures` entry — a `gate` `checked` line with `outcome: 'fail'` — by its `check`, `checkVersion`, `inputFingerprint` and `commit`, ascending by check then time. A fingerprint hashes a check's environment and changed files, not file contents, so the same fingerprint failing at two different commits is never, by itself, evidence of non-determinism; a failure with no commit recorded reads `commit` as unknown, never as deterministic or not.

### Question 8 — which findings recur?

`recurringFindings` (`questions/convergence.ts`). A finding's identifier is stable only inside one round's own report (`schema.ts`, the finding schema), so recurrence is never read from an identifier reappearing across rounds on its own — it is read from the loop's own comparison, a `dev_review_loop` `findings_compared` line's `recurring` list, which already reconciles one round against the one before. For each unit of work, for each round its comparison named an id recurring: the **severity** and **treatment** (`policy_treatment`) that SAME round's `verdicts_read` line recorded for that id — a finding carries only a severity and a treatment, and any other class reads unknown rather than being invented. Either reads unknown, with the reason, when that round's `verdicts_read` names no finding of that id at all, or when the finding it does name states no severity or no treatment. It reads the wording lists only; the durable identity lists the same line may carry (`open_ids` and the four beside it) are read by the Statistics question on repeat stops.

### Question 9 — is the instruction version the problem?

`outcomesByInstructionVersion` (`questions/convergence.ts`). The instruction version is the `doctrine` a unit's own lines name (a unit using two reads under both, the same convention Question 1 draws for a model); the way-of-working version (`flowVersion`) is reported beside it where at least one of the version's units names one, never as a second grouping key. For each instruction version: the **units** behind the figure; **escalated** — units whose loop recorded the escalated stop condition; **roundsToGreen** — the round each green unit went green in, counted, ascending by rounds, the same shape Question 1 reports; and **unmetObjectives** — a recorded verdict's objectives (`dispatch` `outcome_received`, a `'verdict'` outcome's `objectives` list) marked `met: false`, summed across the version's units. Outcomes are reported by version with their own unit counts, never scored as the version's doing: `unmetObjectives` reads unknown, never zero, when none of a version's units ever recorded a verdict at all.

### Question 10 — what change size converges?

`changeSizeBands` (`questions/convergence.ts`). For each unit of work that went green, its converging round — the `round_ended` line for the round `stop_condition_met` named green — states the change size that round shipped: `files_changed`, `insertions` and `deletions`. Files changed bands the unit into one of three **fixed** bands (Decisions, reversible): `'at most 3'`, `'4 to 10'` or `'11 or more'`. All three bands are always reported, ascending; a band with fewer than **five** units — the sample floor (Decisions, reversible) — reports `sample: 'insufficient'` and its unit count, an insufficient sample rather than a figure. A band at or past the floor reports `sample: 'sufficient'` alongside its members' own insertions and deletions (ascending), **roundsToGreen** (the same shape as Question 1 and Question 9) and **timeToGreenMs** (the loop's own `time_to_green_ms`, ascending; unknown, with the reason, when no member of the band recorded one). A unit that never went green names no band member at all.

### The confidence comparison — does stated confidence predict review outcome?

`confidenceVsOutcome` (`questions/convergence.ts`), registered in the map as `confidence` rather than under a question number. For each unit of work, for each round from the **second round on** — round one is never asked, and never appears — the developer's confidence as first stated that round (`dev_review_loop` `gate_result_read`'s `confidence_value`), whether the confidence rule's one extra developer turn was spent before that statement (`extra_turn_spent`), and whether that same round's reviewers approved (`verdicts_read`'s `all_approve`). A missing or explicitly-unavailable (`confidence_unavailable: true`) confidence reads unknown rather than a stated zero, as does `extra_turn_spent` when the round recorded no confidence at all; `approved` reads unknown when the round recorded no `verdicts_read` line at all. The answer never treats a round with no stated confidence as a confidence of zero.

## Checking the ten answers against a real synced cache

A person checks the ten questions and the confidence comparison the way `harness/kernel/log/client/log-readers-integration.test.ts` does, with nothing faked except — when the check is automated — the network:

1. Fill a cache: `vinaya-sync` against a real folder or server destination, into `<runtime directory>/logs-cache/cache.sqlite` ("`vinaya-sync`", above).
2. Open that same file as a `LogCache` (`createSqliteCache` from a directory holding `cache.sqlite`) and read its `dataset()`. Every entry in `QUESTIONS` (`harness/kernel/telemetry/questions/index.ts`) is a `(dataset) => Answer` function keyed `q1` through `q10` plus `confidence`; running all eleven over that one dataset is the whole check — no other setup, and no separate code path for a real cache versus the in-memory one a question's own test already proves it against.
3. Read each answer's own `coverage` first — `rowsRead`, `lowTrustLeftOut`, `gaps`, `quarantined`, and each `unknowns` entry's reason — before trusting any figure beside it: a figure with no matching coverage caveat is exactly as complete as the dataset it was read from, and one the dataset could not state reads unknown, with the reason, never a zero or a guess.

Rebuilding (`vinaya-sync --rebuild`) deletes `cache.sqlite` and its `-wal` and `-shm` side files and syncs again from the beginning of what the destination still retains. A line the destination no longer holds — rotated out of a folder's single backup slot, or dropped by a server's own retention — cannot come back: the rebuilt dataset is simply smaller by that line, every answer it fed states the smaller, honest count, and the first post-rebuild sync reports the loss as a gap when the source itself can tell a rotation from an ordinary read ("`--rebuild`", above). Deleting the cache and re-syncing an **unmodified** destination, by contrast, must reproduce every answer exactly — that invariant, and the rebuilt-and-shrunk case beside it, are both proven alongside O1 and O2 below.

The one proof that the folder source, the server source, the durable cache and every entry in `QUESTIONS` agree with each other and with the in-memory fixtures is `harness/kernel/log/client/log-readers-integration.test.ts` (`log-readers-v1` 12, O1–O5): it writes the fixture executions (`harness/kernel/log/fixtures`) to a real log folder and serves the same lines from a fake server implementing the log server's own wire contract (`apps/log-server/specs/server.md` § 5), syncs each into a real SQLite cache with `runLogSync`, and asserts every `QUESTIONS` entry answers identically across the fixtures and both real caches — then deletes a cache file and syncs again, with and without a source line removed first. The fake server is what lets this run with no network, on CI, every time; reading a real, deployed log server this same way — this repository's own — is the Principal's own step (that task's test plan), never an automated one, since a test is never pointed at a live server it does not control.

<!-- VINAYA:CLAIM: harness/kernel/log/sync/engine.ts contains:export async function syncSource(source: LogSource, cache: LogCache, options: SyncOptions): Promise<SyncSummary> { -->
<!-- VINAYA:CLAIM: harness/kernel/log/sync/normalize.ts contains:const classified = classifyStoredLine(raw, '') -->
<!-- VINAYA:CLAIM: harness/kernel/log/sync/row.ts contains:export const LOW_TRUST_BELOW_VERSION = '0.33.0' -->
<!-- VINAYA:CLAIM: harness/kernel/log/client/log-sync-server-source.ts contains:export const SERVER_SOURCE_PAGE_MAX = 1000 -->
<!-- VINAYA:CLAIM: harness/kernel/log/client/log-sync-server-source.ts contains:export const SERVER_SOURCE_TIMEOUT_MS = 10_000 -->
