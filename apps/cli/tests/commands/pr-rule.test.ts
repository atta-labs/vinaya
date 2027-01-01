import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'bun:test'
import { LOOP_PAUSED_MARKER, PRINCIPAL_RULING_MARKER } from '@harness/workflow/tools/legacy-markers'

const CLI_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const INDEX = join(CLI_ROOT, 'src', 'index.ts')

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

type CliResult = { status: number; stdout: string; stderr: string }

function runCli(args: string[], cwd: string, env: Record<string, string | undefined>): CliResult {
  try {
    const stdout = execFileSync('bun', [INDEX, ...args], {
      encoding: 'utf8',
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...env }
    })
    return { status: 0, stdout, stderr: '' }
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string }
    return { status: err.status ?? 1, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') }
  }
}

/**
 * A `gh` stub answering `pr view <n> --json comments` from a fixture JSON
 * file (never inline-echoed — avoids shell-quoting a JSON string) and
 * `pr comment <n> --body-file <path>` by appending the posted body to a log,
 * one entry per call, then printing `commentUrl`. The default branch's
 * `vinaya.config.json` (`gh api repos/<owner>/<repo>/contents/...`) answers
 * with `principals`, or with a 404 when `principals` is `null`; the returned
 * env names the repository through `GITHUB_REPOSITORY`, so the read resolves
 * one without a git remote.
 */
function stubGh(
  commentsJson: unknown,
  commentUrl: string,
  login = 'daniboomerang',
  principals: string[] | null = ['daniboomerang']
): { path: Record<string, string>; commentsLogPath: string } {
  const dir = tempDir('pr-rule-stub-')
  const commentsJsonPath = join(dir, 'comments.json')
  const commentsLogPath = join(dir, 'posted.log')
  writeFileSync(commentsJsonPath, JSON.stringify(commentsJson))
  writeFileSync(commentsLogPath, '')
  const configAnswer = principals
    ? `echo '${Buffer.from(JSON.stringify({ principals })).toString('base64')}'; exit 0`
    : 'echo "gh: Not Found (HTTP 404)" >&2; exit 1'
  const gh = join(dir, 'gh')
  writeFileSync(
    gh,
    `#!/bin/sh
if [ "$1" = "api" ] && [ "\${2#*contents/vinaya.config.json}" != "$2" ]; then
  ${configAnswer}
fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then
  echo '${JSON.stringify({ login })}'
  exit 0
fi
if [ "$2" = "view" ]; then
  cat "${commentsJsonPath}"
  exit 0
fi
if [ "$1" = "api" ] && [ "$2" = "-X" ] && [ "$3" = "POST" ]; then
  case "$4" in
    repos/acme/widget/issues/*/comments) ;;
    *) exit 1 ;;
  esac
  issue="\${4#repos/acme/widget/issues/}"
  body="\${6#body=}"
  echo "issue:\${issue%/comments}" >> "${commentsLogPath}"
  printf '%s' "$body" >> "${commentsLogPath}"
  echo "---" >> "${commentsLogPath}"
  echo '${JSON.stringify({ id: 1, html_url: commentUrl, body: '', user: { login }, created_at: '2026-01-01T00:00:00Z' })}'
  exit 0
fi
if [ "$1" = "pr" ] && [ "$2" = "comment" ]; then
  bodyFile="$5"
  echo "$1:$3" >> "${commentsLogPath}"
  cat "$bodyFile" >> "${commentsLogPath}"
  echo "---" >> "${commentsLogPath}"
  echo "${commentUrl}"
  exit 0
fi
exit 1
`
  )
  chmodSync(gh, 0o755)
  return {
    path: {
      PATH: `${dir}:${process.env.PATH ?? ''}`,
      GITHUB_REPOSITORY: 'acme/widget',
      VINAYA_REPO: 'acme/widget',
      GH_REPO: 'acme/widget'
    },
    commentsLogPath
  }
}

function writeFixture(dir: string, name: string, content: string): string {
  const p = join(dir, name)
  writeFileSync(p, content)
  return p
}

