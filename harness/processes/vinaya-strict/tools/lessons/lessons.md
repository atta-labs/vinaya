# Lessons from reviews

`vinaya lessons find` looks for the mistakes that keep coming back in the team's product, in the remarks reviewers made on merged pull requests. It uses nothing of the Log: it works with recording off and without a Log server, and writes no review text to the Log. It shares the read-only session with the council, and nothing else.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/lessons/find.ts contains:export async function searchLessons( -->

Tried and left out: naming fragile files. Reviewed problems do predict later fixes, but counting how often a file changes predicts about as well. The evidence for `vinaya lessons find` comes from Vinaya alone, and the command is unproven on any other product.

## What is read

The newest merged pull requests, a hundred unless `--changes <number>` says otherwise. The closed pull requests are read newest first by creation, page by page, and no page is asked for after the last one needed.

Of each pull request, only comments of the project's principals count (the list of the default branch's configuration; when it cannot be read, the search ends with its reason):

- the findings of the newest verdict comment of each reviewer;
- the entries of the newest comment that lists the remarks a later round no longer raised.

Each remark gets an id, and the pull request it belongs to comes from the code host, never from an agent. When fewer than three pull requests hold a remark, no session proposes a lesson. The search can still look for returns of the lessons in use. Before a session the command says how many remarks and pull requests were read, because the sessions use the person's subscription.

## The two sessions

Both run on Claude Code or Codex (`--agent`, else the `dispatch.agent` key, else Claude Code), are fresh, and may only read the folder they are handed: no command of their own, no write, no network. Codex has no tool of its own for reading a file, so its session holds a shell limited to commands that read. The words of the remarks and the code are data, and both sessions are told so.

The first session receives a copy of the repository at the checkout's commit (committed work only), the remarks as a file beside it, and the lessons already kept with their state. It proposes lessons, each with one sentence, the remarks it rests on, whether it is about the product's code or about Vinaya's own paperwork, and whether a program could check it.

The second session receives the remarks, the proposed sentences and the sentences in use, with no copy of the code. Among them stand three invented lessons about things no software holds. They are chosen by the day and placed without identifying them to the session. It names, for each sentence, the remarks that show it, and the sentences and kept lessons that say the same.

A paused computer starts no session.

## What is refused

- A proposal whose sentence is not one line of at most 200 characters with no HTML comment and no control or formatting character.
- A proposal that names a remark that does not exist, or whose remarks come from fewer than three pull requests.
- A lesson for which the two sessions name fewer than three of the same pull requests.
- A lesson that says what a kept lesson, or another one found, already says.
- The whole result, when the second session finds a remark for an invented lesson.
- The whole result, when the second session names a remark that does not exist for a lesson in use, whose count would be too low. On a proposed lesson such a name counts for nothing.

A result thrown away, a failed session, too few reviews with no lesson in use, and unreadable review remarks each keep nothing, say why and end with 1.

## What is kept

Each lesson that stays is one file under `lessons/` in the repository's runtime folder, outside the repository, written whole. Its id comes from its sentence, so a kept file is never written over. A file that cannot be read is named and stops nothing. A search changes nothing in the project: no lesson reaches its rules without a person.

Lessons about Vinaya's own paperwork are listed apart and are never offered as a rule. `vinaya lessons list` and `vinaya lessons show <id>` print the kept lessons and start no session.

## Whether the mistake came back

`find` saves the size of the review sample and the number of distinct changes where the second session found the mistake with each new proposal. Agreement between the two sessions confirms a proposal. The comparison uses the second session for both shares, counting the mistake at most once per pull request. All eligible pull requests whose reviews were read count toward the sample size, including those with no remarks. Searches also save a separate result for the lessons in use even when they propose nothing.

