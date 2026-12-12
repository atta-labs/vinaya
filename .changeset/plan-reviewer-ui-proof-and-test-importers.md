---
"@attalabs/vinaya": minor
---

The Plan reviewer's short version, which its round prompt carries, now holds two judging rules after the six questions, which stay at version 1. An objective about how something looks or moves is proven by a `[principal]` Test plan item, so a missing check the Developer can run for it is at most a note, while an objective about behaviour still needs a check the Developer can run that would fail without its outcome. A test file that imports a pinned file and stays outside the Surface is read before the reviewer accepts that it stays unchanged, and one that asserts behaviour the task changes is a blocking finding under Facts, naming the test. `task_issue_surface` marks each `disclaimed` importer that is a test file with "a test: open it before declaring it unchanged"; a disclaimed importer that is not a test reads as before, and the mark never refuses an Issue write.
