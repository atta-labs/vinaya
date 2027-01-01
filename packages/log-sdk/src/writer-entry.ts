/**
 * The package's writer entry, `@attalabs/vinaya-log-sdk/writer`: the part that connects to the Log and records into
 * it — the connection and its handle, the settings that decide where records go, the whole-span writer, and the
 * types of every event the handle records. Every name it exports is also exported by the root entry.
 */
export type {
  AgentFailed,
  AgentReturned,
  AgentSent,
  ConfidenceStated,
  StepEnded,
  StepStarted,
  UsageRecorded
} from './writer/agent.js'
export type { InputVersions, Work } from './writer/attributes.js'
export type {
  ChangeConflicted,
  ChangeIncident,
  ChangeMerged,
  ChangeOpened,
  ChangePushed,
  ChangePushProgress,
  ChangeReverted,
  ChangeSaved
} from './writer/change.js'
export type {
  CheckNotPassed,
  ChecksCi,
  ChecksLocal,
  ChecksRan,
  ChecksRead,
  ChecksRerun,
  ToolJudged
} from './writer/checks.js'
export {
  type ConnectOptions,
  connect,
  type LogHandle,
  type ReadableLogRecord,
  type ReadableSpan
} from './writer/connect.js'
export type {
  ActionVerified,
  AdviceAnswered,
  AdviceAsked,
  AdviceChecked,
  AdviceDecided,
  AdviceNotAsked,
  AdvicePause,
  AdviceTurn,
  CommandCompleted,
  FindingJudged,
  ForgeRefusal,
  ForgeWrite,
  ProposalDecided,
  ProposalStored
} from './writer/outside.js'
export type { PersonAnswered, PersonAsked, PersonKind } from './writer/person.js'
export type { FindingsCompared, ReviewVerdicts } from './writer/review.js'
export type { EndRound, PhaseEnded, SentBack, StartRound } from './writer/round.js'
export type { EndRun, ExitKind, Pause, Resume, Stage, StartRun, StopRule, SweptRun, Timers } from './writer/run.js'
export {
  DEFAULT_KEEP_DAYS,
  defaultRuntimeDir,
  type LogsSetting,
  type PassedSettings,
  type ResolvedSettings,
  repoSegment,
  resolveSettings,
  type SettingsResult
} from './writer/settings.js'
export { writeWholeSpan } from './writer/whole-span.js'