describe('vinaya pr rule', () => {
  it('requires --file', () => {
    const repo = tempDir('pr-rule-repo-')
    const r = runCli(['pr', 'rule', '1', '--kind', 'continue'], repo, {})
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('--file')
  })

  it('refuses a file whose first line is a plain VERDICT — nothing posted', () => {
    const repo = tempDir('pr-rule-repo-')
    const filePath = writeFixture(repo, 'ruling.md', 'VERDICT: APPROVE\n\nSome ruling text.\n')
    const { path, commentsLogPath } = stubGh({ comments: [] }, 'https://github.com/acme/widget/pull/1#issuecomment-1')

    const r = runCli(['pr', 'rule', '1', '--kind', 'continue', '--file', filePath], repo, path)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('verdict')
    expect(readFileSync(commentsLogPath, 'utf-8')).toBe('')
  })

  it('refuses a bolded VERDICT line — the extractor tolerates emphasis', () => {
    const repo = tempDir('pr-rule-repo-')
    const filePath = writeFixture(repo, 'ruling.md', '**VERDICT: PASS**\n\nSecurity ruling text.\n')
    const { path, commentsLogPath } = stubGh({ comments: [] }, 'https://github.com/acme/widget/pull/1#issuecomment-1')

    const r = runCli(['pr', 'rule', '1', '--kind', 'continue', '--file', filePath], repo, path)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('verdict')
    expect(readFileSync(commentsLogPath, 'utf-8')).toBe('')
  })

  it('refuses a VERDICT line on line 9 only — still a whole-body candidate', () => {
    const repo = tempDir('pr-rule-repo-')
    const lines = ['Ruling preamble.', '', 'More context.', '', 'Still more.', '', 'And more.', '', 'VERDICT: APPROVE']
    const filePath = writeFixture(repo, 'ruling.md', `${lines.join('\n')}\n`)
    const { path, commentsLogPath } = stubGh({ comments: [] }, 'https://github.com/acme/widget/pull/1#issuecomment-1')

    const r = runCli(['pr', 'rule', '1', '--kind', 'continue', '--file', filePath], repo, path)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('verdict')
    expect(readFileSync(commentsLogPath, 'utf-8')).toBe('')
  })

  it('allows a blockquoted VERDICT mention — the extractor ignores it, and the gate does too', () => {
    const repo = tempDir('pr-rule-repo-')
    const filePath = writeFixture(
      repo,
      'ruling.md',
      'The reviewer wrote:\n\n> VERDICT: PASS\n\nThe Principal overrules that reading for reason X.\n'
    )
    const { path, commentsLogPath } = stubGh({ comments: [] }, 'https://github.com/acme/widget/pull/1#issuecomment-1')

    const r = runCli(['pr', 'rule', '1', '--kind', 'continue', '--file', filePath], repo, path)
    expect(r.status).toBe(0)
    // `.trim()` alone isn't enough: an unresolvable trust-anchor repo (no git
    // remote in this tempDir) prints its own warning line to stdout first.
    expect(r.stdout.trim().split('\n').pop()).toBe('https://github.com/acme/widget/pull/1#issuecomment-1')
    const posted = readFileSync(commentsLogPath, 'utf-8')
    expect(posted).toContain('<!-- vinaya:principal:ruling:1-1 kind=continue -->')
    expect(posted).toContain('> VERDICT: PASS')
  })

  it('refuses a first line reading as an escalation', () => {
    const repo = tempDir('pr-rule-repo-')
    const filePath = writeFixture(repo, 'ruling.md', 'ESCALATE: severity: strategy\n\nSomething is contested.\n')
    const { path, commentsLogPath } = stubGh({ comments: [] }, 'https://github.com/acme/widget/pull/1#issuecomment-1')

    const r = runCli(['pr', 'rule', '1', '--kind', 'continue', '--file', filePath], repo, path)
    expect(r.status).toBe(1)
    expect(readFileSync(commentsLogPath, 'utf-8')).toBe('')
  })

  it('numbers the marker from existing ruling comments on the forge, never a local counter', () => {
    const repo = tempDir('pr-rule-repo-')
    const filePath = writeFixture(repo, 'ruling.md', 'The scope changes to include the migration script.\n')
    const { path, commentsLogPath } = stubGh(
      {
        comments: [
          { body: `<!-- ${PRINCIPAL_RULING_MARKER.old}:1-1 -->\nEarlier ruling.\n` },
          { body: 'unrelated comment' }
        ]
      },
      'https://github.com/acme/widget/pull/1#issuecomment-9'
    )

    const r = runCli(['pr', 'rule', '1', '--kind', 'continue', '--file', filePath], repo, path)
    expect(r.status).toBe(0)
    const posted = readFileSync(commentsLogPath, 'utf-8')
    expect(posted).toContain('<!-- vinaya:principal:ruling:1-2 kind=continue -->')
  })

  it('refuses a non-numeric PR ref before ever checking who is authenticated', () => {
    const repo = tempDir('pr-rule-repo-')
    const filePath = writeFixture(repo, 'ruling.md', 'Scope clarified.\n')
    // No gh on PATH at all — a working `gh` should never be reached for a
    // malformed ref; format is validated purely from argv first.
    const r = runCli(
      ['pr', 'rule', 'https://github.com/acme/widget/pull/1', '--kind', 'continue', '--file', filePath],
      repo,
      {}
    )
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('bare PR number')
  })

  it('refuses when the authenticated actor is not an allowlisted principal — nothing posted', () => {
    const repo = tempDir('pr-rule-repo-')
    const filePath = writeFixture(repo, 'ruling.md', 'Scope clarified.\n')
    const { path, commentsLogPath } = stubGh(
      { comments: [] },
      'https://github.com/acme/widget/pull/1#issuecomment-1',
      'some-random-collaborator'
    )

    const r = runCli(['pr', 'rule', '1', '--kind', 'continue', '--file', filePath], repo, path)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('Principal-only')
    expect(readFileSync(commentsLogPath, 'utf-8')).toBe('')
  })

  it('refuses when the default branch configures no principals — names the fix, nothing posted', () => {
    const repo = tempDir('pr-rule-repo-')
    const filePath = writeFixture(repo, 'ruling.md', 'Scope clarified.\n')
    const { path, commentsLogPath } = stubGh(
      { comments: [] },
      'https://github.com/acme/widget/pull/1#issuecomment-1',
      'daniboomerang',
      null
    )

    const r = runCli(['pr', 'rule', '1', '--kind', 'continue', '--file', filePath], repo, path)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('"check":"principal-only"')
    expect(r.stderr).toContain('no Principal is configured')
    expect(r.stderr).toContain('add \\"principals\\": [...] to vinaya.config.json on the default branch')
    expect(readFileSync(commentsLogPath, 'utf-8')).toBe('')
  })
})

