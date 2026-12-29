import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { buildCommand, parseBuildArgs } from '../../src/commands/build.js'

afterEach(() => {
  process.exitCode = 0
})

const bunThere = { find: () => '/somewhere/bun', needed: () => '', missingNotice: () => '' }
// No repository to ask about, so no run of these cases calls the code host.
const noGateRead = { detectRepo: async () => null, readGitHub: async () => undefined }
const build = (args: string[], run: Parameters<typeof buildCommand>[1]) => buildCommand(args, run, bunThere, noGateRead)

describe('the arguments of `vinaya build`', () => {
  it('takes one document with its vendor, or a fingerprint alone', () => {
    expect(parseBuildArgs(['idea.md', '--agent', 'claude'])).toEqual({ document: 'idea.md', agent: 'claude' })
    expect(parseBuildArgs(['--agent', 'codex', 'idea.md'])).toEqual({ document: 'idea.md', agent: 'codex' })
    expect(parseBuildArgs(['--approve', 'sha256:a'])).toEqual({ approve: 'sha256:a' })
  })

  it('refuses anything else, starting nothing, with the usage and exit code 2', async () => {
    const errors = spyOn(console, 'error').mockImplementation(() => {})
    const wrong = [
      [],
      ['idea.md'],
      ['--agent', 'claude'],
      ['idea.md', '--agent', 'gemini'],
      ['idea.md', 'other.md', '--agent', 'claude'],
      ['idea.md', '--agent', 'claude', '--approve', 'sha256:a'],
      ['--approve'],
      ['--publish']
    ]
    let ran = 0
    for (const args of wrong) {
      process.exitCode = 0
      await build(args, async () => {
        ran++
        return { kind: 'stopped', message: '' }
      })
      expect(process.exitCode).toBe(2)
    }
    expect(ran).toBe(0)
    expect(errors.mock.calls[0]?.[0]).toContain('Usage: vinaya build <document> --agent <claude|codex>')
    errors.mockRestore()
  })
})
