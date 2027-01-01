import { spawnSync } from 'node:child_process'
import { surfaceInOf, type TaskInput } from '@harness/workflow/executing/actions'
import { globCoversPath } from '@harness/workflow/tools/task-contract/issue-validation'

// Which order a task's round takes: its small selection of tests before the reviewers, or beside them. The whole
// choice is `reviewOrderOf`, so every step that needs the order asks this one function and reads its reason.

/** Names, by its Issue number, the one task that tries the new order before the default branch sets the setting. */
export const ROUND_TESTS_TRIAL_ENV = 'VINAYA_ROUND_TESTS_TRIAL'

/** Whether this run is the trial of `task`: the variable holds exactly that Issue number. */
export function isRoundTestsTrial(task: number, env: Readonly<Record<string, string | undefined>>): boolean {
  return env[ROUND_TESTS_TRIAL_ENV]?.trim() === String(task)
}

export interface ReviewOrder {
  order: 'tests-first' | 'beside'
  reason: string
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const GITHUB_FOLDER = '.github'

/**
 * Whether an `in:` glob reaches into `.github`, by the Surface checks' own matcher: an entry that names the folder,
 * one inside it or one above it. The whole-repository entries that matcher reads as plain names count too.
 */
function coversGithub(glob: string): boolean {
  const plain = glob.replace(/^\.\//, '')
  return plain === '' || plain === '.' || plain.startsWith('**') || globCoversPath(plain, GITHUB_FOLDER)
}

/** The NUL-separated paths a git read lists, or null when it fails. */
function gitPaths(cwd: string, args: readonly string[]): string[] | null {
  const read = spawnSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  return read.status === 0 ? read.stdout.split('\0').filter((path) => path !== '') : null
}

/**
 * The order `head` is judged in. The tests go first only when the default branch asks for small test rounds (or this
 * run is the task's trial) and neither the task's Surface nor its branch touches `.github`. Anything that cannot be
 * read keeps the tests beside the reviewers.
 */
export async function reviewOrderOf(task: TaskInput, head: string): Promise<ReviewOrder> {
  const trial = task.v2?.roundTestsTrial === true
  const answer = (order: ReviewOrder['order'], reason: string): ReviewOrder => ({
    order,
    reason: trial ? `trial of this task (${ROUND_TESTS_TRIAL_ENV} names Issue ${task.issueNumber}); ${reason}` : reason
  })
  let setting: 'change' | 'selection' | undefined
  try {
    setting = task.v2?.roundTestsSetting?.()
  } catch (error) {
    return answer('beside', `the default branch's round-tests setting could not be read: ${message(error)}`)
  }
  if (setting !== 'change') return answer('beside', 'the default branch does not set prePush.roundTests to "change"')
  // Empty for a brief that cannot be read, is not wired, or holds no `**Surface in:**` line.
  const surfaceIn = await surfaceInOf(task)
  if (surfaceIn.length === 0) return answer('beside', "the task's Surface could not be read")
  // Without rename detection, so a file moved out of the folder counts too.
  const changed = gitPaths(task.worktreePath, ['diff', '--no-renames', '--name-only', '-z', `origin/main...${head}`])
  if (changed === null) return answer('beside', "the branch's changed files could not be read against origin/main")
  if (surfaceIn.some(coversGithub)) return answer('beside', `the task's Surface covers a path in ${GITHUB_FOLDER}`)
  const touched = changed.find((path) => path.startsWith(`${GITHUB_FOLDER}/`))
  if (touched !== undefined) return answer('beside', `the branch changes ${touched}`)
  return answer('tests-first', 'the round runs small test selections and nothing in .github is in reach')
}
