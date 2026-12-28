/**
 * The status of a finding: one rule for the command and for a browser page, so both say the same
 * (`harness/kernel/telemetry/findings.md`). Pure: no file access, no clock and no Node import.
 */

export type FindingStatus = 'new' | 'cause not found' | 'proposal waiting' | 'accepted' | 'dismissed'

/** The status a finding has from its newest stored proposal; `decision` is `open`, `accepted` or `dismissed`. */
export function findingStatus(newest: { established: boolean; decision: string } | undefined): FindingStatus {
  if (newest === undefined) return 'new'
  if (newest.decision === 'accepted' || newest.decision === 'dismissed') return newest.decision
  return newest.established ? 'proposal waiting' : 'cause not found'
}

/**
 * The words shown for a status. `null` means the proposals could not be read. Proposals are files of one machine and a
 * Log server holds the runs of every machine, so with one read, `new` only says nobody looked on this machine.
 */
export function statusWords(status: FindingStatus | null, logServerRead: boolean): string {
  if (status === null) return 'unknown'
  if (status === 'new' && logServerRead) return 'not investigated on this machine'
  return status
}
