---
"@attalabs/vinaya": patch
---

A batch accepts a Depends-on or Conflicts-with edge to an Issue outside its tranche, written as its number, and records it. A dependency on such an Issue holds the task until the code host reports it closed as completed; a conflict with it never holds the task. A slug-qualified edge into another tranche is refused with advice to write the Issue's number.
