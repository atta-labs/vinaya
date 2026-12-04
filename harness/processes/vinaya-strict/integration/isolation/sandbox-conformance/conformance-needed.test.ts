import { expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture.js'
import { printConformanceNeeded } from './sandbox-launch.js'

const pullRequest = { GITHUB_EVENT_NAME: 'pull_request' }

function output(env: Record<string, string>, changedFiles: () => string[]): string[] {
  const lines: string[] = []
  printConformanceNeeded(env, changedFiles, (line) => lines.push(line))
  return lines
}

it('prints needed=false for a pull request that leaves suite inputs alone', () => {
  expect(output(pullRequest, () => ['README.md'])).toEqual(['needed=false'])
})

it('prints needed=true for a pull request that changes a suite input', () => {
  expect(output(pullRequest, () => ['README.md', 'bun.lock'])).toEqual(['needed=true'])
})

it.each(['push', 'pull_request_target', 'workflow_dispatch'])('prints needed=true on %s', (event) => {
  expect(output({ GITHUB_EVENT_NAME: event }, () => ['README.md'])).toEqual(['needed=true'])
})

it('prints needed=true when the event is missing', () => {
  expect(output({}, () => ['README.md'])).toEqual(['needed=true'])
})

it('prints needed=true when the pull request diff throws', () => {
  expect(
    output(pullRequest, () => {
      throw new Error('no merge base')
    })
  ).toEqual(['needed=true'])
})

it.each(['edit', 'rename'])('requests a runner after a committed %s of a non-ASCII suite path', (change) => {
  const repo = mkdtempSync(join(tmpdir(), 'vinaya-conformance-needed-'))
  const env = stripVinayaEnv()
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key]
  }
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.GIT_CONFIG_GLOBAL = '/dev/null'
  const options = { cwd: repo, env, encoding: 'utf8' as const }
  function git(...args: string[]): void {
    const result = spawnSyncBudgeted('git', args, options)
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  }
  function decision(): string {
    const result = spawnSyncBudgeted(process.execPath, [join(import.meta.dir, 'sandbox-launch.ts')], {
      ...options,
      env: { ...env, ...pullRequest, GIT_DIR: join(repo, '.git'), GIT_WORK_TREE: repo }
    })
    if (result.status !== 0) throw new Error(`sandbox decision failed: ${result.stderr}`)
    return result.stdout
  }
  try {
    git('init', '--quiet', '--template=')
    git('config', 'user.name', 'Sandbox conformance test')
    git('config', 'user.email', 'conformance@example.test')
    git('config', 'core.quotePath', 'true')
    git('config', 'diff.renames', 'true')
    const input = 'harness/processes/vinaya-strict/integration/isolation/sandbox-conformance/café.json'
    mkdirSync(dirname(join(repo, input)), { recursive: true })
    writeFileSync(join(repo, input), '{}\n')
    git('add', '--', input)
    git('commit', '--quiet', '-m', 'base')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    expect(decision()).toBe('needed=false\n')

    if (change === 'rename') {
      git('mv', '--', input, 'outside-suite.json')
    } else {
      writeFileSync(join(repo, input), '{"changed":true}\n')
      git('add', '--', input)
    }
    git('commit', '--quiet', '-m', 'change suite input')
    expect(decision()).toBe('needed=true\n')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})
