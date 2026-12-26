import { afterAll, describe, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { allowlisted, checkRepository, DATA_FILE, type GuardData, parseGuardData } from './no-binary-sources'

const SCRIPT = join(import.meta.dir, 'no-binary-sources.ts')
const REPO_ROOT = join(import.meta.dir, '..', '..')
const roots: string[] = []

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'no-binary-sources-'))
  roots.push(root)
  return root
}

function git(root: string, args: string[]): void {
  execFileSync('git', args, { cwd: root, stdio: 'ignore' })
}

function write(root: string, file: string, body: string | Uint8Array): void {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), body)
}

/** A fixture repository whose given files are committed (tracked). */
function fixtureRepo(files: Record<string, string | Uint8Array>): string {
  const root = scratch()
  git(root, ['init', '-q'])
  for (const [file, body] of Object.entries(files)) write(root, file, body)
  git(root, ['add', '-A'])
  git(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'fixture'])
  return root
}

const data = (globs: string[] = []): GuardData => ({
  allowlist: globs.map((glob) => ({ glob, reason: 'test' }))
})

const zeroByte = new Uint8Array([104, 105, 0, 10])

/** Run the check as the runner does, from inside `root`, with its data file written there. */
function runScript(root: string, dataText: string): { status: number | null; stdout: string; stderr: string } {
  write(root, DATA_FILE, dataText)
  const result = spawnSync('bun', [SCRIPT], { cwd: root, encoding: 'utf8' })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

function findings(stderr: string): Array<{ check: string; message: string; file?: string }> {
  return stderr
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

describe('parseGuardData', () => {
  test('accepts the committed data file, whose patterns each carry a reason', () => {
    const parsed = parseGuardData(readFileSync(join(REPO_ROOT, DATA_FILE), 'utf8'))
    expect(parsed.allowlist.length).toBeGreaterThan(0)
    for (const entry of parsed.allowlist) expect(entry.reason.trim()).not.toBe('')
  })

  test('refuses a pattern with an empty reason, naming the pattern', () => {
    const text = JSON.stringify({ allowlist: [{ glob: 'pics/*.png', reason: '  ' }] })
    expect(() => parseGuardData(text)).toThrow('empty reason: pics/*.png')
  })

  test('refuses a data file of another shape', () => {
    expect(() => parseGuardData('{')).toThrow('is not valid JSON')
    for (const text of [
      '[]',
      '{}',
      '{"allowlist": {}}',
      '{"allowlist": [{"glob": "x"}]}',
      '{"allowlist": [{"glob": "", "reason": "r"}]}',
      '{"allowlist": [], "baseline": {}}'
    ]) {
      expect(() => parseGuardData(text)).toThrow('must be an object holding only an `allowlist` array')
    }
  })
})

describe('allowlisted', () => {
  test('a folder pattern ending in the picture extension covers a picture added later, never a text file there', () => {
    const list = data(['pics/*.{png,mp4}']).allowlist
    expect(allowlisted('pics/added-later.png', list)).toBe(true)
    expect(allowlisted('pics/clip.mp4', list)).toBe(true)
    expect(allowlisted('pics/notes.txt', list)).toBe(false)
    expect(allowlisted('elsewhere/a.png', list)).toBe(false)
  })

  test('the committed patterns cover every file the earlier list allowed, by name', () => {
    const { allowlist } = parseGuardData(readFileSync(join(REPO_ROOT, DATA_FILE), 'utf8'))
    const hero = 'apps/vinaya-portal/src/app/(site)/_components/hero-tiles'
    const clips = [
      'desktop-claude-start',
      'desktop-codex-start',
      'desktop-review-rounds',
      'dispatch-review-round2',
      'plan-ask',
      'plan-ready',
      'plan-review',
      'record-developer-dark',
      'record-tests-dark'
    ]
    const earlier = [
      'scripts/test-suites/fixtures/read-record-350fe961d.json.gz',
      'scripts/test-suites/fixtures/real-replay-pins.json.gz',
      ...clips.flatMap((clip) => [
        `apps/vinaya-portal/public/clips/${clip}.jpg`,
        `apps/vinaya-portal/public/clips/${clip}.mp4`
      ]),
      ...['brain', 'harness'].flatMap((page) =>
        ['dark', 'light'].flatMap((scheme) => [
          `${hero}/tiles-still-${page}-${scheme}.webp`,
          `${hero}/tiles-still-${page}-${scheme}-small.webp`
        ])
      ),
      ...['aluminium', 'titanium-grain'].flatMap((metal) =>
        ['dark', 'light', 'overlay'].map((variant) => `packages/ui/src/styles/textures/${metal}-${variant}.webp`)
      )
    ]
    expect(earlier).toHaveLength(34)
    for (const file of earlier) expect(allowlisted(file, allowlist), file).toBe(true)
    expect(allowlisted(`${hero}/TilesStage.tsx`, allowlist)).toBe(false)
    expect(allowlisted('apps/vinaya-portal/public/clips/notes.md', allowlist)).toBe(false)
  })
})

describe('checkRepository over a fixture repository', () => {
  const clean = { 'src/a.ts': 'export {}\n', 'docs/readme.md': 'text\n', 'empty.txt': '' }

  test('passes a tree of text files, having read them', () => {
    const outcome = checkRepository(fixtureRepo(clean), data())
    expect(outcome.offenders).toEqual([])
    expect(outcome.read).toBe(3)
  })

  test('refuses a tracked file holding a zero byte anywhere, naming its path', () => {
    const late = new Uint8Array(20000).fill(97)
    late[19000] = 0
    const root = fixtureRepo({ ...clean, 'src/sentinel.ts': zeroByte, 'src/late.ts': late })
    expect(checkRepository(root, data()).offenders).toEqual([
      { file: 'src/late.ts', cause: 'zero-byte' },
      { file: 'src/sentinel.ts', cause: 'zero-byte' }
    ])
  })

  test('refuses a tracked file a git attribute marks binary though it holds no zero byte', () => {
    const root = fixtureRepo({ ...clean, 'notes.txt': 'plain text\n', '.gitattributes': 'notes.txt binary\n' })
    expect(checkRepository(root, data()).offenders).toEqual([{ file: 'notes.txt', cause: 'attribute' }])
  })

  test('a folder pattern allows a picture there, and still refuses a text file with a zero byte in that folder', () => {
    const root = fixtureRepo({ ...clean, 'pics/a.png': zeroByte, 'pics/notes.txt': zeroByte })
    expect(checkRepository(root, data(['pics/*.png'])).offenders).toEqual([
      { file: 'pics/notes.txt', cause: 'zero-byte' }
    ])
  })

  test('an allowlisted file is not refused for its attribute either', () => {
    const root = fixtureRepo({ ...clean, 'pics/a.png': 'x\n', '.gitattributes': '*.png binary\n' })
    expect(checkRepository(root, data(['pics/*.png'])).offenders).toEqual([])
  })

  test('never follows a tracked link, skips a tracked path absent from the working tree, and reads no untracked file', () => {
    const outside = scratch()
    write(outside, 'target.bin', zeroByte)
    const root = fixtureRepo({ ...clean, 'gone.bin': zeroByte })
    symlinkSync(join(outside, 'target.bin'), join(root, 'link'))
    git(root, ['add', 'link'])
    rmSync(join(root, 'gone.bin'))
    write(root, 'untracked.bin', zeroByte)
    expect(checkRepository(root, data()).offenders).toEqual([])
  })

  test('refuses a listing whose files are all absent, since it would pass without reading anything', () => {
    const root = fixtureRepo({ 'a.ts': 'x\n' })
    rmSync(join(root, 'a.ts'))
    expect(() => checkRepository(root, data())).toThrow('none could be read')
  })

  test('refuses when the tracked files cannot be listed', () => {
    const root = scratch()
    write(root, 'a.ts', 'x\n')
    expect(() => checkRepository(root, data())).toThrow('`git ls-files` failed')
  })
})

describe('the check as the runner runs it', () => {
  const allow = JSON.stringify({ allowlist: [{ glob: 'pics/*.png', reason: 'pictures' }] })

  test('exits 0 on a clean tree', () => {
    const result = runScript(fixtureRepo({ 'a.ts': 'x\n', 'pics/a.png': zeroByte }), allow)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('no tracked file outside the allowlist is binary')
  })

  test('exits 1 with one JSON line per refused file, naming its path and cause', () => {
    const root = fixtureRepo({ 'a.ts': zeroByte, 'b.txt': 'x\n', '.gitattributes': 'b.txt binary\n' })
    const result = runScript(root, allow)
    expect(result.status).toBe(1)
    const rows = findings(result.stderr)
    expect(rows.map((row) => row.file)).toEqual(['a.ts', 'b.txt'])
    expect(rows[0]?.check).toBe('atta-labs/no-binary-sources')
    expect(rows[0]?.message).toContain('a.ts holds a zero byte')
    expect(rows[1]?.message).toContain('b.txt is marked `binary` by a git attribute')
  })

  test('exits 1 naming the data file when a pattern has an empty reason', () => {
    const result = runScript(
      fixtureRepo({ 'a.ts': 'x\n' }),
      JSON.stringify({ allowlist: [{ glob: 'pics/*.png', reason: '' }] })
    )
    expect(result.status).toBe(1)
    const [row] = findings(result.stderr)
    expect(row?.file).toBe(DATA_FILE)
    expect(row?.message).toContain('empty reason: pics/*.png')
  })

  test('exits 1 naming the data file when it has another shape', () => {
    const result = runScript(fixtureRepo({ 'a.ts': 'x\n' }), '{"exempt": {}}')
    expect(result.status).toBe(1)
    expect(findings(result.stderr)[0]?.message).toContain('must be an object holding only an `allowlist` array')
  })

  test('exits 1 when run outside a git repository, saying the tracked files could not be listed', () => {
    const result = runScript(scratch(), allow)
    expect(result.status).toBe(1)
    expect(findings(result.stderr)[0]?.message).toContain('the tracked files could not be listed')
  })
})