const KINDS = [
  'continue',
  'fresh-run',
  'answer',
  'send-back',
  'rerun',
  'cancel',
  'dismiss-finding',
  'plan-form-fix',
  'widen-surface',
  'change-objectives',
  'waive'
]

describe.each([
  { target: 'pr', args: ['pr', 'rule'], label: 'PR', gh: 'pr' },
  { target: 'issue', args: ['task', 'rule'], label: 'Issue', gh: 'issue' }
])('vinaya $args — typed ruling on the $label route', ({ args, gh }) => {
  const url = 'https://github.com/acme/widget/issues/7#issuecomment-1'

  it.each(KINDS)('posts the %s kind in the marker, numbered from the forge', (kind) => {
    const repo = tempDir('pr-rule-repo-')
    const filePath = writeFixture(repo, 'ruling.md', 'Ruling text.\n')
    const { path, commentsLogPath } = stubGh({ comments: [{ body: 'unrelated' }] }, url)

    const r = runCli([...args, '7', '--kind', kind, '--file', filePath], repo, path)
    expect(r.status).toBe(0)
    const posted = readFileSync(commentsLogPath, 'utf-8')
    expect(posted).toContain(`${gh}:7`)
    expect(posted).toContain(`<!-- vinaya:principal:ruling:7-1 kind=${kind} -->\nRuling text.`)
  })

  it('posts to the repository the comments were read from', () => {
    const repo = tempDir('pr-rule-repo-')
    const filePath = writeFixture(repo, 'ruling.md', 'Ruling text.\n')
    const read = { comments: [], url: 'https://github.com/acme/widget/issues/7' }
    const { path, commentsLogPath } = stubGh(args[0] === 'task' ? read : { comments: [] }, url)
    // The stand-in takes an Issue post for `acme/widget` only; the environment names another repository.
    const env = args[0] === 'task' ? { ...path, VINAYA_REPO: 'acme/other' } : path

    const r = runCli([...args, '7', '--kind', 'continue', '--file', filePath], repo, env)

    expect(r.status).toBe(0)
    expect(readFileSync(commentsLogPath, 'utf-8')).toContain(`${gh}:7`)
  })

  it('refuses a missing kind, an unknown kind, a repeated kind and the = form — nothing posted', () => {
    const repo = tempDir('pr-rule-repo-')
    const filePath = writeFixture(repo, 'ruling.md', 'Ruling text.\n')
    const { path, commentsLogPath } = stubGh({ comments: [] }, url)
    const cases = [
      ['7', '--file', filePath],
      ['7', '--kind', 'approve', '--file', filePath],
      ['7', '--kind', '--file', filePath],
      ['7', '--kind', 'continue', '--kind', 'waive', '--file', filePath],
      ['7', '--kind=continue', '--file', filePath]
    ]
    for (const rest of cases) {
      const r = runCli([...args, ...rest], repo, path)
      expect(r.status).toBe(1)
      expect(r.stderr).toContain('kind')
    }
    expect(readFileSync(commentsLogPath, 'utf-8')).toBe('')
  })

  it('refuses a file that carries its own ruling marker — nothing posted', () => {
    const repo = tempDir('pr-rule-repo-')
    const filePath = writeFixture(repo, 'ruling.md', 'Ruling text.\n<!-- vinaya:principal:ruling:7-9 kind=waive -->\n')
    const { path, commentsLogPath } = stubGh({ comments: [] }, url)

    const r = runCli([...args, '7', '--kind', 'continue', '--file', filePath], repo, path)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('pr-rule-marker')
    expect(readFileSync(commentsLogPath, 'utf-8')).toBe('')
  })

  it('refuses a non-numeric target and a verdict-grammar file — nothing posted', () => {
    const repo = tempDir('pr-rule-repo-')
    const verdict = writeFixture(repo, 'verdict.md', 'VERDICT: APPROVE\n')
    const plain = writeFixture(repo, 'ruling.md', 'Ruling text.\n')
    const { path, commentsLogPath } = stubGh({ comments: [] }, url)

    expect(runCli([...args, '7a', '--kind', 'continue', '--file', plain], repo, path).status).toBe(1)
    expect(runCli([...args, '7', '--kind', 'continue', '--file', verdict], repo, path).status).toBe(1)
    expect(readFileSync(commentsLogPath, 'utf-8')).toBe('')
  })
})

