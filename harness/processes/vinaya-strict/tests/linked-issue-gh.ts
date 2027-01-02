import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A `gh` on `PATH` for a command run as a program: it answers the read of the linked Issue, keeps the body each
 * pull-request write hands it, and refuses every other request.
 */
export function linkedIssueGh(
  options: { title?: string; body?: string; unreadable?: boolean; liveBody?: string } = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-linked-issue-gh-'))
  const sent = join(dir, 'sent.md')
  const calls = join(dir, 'calls.log')
  const issue = join(dir, 'issue.json')
  const pull = join(dir, 'pull.json')
  const title = options.title ?? '[sample-v1] 1 — Fix(x): Keep the list saved'
  writeFileSync(calls, '')
  writeFileSync(
    issue,
    JSON.stringify({
      number: 1,
      html_url: 'https://github.com/o/r/issues/1',
      created_at: '2027-01-01T00:00:00Z',
      updated_at: '2027-01-01T00:00:00Z',
      title,
      body: options.body ?? '',
      state: 'open',
      labels: [],
      assignees: []
    })
  )
  writeFileSync(
    pull,
    JSON.stringify({ headRefName: 'fix/clean-body', files: [], title: 'Fix: x', body: options.liveBody ?? '' })
  )
  writeFileSync(
    join(dir, 'gh'),
    `#!/bin/sh
echo "$@" >> '${calls}'
if [ "$1" = "api" ]; then
  case "$2" in
    repos/o/r/issues/*) ${options.unreadable ? 'exit 1' : `cat '${issue}'; exit 0`} ;;
  esac
  exit 1
fi
if [ "$1 $2" = "pr view" ]; then cat '${pull}'; exit 0; fi
if [ "$1 $2" = "pr create" ] || [ "$1 $2" = "pr edit" ]; then
  while [ $# -gt 0 ]; do
    if [ "$1" = "--body-file" ]; then cat "$2" > '${sent}'; fi
    shift
  done
  echo 'https://github.com/o/r/pull/7'
  exit 0
fi
exit 1
`
  )
  chmodSync(join(dir, 'gh'), 0o755)
  return {
    env: { PATH: `${dir}:${process.env.PATH ?? ''}`, GH_REPO: 'o/r' },
    /** The body of the last pull-request write, or `null` when there was none. */
    sent: () => (existsSync(sent) ? readFileSync(sent, 'utf8') : null),
    calls: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    cleanup: () => rmSync(dir, { recursive: true, force: true })
  }
}
