---
description: Act as a Vinaya role for this repo.
arguments: [role]
allowed-tools: Bash(bun apps/cli/src/index.ts doctrine *)
---
!`bun apps/cli/src/index.ts doctrine --role "$role" --print`

Request, as typed after the command. Its first word is the role's name; act on whatever follows that word: $ARGUMENTS
