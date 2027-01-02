import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'bun:test'
import { LOOP_PAUSED_MARKER, PRINCIPAL_RULING_MARKER } from '@harness/workflow/tools/legacy-markers'
import { defaultControlStoreDeps } from '@harness/kernel/connectors/checkpoint/control-store/index'
import { tasksExecutionRoot } from '@harness/kernel/run-paths'
import {
  type PauseState,
  pauseStatePath,
  writeEscalationRecord,
  writePauseState
} from '@harness/workflow/loops/dev-review/driver/pause-resume'
import { adviceFolder, type AdviceRecord, writeRulingFile } from '@harness/workflow/tools/council/advise'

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
  principals: string[] | null = ['daniboomerang'],
  hooks: { callsLog?: string; beforePost?: string; failView?: boolean } = {}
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
${hooks.callsLog ? `echo "$1 $2 $3" >> "${hooks.callsLog}"` : ''}
if { [ "$1" = "pr" ] && [ "$2" = "comment" ]; } || [ "$3" = "POST" ]; then
  ${hooks.beforePost ?? ':'}
fi
if [ "$1" = "api" ] && [ "\${2#*contents/vinaya.config.json}" != "$2" ]; then
  ${configAnswer}
fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then
  echo '${JSON.stringify({ login })}'
  exit 0
