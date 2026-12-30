// The real command in a child process, so its own reader meets a real input:
// closed, a piped answer, or two answers on one pipe. The repository has no
// remote, so no command here reaches the code host.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { isolatedConfigFixture, spawnSyncBudgeted } from '@harness/kernel/conformance/unit/process-fixture'
import { CLAUDE_POINTER_PATH, CONFIG_PATH } from '@harness/workflow/integration/artifacts.js'

let home: string
let root: string
let env: NodeJS.ProcessEnv

beforeEach(() => {
  const fixture = isolatedConfigFixture('vinaya-unanswered-')
  home = fixture.home
  env = fixture.env
  delete env.VINAYA_REPO
  delete env.GITHUB_REPOSITORY
  root = mkdtempSync(join(home, 'repo-'))
  execFileSync('git', ['init', '--quiet'], { cwd: root, env })
  writeFileSync(join(root, 'README.md'), '# widget\n')
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

/** Runs the command with `input` piped in and then closed; an empty `input` is a closed input. */
function vinaya(args: string[], input = '') {
  // The path is written in the call: there, test selection reads which entrypoint this file starts. As a top-level
  // constant it would also class the file, which walks only its own temporary folder, as a repository scanner.
  return spawnSyncBudgeted('bun', [join(import.meta.dir, '..', 'src', 'index.ts'), ...args], {
    cwd: root,
    env,
    input,
    encoding: 'utf8'
  })
}

/** Every file of the working tree and the hooks path setting. */
function snapshot(): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === '.git') continue
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else out[relative(root, path)] = readFileSync(path, 'utf-8')
    }
  }
  walk(root)
  const config = readFileSync(join(root, '.git', 'config'), 'utf-8')
  out.hooksPath = config.match(/hooksPath = (.*)/)?.[1] ?? ''
  return out
}

function install(): void {
  expect(vinaya(['init', '--yes']).status).toBe(0)
}

const read = (path: string) => readFileSync(join(root, path), 'utf-8')

type Case = { args: string[]; arrange: () => void; carriedOut: () => void }

const CASES: Case[] = [
  {
    args: ['init'],
    arrange: () => {},
    carriedOut: () => expect(existsSync(join(root, CONFIG_PATH))).toBe(true)
  },
  {
    args: ['init', 'product', 'mobile'],
    arrange: install,
    carriedOut: () => expect(read(CONFIG_PATH)).toContain('"mobile"')
  },
  {
    args: ['upgrade'],
    arrange: () => {
      install()
      writeFileSync(join(root, CLAUDE_POINTER_PATH), 'hand-edited\n')
    },
    carriedOut: () => expect(read(CLAUDE_POINTER_PATH)).not.toBe('hand-edited\n')
  },
  {
    args: ['eject'],
    arrange: install,
    carriedOut: () => expect(existsSync(join(root, CONFIG_PATH))).toBe(false)
  }
]

describe('a question asked of the real command', () => {
  for (const { args, arrange, carriedOut } of CASES) {
    const name = args.join(' ')

    it(`${name}: a closed input exits 1, names --yes and changes no file`, () => {
      arrange()
      const before = snapshot()
      const result = vinaya(args)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('Nobody answered')
      expect(result.stderr).toContain('`--yes`')
      expect(snapshot()).toEqual(before)
    })

    it(`${name}: a piped "n" or Enter exits 0 and changes no file`, () => {
      arrange()
      const before = snapshot()
      for (const input of ['n\n', '\n']) {
        const result = vinaya(args, input)
        expect(result.status).toBe(0)
        expect(result.stdout).toContain('Aborted.')
        expect(snapshot()).toEqual(before)
      }
    })

    it(`${name}: a piped "y" with no line end carries the command out`, () => {
      arrange()
      expect(vinaya(args, 'y').status).toBe(0)
      carriedOut()
    })
  }
})

describe('the two questions of an interrupted upgrade', () => {
  const INTERRUPTED = 'left by the interrupted upgrade\n'
  const BEFORE = 'hand-edited\n'

  /** An installation holding the saved copy of an upgrade that stopped after writing one file. */
  function interrupted(): void {
    install()
    const target = join(root, CLAUDE_POINTER_PATH)
    const saved = join(root, '.git', 'vinaya-upgrade-saved')
    mkdirSync(join(saved, 'files'), { recursive: true })
    writeFileSync(join(saved, 'files', '0'), BEFORE)
    const hooksPath = snapshot().hooksPath || null
    const entry = { abs: target, label: CLAUDE_POINTER_PATH, existed: true, mode: 0o644, blob: '0' }
    writeFileSync(join(saved, 'state.json'), JSON.stringify({ entries: [entry], hooksPath }))
    writeFileSync(join(saved, 'complete'), 'complete\n')
    writeFileSync(target, INTERRUPTED)
  }

  it('a piped "y" and nothing more restores the files, exits 1 and names --yes', () => {
    interrupted()
    const result = vinaya(['upgrade'], 'y\n')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Nobody answered')
    expect(result.stderr).toContain('`--yes`')
    expect(result.stdout).toContain('Restored.')
    expect(read(CLAUDE_POINTER_PATH)).toBe(BEFORE)
  })

  it('two piped "y" lines restore and then upgrade', () => {
    interrupted()
    const result = vinaya(['upgrade'], 'y\ny\n')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Restored.')
    expect(result.stdout).toContain('Vinaya upgraded.')
    expect(read(CLAUDE_POINTER_PATH)).not.toBe(BEFORE)
    expect(read(CLAUDE_POINTER_PATH)).not.toBe(INTERRUPTED)
  })
})
