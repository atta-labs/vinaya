/**
 * The package's narration entry, `@attalabs/vinaya-log-sdk/narration`: the part that turns a record into one line of
 * plain words — the narrator, the kinds of line, the seat names it takes, and the wording rule for a wait. Every
 * name it exports is also exported by the root entry.
 */
export { type NarratableRecord, narrate, type SeatNames } from './narration/narrate.js'
export {
  NARRATION_KINDS,
  type NarrationKind,
  type NarrationLine,
  pauseWords,
  plainText,
  type PushProgressDetail,
  pushProgressWords,
  reasonWaitsOn
} from './narration/wording.js'
