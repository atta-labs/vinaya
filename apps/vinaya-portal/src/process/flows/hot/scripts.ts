import { agentName, L } from '../../fixtures/scripts'
import type { Agent, ChatLine } from '../../types'

/**
 * A vibe issue's pairing: the Principal and their agent fix it live on a branch, with no Issue yet.
 * `fixtures/index.ts` reads this one for the vibe flow, by agent; the walk renames the agent too.
 */
export const hotChat = (agent: Agent): ChatLine[] => [
  L('cmd', agent),
  L('out', `${agentName(agent)} · atta-labs/shop · fix/cli-temp-dir`),
  L('me', 'The CLI test fails one CI run in five. Fix it with me now.'),
  L('ag', 'Two tests share TMPDIR. Each test now gets its own temp dir. 50 runs locally, 0 failures.'),
  L('me', 'Good. Commit it.')
]

/** A vibe issue's execution: the hooks, then one command writes the Issue, opens the pull request and reviews it. */
export const hotExec: ChatLine[] = [
  L('cmd', 'git commit -m "Fix(cli): temp dir per test"'),
  L('hook', 'pre-commit · biome · typecheck · vinaya-check --diff-only'),
  L('ok', 'checks green', {
    log: [{ name: 'checks.ran', detail: 'where=hook failed=0' }],
    gates: [1, 0, 0]
  }),
  L('cmd', 'vinaya vibe ship --agent claude'),
  L('out', 'Issue drafted from the finished change · fingerprint printed · nothing published yet'),
  L('cmd', 'vinaya vibe ship --approve <fingerprint>'),
  L('out', 'Issue #1001 published · brief frozen · pushed as task/issue-1001', {
    log: [{ name: 'change.pushed', detail: 'task/issue-1001', tone: 'hot' }],
    gates: [2, 0, 0]
  }),
  L('out', 'Pull request #1472 opened · Closes #1001', {
    log: [{ name: 'change.opened', detail: '#1472', tone: 'hot' }],
    gates: [2, 1, 0]
  }),
  L('ev', 'code reviewer and security reviewer, in parallel', {
    log: [{ name: 'agent.sent', detail: 'reviewer ×2 · workflow=vibe', tone: 'hot' }]
  }),
  L('ok', 'APPROVE · PASS · required checks green', {
    log: [{ name: 'review.verdicts', detail: 'code=approve security=pass' }],
    gates: [2, 2, 0]
  }),
  L('ok', 'merged by the Principal · #1472 → main', {
    log: [{ name: 'change.merged', detail: '#1472' }],
    gates: [2, 2, 2],
    scene: { done: 1 }
  })
]

/** A vibe issue's Self-improvement: the vibe run's report, read beside the month; one finding, and it is planned. */
export const improverReportChat: ChatLine[] = [
  L('ev', 'report ready · #1001 · vibe · 9 min · 1 review · 0 problems caught'),
  L('ag', 'I read it beside the month. The third vibe fix in apps/cli tests in 30 days.'),
  L('ag', 'The change: plan it. Every test gets its own temp dir. Open it as a {project} in {tracker}?'),
  L('me', 'Yes, open it.')
]
