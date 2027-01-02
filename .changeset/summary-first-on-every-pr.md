---
'@attalabs/vinaya': patch
---

Every pull request body the tool writes now opens with a plain summary for a person, then one `# Details for the agents` heading, then the report. For a pull request linked to a task the summary is the task Issue's own, or a sentence from its title when it has none; an Issue that cannot be read stops the write and names the cause. A body never holds a folded block. Issues without a summary and pull requests opened in the earlier layout keep working: gates, merge and archive read both layouts, and the next write converts an older body.
