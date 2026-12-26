import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  execErrorText,
  formatResetUtc,
  isGithubRateLimitError,
  rateLimitBudget,
  rateLimitMessage,
  readRateLimitReset
} from './github-rate-limit'

// 2026-10-18T14:05:00Z
const RESET = Date.UTC(2026, 9, 18, 14, 5, 0) / 1000

function reply(graphql: { remaining: number; reset: number }, core: { remaining: number; reset: number }): string {
  return JSON.stringify({
    resources: {
      core: { limit: 5000, used: 5000 - core.remaining, ...core },
      graphql: { limit: 5000, used: 5000 - graphql.remaining, ...graphql }
    }
  })
}

describe('isGithubRateLimitError', () => {
  it("matches GitHub's primary and secondary rate-limit wording", () => {
    expect(isGithubRateLimitError('GraphQL: API rate limit exceeded for user ID 1234567.')).toBe(true)
    expect(isGithubRateLimitError('HTTP 403: API rate limit exceeded for 203.0.113.7.')).toBe(true)
    expect(isGithubRateLimitError('API rate limit already exceeded for user ID 1.')).toBe(true)
    expect(isGithubRateLimitError('You have exceeded a secondary rate limit. Please wait a few minutes.')).toBe(true)
  })

  it('does not match an error that merely mentions GitHub', () => {
    expect(isGithubRateLimitError('error connecting to api.github.com')).toBe(false)
    expect(isGithubRateLimitError('HTTP 401: Bad credentials (https://api.github.com/graphql)')).toBe(false)
    expect(isGithubRateLimitError('GraphQL: Could not resolve to an issue or pull request with the number of 9.')).toBe(
      false
    )
  })
})

describe('rateLimitBudget', () => {
  it('is GraphQL when the error begins `GraphQL:`, otherwise REST', () => {
    expect(rateLimitBudget('GraphQL: API rate limit exceeded for user ID 1.')).toBe('GraphQL')
    expect(rateLimitBudget('  GraphQL: API rate limit exceeded')).toBe('GraphQL')
    expect(rateLimitBudget('HTTP 403: API rate limit exceeded for user ID 1. (https://api.github.com/x)')).toBe('REST')
    expect(rateLimitBudget('error: GraphQL: API rate limit exceeded')).toBe('REST')
  })
})

describe('readRateLimitReset', () => {
  it("reads the named budget's own reset", () => {
    const r = reply({ remaining: 0, reset: RESET }, { remaining: 0, reset: RESET + 600 })
    expect(readRateLimitReset('GraphQL', () => r)).toBe(RESET)
    expect(readRateLimitReset('REST', () => r)).toBe(RESET + 600)
  })

  it('is null when that budget still has calls left — the refusal was a secondary limit', () => {
    const r = reply({ remaining: 4000, reset: RESET }, { remaining: 0, reset: RESET })
    expect(readRateLimitReset('GraphQL', () => r)).toBeNull()
  })

  it('is null when the read fails or the reply carries no reset', () => {
    expect(
      readRateLimitReset('REST', () => {
        throw new Error('gh: rate_limit read failed')
      })
    ).toBeNull()
    expect(readRateLimitReset('REST', () => 'not json')).toBeNull()
    expect(readRateLimitReset('REST', () => JSON.stringify({ resources: {} }))).toBeNull()
  })
})

describe('formatResetUtc', () => {
  it('formats epoch seconds as zero-padded HH:MM UTC', () => {
    expect(formatResetUtc(RESET)).toBe('14:05 UTC')
    expect(formatResetUtc(Date.UTC(2026, 0, 1, 3, 7, 59) / 1000)).toBe('03:07 UTC')
  })
})

