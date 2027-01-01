import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DRAFT_SKIP_CONDITION } from './artifacts.js'
import { draftRunRisks, type WorkflowFile } from './draft-workflow-rights.js'

const READ = 'permissions:\n      contents: read'

/** One workflow with one job; `job` holds the job's own lines. */
function workflow(job: string, { on = 'on: pull_request', top = '' } = {}): string {
  return `name: x\n${on}\n${top}\njobs:\n  build:\n    runs-on: ubuntu-latest\n    ${job}\n`
}

function reasons(text: string): string[] {
  return draftRunRisks([{ path: 'x.yml', text }]).map((risk) => risk.reason)
}

function withSecret(expression: string): string {
  return workflow(`${READ}\n    steps:\n      - run: echo\n        env:\n          KEY: ${expression}`)
}

describe('rights of a draft run', () => {
  it('names a write right in the job', () => {
    expect(reasons(workflow('permissions:\n      issues: write'))).toEqual(['has a write right: issues'])
  })

  it('names a write right in the file when the job writes none', () => {
    const top = 'permissions:\n  contents: write'
    expect(reasons(workflow('steps: []', { top }))).toEqual(['has a write right: contents'])
    expect(reasons(workflow(READ, { top }))).toEqual([])
  })

  it('names write-all, and passes an empty set of rights', () => {
    expect(reasons(workflow('permissions: write-all'))).toEqual(['has a write right: write-all'])
    expect(reasons(workflow('permissions: {}'))).toEqual([])
  })

  it('names a job with no written rights', () => {
    expect(reasons(workflow('steps: []'))).toEqual(['has no written rights'])
  })

  it('names a secret written with a dot', () => {
    expect(reasons(withSecret('${{ secrets.LOG_KEY }}'))).toEqual(['is given the secret LOG_KEY'])
    expect(reasons(workflow(`${READ}\n    if: secrets.LOG_KEY != ''`))).toEqual(['is given the secret LOG_KEY'])
  })

  it('names a secret written with brackets', () => {
    expect(reasons(withSecret("${{ secrets['LOG_KEY'] }}"))).toEqual(['is given the secret LOG_KEY'])
    expect(reasons(withSecret("${{ format('}}', secrets[matrix.key]) }}"))).toEqual(['passes its secrets on'])
  })

  it("names a secret in the file's env", () => {
    const top = 'env:\n  KEY: ${{ secrets.LOG_KEY }}'
    expect(reasons(workflow(READ, { top }))).toEqual(['is given the secret LOG_KEY'])
  })

  it('names secrets that are all passed on', () => {
    expect(reasons(withSecret('${{ toJSON(secrets) }}'))).toEqual(['passes its secrets on'])
    expect(reasons(workflow(`${READ}\n    secrets: inherit`))).toEqual(['passes its secrets on'])
  })

  it('names a job that calls another workflow file', () => {
    expect(reasons(workflow(`${READ}\n    uses: ./.github/workflows/other.yml`))).toEqual([
      'cannot be read: it calls another workflow file'
    ])
  })

  it('names a file that cannot be read', () => {
    for (const text of ['on: [pull_request\njobs:', 'on: pull_request\n', 'jobs: {}\n', '']) {
      expect(draftRunRisks([{ path: 'x.yml', text }])).toEqual([{ path: 'x.yml', job: null, reason: 'cannot be read' }])
    }
  })

  it('does not name the read token alone, nor the word outside an expression', () => {
    expect(reasons(withSecret('${{ secrets.GITHUB_TOKEN }}'))).toEqual([])
    expect(reasons(withSecret("${{ secrets['github_token'] }}"))).toEqual([])
    expect(reasons(withSecret("scan secrets.x ${{ contains(github.head_ref, 'secrets') }}"))).toEqual([])
  })

  it('skips a job with the exact condition, and judges it under any other', () => {
    const job = (condition: string) => `permissions: write-all\n    if: ${condition}`
    expect(reasons(workflow(job(DRAFT_SKIP_CONDITION)))).toEqual([])
    expect(reasons(workflow(job('${{ !github.event.pull_request.draft }}')))).toEqual(['has a write right: write-all'])
  })

  it('judges pull_request and pull_request_target in each way an event list is written', () => {
    const lists = [
      'on: pull_request_target',
      'on: [push, pull_request]',
      'on:\n  - pull_request',
      'on:\n  pull_request:\n    types: [opened]',
      'true: pull_request'
    ]
    for (const on of lists) expect(reasons(workflow('steps: []', { on }))).toEqual(['has no written rights'])
  })

  it('does not judge a workflow that starts only on a push or on workflow_run', () => {
    expect(reasons(workflow('steps: []', { on: 'on: push' }))).toEqual([])
    const on = 'on:\n  workflow_run:\n    workflows: [x]\n    types: [completed]'
    expect(reasons(workflow('permissions:\n      actions: write', { on }))).toEqual([])
  })
})

describe("this repository's workflows are safe for a draft", () => {
  const folder = join(import.meta.dir, '../../../../.github/workflows')
  const files: WorkflowFile[] = readdirSync(folder)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => ({ path: name, text: readFileSync(join(folder, name), 'utf8') }))

  it('names nothing in any file of the workflow folder', () => {
    expect(files.map((file) => file.path)).toContain('vinaya-checks.yml')
    expect(draftRunRisks(files)).toEqual([])
  })

  it('names the checks job and the site preview job once their condition is taken out', () => {
    const line = `    if: ${DRAFT_SKIP_CONDITION}\n`
    const unguarded = files.map(({ path, text }) => ({ path, text: text.replace(line, '') }))
    const named = draftRunRisks(unguarded).map(({ path, job }) => `${path} ${job}`)
    expect([...new Set(named)].sort()).toEqual(['site-preview.yml preview', 'vinaya-checks.yml vinaya-checks'])
  })
})
