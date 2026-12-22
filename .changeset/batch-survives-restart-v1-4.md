---
'@attalabs/vinaya': minor
---

`vinaya batch run <tranche> --agent <claude|codex> --background` starts the batch in its own session, with no parent in the terminal or app that ran it, so closing that terminal or app ends neither the batch nor its task runs. The command returns once the batch is running and prints its process id, its log file, the command that follows the log and the command that stops the batch; a batch that ends first makes the command print why and exit non-zero. While a batch process of a tranche is live, a second `--background` start prints the same process id and log file and starts nothing, and a second start in the foreground is refused naming both. Stopping the first process ends the batch and leaves its task runs running; after a reboot a person starts the batch again.
