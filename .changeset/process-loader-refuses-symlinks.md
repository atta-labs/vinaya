---
"@attalabs/vinaya": patch
---

The process loader refuses a symbolic link among a process folder's declared inputs: `process.yaml`, a declared path, a folder on the way to it, or a file or folder under a declared folder that is a link is refused with the new `declared-path-symlink` reason, naming the link's path relative to the process folder. A link cycle gets the same refusal instead of an untyped file-system error. A process folder reached through a link, or under a linked parent, loads as before, with the same paths and digest.
