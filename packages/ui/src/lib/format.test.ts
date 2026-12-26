import { describe, expect, test } from 'bun:test'
import {
  ageText,
  clockText,
  countText,
  durationText,
  elapsedBetween,
  elapsedSince,
  percentText,
  tokenText,
  updateTimeText,
  waitText
} from './format'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const NOW = Date.UTC(2026, 0, 5, 10, 5, 0)

describe('how a length of time reads', () => {
  test.each([
    [0, '0s', '0s', '0s'],
    [41 * SECOND, '41s', '41s', '41s'],
    [MINUTE, '1m', '1m 00s', '1m 00s'],
    [95 * SECOND, '1m', '1m 35s', '1m 35s'],
    [HOUR + MINUTE + SECOND, '1h', '1h 01m', '1h 01m 01s'],
    [2 * HOUR + 5 * MINUTE, '2h', '2h 05m', '2h 05m 00s'],
    [26 * HOUR, '1d', '26h 00m', '26h 00m 00s'],
    [null, 'unknown', 'unknown', 'unknown'],
    [undefined, 'unknown', 'unknown', 'unknown'],
    [Number.NaN, 'unknown', 'unknown', 'unknown']
  ])('%p', (ms, unit, short, seconds) => {
    expect(durationText(ms, 'unit')).toBe(unit)
    expect(durationText(ms)).toBe(short)
    expect(durationText(ms, 'seconds').replaceAll('\u00a0', ' ')).toBe(seconds)
  })

  test('a clock in sight never breaks inside itself', () => {
    expect(durationText(2 * HOUR, 'seconds')).toBe('2h\u00a000m\u00a000s')
  })

  test('two recorded moments out of order give nothing; a moment ahead of the page’s clock is just now', () => {
    expect(elapsedBetween(NOW, NOW + MINUTE)).toBe(MINUTE)
    expect(elapsedBetween(NOW, NOW - 1)).toBeNull()
    expect(elapsedBetween(0, NOW)).toBeNull()
    expect(elapsedBetween(null, NOW)).toBeNull()
    expect(elapsedSince(NOW, NOW + 5)).toBe(0)
    expect(elapsedSince(NOW, null)).toBeNull()
  })

  test('an age', () => {
    expect(waitText(NOW, NOW - 4 * MINUTE)).toBe('4m')
    expect(ageText(NOW, NOW - 4 * MINUTE)).toBe('4m ago')
    expect(ageText(NOW, null)).toBe('unknown')
  })
})

test('a moment reads as the clock in the served zone', () => {
  expect(clockText(NOW)).toBe('10:05:00')
  expect(clockText(NOW, 'Asia/Bangkok')).toBe('17:05:00')
  expect(clockText(NOW, 'Not/AZone')).toBe('10:05:00')
  expect(updateTimeText(NOW, 'Asia/Bangkok')).toBe('17:05:00 Asia/Bangkok')
  for (const none of [null, undefined, 0, Number.NaN]) expect(updateTimeText(none)).toBe('unknown')
})

describe('how a number reads', () => {
  test.each([
    [0, '0', '0'],
    [940, '940', '940'],
    [12_400, '12,400', '12K'],
    [999_600, '999,600', '1.0M'],
    [1_900_000, '1,900,000', '1.9M'],
    [9_960_000, '9,960,000', '10M'],
    [1_569_000_000, '1,569,000,000', '1.6B']
  ])('%p tokens', (tokens, full, compact) => {
    expect(countText(tokens)).toBe(full)
    expect(tokenText(tokens)).toBe(full)
    expect(tokenText(tokens, { compact: true })).toBe(compact)
  })

  test('a token count that misses a part says so, and one never recorded is unknown', () => {
    expect(tokenText(1_600, { partial: '+' })).toBe('1,600+')
    expect(tokenText(1_600, { partial: ' + unknown' })).toBe('1,600 + unknown')
    expect(tokenText(null, { partial: '+' })).toBe('unknown')
  })

  test('a share', () => {
    expect([0, 0.57, 2 / 3, 1].map(percentText)).toEqual(['0%', '57%', '67%', '100%'])
  })
})
