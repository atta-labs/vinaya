/**
 * Direct-main-push detection and incident reporting. The CLI shim
 * (`bin/check-direct-main-push.ts`) makes the one forge call (the
 * commits→pulls association API: `GET /repos/{owner}/{repo}/commits/{sha}/pulls`,
 * which GitHub documents as returning "the merged Pull Request that
 * introduced the commit to the repository" for a commit on the default
 * branch) and passes the result in here.
 *
 * Detection only, never prevention here: prevention lives at
 * `.husky/pre-push` (ring 0) and the repository ruleset (ring 1). This
 * predicate only decides whether the pushed commit is
 * legitimate (associated with a merged PR) — the CLI shim opens an
 * incident Issue and fails the run loudly on a violation; it never reverts
 * or mutates anything (Principal decision, brief §11).
 */

import type { Tracker } from '../../adapters/tracker/tracker'
import { ensureLabelExists } from './ensure-label'

export type DirectMainPushFact = {
  sha: string
  /** PR numbers the commits→pulls association API reports as MERGED for this commit. Empty when the commit has no associated merged PR — i.e. it was pushed directly. */
  associatedMergedPrNumbers: number[]
}

export type DirectMainPushResult =
  | { verdict: 'legitimate'; mergedPrNumber: number }
  | { verdict: 'direct-push'; sha: string }

/**
 * `legitimate` — at least one merged PR is associated with this commit (the
 *   normal case: a squash-merge or merge commit that landed via a PR).
 * `direct-push` — no associated merged PR at all. This is the violation:
 *   either a genuine direct push, or (equivalently suspicious) a commit the
 *   association API cannot explain.
 */
export function checkDirectMainPush(fact: DirectMainPushFact): DirectMainPushResult {
  const [first] = fact.associatedMergedPrNumbers
  if (first !== undefined) return { verdict: 'legitimate', mergedPrNumber: first }
  return { verdict: 'direct-push', sha: fact.sha }
}

/** Reports one incident for a commit, including when its label could not be ensured. */
export async function reportDirectPushIncident(
  tracker: Tracker,
  sha: string,
  label: string,
  canWriteRepository: (login: string) => Promise<boolean>,
  warn: (error: unknown) => void,
  followUp = ''
): Promise<boolean> {
  const marker = `<!-- ${label} -->`
  const title = `Direct push to main detected: ${sha.slice(0, 12)}`
  const commit = `Commit \`${sha}\` landed on \`main\``
  // An earlier incident may have been written without the label. Search by phrase
  // and check the body so a mention or a matching shortened SHA cannot hide a finding.
  const matches = await tracker.listTasks({ text: sha, state: 'all' })
  const incidents = matches.filter(
    (task) => task.title === title && task.body?.includes(marker) && task.body.includes(commit)
  )
  if (
    incidents.some(
      (task) =>
        task.labels.some((name) => name.toLowerCase() === label.toLowerCase()) || task.author === 'github-actions[bot]'
    )
  )
    return false
  // A public issue can copy the report body. For an unlabeled report, use
  // repository write access to recognize other maintainers across retries.
  const authors = new Set(incidents.flatMap((task) => (task.author === undefined ? [] : [task.author.toLowerCase()])))
  for (const author of authors) {
    try {
      if (await canWriteRepository(author)) return false
    } catch (error) {
      warn(error)
    }
  }
  const description = 'A commit landed on main with no associated merged PR (ring-2 detection)'
  let labels: string[] = []
  try {
    await ensureLabelExists(tracker, label, description)
    labels = [label]
  } catch (error) {
    warn(error)
  }
  await tracker.createTask({
    title,
    labels,
    body: [
      marker,
      '**Direct push to `main` detected — no associated merged PR.**',
      '',
      `${commit} but the commits→pulls association API reports no merged pull request that introduced it.`,
      '',
      `This is a detection-only finding — nothing was reverted or mutated.${followUp}`
    ].join('\n')
  })
  return true
}
