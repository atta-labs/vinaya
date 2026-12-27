import { describe, expect, test } from 'bun:test'
import { retryingForge } from '../bin/run-engine'
import { pullRequestCheckEnv, type PullRequestView } from '../executing/pull-request-env'
import { testForge } from './round-fakes'

const reader = (pr: PullRequestView | Error) => (branch: string) => {
  expect(branch).toBe('task/issue-7')
  if (pr instanceof Error) throw pr
  return pr
}

describe('pullRequestCheckEnv', () => {
  test('a draft is a task in review: it gives the branch alone', () => {
    const env = pullRequestCheckEnv('task/issue-7', () => ({
      number: 7,
      body: 'draft body',
      headRefOid: 'abc',
      state: 'OPEN',
      isDraft: true
    }))
    expect(env).toEqual(
      pullRequestCheckEnv('task/issue-7', () => {
        throw new Error('no pull requests found')
      })
    )
  })

  test('an open pull request gives the branch, number, body and head', () => {
    const env = pullRequestCheckEnv(
      'task/issue-7',
      reader({ number: 42, body: 'Closes #7', headRefOid: 'abc123', state: 'OPEN' })
    )
    expect(env).toEqual({
      BRANCH: 'task/issue-7',
      PR_NUMBER: '42',
      PR_BODY: 'Closes #7',
      PULL_REQUEST_HEAD_SHA: 'abc123'
    })
  })

  test('a closed pull request gives the branch alone', () => {
    const env = pullRequestCheckEnv(
      'task/issue-7',
      reader({ number: 42, body: 'x', headRefOid: 'abc', state: 'MERGED' })
    )
    expect(env).toEqual({ BRANCH: 'task/issue-7' })
  })

  test('a failed read (no pull request) gives the branch alone', () => {
    expect(pullRequestCheckEnv('task/issue-7', reader(new Error('no pull requests found')))).toEqual({
      BRANCH: 'task/issue-7'
    })
  })

  const wrapped = (failure: Error) =>
    retryingForge(
      testForge({
        pullRequestView: () => {
          throw failure
        }
      }),
      () => {}
    ).pullRequestView

  test('a pull request view whose retry bound is spent stops the gate, never reads as no pull request', () => {
    const connection = Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT', hostname: 'api.github.com' })
    expect(() => pullRequestCheckEnv('task/issue-7', wrapped(connection))).toThrow(
      'forge read pullRequestView failed after'
    )
  })

  test('an unauthorized pull request view stops the gate at once', () => {
    expect(() => pullRequestCheckEnv('task/issue-7', wrapped(new Error('HTTP 401: Bad credentials')))).toThrow(
      'forge read pullRequestView failed at once'
    )
  })

  test('the forge answering that no pull request exists still gives the branch alone through the wrapper', () => {
    expect(pullRequestCheckEnv('task/issue-7', wrapped(new Error('no pull requests found for branch')))).toEqual({
      BRANCH: 'task/issue-7'
    })
  })
})