/**
 * A `gh` stub for `task rule`'s pause-place read: `issue view` answers the
 * Issue's comments and the pull requests that close it, `pr view <n>` answers
 * that pull request's file (or fails when none is written), a comment call
 * appends to the post log.
 */
function stubPausePlace(opts: { issue: unknown; prs: Record<number, unknown> }): {
  path: Record<string, string>
  postedLog: string
} {
  const dir = tempDir('task-rule-pause-')
  const postedLog = join(dir, 'posted.log')
  writeFileSync(postedLog, '')
  writeFileSync(join(dir, 'issue.json'), JSON.stringify(opts.issue))
  for (const [n, body] of Object.entries(opts.prs)) writeFileSync(join(dir, `pr-${n}.json`), JSON.stringify(body))
  const config = Buffer.from(JSON.stringify({ principals: ['daniboomerang'] })).toString('base64')
  const gh = join(dir, 'gh')
  writeFileSync(
    gh,
    [
      '#!/bin/sh',
      `if [ "$1" = "api" ] && [ "\${2#*contents/vinaya.config.json}" != "$2" ]; then echo '${config}'; exit 0; fi`,
      `if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo '{"login":"daniboomerang"}'; exit 0; fi`,
      `if [ "$1" = "issue" ] && [ "$2" = "view" ]; then cat "${dir}/issue.json"; exit 0; fi`,
      'if [ "$1" = "pr" ] && [ "$2" = "view" ]; then',
      `  if [ -f "${dir}/pr-$3.json" ]; then cat "${dir}/pr-$3.json"; exit 0; fi`,
      '  echo "boom" >&2; exit 1',
      'fi',
      'if [ "$1" = "api" ] && [ "$2" = "-X" ] && [ "$3" = "POST" ] && [ "$4" = "repos/acme/widget/issues/7/comments" ]; then',
      `  echo "issue:7" >> "${postedLog}"`,
      `  echo '{"html_url":"https://github.com/acme/widget/issues/7#issuecomment-1","body":"","created_at":"2026-01-01T00:00:00Z"}'`,
      '  exit 0',
      'fi',
      'exit 1',
      ''
    ].join('\n')
  )
  chmodSync(gh, 0o755)
  return {
    path: {
      PATH: `${dir}:${process.env.PATH ?? ''}`,
      GITHUB_REPOSITORY: 'acme/widget',
      VINAYA_REPO: 'acme/widget',
      GH_REPO: 'acme/widget'
    },
    postedLog
  }
}

