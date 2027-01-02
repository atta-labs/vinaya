# harness/kernel/effects

Writes to outside systems that are not repeated on a retry, with two small helpers for command-line output and input. Belongs to the "Any Process, One Harness" project.

No spec owns this folder as a whole. [The review loop's specification](../../processes/vinaya-strict/loops/dev-review/loop.md) describes where the executor is used, and [the Log's](../log/log.md) the record each write leaves.

| File | What it does |
| --- | --- |
| `effects.ts` | The effect executor: saves what it is about to write, and on a retry asks the remote side before writing again. |
| `identity.ts` | What identifies an effect, and the answers a check of the remote side can give. |
| `envelope.ts` | Wraps machine-readable `--json` output with a schema version. |
| `prompt.ts` | Asks a question on standard input. |
