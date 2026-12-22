import { describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLAUDE_CODE_EVENTS, CODEX_EVENTS, CODEX_TRUST_STEPS } from '@attalabs/vinaya-log-sdk/hooks'
import {
  buildClaudeStopHookOps,
  buildCodexLogHookOps,
  CLAUDE_SETTINGS_PATH,
  CLAUDE_STOP_HOOK_GROUP,
  CLAUDE_STOP_HOOK_MARKER,
  CLAUDE_STOP_HOOK_SCRIPT_PATH,
  CODEX_HOOKS_PATH,
  holdsLogSdkSource,
  LOG_SDK_SOURCE_BIN,
  logHookCommand,
  logSdkVersion,
  removeVinayaHooks,
  renderTrackTranscriptScriptBody,
  TRANSCRIPT_STOP_HOOK
} from '../integration/claude-stop-hook-emitter.js'

const cliPackage = JSON.parse(readFileSync(new URL('../../../../apps/cli/package.json', import.meta.url), 'utf8')) as {
  dependencies: Record<string, string>
}
const VENDORED = { dir: 'apps/cli', bin: 'apps/cli/dist/index.js' }

/**
 * Mirrors `harness/processes/vinaya-strict/tools/pr-report/tokens/bin/report-tokens.ts`'s `sanitizeKey`/
 * `collisionResistantKey`/`transcriptPointerPath` — reimplemented here (not
 * imported across the package boundary; that file is a `bin/` adapter, not
 * this package's public export) directly from that file's own source, read
 * at Dig time (task 10; re-confirmed `#315`, which added the digest suffix).
 * Any future drift between the two is exactly what "round-trips through the
 * real parser" below would catch, since it asserts against the SAME
 * algorithm restated independently.
 */
function sanitizeKey(value: string): string {
  return value.replace(/[^A-Za-z0-9]+/g, '-')
}
function collisionResistantKey(value: string): string {
  const digest = createHash('sha256').update(value).digest('hex')
  return `${sanitizeKey(value)}-${digest}`
}
function transcriptPointerPath(projectDir: string, tmpDir: string): string {
  return `${tmpDir}/claude-transcript-${collisionResistantKey(projectDir)}.txt`
}

