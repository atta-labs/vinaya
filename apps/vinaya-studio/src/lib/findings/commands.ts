/**
 * The commands a person copies to investigate a finding and to decide a proposal, built in this one place. A finding
 * key can hold any character a record held, so it is written as one literal shell word; this file imports nothing that
 * needs Node, so the browser builds the same text.
 */

/** A control character or a line break: no command is given for text that holds one. */
const UNPRINTABLE = /[\p{Cc}\u2028\u2029]/u

const PROPOSAL_ID = /^[0-9]{8}T[0-9]{9}Z-[0-9a-f]{8}$/

/** The text as one literal word of a shell: inside single quotes nothing is expanded, and a quote is closed around. */
function shellWord(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`
}

/** The command that investigates the finding under `key`; `null` when no safe command can be written for it. */
export function investigateCommand(key: string): string | null {
  // A leading hyphen would be read as an option, whatever the quoting.
  if (key === '' || key.startsWith('-') || UNPRINTABLE.test(key)) return null
  return `vinaya council investigate ${shellWord(key)}`
}

/**
 * The command that accepts or dismisses a proposal, with the reason left empty for the person to fill in: the command
 * refuses an empty one. `null` when `id` is no proposal id.
 */
export function decideCommand(id: string, decision: 'accept' | 'dismiss'): string | null {
  return PROPOSAL_ID.test(id) ? `vinaya council decide ${id} --${decision} --reason ''` : null
}
