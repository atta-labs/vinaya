/**
 * The package's sender entry, `@attalabs/vinaya-log-sdk/sender`: the part that sends the local copy of the Log to the
 * Log server and reports what it sent. Every name it exports is also exported by the root entry.
 */
export { type LocalCopyReport, type SendLocalCopyOptions, sendLocalCopy } from './sender/send.js'