describe('claude-stop-hook-emitter', () => {
  describe('path constants', () => {
    it('script path matches the canonical filename report-tokens.ts already documents', () => {
      expect(CLAUDE_STOP_HOOK_SCRIPT_PATH).toBe('.claude/hooks/track-transcript.sh')
    })

    it('settings path is the Claude Code project settings file', () => {
      expect(CLAUDE_SETTINGS_PATH).toBe('.claude/settings.json')
    })
  })

  describe('the transcript Stop hook registration', () => {
    it('registers a Stop hook pointing at the managed script via $CLAUDE_PROJECT_DIR', () => {
      expect(TRANSCRIPT_STOP_HOOK).toEqual({
        command: `$CLAUDE_PROJECT_DIR/${CLAUDE_STOP_HOOK_SCRIPT_PATH}`,
        events: ['Stop'],
        timeout: 5
      })
    })
  })

  describe('logHookCommand', () => {
    it('pins the published vinaya-log program to the exact Log SDK version this command line depends on', () => {
      expect(logSdkVersion()).toBe(cliPackage.dependencies['@attalabs/vinaya-log-sdk'] as string)
      expect(logHookCommand(null, 'claude-code')).toBe(
        `npx --yes -p @attalabs/vinaya-log-sdk@${logSdkVersion()} vinaya-log hook claude-code`
      )
      expect(logHookCommand(null, 'codex')).toBe(
        `npx --yes -p @attalabs/vinaya-log-sdk@${logSdkVersion()} vinaya-log hook codex`
      )
    })

    it('runs the Log SDK source with bun in a repository that vendors the command line', () => {
      expect(logHookCommand(VENDORED, 'claude-code')).toBe(
        `bun "$CLAUDE_PROJECT_DIR"/${LOG_SDK_SOURCE_BIN} hook claude-code`
      )
      expect(logHookCommand(VENDORED, 'codex')).toBe(`bun ${LOG_SDK_SOURCE_BIN} hook codex`)
    })

    it('names a source file that exists in this repository, which holds the Log SDK source', () => {
      expect(existsSync(new URL(`../../../../${LOG_SDK_SOURCE_BIN}`, import.meta.url))).toBe(true)
      expect(holdsLogSdkSource(fileURLToPath(new URL('../../../../', import.meta.url)))).toBe(true)
    })

    it('does not count a repository without the Log SDK source program as holding it', () => {
      const dir = mkdtempSync(join(tmpdir(), 'no-log-sdk-source-'))
      try {
        expect(holdsLogSdkSource(dir)).toBe(false)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })

  describe('buildClaudeStopHookOps', () => {
    it('yields the transcript script block and a settings merge op instead of a whole settings file', () => {
      const ops = buildClaudeStopHookOps(null)
      expect(ops).toHaveLength(2)
      expect(ops[0]).toMatchObject({
        kind: 'managed-block',
        path: CLAUDE_STOP_HOOK_SCRIPT_PATH,
        marker: CLAUDE_STOP_HOOK_MARKER,
        comment: 'hash',
        mode: 0o755,
        group: CLAUDE_STOP_HOOK_GROUP
      })
      expect(ops[1]).toEqual({
        kind: 'hook-merge',
        path: CLAUDE_SETTINGS_PATH,
        hooks: [TRANSCRIPT_STOP_HOOK, { command: logHookCommand(null, 'claude-code'), events: CLAUDE_CODE_EVENTS }],
        createOnUpgrade: true,
        group: CLAUDE_STOP_HOOK_GROUP
      })
    })

    it('uses the source launch for the Log hook in a repository that vendors the command line', () => {
      const [, merge] = buildClaudeStopHookOps(VENDORED)
      expect(merge.hooks[1]?.command).toBe(logHookCommand(VENDORED, 'claude-code'))
    })
  })

  describe('buildCodexLogHookOps', () => {
    it('merges the Log hook for every Codex event into the Codex hooks file, created only by init, and prints the trust steps', () => {
      const ops = buildCodexLogHookOps(null)
      expect(ops).toHaveLength(1)
      const [merge] = ops
      expect(CODEX_HOOKS_PATH).toBe('.codex/hooks.json')
      expect(merge).toMatchObject({
        kind: 'hook-merge',
        path: CODEX_HOOKS_PATH,
        hooks: [{ command: logHookCommand(null, 'codex'), events: CODEX_EVENTS }],
        createOnUpgrade: false
      })
      for (const step of CODEX_TRUST_STEPS) expect(merge.notice).toContain(step)
    })
  })

  // The actual script logic — executed for real, not asserted against as a
  // string — proving Test Plan item 4: a written pointer, read back through
  // the parser's own documented algorithm, resolves correctly.
  describe('the generated script — a real Stop-hook payload, end to end', () => {
    function writeScript(dir: string): string {
      const scriptPath = join(dir, 'track-transcript.sh')
      writeFileSync(scriptPath, `#!/usr/bin/env sh\n${renderTrackTranscriptScriptBody()}\n`, { mode: 0o755 })
      return scriptPath
    }

    async function runHook(
      scriptPath: string,
      payload: unknown,
      env: Record<string, string>
    ): Promise<{ exitCode: number; stderr: string }> {
      const proc = Bun.spawn(['sh', scriptPath], {
        stdin: new Response(JSON.stringify(payload)).body,
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, ...env }
      })
      const exitCode = await proc.exited
      const stderr = await new Response(proc.stderr).text()
      return { exitCode, stderr }
    }

    it('writes session id and transcript path, tab-separated, at the exact path the parser computes', async () => {
      const projectDir = mkdtempSync(join(tmpdir(), 'vinaya-stop-hook-project-'))
      const tmpDir = mkdtempSync(join(tmpdir(), 'vinaya-stop-hook-tmp-'))
      try {
        const scriptPath = writeScript(projectDir)
        const transcriptPath = join(projectDir, 'session.jsonl')
        writeFileSync(transcriptPath, '')

        const { exitCode } = await runHook(
          scriptPath,
          { session_id: 'abc-123', transcript_path: transcriptPath, hook_event_name: 'Stop' },
          { CLAUDE_PROJECT_DIR: projectDir, TMPDIR: tmpDir }
        )
        expect(exitCode).toBe(0)

        const pointerPath = transcriptPointerPath(projectDir, tmpDir)
        const contents = readFileSync(pointerPath, 'utf-8')
        // The exact grammar `resolveTranscriptPath` parses: trim, split on
        // '\t', second field is the transcript path.
        const [sessionId, parsedTranscriptPath] = contents.trim().split('\t')
        expect(sessionId).toBe('abc-123')
        expect(parsedTranscriptPath).toBe(transcriptPath)
      } finally {
        rmSync(projectDir, { recursive: true, force: true })
        rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it('is a graceful no-op (exit 0, no pointer written) when the payload carries no transcript_path', async () => {
      const projectDir = mkdtempSync(join(tmpdir(), 'vinaya-stop-hook-project-'))
      const tmpDir = mkdtempSync(join(tmpdir(), 'vinaya-stop-hook-tmp-'))
      try {
        const scriptPath = writeScript(projectDir)
        const { exitCode } = await runHook(
          scriptPath,
          { hook_event_name: 'Stop' },
          { CLAUDE_PROJECT_DIR: projectDir, TMPDIR: tmpDir }
        )
        expect(exitCode).toBe(0)
        expect(existsSync(transcriptPointerPath(projectDir, tmpDir))).toBe(false)
      } finally {
        rmSync(projectDir, { recursive: true, force: true })
        rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it('exits 0 rather than crashing the session on a malformed (non-JSON) payload', async () => {
      const projectDir = mkdtempSync(join(tmpdir(), 'vinaya-stop-hook-project-'))
      const tmpDir = mkdtempSync(join(tmpdir(), 'vinaya-stop-hook-tmp-'))
      try {
        const scriptPath = writeScript(projectDir)
        const proc = Bun.spawn(['sh', scriptPath], {
          stdin: new Response('not json').body,
          stdout: 'pipe',
          stderr: 'pipe',
          env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir, TMPDIR: tmpDir }
        })
        const exitCode = await proc.exited
        expect(exitCode).toBe(0)
      } finally {
        rmSync(projectDir, { recursive: true, force: true })
        rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it('appended into an existing adopter script, the block still runs correctly (never-clobber round-trip)', async () => {
      const projectDir = mkdtempSync(join(tmpdir(), 'vinaya-stop-hook-project-'))
      const tmpDir = mkdtempSync(join(tmpdir(), 'vinaya-stop-hook-tmp-'))
      try {
        mkdirSync(join(projectDir, '.claude/hooks'), { recursive: true })
        const scriptPath = join(projectDir, '.claude/hooks/track-transcript.sh')
        // An adopter's own pre-existing content, then the managed block
        // appended after it — exactly what `appendBlock` (lib/ops.ts) does.
        writeFileSync(
          scriptPath,
          `#!/usr/bin/env sh\necho "adopter step" >&2\n\n${renderTrackTranscriptScriptBody()}\n`,
          { mode: 0o755 }
        )
        const transcriptPath = join(projectDir, 'session.jsonl')

        const { exitCode, stderr } = await runHook(
          scriptPath,
          { session_id: 'xyz', transcript_path: transcriptPath },
          { CLAUDE_PROJECT_DIR: projectDir, TMPDIR: tmpDir }
        )
        expect(exitCode).toBe(0)
        expect(stderr).toContain('adopter step') // their line still ran
        const contents = readFileSync(transcriptPointerPath(projectDir, tmpDir), 'utf-8')
        expect(contents.trim()).toBe(`xyz\t${transcriptPath}`)
      } finally {
        rmSync(projectDir, { recursive: true, force: true })
        rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    // CWE-59 regression (security review, this task's own PR): the pointer
    // path is fully predictable from CLAUDE_PROJECT_DIR + TMPDIR. A hostile
    // co-resident process that pre-plants a symlink there, pointing at a
    // file the victim can write, must never get that file overwritten — the
    // hook must replace the symlink itself (atomic rename), never write
    // through it.
    it('refuses to write through a pre-planted symlink at the pointer path (CWE-59)', async () => {
      const projectDir = mkdtempSync(join(tmpdir(), 'vinaya-stop-hook-project-'))
      const tmpDir = mkdtempSync(join(tmpdir(), 'vinaya-stop-hook-tmp-'))
      try {
        const scriptPath = writeScript(projectDir)
        const transcriptPath = join(projectDir, 'session.jsonl')

        const victimPath = join(projectDir, 'victim.txt')
        const victimContent = 'attacker must never see this truncated or overwritten\n'
        writeFileSync(victimPath, victimContent)

        const pointerPath = transcriptPointerPath(projectDir, tmpDir)
        symlinkSync(victimPath, pointerPath)

        const { exitCode } = await runHook(
          scriptPath,
          { session_id: 'attack-test', transcript_path: transcriptPath },
          { CLAUDE_PROJECT_DIR: projectDir, TMPDIR: tmpDir }
        )
        expect(exitCode).toBe(0)

        // The victim file is untouched — the symlink was never dereferenced
        // for a write.
        expect(readFileSync(victimPath, 'utf-8')).toBe(victimContent)

        // The pointer path is now a real regular file (the symlink itself
        // was replaced by `rename`), carrying the real pointer content.
        expect(lstatSync(pointerPath).isSymbolicLink()).toBe(false)
        const contents = readFileSync(pointerPath, 'utf-8')
        expect(contents.trim()).toBe(`attack-test\t${transcriptPath}`)

        // Owner-only permissions on the file the rename actually produced.
        expect(statSync(pointerPath).mode & 0o777).toBe(0o600)
      } finally {
        rmSync(projectDir, { recursive: true, force: true })
        rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })
})

describe('removeVinayaHooks', () => {
  const handler = (command: string) => ({ type: 'command', command })
  const file = (hooks: Record<string, unknown>, rest: Record<string, unknown> = {}) =>
    JSON.stringify({ ...rest, hooks }, null, 2)
  const edited = (result: ReturnType<typeof removeVinayaHooks>): unknown => {
    if (result.kind !== 'edit') throw new Error(`expected an edit, got ${result.kind}`)
    return JSON.parse(result.content)
  }
  const OLDER_PIN = 'npx --yes -p @attalabs/vinaya-log-sdk@0.0.1 vinaya-log hook'
  const launches = (host: 'claude-code' | 'codex') => [
    logHookCommand(null, host),
    `${OLDER_PIN} ${host}`,
    logHookCommand(VENDORED, host),
    `vinaya-log hook ${host}`,
    `bun "$CLAUDE_PROJECT_DIR"/${LOG_SDK_SOURCE_BIN} hook ${host}`
  ]

  for (const host of ['claude-code', 'codex'] as const) {
    it(`takes out every launch shape and version of the ${host} Log hook, leaving nothing behind`, () => {
      for (const command of launches(host)) {
        expect(removeVinayaHooks(file({ Stop: [{ hooks: [handler(command)] }] }))).toEqual({ kind: 'empty' })
      }
    })
  }

  it('takes out the transcript Stop hook, with or without a type on the handler', () => {
    expect(removeVinayaHooks(file({ Stop: [{ hooks: [handler(TRANSCRIPT_STOP_HOOK.command)] }] }))).toEqual({
      kind: 'empty'
    })
    expect(removeVinayaHooks(file({ Stop: [{ hooks: [{ command: TRANSCRIPT_STOP_HOOK.command }] }] }))).toEqual({
      kind: 'empty'
    })
  })

  it('keeps other settings, other hooks, and a second command in the same group', () => {
    const own = handler('./scripts/my-own-hook.sh')
    const result = removeVinayaHooks(
      file(
        {
          Stop: [{ matcher: 'x', hooks: [handler(logHookCommand(null, 'claude-code')), own] }, { hooks: [own] }],
          PreToolUse: [{ hooks: [handler(TRANSCRIPT_STOP_HOOK.command)] }, { hooks: [own] }]
        },
        { permissions: { allow: ['Bash(ls)'] } }
      )
    )
    expect(edited(result)).toEqual({
      permissions: { allow: ['Bash(ls)'] },
      hooks: { Stop: [{ matcher: 'x', hooks: [own] }, { hooks: [own] }], PreToolUse: [{ hooks: [own] }] }
    })
    if (result.kind === 'edit') expect(result.content.endsWith('}\n')).toBe(true)
  })

  it('drops only a container the removal emptied, and keeps an empty one the adopter wrote', () => {
    const result = removeVinayaHooks(
      file({
        Stop: [{ hooks: [handler(logHookCommand(null, 'claude-code'))] }],
        Notification: [],
        Other: [{ hooks: [] }]
      })
    )
    expect(edited(result)).toEqual({ hooks: { Notification: [], Other: [{ hooks: [] }] } })
    // the hooks object the removal emptied goes, beside another key
    expect(
      edited(
        removeVinayaHooks(file({ Stop: [{ hooks: [handler(TRANSCRIPT_STOP_HOOK.command)] }] }, { env: { A: '1' } }))
      )
    ).toEqual({ env: { A: '1' } })
  })

  it('leaves an event holding an odd value as it is and edits the others', () => {
    const result = removeVinayaHooks(
      file({ Odd: 'text', Stop: [{ hooks: [handler(logHookCommand(null, 'codex'))] }, 'odd group', { hooks: 3 }] })
    )
    expect(edited(result)).toEqual({ hooks: { Odd: 'text', Stop: ['odd group', { hooks: 3 }] } })
  })

  it('says nothing remains only for a file with no key left; a lone $schema counts only for a recorded file', () => {
    const schemaOnly = JSON.stringify({
      $schema: 'https://json.schemastore.org/claude-code-settings.json',
      hooks: { Stop: [{ hooks: [handler(TRANSCRIPT_STOP_HOOK.command)] }] }
    })
    expect(removeVinayaHooks(schemaOnly)).toEqual({
      kind: 'edit',
      content: `${JSON.stringify({ $schema: 'https://json.schemastore.org/claude-code-settings.json' }, null, 2)}\n`
    })
    expect(removeVinayaHooks(schemaOnly, { ownedFile: true })).toEqual({ kind: 'empty' })
  })

  it('reports text that is not a JSON object as such, a zero-byte file included', () => {
    for (const text of ['', '[]', 'not json', '"x"', 'null'])
      expect(removeVinayaHooks(text)).toEqual({ kind: 'not-object' })
  })

  it('reports text with no Vinaya hook as unchanged', () => {
    for (const text of [
      '{}',
      file({}),
      file({ Stop: [{ hooks: [handler('./scripts/my-own-hook.sh')] }] }),
      JSON.stringify({ permissions: { allow: ['Bash(ls)'] } }),
      JSON.stringify({ hooks: [] })
    ]) {
      expect(removeVinayaHooks(text)).toEqual({ kind: 'none' })
    }
  })
})