A pull request qualifies as later when the earliest version-one frozen brief written by a trusted Principal on its closed task Issue was posted strictly after the lesson was merged. The code host must record that Issue as closed by this pull request or by its merge commit, and the brief must be older than the merge of the pull request: an Issue closed some other way gives no start. Branch updates and later versions of the brief do not change its start. A change with no provable start is excluded from both the later sample and its returns, and the list reports how many were excluded. The lesson's own merge time comes from the code host's pull request for the commit that first brought the lesson's id onto the default branch. When that time is unknown, the lesson has no later count.

`list` reads the lessons in use from the default branch and shows their earlier and later counts with the date of the last look. The earlier share is known when the merged adoption of the proposal recorded on this computer can be verified: its pull request carries the receipt, or comes from a task branch of the stored plan built from the adoption document. A line added by hand has an unknown earlier share even when there is a local proposal with the same words. Below ten later changes it is too early to tell. Starting at ten, the list calls a lesson not helping when its later share is at least its known earlier share. These numbers count what reviewers reported and do not prove that the lesson caused the result.

## A person decides

`vinaya lessons decide <id> --accept|--reject --reason <text>` keeps the decision in the lesson's file with the Git user name and the date; without a name or a reason nothing is decided. The newest decision stands. The decision stays on this computer: another person of the team may see a rejected lesson proposed by their own search. A search here does not keep a rejected lesson again. A lesson about Vinaya's paperwork can be rejected, never accepted.

An accepted lesson gives one document, written under `lessons/` in the runtime folder, and the command prints its path and the `vinaya build` command that takes it, with the `dispatch.agent` key's agent, else Claude Code, as `--agent`. The command changes no file of the repository and starts no build. The document holds the sentence and the pull requests and quotes no remark. For a lesson a program can check it asks for that check, and for the sentence only if no check is possible. It asks for a pointer to `LESSONS.md` in the project's own agent instructions, outside what `vinaya upgrade` writes again.

The adoption document supplies a receipt for the pull request report. The receipt for adding a lesson line links the merged adoption to the proposal, and so does the task branch of the stored plan when the report lacks the receipt. The earlier share is available as soon as the adoption can be verified when the proposal saved the second session's count. A later local rejection leaves this link intact.

For a replacement check, Vinaya matches the stored build plan to the generated adoption document by content, regardless of the file name, and verifies that its tasks merged. A plan that leaves some of the document's items out still counts, since several apply only when no check is possible. After confirming that a task installed the replacement, a configured Principal records it in a comment on that merged pull request. The first line is `Verified lesson replacement <lesson-id> at <merge-commit-sha>: <check-file>`, where the file contains the installed check. Vinaya verifies the comment's author and creation time, the merge commit, and that the pull request added content to the named file. A verified replacement takes the lesson out of the list and frees its place. When the available records leave the outcome of an accepted lesson uncertain, the command prints that replacement is unverified and keeps the existing entry and any place it reserves.

`vinaya lessons decide <id> --remove --reason <text>` prepares a removal document for a lesson in the default branch's file, including one added by hand. It prints the document's path and the build command and leaves the repository untouched. The change frees the lesson's place when it merges.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/lessons/store.ts contains:export function lessonDocument( -->

## The project's lessons

`LESSONS.md` at the root of the project holds one lesson a line, `- <id>: <sentence>`, and nothing else but blank lines. It holds ten lessons at most. A lesson is accepted only while the lessons of the default branch's file, together with those accepted here that still wait for their merge, are fewer than ten. A lesson waits until its line or a verified replacement check merges. Removing a merged line frees its place. A lesson the file already held when it was accepted never waits.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/lessons/store.ts contains:export async function waitingLessons( -->

Vinaya starts its agents without the project's own instruction files, so the loop hands the lessons over itself: each new Developer session of a task is given the first ten lessons of the default branch's file, read from the forge. The task branch's file is not read. A continued session was told them at its start. A lesson past the tenth or a line that is no lesson is left out, and a failed read gives no lessons; each is one line in the task's driver log and the turn goes on. The reviewers are not given the list.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/lessons/store.ts contains:export function developerLessons( -->
