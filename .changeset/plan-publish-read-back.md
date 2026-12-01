---
"@attalabs/vinaya": patch
---

`plan_publish` reads each Issue it writes back from the forge and compares its title, body and labels with the text `plan_draft_preview` shows; a difference stops the publication at that task and names what differs. Before writing a task with no recorded Issue number it looks for an open Issue of the tranche already written for that task, so a publication that was interrupted completes on the next call without writing any task twice.