describe('rateLimitMessage', () => {
  it('names the budget and its reset time', () => {
    const r = reply({ remaining: 0, reset: RESET }, { remaining: 5000, reset: RESET + 3600 })
    expect(rateLimitMessage('GraphQL: API rate limit exceeded for user ID 1.', () => r)).toBe(
      'GitHub rate limit (GraphQL), resets at 14:05 UTC'
    )
  })

  it('says "resets in a few minutes" when no reset is reported', () => {
    expect(
      rateLimitMessage('HTTP 403: You have exceeded a secondary rate limit.', () => {
        throw new Error('must not be read for a secondary limit')
      })
    ).toBe('GitHub rate limit (REST), resets in a few minutes')
    expect(rateLimitMessage('HTTP 403: API rate limit exceeded', () => 'not json')).toBe(
      'GitHub rate limit (REST), resets in a few minutes'
    )
  })
})

describe('execErrorText', () => {
  it("puts a failed call's stderr first, so its `GraphQL:` prefix stays at the start", () => {
    const err = Object.assign(new Error('Command failed: gh pr list'), { stderr: 'GraphQL: API rate limit exceeded\n' })
    expect(rateLimitBudget(execErrorText(err))).toBe('GraphQL')
    expect(execErrorText(new Error('spawn gh ENOENT'))).toBe('spawn gh ENOENT')
  })
})

/** An answer as `gh api -i` prints it: the status line, the budget's headers, then the body. */
function answer(remaining: number, reset: number): string {
  return `HTTP/2.0 200 OK\nContent-Type: application/json\nX-Ratelimit-Remaining: ${remaining}\nX-Ratelimit-Reset: ${reset}\n\n{}`
}

describe('the reset of a refused GraphQL budget, read by the default reader', () => {
  let dir: string
  let path: string | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rate-limit-gh-'))
    path = process.env.PATH
    process.env.PATH = `${dir}:${path ?? ''}`
  })

  afterEach(() => {
    process.env.PATH = path
    rmSync(dir, { recursive: true, force: true })
  })

  /** A `gh` that gives its GraphQL answers in turn, then repeats the last, and records each call's arguments. */
  function fakeGh(answers: string[], exit = 0): () => string[] {
    answers.forEach((text, index) => {
      writeFileSync(join(dir, `answer-${index + 1}`), text)
    })
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh
echo "$1 $2" >> '${dir}/calls'
[ "$2" = -i ] && echo q >> '${dir}/asked'
if [ "$2" = rate_limit ]; then echo '{"resources":{"core":{"remaining":0,"reset":${RESET + 600}}}}'; exit 0; fi
n=$(grep -c q '${dir}/asked')
[ "$n" -gt ${answers.length} ] && n=${answers.length}
cat '${dir}'/answer-$n
exit ${exit}
`
    )
    chmodSync(join(dir, 'gh'), 0o755)
    return () => readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')
  }

  it('refused GraphQL budget: an answer with requests left is not used, the next with none gives the reset', () => {
    const calls = fakeGh([answer(4000, RESET + 60), answer(0, RESET)])
    expect(readRateLimitReset('GraphQL')).toBe(RESET)
    expect(calls()).toEqual(['api -i', 'api -i'])
  })

  it('refused GraphQL budget: four answers with requests left give no reset after four questions', () => {
    const calls = fakeGh([answer(4000, RESET)])
    expect(readRateLimitReset('GraphQL')).toBeNull()
    expect(calls()).toHaveLength(4)
  })

  it('refused GraphQL budget: an answer from a refused, failing command is read', () => {
    fakeGh([answer(0, RESET)], 1)
    expect(rateLimitMessage('GraphQL: API rate limit already exceeded')).toBe(
      'GitHub rate limit (GraphQL), resets at 14:05 UTC'
    )
  })

  it('refused GraphQL budget: an answer without headers gives no reset', () => {
    const calls = fakeGh(['error connecting to api.github.com'], 1)
    expect(readRateLimitReset('GraphQL')).toBeNull()
    expect(calls()).toHaveLength(1)
  })

  it('refused GraphQL budget: a REST refusal asks as before, with no GraphQL question', () => {
    const calls = fakeGh([answer(0, RESET)])
    expect(readRateLimitReset('REST')).toBe(RESET + 600)
    expect(calls()).toEqual(['api rate_limit'])
  })
})
