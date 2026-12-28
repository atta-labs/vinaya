import { describe, expect, it } from 'bun:test'
import { parseVibeShipArgs } from '../src/commands/vibe-ship'

describe('vinaya vibe ship --source', () => {
  it('takes one document per flag, beside --agent', () => {
    expect(parseVibeShipArgs(['--agent', 'codex', '--source', 'specs/a.md', '--source', 'specs/b.md'])).toEqual({
      agent: 'codex',
      sources: ['specs/a.md', 'specs/b.md']
    })
  })

  it('refuses a blank source, and a source without --agent', () => {
    expect(parseVibeShipArgs(['--agent', 'claude', '--source', '  '])).toBeNull()
    expect(parseVibeShipArgs(['--approve', 'abc', '--source', 'specs/a.md'])).toBeNull()
  })
})
