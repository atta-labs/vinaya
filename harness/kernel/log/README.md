# harness/kernel/log

The run log: its event types, its writer, what it keeps on this computer, and how readers copy it into a cache. Belongs to the "Any Process, One Harness" project.

Specs: [the Log](log.md) owns the folder; [reading it](log-sync.md) owns `sync/` and the readers.

## Writing

| File | What it does |
| --- | --- |
| `schema.ts` | The event schemas, passed through from the Log SDK with the kernel's own additions. |
| `envelope.ts` | Builds the header of a record. |
| `log-sink.ts` | The one write of the Log: it gathers the facts from the environment and appends. |
| `deferred-sink-factory.ts` | Registers the default sink without loading it at startup. |
| `run-recorder.ts` | The handle a run records through. |
| `outside-log.ts` | Records outside actions, commands, forge writes and other facts through that handle. |
| `run-identity.ts` | Lets the program register how its own version is read. |
| `roles.ts` | The registry of roles and titles a process registers. |
| `custom.ts` | Custom event declarations and their check, from the Log SDK. |
| `redact.ts` | The Log SDK's redaction. |
| `store.ts` | The Log SDK's stored-line reading and fixture store. |
| `local-copy-writer.ts` | Keeps a run's local copy and sends it on. |
| `otlp-address.ts` | Resolves the OpenTelemetry address records are sent to. |

## Recording and reading by a process

All are in `client/` ([note](client/README.md)).

| File | What it does |
| --- | --- |
| `translate.ts` | Turns a Flow run into Log events. |
| `narration.ts` | One plain line for a loop or dispatch record. |
| `agent-record-line.ts` | The plain line for an agent record. |
| `loop-log.ts` | The text log of a task's drivers. |
| `loop-log-append.ts` | Appends a line to that file without ever throwing. |
| `cli-operation-log.ts` | The one record each command-line invocation writes as it ends. |
| `log-custom.ts` | Records a consumer's declared event. |
| `log-webhook-drain.ts` | Sends the local retry queue to a log server. |
| `log-sync.ts` | The function behind `vinaya sync`. |
| `log-sync-folder-source.ts` | Reads a log folder as a sync source. |
| `log-sync-server-source.ts` | Reads a log server as a sync source. |
| `log-follow.ts` | Follows a Log live, from a server or a folder. |
| `log-cache-sqlite.ts` | The cache kept in a SQLite file. |
| `schema-digest.ts` | A short digest of which lines the event validator accepts. |
| `log-schema-digest.ts` | Compares a log server's digest with this program's. |

## Sync

All are in `sync/`.

| File | What it does |
| --- | --- |
| `contracts.ts` | The contracts of a source, a cache and a reader. |
| `engine.ts` | Moves a source's lines into a cache and reports what it could not see. |
| `normalize.ts` | Makes one stored line into a row or a quarantine record. |
| `row.ts` | The shape of a row. |
| `measured.ts` | A value that is either known or unknown with a reason. |
| `memory-cache.ts` | A cache held in memory. |
| `cache-contract.ts` | The tests every cache must pass. |

## Test fixtures

All are in `fixtures/`.

| File | What it does |
| --- | --- |
| `executions.ts` | Named sample runs built as log lines. |
| `fact-sheets.ts` | The hand-written expected facts of each sample run. |
| `generator.ts` | The seeded recorder that builds the sample runs. |
| `pause-codes.ts` | Reads the pause codes of the review loop out of its source. |
