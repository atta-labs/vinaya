import { describe, expect, test } from 'bun:test'
import {
  boundedPushOutput,
  pullRequestAddressFromCreateOutput,
  pullRequestAddressOfOutcome
} from '@harness/workflow/loops/dev-review/standalone/dev-review-loop/developer-defaults.js'

const address = 'https://github.com/atta-labs/vinaya/pull/12'

describe('pullRequestAddressFromCreateOutput', () => {
  test('returns the last line when it is a pull request address', () => {
    expect(pullRequestAddressFromCreateOutput(`Creating pull request\n\n${address}\n`)).toBe(address)
    expect(pullRequestAddressFromCreateOutput(address)).toBe(address)
  })

  test('returns nothing for empty output, a bare number or a non-https line', () => {
    expect(pullRequestAddressFromCreateOutput('')).toBeUndefined()
    expect(pullRequestAddressFromCreateOutput('12')).toBeUndefined()
    expect(pullRequestAddressFromCreateOutput('http://github.com/o/r/pull/12')).toBeUndefined()
    expect(pullRequestAddressFromCreateOutput(`${address}\ndone`)).toBeUndefined()
    expect(pullRequestAddressFromCreateOutput('https://github.com/o/r')).toBeUndefined()
  })
})

describe('pullRequestAddressOfOutcome', () => {
  test('a posted open yields the address its create output ends in', () => {
    expect(pullRequestAddressOfOutcome({ kind: 'posted', output: `x\n${address}` })).toBe(address)
    expect(pullRequestAddressOfOutcome({ kind: 'posted', output: '12' })).toBeUndefined()
  })

  test('a confirmed (reconciled) open yields none', () => {
    expect(pullRequestAddressOfOutcome({ kind: 'confirmed' })).toBeUndefined()
  })
})

describe('boundedPushOutput findings', () => {
  const hook = [
    '✓ coherence: pass (3ms)',
    '✗ alpha: fail (12ms)',
    '    error: plain words with no marker at /Users/someone/x.ts',
    '    warning: second finding token=abc123',
    `    error: ${'z'.repeat(400)}`,
    '✓ beta: pass (1ms)',
    '(fail) suite > a test',
    'error: expect(received).toEqual(expected)'
  ].join('\n')

  test('keeps a failing check findings beside it in order, before other details, bounded and redacted', () => {
    const lines = boundedPushOutput(hook, 'failing').split('\n')
    expect(lines.slice(0, 3)).toEqual([
      '✗ alpha: fail (12ms)',
      '    error: plain words with no marker at ~/x.ts',
      '    warning: second finding <redacted>'
    ])
    expect(lines[3]?.length).toBeLessThanOrEqual(4 + 301)
    expect(lines[4]).toBe('(fail) suite > a test')
    expect(lines[5]).toBe('error: expect(received).toEqual(expected)')
    expect(lines.length).toBeLessThanOrEqual(40)
  })
})
