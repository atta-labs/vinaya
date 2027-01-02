import { expect, test } from 'bun:test'
import { shownFile } from '@vinaya/configuration/reading'

test('shows the file without anything the screen hides elsewhere', () => {
  const file = shownFile({
    factoryMode: true,
    logs: {
      url: 'https://user:pw@log.example.com/v1/repos/acme?key=abc',
      headers: { authorization: 'Bearer abc', 'x-team': 'plain-value' },
      folder: '/Users/someone/records'
    },
    securityScan: { command: ['scan', '--token', 'abc123'] },
    ci: { setup: 'set -euo pipefail\ncurl -H "x: y" https://example.com' },
    checks: { mine: { run: './scripts/check.ts', env: { MODE: 'fast' }, apiKey: 'abc' } },
    note: 'ghp_abcdefghijklmnop1234'
  })
  expect(file).toEqual({
    factoryMode: true,
    logs: {
      url: 'https://log.example.com/…',
      headers: { authorization: '…', 'x-team': '…' },
      folder: 'Your own folder'
    },
    securityScan: { command: ['scan …'] },
    ci: { setup: 'set …' },
    checks: { mine: { run: './scripts/check.ts', env: { MODE: '…' }, apiKey: '…' } },
    note: '…'
  })
})

test('hides what is handed to a command, every kind of address and a folder named from a home', () => {
  const file = shownFile({
    checks: { mine: { run: './check.sh --token abc123', args: ['--token', 'abc123'] } },
    a: 'git+ssh://user:pw@host.example.com/repo',
    b: '  s3://bucket/key?sig=abc',
    c: 'see https://user:pw@host.example.com/p?key=abc first',
    d: '$HOME/records'
  })
  const written = JSON.stringify(file)
  for (const hidden of ['abc123', 'user:pw', 'sig=abc', 'key=abc', '$HOME']) expect(written).not.toContain(hidden)
})