describe('vinaya task rule — the pause place', () => {
  const pause = (createdAt: string, spelling: 'current' | 'old' = 'current') => ({
    body: `<!-- ${LOOP_PAUSED_MARKER[spelling]}:escalation -->\npaused`,
    createdAt
  })
  const closing = [{ number: 12 }]
  const run = (stub: { path: Record<string, string> }) => {
    const repo = tempDir('task-rule-repo-')
    const filePath = writeFixture(repo, 'ruling.md', 'Ruling text.\n')
    return runCli(['task', 'rule', '7', '--kind', 'continue', '--file', filePath], repo, stub.path)
  }

  it('refuses naming the pull request and pr rule when the pull request holds the newest pause — nothing posted', () => {
    const stub = stubPausePlace({
      issue: { comments: [pause('2026-12-01T10:00:00Z')], closedByPullRequestsReferences: closing },
      prs: { 12: { state: 'OPEN', comments: [pause('2026-12-02T10:00:00Z', 'old')] } }
    })
    const r = run(stub)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('PR 12')
    expect(r.stderr).toContain('vinaya pr rule 12')
    expect(readFileSync(stub.postedLog, 'utf-8')).toBe('')
  })

  it('posts on the Issue when the Issue holds the newest pause', () => {
    const stub = stubPausePlace({
      issue: { comments: [pause('2026-12-03T10:00:00Z')], closedByPullRequestsReferences: closing },
      prs: { 12: { state: 'OPEN', comments: [pause('2026-12-02T10:00:00Z')] } }
    })
    expect(run(stub).status).toBe(0)
    expect(readFileSync(stub.postedLog, 'utf-8')).toContain('issue:7')
  })

  it('posts on the Issue when no open pull request closes it, or the pull request is not open', () => {
    const none = stubPausePlace({ issue: { comments: [pause('2026-12-01T10:00:00Z')] }, prs: {} })
    expect(run(none).status).toBe(0)
    const merged = stubPausePlace({
      issue: { comments: [], closedByPullRequestsReferences: closing },
      prs: { 12: { state: 'MERGED', comments: [pause('2026-12-02T10:00:00Z')] } }
    })
    expect(run(merged).status).toBe(0)
  })

  it('refuses and says to retry when a pull request read fails — nothing posted', () => {
    const stub = stubPausePlace({ issue: { comments: [], closedByPullRequestsReferences: closing }, prs: {} })
    const r = run(stub)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('Retry')
    expect(readFileSync(stub.postedLog, 'utf-8')).toBe('')
  })
})
