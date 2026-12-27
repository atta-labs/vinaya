import { execFileSync } from 'node:child_process'
import { worktreeCheckEnv } from '../loops/dev-review/driver/developer-defaults'

/** The open-or-not pull request for a branch, as `gh pr view <branch>` reports it. */
export interface PullRequestView {
  number: number
  body: string
  headRefOid: string
  state: string
  isDraft?: boolean
}

/** Reads `branch`'s pull request from the forge; throws when there is none. */
export function ghPullRequestView(branch: string): PullRequestView {
  const out = execFileSync('gh', ['pr', 'view', branch, '--json', 'number,body,headRefOid,state,isDraft'], {
    encoding: 'utf8'
  })
  return JSON.parse(out) as PullRequestView
}

/**
 * The pull-request environment the PR-body checks read, exactly as CI gives
 * `check --all`: the branch, plus the number, live body and head once an open
 * pull request exists. No pull request, a closed one, a draft or a failed read
 * gives the branch alone.
 */
export function pullRequestCheckEnv(
  branch: string,
  read: (branch: string) => PullRequestView = ghPullRequestView
): Record<string, string> {
  try {
    const pr = read(branch)
    if (pr.state !== 'OPEN' || pr.isDraft === true) return worktreeCheckEnv({ branch, prNumber: null, body: null })
    return worktreeCheckEnv({ branch, prNumber: pr.number, body: pr.body, head: pr.headRefOid })
  } catch (err) {
    // The Engine's retrying read names a read that failed (bound spent, or refused): its answer is unknown, so it
    // stops the round and is never taken for an absent pull request. The forge's own "no pull requests found" answer
    // still reads as none, and so does any failure of the unwrapped read the standalone loop makes.
    const message = err instanceof Error ? err.message : String(err)
    if (message.startsWith('forge read pullRequestView failed') && !/no pull requests? found/i.test(message)) throw err
    return worktreeCheckEnv({ branch, prNumber: null, body: null })
  }
}
