import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSyncBudgeted } from '@harness/kernel/conformance/unit/process-fixture'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'

// `postIssuePauseComment` as assembled: the real executor, tracker and trusted-Principal read, over a stand-in `gh`.
// It runs in a process of its own, since the runtime folder is resolved once per process.

const MODULE = join(import.meta.dir, '..', '..', 'loops', 'dev-review', 'driver', 'pause-resume.ts')
const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..', '..')

/** A `gh` whose first comment post lands and then answers nothing but an error. */
const STAND_IN = `#!/usr/bin/env bun
const { appendFileSync, existsSync, readFileSync } = require('node:fs')
const args = process.argv.slice(2)
const log = process.env.POSTS_LOG
if (args[1]?.includes('contents/vinaya.config.json')) {
  console.log(Buffer.from(JSON.stringify({ principals: ['ada'] })).toString('base64'))
} else if (args[1] === '-X' && args[2] === 'POST') {
  const body = args.find((a) => a.startsWith('body=')).slice('body='.length)
  appendFileSync(log, JSON.stringify(body) + '\\n')
  console.error('gh: connection reset')
  process.exit(1)
} else if (args[1]?.includes('/comments')) {
  const posted = existsSync(log) ? readFileSync(log, 'utf8').split('\\n').filter(Boolean) : []
  console.log(
    JSON.stringify(
      posted.map((line, i) => ({
        id: i + 1,
        body: JSON.parse(line),
        html_url: 'https://github.com/acme/widget/issues/9#issuecomment-' + (i + 1),
        created_at: '2026-01-01T00:00:00Z',
        user: { login: 'ada' }
      }))
    )
  )
} else {
  console.error('unexpected gh call: ' + args.join(' '))
  process.exit(1)
}
`

describe('postIssuePauseComment', () => {
  test('a post whose answer was lost is found and reported posted, once, and a repeat posts nothing', () => {
    const dir = fixtureDir('issue-pause-comment-')
    const gh = join(dir, 'gh')
    const log = join(dir, 'posts.log')
    writeFileSync(gh, STAND_IN)
    chmodSync(gh, 0o755)
    const script = join(dir, 'run.ts')
    writeFileSync(
      script,
      `import { postIssuePauseComment } from ${JSON.stringify(MODULE)}
const post = () => postIssuePauseComment(9, 'task/issue-9', 1, 'escalation', 'a ruling is owed')
console.log(JSON.stringify([await post(), await post()]))
`
    )

    const run = spawnSyncBudgeted(process.execPath, [script], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env.PATH ?? ''}`,
        HOME: dir,
        GITHUB_REPOSITORY: 'acme/widget',
        VINAYA_REPO: 'acme/widget',
        VINAYA_DEV_REVIEW_LOOP_PAUSE_COMMENT_RETRY_BACKOFF_MS: '0',
        POSTS_LOG: log
      }
    })

    expect(run.status, run.stderr).toBe(0)
    const results = JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '') as { posted: boolean }[]
    expect(results.map((r) => r.posted)).toEqual([true, true])
    expect(existsSync(log)).toBe(true)
    expect(readFileSync(log, 'utf8').split('\n').filter(Boolean)).toHaveLength(1)
  })
})
