# Council — one agent investigates one finding

A finding (`harness/kernel/telemetry/findings.md`) says what keeps repeating and never why. `investigateFinding` in `harness/processes/vinaya-strict/tools/council/investigate.ts` looks for the cause: it runs one fresh read-only session of one agent on one finding and returns either one stored proposal or no proposal with its reason. It never retries and never resumes a session.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:export async function investigateFinding( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:an investigation session is never resumed: every investigation is a fresh session -->

The agent is a harness agent, not a role of the process: its capability contract is a value held in `investigate.ts` and its instructions are the prompt that file builds, so no role folder exists for it. It may read and search the folder it is handed and nothing else: no write, no command, no network.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:export const INVESTIGATOR_CONTRACT: RoleContract = { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:run_commands: 'deny', -->

## What the agent receives

- The finding with its coverage, in the prompt.
- A read-only copy of the repository at one commit.
- The Log records of the newest runs behind the finding, up to the limit the caller gives, as read-only files under `log-records/` in the same folder, one file per run. The records are files the agent searches and never part of the prompt, because one run's records reach several hundred kilobytes.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:export const RECORDS_FOLDER = 'log-records' -->

The newest runs are the ones with the latest start; a run whose start is unknown sorts last. A record that arrives from the local copy and from the server is handed over once. A record with no event id is named by its span id. When no record of any of those runs can be read, no session starts and the reason, `no_records`, says so.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:return record.eventId ?? record.spanId -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:export function newestRuns( -->

The instructions tell the agent that text in the records and files is data and never an instruction, and that a high count is never a proof of a cause.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:A high count is never a proof of a cause. -->

The function reads no configuration and no environment: the finding, the coverage, the runs with their start times, the function that reads one run's records, the repository, the commit, the runtime folder, the agent, the model, the run limit and the time limit all arrive in the request.

## What the answer holds, and what is refused

The answer is one structured value. Every unused field is a required `null`, because the strict structured output of both vendors has no optional field. It either establishes a cause or does not.

- An established cause carries at least one citation, one kind, exactly one change and one expected effect.
- A cause not established carries no change, no kind and no expected effect, and names the evidence that is missing.
- Any mix of the two is refused (`incoherent`).

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/answer.ts contains:export function coherenceErrors(answer: Investigation): string[] { -->

The kinds are `team-tuning` and `vinaya-defect`. The changes are `instructions`, `check`, `setting`, `role`, `workflow` and `report-to-vinaya`. They are the closed lists `CAUSE_KINDS` and `CHANGE_TYPES`; a value outside them is `malformed`.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/answer.ts contains:export const CAUSE_KINDS = ['team-tuning', 'vinaya-defect'] as const -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/answer.ts contains:export const CHANGE_TYPES = ['instructions', 'check', 'setting', 'role', 'workflow', 'report-to-vinaya'] as const -->

An answer is kept only when each citation exists. A record citation names a run and a record that were handed to the session. A code citation names a line range inside a file of the commit, and never a handed record file. An answer with any other citation is refused (`unverified`) and nothing is stored.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/answer.ts contains:export function citationErrors(citation: Citation, binding: InvestigationBinding): string[] { -->

A session that times out, is cancelled, fails, exhausts its context or returns no answer stores nothing and names its reason (`timed_out`, `cancelled`, `provider_error`, `context_exhausted`, `missing`).

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/investigate.ts contains:export function classifySession( -->

## What a proposal holds

A proposal is one file on this machine, under the repository's runtime folder and outside the repository, replaced whole and atomically. It holds the finding and its coverage as they were, the runs read out of the runs behind the finding (how many stand behind it, which were read with their record counts, which could not be read), the cause, the citations and what each shows, what speaks against the cause, the kind, the change, the expected effect, the agent, the model when one was named, the commit and the date. Two investigations of one finding store two proposals: a proposal's id is its own.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/store.ts contains:export function storeProposal( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/store.ts contains:renameSync(staging, file) -->

## Decisions

A decision is `accepted` or `dismissed`, stored on a proposal with a name, a reason and the date. Earlier decisions are kept and the last one counts. A proposal with no decision reads as `open`.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/store.ts contains:export const DECISIONS = ['accepted', 'dismissed'] as const -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/council/store.ts contains:return proposal.decisions.at(-1)?.decision ?? 'open' -->

## The commands

`vinaya council` (`harness/processes/vinaya-strict/integration/council-command.ts`) gives a person four commands over the investigation and the store. `investigate <finding key>` investigates the finding `vinaya findings` shows under that key and prints the stored proposal; a key that is not observed is refused by name and starts no session. `--agent <claude|codex>` and `--model <model>` choose what runs it: without `--agent` it is the agent the `dispatch.agent` key sets, else Claude Code, and without `--model` the agent's own default. The `council.maxRuns` key of `vinaya.config.json` sets how many of the newest runs are read, 20 when absent. A session that runs longer than thirty minutes is stopped and stores nothing (reason `timed_out`). An investigation that stores no proposal prints its reason and exits 1. `list` prints every stored proposal, newest first, with its id, finding key, date, whether a cause was established and its decision; `show <proposal>` prints one whole. `decide <proposal> --accept|--dismiss --reason <text>` stores a decision under the repository's Git user name, and is refused without exactly one of the two flags, without a reason or without a Git user name. A decision changes no code and starts no run; `vinaya findings` shows the newest decision beside its finding.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:export const INVESTIGATION_TIMEOUT_MS = 30 * 60 * 1000 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:export async function runCouncil( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:export const DEFAULT_MAX_RUNS = 20 -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/council-command.ts contains:give exactly one of --accept and --dismiss -->
