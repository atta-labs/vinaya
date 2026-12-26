import { expect, test } from 'bun:test'
import { KNOWN_SCHEMA_VERSIONS, LogEventSchema, redact } from '../src/index.js'

test('the package exports the Log contract', () => {
  expect(KNOWN_SCHEMA_VERSIONS).toEqual([1, 2, 3, 4])
  expect(typeof LogEventSchema.safeParse).toBe('function')
  expect(redact({ a: 1 }, '/home/nobody')).toEqual({ a: 1 })
})

test('a home made only of slashes shortens no path and still replaces secrets', () => {
  const token = `ghp_${'a'.repeat(36)}`
  for (const home of ['/', '//']) {
    for (const text of ['https://example.com/a/b', '/repo/x', 'a / b', 'file="/repo/x"', 'PATH=/:/usr/bin']) {
      expect(redact(text, home)).toBe(text)
    }
    expect(redact(`/repo/x ${token}`, home)).toBe('/repo/x <redacted>')
  }
  expect(redact('file=/home/al/work', '/home/al/')).toBe('file=~/work')
})
