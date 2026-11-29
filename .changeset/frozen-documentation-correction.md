---
"@attalabs/vinaya": patch
---

The Planner's tool server gains `task_documentation_edit`: the Principal replaces the Documentation section of a task Issue whose brief is frozen with one call that gives the new section and a one-line reason. The new body passes the whole Issue write gate and every other section stays as it was; the frozen brief is superseded from the corrected Issue, and a marked record comment holds the previous lines, the new ones and the reason. When the new brief cannot be posted the Issue body is put back and no record is posted. An ordinary edit of a frozen Documentation section is still refused, and the refusal now names the new tool.