fi
if [ "$2" = "view" ]; then
  ${hooks.failView ? 'echo "gh: connection reset" >&2; exit 1' : ':'}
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

  it.each(['pr', 'task'])('refuses and posts nothing when the read of the comments is rejected (%s rule)', (target) => {
    const repo = tempDir('pr-rule-repo-')
    const filePath = writeFixture(repo, 'ruling.md', 'Ruling text.\n')
    const { path, commentsLogPath } = stubGh(
      { comments: [] },
      'https://github.com/acme/widget/pull/1#issuecomment-1',
      'daniboomerang',
      ['daniboomerang'],
      { failView: true }
    )

    const r = runCli([target, 'rule', '1', '--kind', 'continue', '--file', filePath], repo, path)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(target === 'pr' ? '`gh pr view`' : '`gh issue view`')
    expect(readFileSync(commentsLogPath, 'utf-8')).toBe('')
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

// ── What the Log says of a ruling that answers a kept outcome of the Advisor ─

const HEAD = 'a'.repeat(40)
const RULING = 'Keep the name.'
const COMMENT_URL = 'https://github.com/acme/widget/issues/7#issuecomment-1'

type Outcome = AdviceRecord['outcome']
const holds: Outcome = {
  kind: 'ruling',
  ruling: RULING,
  changedFiles: [],
  citations: [],
  check: { agent: 'codex', model: 'm', reason: 'seen' }
}

/** A repository whose runtime folder, Log folder and `gh` are all its own. */
function advised(options: { beforePost?: (runtime: string) => string } = {}) {
  const root = tempDir('pr-rule-advice-')
  const runtime = join(root, 'runtime')
  mkdirSync(runtime)
  // The command runs in a folder of its own: the Log takes no folder inside the one it runs in.
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const callsLog = join(root, 'calls.log')
  writeFileSync(callsLog, '')
  const stub = stubGh({ comments: [] }, COMMENT_URL, 'daniboomerang', ['daniboomerang'], {
    callsLog,
    ...(options.beforePost ? { beforePost: options.beforePost(runtime) } : {})
  })
  // A session the loop dispatched hands its own `VINAYA_*` down; none of it belongs to this repository.
  const inherited = Object.fromEntries(
    Object.keys(process.env)
      .filter((key) => key.startsWith('VINAYA_'))
      .map((key) => [key, undefined])
  )
  const env = { ...inherited, ...stub.path, HOME: root, VINAYA_RUNTIME_DIR: runtime }

  const pause = (task: number, pr: number | null): PauseState => {
    const escalationId = `${task}-1-${HEAD}`
    return {
      task,
      round: 1,
      head: HEAD,
      branch: `task/x/${task}`,
      prNumber: pr,
      reason: 'escalation',
      pausedAt: '2026-12-22T00:00:00.000Z',
      escalationId,
      acceptedResult: {
        status: 'needs_ruling',
        task,
        round: 1,
        head: HEAD,
        escalationId,
        question: 'Which name?',
        decisions: ['proceed_as_briefed'],
        summary: 'a name'
      }
    }
  }
  /** A paused task with its escalation record; `outcome` absent keeps no file. */
  const paused = (task = 7, pr: number | null = null, outcome?: Outcome): string => {
    const id = `${task}-1-${HEAD}`
    writeEscalationRecord(
      {
        task,
        round: 1,
        head: HEAD,
        branch: `task/x/${task}`,
        pr,
        runId: `run-${task}`,
        agent: 'claude',
        reason: 'escalation',
        briefHash: null,
        objectivesVersion: null,
        rulingOrdinal: 0,
        policyDigest: 'p',
        retriedByItself: true
      },
      defaultControlStoreDeps(() => tasksExecutionRoot(runtime))
    )
    writePauseState(runtime, pause(task, pr))
    if (outcome !== undefined) {
      mkdirSync(adviceFolder(runtime), { recursive: true })
      const record: AdviceRecord = {
        schemaVersion: 1,
        escalationId: id,
        task,
        round: 1,
        head: HEAD,
        question: 'digest',
        startedAt: '2026-12-22T00:00:00.000Z',
        state: 'done',
        outcome
      }
      writeFileSync(join(adviceFolder(runtime), `${id}.json`), JSON.stringify(record))
    }
    return id
  }
  const file = (text: string, name = 'ruling.md'): string => writeFixture(root, name, text)
  const rule = (target: 'pr' | 'task', number: number, path: string, extra: string[] = []): CliResult =>
    runCli([target, 'rule', String(number), '--kind', 'answer', '--file', path, ...extra], repo, env)

  /** Every `decided` record of the Log folder, with the run whose file holds it. */
  const decided = (): Array<Record<string, string | number | undefined>> => {
    const logs = join(runtime, 'logs')
    if (!existsSync(logs)) return []
    return (readdirSync(logs, { recursive: true }) as string[])
      .filter((name) => name.endsWith('.logs.jsonl'))
      .flatMap((name) =>
        readFileSync(join(logs, name), 'utf8')
          .split('\n')
          .filter((line) => line !== '')
          .flatMap((line) => JSON.parse(line).resourceLogs)
          .flatMap((resource) => resource.scopeLogs)
          .flatMap((scope) => scope.logRecords)
          .filter((record) => record.eventName === 'vinaya.advice.decided')
          .map((record) => {
            const attributes = Object.fromEntries(
              record.attributes.map((a: { key: string; value: Record<string, string> }) => [
                a.key,
                a.value.stringValue ?? Number(a.value.intValue)
              ])
            )
            return { file: name, ...attributes }
          })
      )
  }
  const decisions = (): unknown[] => decided().map((record) => record['vinaya.advice.decision'])
  return { root, runtime, callsLog, posted: stub.commentsLogPath, paused, file, rule, decided, decisions }
}

describe('a ruling on a pause the Advisor kept an outcome for', () => {
  it.each([
    { target: 'task' as const, number: 7, pr: null },
    { target: 'pr' as const, number: 12, pr: 12 }
  ])('leaves one record with the run, the task, the id, the kind and the login ($target rule)', (route) => {
    const h = advised()
    const id = h.paused(7, route.pr, holds)
    const r = h.rule(route.target, route.number, h.file(`${RULING}\n`))
    expect(r.status, r.stderr).toBe(0)
    expect(h.decided()).toHaveLength(1)
    const [record] = h.decided()
    expect(record?.file).toContain('run-7')
    expect(record).toMatchObject({
      'vinaya.advice.issue': 7,
      'vinaya.advice.id': id,
      'vinaya.advice.decision': 'posted',
      'vinaya.ruling.kind': 'answer',
      'vinaya.actor': 'daniboomerang'
    })
  })

  it.each([
    { target: 'task' as const, number: 7, pr: null },
    { target: 'pr' as const, number: 12, pr: 12 }
  ])('is unchanged when the run takes the pause while the comment is posted ($target rule)', (route) => {
    const h = advised({ beforePost: (runtime) => `rm -f "${pauseStatePath(runtime, 7)}"` })
    h.paused(7, route.pr, holds)
    const r = h.rule(route.target, route.number, h.file(RULING))
    expect(r.status, r.stderr).toBe(0)
    expect(existsSync(pauseStatePath(h.runtime, 7))).toBe(false)
    expect(h.decisions()).toEqual(['posted'])
  })

  const person: Outcome = { kind: 'person', reason: 'money', citations: [] }
  const rejected: Outcome = { kind: 'rejected', verdict: 'wrong', ruling: RULING, reason: 'no' }
  const cases: Array<[string, Outcome, (h: ReturnType<typeof advised>, id: string) => string, string]> = [
    ['the prepared file as it was', holds, (h, id) => writeRulingFile(h.runtime, id, RULING), 'posted'],
    [
      'a copy of the prepared file',
      holds,
      (h, id) => {
        const copy = join(h.root, 'copy.md')
        copyFileSync(writeRulingFile(h.runtime, id, RULING), copy)
        return copy
      },
      'posted'
    ],
    [
      'the prepared file with one changed word',
      holds,
      (h, id) => writeRulingFile(h.runtime, id, 'Drop the name.'),
      'posted_changed'
    ],
    ['a changed copy', holds, (h) => h.file('Drop the name.\n'), 'other_ruling'],
    ['a ruling beside an answer a person must decide', person, (h) => h.file(RULING), 'other_ruling'],
    ['the text of a rejected answer', rejected, (h) => h.file(RULING), 'other_ruling']
  ]
  it.each(cases)('says what was posted: %s', (_name, outcome, path, decision) => {
    const h = advised()
    const id = h.paused(7, null, outcome)
    const r = h.rule('task', 7, path(h, id))
    expect(r.status, r.stderr).toBe(0)
    expect(h.decisions()).toEqual([decision])
  })

  it('writes no record for a refused ruling or a failed post', () => {
    const refused = advised()
    refused.paused(7, null, holds)
    expect(refused.rule('task', 7, refused.file('VERDICT: APPROVE\n')).status).toBe(1)
    expect(refused.decided()).toEqual([])

    for (const target of ['task', 'pr'] as const) {
      const failed = advised({ beforePost: () => 'exit 1' })
      failed.paused(7, target === 'pr' ? 12 : null, holds)
      expect(failed.rule(target, target === 'pr' ? 12 : 7, failed.file(RULING)).status).toBe(1)
      expect(failed.decided()).toEqual([])
    }
  })

  it('writes no record for a pause without an outcome, or a pull request that two pauses name', () => {
    const without = advised()
    without.paused(7, null)
    expect(without.rule('task', 7, without.file(RULING)).status).toBe(0)
    expect(without.decided()).toEqual([])

    const two = advised()
    two.paused(7, 12, holds)
    two.paused(8, 12, holds)
    expect(two.rule('pr', 12, two.file(RULING)).status).toBe(0)
    expect(two.decided()).toEqual([])
  })

  /** Each breaks one thing the record needs, in a repository that otherwise has an outcome to record. */
  const damages: Array<[string, (runtime: string, id: string) => void]> = [
    ['a damaged outcome', (runtime, id) => writeFileSync(join(adviceFolder(runtime), `${id}.json`), 'not json')],
    ['a damaged pause', (runtime) => writeFileSync(pauseStatePath(runtime, 7), '{')],
    [
      'a file where the runtime folder belongs',
      (runtime) => {
        rmSync(runtime, { recursive: true })
        writeFileSync(runtime, '')
      }
    ],
    [
      'a file where the folder of outcomes belongs',
      (runtime) => {
        rmSync(adviceFolder(runtime), { recursive: true })
        writeFileSync(adviceFolder(runtime), '')
      }
    ],
    [
      'a Log folder that cannot be written',
      (runtime) => {
        rmSync(join(runtime, 'logs'), { recursive: true, force: true })
        writeFileSync(join(runtime, 'logs'), '')
      }
    ]
  ]
  describe.each([
    { target: 'task' as const, number: 7, pr: null },
    { target: 'pr' as const, number: 12, pr: 12 }
  ])('prints, posts and returns what it does without an outcome ($target rule)', (route) => {
    it.each(damages)('with %s', (_name, damage) => {
      const run = (outcome: Outcome | undefined) => {
        const h = advised()
        const id = h.paused(7, route.pr, outcome ?? holds)
        if (outcome === undefined) rmSync(join(adviceFolder(h.runtime), `${id}.json`))
        const path = h.file(RULING)
        damage(h.runtime, id)
        const r = h.rule(route.target, route.number, path)
        const plain = (text: string) => text.replaceAll(h.root, '<root>')
        return {
          status: r.status,
          stdout: plain(r.stdout),
          stderr: plain(r.stderr),
          posted: readFileSync(h.posted, 'utf8'),
          calls: readFileSync(h.callsLog, 'utf8')
        }
      }
      const today = run(undefined)
      expect(today.status, today.stderr).toBe(0)
      expect(run(holds)).toEqual(today)
    })
  })
})
