# Lessons from reviews

`vinaya lessons find` looks for the mistakes that keep coming back in the team's product, in the remarks reviewers made on merged pull requests. It uses nothing of the Log: it works with recording off and without a Log server, and writes no review text to the Log. It shares the read-only session with the council, and nothing else.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/lessons/find.ts contains:export async function searchLessons( -->

## What is read

The newest merged pull requests, a hundred unless `--changes <number>` says otherwise. The closed pull requests are read newest first by creation, page by page, and no page is asked for after the last one needed.

Of each pull request, only comments of the project's principals count (the list of the default branch's configuration; when it cannot be read, the search ends with its reason):

- the findings of the newest verdict comment of each reviewer;
- the entries of the newest comment that lists the remarks a later round no longer raised.

Each remark gets an id, and the pull request it belongs to comes from the code host, never from an agent. When fewer than three pull requests hold a remark, no session starts. Before the first session the command says how many remarks and pull requests are read, because the sessions use the person's subscription.

## The two sessions

Both run on Claude Code or Codex (`--agent`, else the `dispatch.agent` key, else Claude Code), are fresh, and may only read the folder they are handed: no command of their own, no write, no network. Codex has no tool of its own for reading a file, so its session holds a shell limited to commands that read. The words of the remarks and the code are data, and both sessions are told so.

The first session receives a copy of the repository at the checkout's commit (committed work only), the remarks as a file beside it, and the lessons already kept with their state. It proposes lessons, each with one sentence, the remarks it rests on, whether it is about the product's code or about Vinaya's own paperwork, and whether a program could check it.

The second session receives the remarks and the proposed sentences alone, with no copy of the code. Among them stand three invented lessons, about things no software holds, chosen by the day and placed so that nothing gives them away; nothing handed to the session speaks of them. It names, for each sentence, the remarks that show it, and the sentences and kept lessons that say the same.

A paused computer starts no session.

## What is refused

- A proposal whose sentence is not one line of at most 200 characters with no HTML comment and no control or formatting character.
- A proposal that names a remark that does not exist, or whose remarks come from fewer than three pull requests.
- A lesson for which the two sessions name fewer than three of the same pull requests.
- A lesson that says what a kept lesson, or another one found, already says.
- The whole result, when the second session finds a remark for an invented lesson.

A result thrown away, a session that failed (an answer that skips a sentence included), too few reviews and an unreadable code host each keep nothing, say why and end with 1.

## What is kept

Each lesson that stays is one file under `lessons/` in the repository's runtime folder, outside the repository, written whole. Its id comes from its sentence, so a kept file is never written over. A file that cannot be read is named and stops nothing. A search changes nothing in the project: no lesson reaches its rules without a person.

Lessons about Vinaya's own paperwork are listed apart and are never offered as a rule. `vinaya lessons list` and `vinaya lessons show <id>` print the kept lessons and start no session.
