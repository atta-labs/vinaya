---
"@attalabs/vinaya": patch
---

The Engine builds a reviewer's verdict from what the evidence and findings actually name. A `NOT MET` objective whose evidence cites a repository file stays unmet even when it also mentions the PR body or a comment. A finding location is prose only when the location itself is a PR body or comment reference, so a path whose name contains the word comment keeps its severity. A leading `./` on a finding location no longer changes its Surface, changed-file or changed-line decision. A freshly reported blocking finding whose head says `resolved` still blocks, in the verdict and in the rendered comment the merge gate reads. The repeat-finding key leaves out the `F<n> <class>[ <state>]:` head, so a renumbered finding keeps one key.
