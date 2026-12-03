import { expect, it } from 'bun:test'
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
