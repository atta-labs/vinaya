/**
 * Whether one label exists, and idempotent label-minting. The existence of a
 * label is read by its name, never looked up in a list of labels: a list
 * holds one page, so a label past it would read as missing.
 *
 * No command runs here. Each caller hands in its own runner, which takes the
 * arguments of a `gh` command and fails the way `execFileSync` does, with the
 * error output kept: that output is what tells a missing label from any other
 * failure. A runner that turns a failure into an empty text must not be used.
 *
 * Mints lazily, on first use, by design — never called to bootstrap the
 * full process-specific label vocabulary ahead of
 * need.
 */

export type LabelExistenceIo = {
  /** Runs `gh` with these arguments; throws on failure, error output included. */
  gh: (args: string[]) => unknown
  createLabel: (repoFlag: string, name: string, description: string, color: string) => void
  /**
   * Handed a read that failed for another reason than a missing label, after
   * which the label is still created. Absent, that failure is thrown and
   * nothing is created.
   */
  onReadFailure?: (error: unknown) => void
}

export const LABEL_COLOR = 'B60205'

/** False only for an HTTP 404 answer; any other failure is thrown back. */
function falseIfMissing(error: unknown): false {
  const message = error instanceof Error ? error.message : String(error)
  const stderr = (error as { stderr?: unknown } | null)?.stderr
  if (/\(HTTP 404\)/.test(`${message}\n${stderr ?? ''}`)) return false
  throw error
}

/**
 * Whether the repository has the label `name`. `repoFlag` is `owner/repo`, or
 * `{owner}/{repo}` for `gh` to fill in from the folder it runs in. Answers
 * with a promise when the runner does.
 */
export function labelExists(repoFlag: string, name: string, gh: (args: string[]) => Promise<unknown>): Promise<boolean>
export function labelExists(repoFlag: string, name: string, gh: (args: string[]) => unknown): boolean
export function labelExists(
  repoFlag: string,
  name: string,
  gh: (args: string[]) => unknown
): boolean | Promise<boolean> {
  try {
    const answer = gh(['api', `repos/${repoFlag}/labels/${encodeURIComponent(name)}`])
    return answer instanceof Promise ? answer.then(() => true, falseIfMissing) : true
  } catch (error) {
    return falseIfMissing(error)
  }
}

export function ensureLabelExists(repoFlag: string, name: string, description: string, io: LabelExistenceIo): void {
  try {
    if (labelExists(repoFlag, name, io.gh)) return
  } catch (error) {
    if (!io.onReadFailure) throw error
    io.onReadFailure(error)
  }
  io.createLabel(repoFlag, name, description, LABEL_COLOR)
}
