import { describe, expect, it } from 'bun:test'
import { existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CLAUDE_COMMAND_GROUP,
  CLAUDE_COMMAND_PATH,
  buildClaudeCommandOps,
  renderClaudeCommand
} from '../integration/claude-command-emitter.js'

const CLI_ENTRY = join(import.meta.dir, '..', '..', '..', '..', 'apps', 'cli', 'src', 'index.ts')

describe('claude-command-emitter', () => {
  describe('renderClaudeCommand', () => {
    it('matches the exact text: a named role argument in the shell line, the whole request below it', () => {
      const expected = `---
description: Act as a Vinaya role for this repo.
arguments: [role]
allowed-tools: Bash(vinaya doctrine *)
---
!\`vinaya doctrine --role "$role" --print\`

Request, as typed after the command. Its first word is the role's name; act on whatever follows that word: $ARGUMENTS
`
      expect(renderClaudeCommand()).toBe(expected)
    })

    it('scopes allowed-tools to vinaya doctrine only, so no arbitrary Bash escapes', () => {
      const content = renderClaudeCommand()
      expect(content).toContain('allowed-tools: Bash(vinaya doctrine *)')
    })

    it('keeps $ARGUMENTS out of the shell line, which takes the named role argument, double-quoted', () => {
      const content = renderClaudeCommand()
      const shellLines = content.split('\n').filter((line) => line.startsWith('!`'))
      expect(shellLines).toHaveLength(1)
      expect(shellLines[0]).toContain('--role "$role"')
      expect(shellLines[0]).not.toContain('$ARGUMENTS')
      expect(content).not.toMatch(/\$ARGUMENTS\[/)
      expect(content).not.toMatch(/\$1\b/)
    })

    it('is deterministic across calls (no per-invocation state)', () => {
      expect(renderClaudeCommand()).toBe(renderClaudeCommand())
    })
  })

  describe('buildClaudeCommandOps', () => {
    it('produces exactly one create-file op at the documented path', () => {
      const ops = buildClaudeCommandOps()
      expect(ops).toHaveLength(1)
      expect(ops[0]).toEqual({
        kind: 'create-file',
        path: CLAUDE_COMMAND_PATH,
        content: renderClaudeCommand(),
        group: CLAUDE_COMMAND_GROUP
      })
    })

    it('is idempotent — repeated builds are byte-for-byte identical', () => {
      expect(buildClaudeCommandOps()).toEqual(buildClaudeCommandOps())
    })
  })

  describe('renderClaudeCommand — selfHost (atta-labs/vinaya#408)', () => {
    it('invokes the source CLI and matches allowed-tools to the same prefix, when selfHost is set', () => {
      const expected = `---
description: Act as a Vinaya role for this repo.
arguments: [role]
allowed-tools: Bash(bun apps/cli/src/index.ts doctrine *)
---
!\`bun apps/cli/src/index.ts doctrine --role "$role" --print\`

Request, as typed after the command. Its first word is the role's name; act on whatever follows that word: $ARGUMENTS
`
      expect(renderClaudeCommand({ dir: 'apps/cli', bin: 'apps/cli/dist/index.js' })).toBe(expected)
    })

    it('is unchanged for the ordinary adopter when selfHost is explicitly null', () => {
      expect(renderClaudeCommand(null)).toBe(renderClaudeCommand())
    })
  })

  describe('CLAUDE_COMMAND_PATH', () => {
    it('is the documented .claude/commands/vinaya.md path', () => {
      expect(CLAUDE_COMMAND_PATH).toBe('.claude/commands/vinaya.md')
    })
  })

  // These tests exercise the ACTUAL shell splice a Claude Code `$role`
  // substitution performs: raw text replacement of the first typed word into the
  // command line BEFORE a shell parses it, then that resulting line is handed to a real
  // shell — never `Bun.spawn`'s array form, which sidesteps the shell
  // entirely and proves nothing about this threat model. `vinaya doctrine`
  // is invoked via the real CLI entry (`bun <CLI_ENTRY> doctrine`) rather
  // than a globally-installed `vinaya` binary, matching the emitter's own
  // module doc.
  describe('the shell splice — what quoting closes, and what it does not', () => {
    function shellArgSegment(): string {
      const m = renderClaudeCommand().match(/!`vinaya doctrine --role\s+(.+)`/)
      if (!m) throw new Error('renderClaudeCommand() output did not match the expected command shape')
      return m[1] as string
    }

    /**
     * Stands in for Claude Code: `$role` is the first typed word and
     * `$ARGUMENTS` the whole text, each a raw splice with no shell escaping.
     * The replacer functions keep `$` in the typed text literal.
     */
    function spliceTyped(typed: string): string {
      const firstWord = typed.trim().split(/\s+/)[0] ?? ''
      const segment = shellArgSegment()
        .replaceAll('$role', () => firstWord)
        .replaceAll('$ARGUMENTS', () => typed)
      return `bun ${CLI_ENTRY} doctrine --role ${segment}`
    }

    async function runInRealShell(shellCmd: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
      const proc = Bun.spawn(['bash', '-c', shellCmd], { stdout: 'pipe', stderr: 'pipe' })
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited
      ])
      return { exitCode, stdout, stderr }
    }

    it('a known role typed alone prints its doctrine', async () => {
      const { exitCode, stdout } = await runInRealShell(spliceTyped('developer'))

      expect(exitCode).toBe(0)
      expect(stdout).toContain('# Developer')
    })

    it('a known role taken from a longer request prints the same doctrine', async () => {
      const alone = await runInRealShell(spliceTyped('planner'))
      const withRequest = await runInRealShell(spliceTyped("planner Correct the stored plan, it isn't right"))

      expect(withRequest.exitCode).toBe(0)
      expect(withRequest.stdout).toContain('# Role: Planner')
      expect(withRequest.stdout).toBe(alone.stdout)
    })

    it('an empty role is refused with the list of role names', async () => {
      const { exitCode, stderr } = await runInRealShell(spliceTyped(''))

      expect(exitCode).toBe(1)
      expect(stderr).toContain("'' is not a known role")
      expect(stderr).toContain('Valid role names:')
      expect(stderr).toContain('developer')
    })

    it('$ARGUMENTS does not stand in the shell line, so the request never reaches the shell', async () => {
      const marker = join(tmpdir(), `vinaya-emitter-request-${Date.now()}-${Math.random().toString(36).slice(2)}`)
      rmSync(marker, { force: true })
      expect(shellArgSegment()).not.toContain('$ARGUMENTS')

      const { exitCode } = await runInRealShell(spliceTyped(`developer $(touch ${marker}) "; touch ${marker}`))

      expect(exitCode).toBe(0)
      expect(existsSync(marker)).toBe(false)
    })

    it("double-quoting neutralizes the cited semicolon/apostrophe class (Issue #16163's own repro shape)", async () => {
      const marker = join(tmpdir(), `vinaya-emitter-marker-${Date.now()}-${Math.random().toString(36).slice(2)}`)
      rmSync(marker, { force: true })
      // `${IFS}` keeps the payload one word, so all of it is the first word.
      const shellCmd = spliceTyped(`developer;touch\${IFS}${marker}`)

      const { exitCode, stderr } = await runInRealShell(shellCmd)

      // The injected `touch` must NEVER run — the whole malicious string
      // lands as ONE argument to `--role`, which doctrine.ts then rejects.
      expect(existsSync(marker)).toBe(false)
      expect(exitCode).toBe(1)
      expect(stderr).toContain('is not a known role')
      rmSync(marker, { force: true })
    })

    it('command substitution is NOT closed by quoting — documented residual gap, not silently assumed safe', async () => {
      const marker = join(tmpdir(), `vinaya-emitter-subst-${Date.now()}-${Math.random().toString(36).slice(2)}`)
      rmSync(marker, { force: true })
      const shellCmd = spliceTyped(`developer$(touch\${IFS}${marker})`)

      await runInRealShell(shellCmd)

      // This assertion is inverted on purpose: it proves the module doc's
      // own claim (`$(...)` still executes inside double quotes) stays
      // true, so a future change that silently "fixes" the quoting
      // without actually closing this class fails LOUD here instead of
      // shipping a doc that quietly stops matching reality.
      expect(existsSync(marker)).toBe(true)
      rmSync(marker, { force: true })
    })

    it('a quote-breakout payload still executes before any validation, regardless of quote style chosen', async () => {
      const marker = join(tmpdir(), `vinaya-emitter-breakout-${Date.now()}-${Math.random().toString(36).slice(2)}`)
      rmSync(marker, { force: true })
      // Closes the double quote this template opens, runs an injected
      // command, then reopens a matching double quote so the rest of the
      // line still parses — the same class Issue #150 cites, just aimed at
      // whichever quote character the template happens to use.
      const shellCmd = spliceTyped(`developer";touch\${IFS}${marker};ROLE="safe`)

      await runInRealShell(shellCmd)

      expect(existsSync(marker)).toBe(true)
      rmSync(marker, { force: true })
    })
  })
})
