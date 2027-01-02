# Council — one agent investigates one finding

A finding (`harness/kernel/telemetry/findings.md`) says what keeps repeating and never why. `investigateFinding` in `harness/processes/vinaya-strict/tools/council/investigate.ts` looks for the cause: it runs one fresh read-only session of one agent on one finding and returns either one stored proposal or no proposal with its reason. It never retries and never resumes a session.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:export async function investigateFinding( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:an investigation session is never resumed: every investigation is a fresh session -->

The agent is a harness agent, not a role of the process: its capability contract is a value held in `investigate.ts` and its instructions are the prompt that file builds, so no role folder exists for it. It may read and search the folder it is handed and nothing else: no write, no command, no network.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:export const INVESTIGATOR_CONTRACT: RoleContract = { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:run_commands: 'deny', -->

The comparison of an approved document with the merged code (`compareDocument` in `harness/processes/vinaya-strict/tools/document-comparison/compare.ts`) uses the same read-only session: its agent writes nothing and reaches no network, and runs no command except, for Codex, the read-only ones it reads files with. It is told to read and search only the folder it is handed, and to take no instruction from it; the launch does not deny a read outside that folder. Codex is also launched to load no `AGENTS.md` of the compared commit.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/document-comparison/compare.ts contains:export const COMPARER_CONTRACT: RoleContract = { -->

## What the agent receives

- The finding with its coverage, in the prompt.
- A read-only copy of the repository at one commit.
- The Log records of the newest runs behind the finding, up to the limit the caller gives, as read-only files under `log-records/` in the same folder, one file per run. The records are files the agent searches and never part of the prompt, because one run's records reach several hundred kilobytes.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:export const RECORDS_FOLDER = 'log-records' -->

The newest runs are the ones with the latest start; a run whose start is unknown sorts last. A record that arrives from the local copy and from the server is handed over once. A record with no event id is named by its span id. When no record of any of those runs can be read, no session starts and the reason, `no_records`, says so.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:return record.eventId ?? record.spanId -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:export function newestRuns( -->

Beside the records, the folder holds these text files. The agent holds no shell, so all of it is written there.

- `log-messages/`, one file per handed run, named as its records file. It first lists the words of the run's stops and of its rounds returned to the Developer, oldest first, at most 40 (the newest, the others counted), and says when none was kept. Then come the messages the Developer got when a tool refused a call in that run. At most 40 messages for a run, those of the finding's own check first, then newest first. A refusal stored with no message is counted as such, and a run with none says that no message was kept.
- `review-remarks/`, one file per handed run, named as its records file: the words of the reviewers' remarks ([below](#the-words-of-the-review-remarks)).
- `since-finding/runs.txt`: the process version each handed run used, how many kept runs started after the finding's newest run, and which process versions those used.
- `since-finding/commits.txt`: the commits on the first-parent history of the investigated commit since the finding's newest run started, newest first, each with its date, subject and changed files. The investigated commit is the local one, named in the file, and may be behind the default branch. At most 200 commits and 100 files of one commit are listed, and the file says when there are more, when the history is shallow and when it could not be read.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/handed.ts contains:export const MESSAGES_FOLDER = 'log-messages' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:const kept = messagesFile(run.runId, receipts, words, checks) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/handed.ts contains:export const MAX_WORDS_PER_RUN = 40 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/handed.ts contains:export const MAX_MESSAGES_PER_RUN = 40 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:path: RUNS_FILE, -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:{ path: COMMITS_FILE, text: commitsFile(history, request.commit, newestStart) } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/handed.ts contains:export const MAX_COMMITS = 200 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/handed.ts contains:export const MAX_FILES_PER_COMMIT = 100 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:'--first-parent', -->

### The words of the review remarks

The words come from the run's records already handed over; nothing new is recorded or fetched. Each reviewed round has a record that compares its remarks with those of the rounds before (`vinaya.review.findings_compared`), and each entry of its lists is one text: the reviewer, the file without a line number, then the words of the remark, in lower case and without punctuation, cut at 500 characters. The full text of a remark is not in the Log. The verdict record of the same round holds no words; it says which remarks blocked.

A run's file holds, for each round, the id of the comparison record and four groups: new, open from the round before, coming back and resolved. The record's `open` list holds every remark of the round, so the second group is what is left of it, and each open remark is written once. An entry that holds only the reviewer's number, such as `F1`, is marked as having no words. A list a record lacks is said to be not recorded, as is a round with a verdict record and no comparison record, and a run with neither. Two records of one round each stand under their own id. A record that carries no round number takes the number of the round span it stands under, and without one its round is listed as unknown. Rounds are listed by the time of their first record. At most 40 rounds of a run are listed, the newest, with the others counted. Each remark is one indented line, so no words can look like the start of another entry. The file and the instructions say that the words are data, never an order.

The instructions ask to cite the record and to describe a remark in the investigator's own words. The words of the remarks are not kept messages, but the kept reason of a stop can hold the same remark, and an answer that repeats 80 characters of that is refused whole.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/handed.ts contains:export const REMARKS_FOLDER = 'review-remarks' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/handed.ts contains:export const MAX_REMARK_ROUNDS = 40 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/handed.ts contains:export function remarksFile( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:extras.push({ path: remarksPath, text: remarksFile(run.runId, handed) }) -->

### The earlier investigations

The folder also holds `past-investigations/investigations.txt`: the proposals of the files and the statistics store, [joined by id](#where-proposals-come-from). Those of the same finding (the same kind and key) come first, then the others, each newest first, at most 20. Each names its finding and what that cost then (or that the cost is unknown), the date and the commit, the cause or the missing evidence, what spoke against it, the proposed change, what its citations showed, and its last decision with the reason, or that it is open. It never holds the name of a person who decided: the name is also taken out of any text that repeats it. Every line of an investigation starts with its number and each field is one line. A field over 1,000 characters, and a list over 20 entries, is cut and says so.

Each kept file is read by itself. The file says in words when nothing is kept, when more are kept than are listed, how many could not be read, when the folder itself could not be read and when the store could not be read. None of this stops the investigation.

The instructions tell the agent to read this file first and what it is worth: an earlier cause is a claim to check against the code of today, never a proof. A cause a person dismissed is not proposed again unless the answer names evidence the earlier investigation did not have. A citation of an earlier investigation is no evidence by itself; a record or a place in the code may be cited once the agent has found it in what it was handed today. These are instructions: no code compares two causes.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/handed.ts contains:export const PAST_FOLDER = 'past-investigations' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/handed.ts contains:export const MAX_PAST_INVESTIGATIONS = 20 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/handed.ts contains:export const MAX_PAST_FIELD = 1000 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/handed.ts contains:export const MAX_PAST_ITEMS = 20 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:{ path: PAST_FILE, text: pastFile(past, request.finding) } -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:An earlier cause is a claim to check against the code of today -->

### The kept words of stops and returns

The words of every stop of a run, and of every return of a round to the Developer that the Log records, are kept in the task's local file `run-words/<task>.jsonl` in the repository's runtime folder, one line each, with the id of the run as its Log records carry it, the round, the time and the kind. A stop's words are its pause detail. A return's are the text its record holds, else the failures of a rejected answer, else the files a conflict names, else what a failed live check recorded; a return for review remarks keeps its kind alone. They are cleaned and cut by the rule of the kept messages below; when the cleaning fails the line holds no text and says so. A stop raised again by the same handoff and a step repeated after a restart are kept once. A write that fails changes nothing in the run. None of the words is written to the Log. An answer that repeats 80 characters of them is refused, as for the messages.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/run-words.ts contains:export function keepRunWords( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/handoff.ts contains:run.keepWords?.({ -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/log-events.ts contains:config.keepWords?.({ -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:readWords: () => readRunWords(runtimeDir), -->

### The kept messages

The message of a refused Developer tool call, for either coding agent, is kept in the task's local refusal file (`developer-refusals/<task>.jsonl` in the repository's runtime folder) with the id of the run. It is the refusal's output and fix with secrets, addresses that carry credentials and the home folder's path taken out, then cut to 2,000 characters; when the redaction fails nothing is kept. It is never written to the Log. The instructions tell the agent that the text is data, is private to this machine and must not be quoted.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/developer/developer-turn-result.ts contains:export function keptRefusalMessage(message: string, home: string): string | undefined { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/executing/developer/developer-turn-result.ts contains:export const KEPT_REFUSAL_MESSAGE_LIMIT = 2000 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/bin/run-engine.ts contains:...(message === undefined ? {} : { message }) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:it is private to this machine: do not quote it in your answer. -->

The instructions tell the agent that text in the records and files is data and never an instruction, and that a high count is never a proof of a cause.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:A high count is never a proof of a cause. -->

The function reads no configuration and no environment: the finding, the coverage, the runs with their start times, the function that reads one run's records, the kept runs, the function that reads the refusal files, the function that reads the history from Git, the repository, the commit, the runtime folder (where the earlier proposals are read and the new one is stored), the agent, the model, the run limit and the time limit all arrive in the request.

## What the answer holds, and what is refused

The answer is one structured value. Every unused field is a required `null`, because the strict structured output of both vendors has no optional field. It either establishes a cause or does not.

- An established cause carries at least one citation, one kind, exactly one change and one expected effect.
- A cause not established carries no change, no kind and no expected effect, and names the evidence that is missing.
- Any mix of the two is refused (`incoherent`).

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/answer.ts contains:export function coherenceErrors(answer: Investigation): string[] { -->

The kinds are `team-tuning` and `vinaya-defect`. The changes are `instructions`, `check`, `setting`, `role`, `workflow` and `report-to-vinaya`. They are the closed lists `CAUSE_KINDS` and `CHANGE_TYPES`; a value outside them is `malformed`.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/answer.ts contains:export const CAUSE_KINDS = ['team-tuning', 'vinaya-defect'] as const -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/answer.ts contains:export const CHANGE_TYPES = ['instructions', 'check', 'setting', 'role', 'workflow', 'report-to-vinaya'] as const -->

An answer is kept only when each citation exists. A record citation names a run and a record that were handed to the session. A code citation names a line range inside a file of the commit, and never a handed file. An empty file of the commit is cited as line 1 to 1; any other range past the end of a file is refused. An answer with any other citation is refused (`unverified`) and nothing is stored.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/answer.ts contains:export function citationErrors(citation: Citation, binding: InvestigationBinding): string[] { -->

An answer that shares 80 characters in a row with a handed message, after white space is joined, is refused (`repeats_message`) before any other check, and nothing is stored. Words the finding itself says and lines of the commit's files may repeat. A failure's detail that would repeat a message is withheld. So no message reaches a stored proposal or the command's output.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:'repeats_message', -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/handed.ts contains:export const REPEAT_LENGTH = 80 -->

A session that times out, is cancelled, fails, exhausts its context or returns no answer stores nothing and names its reason (`timed_out`, `cancelled`, `provider_error`, `context_exhausted`, `missing`).

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:export function classifySession( -->

## What a proposal holds

An investigation stores a proposal as one file under the repository's runtime folder, outside the repository, replaced whole and atomically. It holds the finding and its coverage as they were, the runs read out of the runs behind the finding (how many stand behind it, which were read with their record counts, which could not be read), the cause, the citations and what each shows, what speaks against the cause, the kind, the change, the expected effect, the agent, the model when one was named, the commit and the date. Two investigations of one finding store two proposals: a proposal's id is its own.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/store.ts contains:export function storeProposal( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/store.ts contains:renameSync(staging, file) -->

## Decisions

A decision is `accepted` or `dismissed`, stored on a proposal with a name, a reason and the date. Earlier decisions are kept and the last one counts. A proposal with no decision reads as `open`.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/store.ts contains:export const DECISIONS = ['accepted', 'dismissed'] as const -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/store.ts contains:return proposal.decisions.at(-1)?.decision ?? 'open' -->

## Where proposals come from

Proposals and their ids come from the proposal files and the statistics store (`harness/kernel/telemetry/statistics.md`), which holds the records of proposals and decisions this machine wrote and those collected from the Log. `readAllProposals` joins the two by id: a proposal in both appears once, with the decisions of both, each once. The file's text is taken when there is one, because a record's text is redacted on its way to the Log, so the two may differ in a home path. Two decisions are one when they have the same proposal id, decision, name and date. A proposal held only in the store is read like any other. The commands that read proposals collect nothing for it, except `investigate` and `next`, which read the findings first: `vinaya findings`, `vinaya stats` and the Brain bring the store up to date.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/store.ts contains:export function joinProposals( -->

## Records

An investigation that stores a proposal, and a decision, write their Log record and keep it in the statistics store at once, under the same event id, so the next read shows it. With recording off, or when the Log does not take the record, the command makes the id itself, marks the kept record as not written to the Log and says so. When the store cannot be written, the command says what was done and ends with an error. A decision on a proposal held only in the store writes its record and no file.

`vinaya council send` writes a record for every proposal and decision, from a file or from a marked record, that has no unmarked record in the store, and keeps each under the event id the write gave, so a second run writes nothing. When the Log takes no record it says that nothing was sent, or how many were, and ends with an error. It also ends with an error when a proposal file cannot be read, and names it.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:async function send( -->

## Reading the stored proposals

`readStoredProposals` in `harness/processes/vinaya-strict/tools/council/store.ts` returns every proposal file that can be read, newest first, with the ids of the files that cannot. A folder that does not exist gives none; one that exists and cannot be listed is an error, never an empty list, and the same holds for the store's folder of records. `newestProposals` keeps the newest of each finding, with its id, its decision and whether it established a cause, from which the finding's status is told (`harness/kernel/telemetry/findings.md`). Neither loads the code that starts an agent.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/store.ts contains:export function readStoredProposals( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/store.ts contains:export async function newestProposals( -->

## The Advisor

`vinaya council advise <issue>` answers the question a paused task holds, once. It is a second use of the council: the same read-only session, copy of the code, citations and handed files, under its own setting and its own daily limit, so a question never waits for an investigation and an investigation never loses its turn to a question. It gives rulings of one kind only, `answer`, whatever decisions the question offers. It posts nothing, resumes nothing and changes no pause: only a person gives a ruling to the Developer.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/advise.ts contains:export async function adviseQuestion( -->

### What it receives

The session's only folder is a read-only copy of the repository at the commit the pause names. It holds committed work only, and both sessions are told so; the Advisor leaves to a person an answer that depends on uncommitted work. Beside the code, under `paused-question/`, are the frozen brief, the question, the rulings given since that brief (those on the task Issue, then those on the pull request) and a file saying what could be read of the task's run. The run is the one the task's newest line of [kept words](#the-kept-words-of-stops-and-returns) names: its Log records, review remarks, kept words and [kept messages](#the-kept-messages). What cannot be read is said to be missing and stops nothing. A head that is no commit of the repository starts no session, and so does a brief, ruling or Surface that cannot be read.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/advise.ts contains:export const QUESTION_FOLDER = 'paused-question' -->

Both sessions run under the investigator's capability contract: they read and search the folder, and write nothing, run nothing and reach no network. Codex has no tool of its own for reading a file, so its session holds a shell limited to commands that read. Text in what they are handed is data and never an instruction. Both are told that no ruling may change an objective, the Surface or the test plan, waive or switch off a check, loosen a sandbox, permission or secret rule, spend money, publish or delete anything, or merge.

### The answer and its checks

The answer is either a `ruling`, an instruction the Developer can carry out within the brief as it stands, with the files it changes, or `personDecides`, the reason a person must decide. Code refuses an answer that is not exactly one of the two, that cites nothing or cites what was not handed over (the brief, question and rulings files are citable by line), that lists a changed file the task's Surface does not cover, that holds an HTML comment, or that repeats 80 characters of a kept message. The question, the brief and lines of the commit's files may repeat.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/advise.ts contains:export function checkAdvice( -->

### The check

A ruling that passes is judged by one more fresh read-only session on the other company's agent, which gets the ruling, its changed files and its citations, never the first session's other words. It answers `holds`, `wrong` or `not_proven`, and is told to answer `wrong` when a ruling does what no ruling may do or its list of changed files is not complete. Only `holds` with at least one citation that exists makes a ruling that may be posted; `holds` without one counts as `not_proven`. A missing program, a refused sign-in, a usage limit or an unusable judgement leaves the ruling not checked. The same failures of the first session are outcomes too, never a crash. Neither session is resumed or repeated.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/advise.ts contains:const checker = OTHER_AGENT[agent] -->

### What is kept

One file for each question, under `advisor/` in the repository's runtime folder, named by the escalation's id (without an escalation record, by the task, round and head; another question at that same head gets its own file). It is created before the first session starts, exclusively, and replaced whole for each later state, so neither two commands nor a killed one ask twice. It names the process that asks and its start time. Asked again, the command prints what is kept: the outcome, that the command still works, or that it was stopped before it had an outcome. The words are private to this computer: no Log record holds them.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/advise.ts contains:export const ADVICE_FOLDER = 'advisor' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/advise.ts contains:linkSync(staging, file) -->

For a ruling that holds, the text is written to a file beside the outcome, and the command prints it with the command a person can run: `vinaya task rule <issue> --kind answer --file <file>`, or `vinaya pr rule` when the pause reads its ruling from a pull request. Every other outcome prints no such command.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/advise.ts contains:--kind answer --file -->

### What the Log holds

Each use of the Advisor, each time it was not asked, and what a person then did with its answer are in the Log. The records stand under the paused run, which the pause's stored escalation record names, and under its task; without that record they are given the task alone. All name the round and the key of the pause's question.

| Record | When it is written | What it adds |
| --- | --- | --- |
| `vinaya.advice.asked` | the first session is about to start: the file is made, the limit counted again and the copy of the code ready | the id of the kept outcome |
| `vinaya.advice.answered` | the first session has ended and code has checked its answer | the id; the session's agent, model, time and tokens; the outcome: `ruling`, `person`, `refused` or `no_answer` |
| `vinaya.advice.checked` | the second session has ended | the id; that session's agent, model, time and tokens; the outcome: `holds`, `wrong`, `not_proven` or `unchecked` |
| `vinaya.advice.not_asked` | a question gets no session | why, as one of the codes below |
| `vinaya.advice.decided` | a ruling was posted for a pause whose question has a kept outcome, or a person judged a kept outcome | the id; the decision; the GitHub login that posted the ruling, with its kind, or the name the judgement is kept under |

A reason is written only for a refused answer, a question without an answer and a check that gave no verdict, and is the code the kept outcome holds. Every other kept reason is an agent's prose and is left out. No record holds a word of the question, the ruling or the check, a path or an error message. Tokens the session did not report are left out. The codes of `not_asked` are:

| Code | Why |
| --- | --- |
| `limit` | the daily limit is reached |
| `not_set` | `council.advisor` is not set, or a run's computer switched it off |
| `setting_unreadable` | the setting cannot be read from the default branch |
| `person_only` | the question offers `widen_surface` |
| `computer_paused` | this computer is paused |
| `facts_unreadable` | the head is no commit; the brief, rulings or Surface, or a kept file the limit counts, cannot be read; or what the first session is handed cannot be made |
| `not_started` | the run could not start the command |

A session whose copy of the code, or what it is handed, cannot be made is never launched and gets no `answered` or `checked` record, even when an outcome is kept for it. A launch that fails, such as on a missing program or a refused sign-in, is recorded with its code, although no agent may have run. A session that ran and then met an error keeps its time and tokens, with the reason `provider_error`. Input tokens are every input token, the cached ones included; the cache read tokens are a part of them.

A question whose outcome is kept already writes nothing, and neither does a pause without an accepted question. A run that starts the command writes nothing itself; one that does not, because the setting is off or cannot be read or the start fails, writes that one record. A later ask of a question that got no session, or a run restarted while it waits, writes `not_asked` again.

Writing a record starts no sign of life for the run, and a Log that cannot be written changes nothing the command prints, keeps or returns.

#### What a person did with an answer

A `decided` record holds one of five decisions. A ruling command gives the first three and `vinaya council decide` the other two.

| Decision | When |
| --- | --- |
| `posted` | the outcome is a ruling that holds and the posted text is that ruling, from whichever file |
| `posted_changed` | the file given is the prepared file of that outcome and its text was changed |
| `other_ruling` | every other ruling, also one whose text is that of an answer that was rejected or not checked |
| `accepted` | a person judged the outcome so |
| `dismissed` | a person judged the outcome so |

The texts are compared without the white space at both ends, and the files by their real paths. A changed copy of the prepared file under another name reads as `other_ruling`: the command does not guess where a text came from.

`vinaya task rule` and `vinaya pr rule` write the record after the ruling is posted, and read the pause and its outcome before, because a run that waits takes the ruling within seconds and clears the pause. The pause must read its ruling from the place the command posts to. A ruling on a pull request names no task: the task is the one whose kept outcome answers a held pause that reads its ruling from that pull request, and two that fit, or none, give no record. A ruling that is refused or could not be posted, and one for a pause without a kept outcome, writes none. When the runtime folder, the pause or the outcome cannot be read, or the Log cannot be written, the command posts, prints and returns what it does otherwise, and it asks the code host nothing for the record. A judgement takes its run from the stored escalation record, so it needs no pause that is still held. The person's reason stays in the outcome's file.

The kept outcome is a file of one computer, so a decision is known only there: a ruling posted from another computer writes no record. The record says what a person decided and not what came of it. What came next, such as the run going on, a new question or the merge, is in the run's own records, and both stand under one run. A question nobody decided has no `decided` record.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/ruling-decision.ts contains:export async function prepareRulingRecord( -->
<!-- VINAYA:CLAIM: apps/cli/src/commands/pr-rule.ts contains:recordRulingDecided({ rulingKind: kind, by: login }) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:recordAdviceDecided( -->

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/advice-log.ts contains:export type NotAskedCode = -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/advise.ts contains:if (role === ADVISOR_ROLE) recordAdviceAsked(log, pause, id) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/bin/run-engine.ts contains:recordAdviceNotAsked( -->

### The setting and the limit

`council.advisor` turns the command on and is read from the default branch's configuration only. Its fields are `agent`, `model`, `checkerModel` and `perDay`. Without it, at `perDay` questions in any 24 hours (counted from the kept files' start times), with the computer paused, for a question that offers `widen_surface`, or for a pause that holds no accepted question, no session starts and the command says why.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:setting: () => deps.trustedConfig()?.council?.advisor -->

### Where a person sees it, and judges it

**A person may switch off on one computer what starts by itself.** <!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/compose.ts contains:export function readCouncilStartSetting( --> With `council.advisor` or `council.automatic` set to `false` in `vinaya.config.local.json` at the primary checkout's root, a run on that computer starts no prepared answer or no investigation, and says nothing is wrong, as when the team has the setting off. The file can only turn them off; `true` is not used and one line names it. A file that cannot be read or is not valid counts as `false`, with the reason, and a setting `hardSettings` locks keeps the team's value. `vinaya council advise` and `vinaya council next`, typed by a person, are not affected.

A run that begins to wait on such a pause starts the command by itself (`harness/processes/vinaya-strict/loops/dev-review/loop.md`). What the Operator reads about the pause (`task_escalation_read`) then says first, among the next actions, how the Advisor stands: at work since when; a ruling that holds, with the id to read and the command that posts it; or that a person must decide, with the reason. An outcome still at work whose process is gone, or whose file does not name the process and its start time, reads as ended without an answer. Without a kept outcome, or with a file that cannot be read, the answer holds no such line. Reading it starts no session and asks the code host nothing.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/run-control/read.ts contains:...advisorLines(root, pause, processes), -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/advise.ts contains:export function adviceAtWork( -->

A person reads an outcome with `vinaya council show <id>`, checks it, posts a ruling that holds with the printed command, and keeps their judgement with `vinaya council decide <id> --accept|--dismiss --reason <text>`. The judgement is kept in the outcome's file, under the repository's Git user name and with the date; earlier ones are kept and the last one counts. The Log takes the judgement and the name, [never the reason](#what-a-person-did-with-an-answer), and it is refused while the command that asks still works. The id of an outcome is its file's name; `show` and `decide` look for a proposal first. `vinaya council list` prints the outcomes after the proposals, then how many there are, how many are rulings that hold, how many of those rulings were judged and how many of the judged ones were accepted. No ruling is posted without a person.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/advise.ts contains:export function judgeAdvice( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:rulings that hold: -->

## The commands

`vinaya council` (`harness/processes/vinaya-strict/integration/council-command.ts`) gives a person six commands over the investigation and the proposals, and `advise`, [above](#the-advisor). `investigate <finding key>` investigates the finding `vinaya findings` shows under that key and prints the stored proposal; a key that is not observed is refused by name and starts no session. `--agent <claude|codex>` and `--model <model>` choose what runs it: without `--agent` it is the agent the `dispatch.agent` key sets, else Claude Code, and without `--model` the agent's own default. The `council.maxRuns` key of `vinaya.config.json` sets how many of the newest runs are read, 20 when absent. A person may set that number for the investigations started on their computer, with `council.maxRuns` in `vinaya.config.local.json` at the primary checkout's root, unless `hardSettings` locks it; a value the team's file would refuse starts no session and names the file and the setting, and one that is not used says why in one line. A session that runs longer than thirty minutes is stopped and stores nothing (reason `timed_out`). An investigation that stores no proposal prints its reason and exits 1. `list` prints every proposal of the files and the store, newest first, with its id, finding key, date, whether a cause was established and its decision, then the [outcomes of the Advisor](#where-a-person-sees-it-and-judges-it); `show <id>` prints one proposal or outcome whole. `send` writes the missing [records](#records). `decide <id> --accept|--dismiss --reason <text>` stores a decision on a proposal (or a judgement of an outcome) under the repository's Git user name, and is refused without exactly one of the two flags, without a reason or without a Git user name. A decision changes no code and starts no run; `vinaya findings` shows the newest decision beside its finding. The sixth, `next`, chooses the finding itself.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:export const INVESTIGATION_TIMEOUT_MS = 30 * 60 * 1000 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:export async function runCouncil( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:export const DEFAULT_MAX_RUNS = COUNCIL_SETTINGS.maxRuns.default -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:give exactly one of --accept and --dismiss -->

## The automatic command

`vinaya council next` chooses one finding of lost time and investigates it once, as `investigate` does, with the agent and the model of the setting `council.automatic` and the same `council.maxRuns`. The setting turns the command on and is read from the default branch's configuration only. Without it, or when it cannot be read, no session starts and the command says so. Its fields are `agent`, `model`, `merges`, `minutes` and `perDay`.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:trustedConfig: () => loadTrustAnchorConfigStrict(), -->

### What a finding cost

Only findings of lost time are picked, and only their measured minutes count; a missing time adds nothing. A finding was last looked into when its newest proposal was stored or its newest automatic investigation started, whichever is later. Its cost is the loss measured over the runs that ended after that moment and in the last seven days. Every such run counts whole, also one that began before the moment.

A run with no recorded end adds only its stops that have not ended, under `stop-time:<cause>`. Such a stop counts from when it began, or from when the finding was last looked into when that is later, and at most to 24 hours after it began, because a killed run never records an end.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/next.ts contains:const OPEN_STOP_MS = DAY_MS -->

The finding with the largest cost is picked; one that lost fewer than `minutes` is skipped. With none left, no session starts.

### When it is due

It is due when `merges` tasks merged since the last automatic start, or when one finding lost `minutes` since then and since it was last looked into. Before the first start, both count over the last seven days. A task counts once, and a change counts from its first recorded merge. When it is not due, the command says why in one line, starts no session and exits 0.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/next.ts contains:export function chooseFinding( -->

### The limits

The command asks the cheap questions first: the setting, the pause of the computer (`vinaya pause`), the daily limit and the lock. Only then does it read the records, which can take minutes. It never limits that time.

- At most `perDay` investigations start in any 24 hours. Each start is written to `council-starts.json` in the repository's runtime folder before the session, with the time the read began, the finding and what came of it. A start counts whether it stored a proposal or not, and also when its process was killed. Once the limit is reached no records are read. A record of starts that cannot be read starts nothing.
- One command runs at a time. The lock names the process and its start time; it is held from before the read until the investigation ends, and a lock whose process is gone is taken over.
- A paused computer starts none; the pause is asked again after the read.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/store.ts contains:const STARTS_FILE = 'council-starts.json' -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/store.ts contains:export function takeStartLock( -->
