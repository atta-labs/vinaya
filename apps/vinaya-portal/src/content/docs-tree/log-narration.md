# Narration

Summary: Read a run in plain language and follow it in order.

Narration turns every Log record into one short line about what happened and who did it. The same words are used in the terminal and in Mission Control, for any loop.

To follow a Vinaya task live, run `vinaya task status <tranche> <n> --follow`. To follow any run on this machine, run `vinaya-log follow --run <run>`, or `vinaya-log follow` for everything in the local copy.

When you need the structured record behind a line, look up the [event contract](/docs/features/log/event-contract). See [delivery](/docs/features/log/delivery) for where records are kept.
