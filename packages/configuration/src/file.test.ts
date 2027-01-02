import { expect, test } from 'bun:test'
import { shownFile } from './file'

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
