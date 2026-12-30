/**
 * The commands that need Bun, started as real processes with a PATH that holds no `bun`: each refuses before it
 * starts an agent, changes a file or calls the code host, and the forms that start nothing answer as they always do.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import {
  bunNeededSentence,
  bunTooOldSentence,
  COMMANDS_THAT_NEED_BUN,
  type CommandThatNeedsBun,
  isBunTooOld,
  MINIMUM_BUN_VERSION,
  TESTED_BUN_VERSION
} from '@harness/workflow/loops/dev-review/run-control/bun-needed.js'
import { findBunOnPath } from '@harness/workflow/loops/dev-review/run-control/task-run-engine.js'

/**
 * A file of this repository, by its path from here. Resolved where it is read, never in a top-level constant: the walk
 * below is of temporary folders only, and a constant naming a repository file would classify this as a repository scan.
 */
const fromHere = (path: string) => fileURLToPath(new URL(path, import.meta.url))

let base = ''
let repo = ''
let home = ''
let tools = ''
let calls = ''
let env: Record<string, string> = {}

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-bun-needed-')))
  repo = join(base, 'repo')
  home = join(base, 'home')
  tools = join(base, 'tools')
  calls = join(base, 'calls')
  for (const dir of [repo, home, tools]) mkdirSync(dir)
  writeFileSync(join(repo, 'vinaya.config.json'), JSON.stringify({ logs: false }))
  writeFileSync(join(repo, 'idea.md'), '# An idea\n')
  const git = Bun.which('git') as string
  for (const args of [
    ['init', '-q', '-b', 'main'],
    ['remote', 'add', 'origin', 'https://github.com/example/widgets.git']
  ]) {
    expect(spawnSyncBudgeted(git, args, { cwd: repo, encoding: 'utf8' }).status).toBe(0)
  }
  symlinkSync(git, join(tools, 'git'))
  for (const name of ['gh', 'claude', 'codex']) {
    writeFileSync(join(tools, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\nexit 1\n`)
    chmodSync(join(tools, name), 0o755)
  }
  env = { ...stripVinayaEnv(), HOME: home, PATH: tools, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }
})

afterAll(() => rmSync(base, { recursive: true, force: true }))

/** Every file and folder under the repository and the home folder, each file with a digest of its content. */
function snapshot(): string[] {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        found.push(`${relative(base, path)}/`)
        walk(path)
      } else {
        found.push(`${relative(base, path)} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`)
      }
    }
  }
  walk(repo)
  walk(home)
  return found.sort()
}

const vinaya = (args: string[], environment: Record<string, string> = env) =>
  spawnSyncBudgeted(process.execPath, [fromHere('../../src/index.ts'), ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: environment
  })

const recordedCalls = () => (existsSync(calls) ? readFileSync(calls, 'utf8') : '')

const REFUSED: Array<[command: CommandThatNeedsBun, args: string[]]> = [
  ['build', ['build', 'idea.md', '--agent', 'claude']],
  ['build', ['build', '--approve', 'sha256:abc']],
  ['batch run', ['batch', 'run', 'some-plan', '--agent', 'claude']],
  ['batch run', ['batch', 'run', '--all', '--agent', 'codex', '--background']],
  ['task run', ['task', 'run', '--issue', '42', '--agent', 'codex']],
  ['task run', ['task', 'run', 'some-plan', '1', '--agent', 'claude', '--background']],
  ['task continue', ['task', 'continue']],
  ['task switch', ['task', 'switch', '--issue', '42', '--agent', 'claude']],
  ['vibe ship', ['vibe', 'ship', '--agent', 'claude']],
  ['vibe check', ['vibe', 'check', '--committed']]
]

describe('a command that needs Bun, on a PATH without one', () => {
  test('no bun is on the PATH these cases use', () => {
    expect(findBunOnPath(env.PATH)).toBeNull()
  })

  for (const [command, args] of REFUSED) {
    test(`refuses \`vinaya ${args.join(' ')}\` before it starts anything`, () => {
      const before = snapshot()
      const result = vinaya(args)
      const sentence = bunNeededSentence(command)
      // `task run` keeps the words its start record is recognised by.
      const expected = command === 'task run' ? `Error: the Engine runner cannot start: ${sentence}` : sentence
      expect({ status: result.status, stderr: result.stderr.trim() }).toEqual({ status: 3, stderr: expected })
      for (const part of [`vinaya ${command}`, 'Bun', TESTED_BUN_VERSION, 'bun.sh']) expect(sentence).toContain(part)
      expect(recordedCalls()).toBe('')
      const after = snapshot()
      if (command !== 'task run') {
        expect(after).toEqual(before)
        return
      }
      // The one thing `task run` writes for a refusal: its start record, in the home folder.
      expect(after.filter((line) => line.startsWith('repo/'))).toEqual(
        before.filter((line) => line.startsWith('repo/'))
      )
      const written = after.filter((line) => !before.includes(line) && !line.endsWith('/'))
      for (const line of written) expect(line).toStartWith('home/.vinaya/')
    })
  }
})

describe('the forms that start nothing, on a PATH without Bun', () => {
  const says = (args: string[]) => {
    const result = vinaya(args)
    expect(`${result.stdout}\n${result.stderr}`).not.toContain('needs Bun, and Bun is not on the PATH')
    return result
  }

  test('--help answers for each command', () => {
    for (const command of COMMANDS_THAT_NEED_BUN) expect(says([...command.split(' '), '--help']).status).toBe(0)
  }, 60_000)

  test('a usage error exits 2 for each command', () => {
    for (const command of COMMANDS_THAT_NEED_BUN) {
      expect({ command, status: says([...command.split(' '), '--nonsense']).status }).toEqual({ command, status: 2 })
    }
  }, 60_000)

  test('batch run --all --dry-run is not refused', () => {
    expect(says(['batch', 'run', '--all', '--dry-run']).status).not.toBe(3)
  })

  test('task continue --list is not refused', () => {
    expect(says(['task', 'continue', '--list']).status).not.toBe(3)
  })
})

/** The release before the minimum's own: the numbers below it come from the exported minimum, never a second copy. */
const OLD_BUN = '1.3.11'

describe('a command that needs Bun, on a PATH whose bun is older than the minimum', () => {
  let old = ''
  let oldEnv: Record<string, string> = {}

  beforeAll(() => {
    old = join(base, 'old')
    mkdirSync(old)
    writeFileSync(join(old, 'bun'), `#!/bin/sh\necho ${OLD_BUN}\n`)
    chmodSync(join(old, 'bun'), 0o755)
    oldEnv = { ...env, PATH: [old, tools].join(delimiter) }
  })

  test('the stand-in is older than the minimum', () => {
    expect(isBunTooOld(OLD_BUN)).toBe(true)
    expect(isBunTooOld(MINIMUM_BUN_VERSION)).toBe(false)
  })

  for (const [command, args] of REFUSED) {
    test(`refuses \`vinaya ${args.join(' ')}\` naming the old bun`, () => {
      const path = join(old, 'bun')
      // The listing cases above read the code host, so what they recorded is cleared first.
      rmSync(calls, { force: true })
      const before = snapshot()
      const result = vinaya(args, oldEnv)
      const sentence = bunTooOldSentence(command, path, OLD_BUN)
      const expected = command === 'task run' ? `Error: the Engine runner cannot start: ${sentence}` : sentence
      expect({ status: result.status, stderr: result.stderr.trim() }).toEqual({ status: 3, stderr: expected })
      for (const part of [`vinaya ${command}`, OLD_BUN, path, MINIMUM_BUN_VERSION, 'bun upgrade', 'bun.sh']) {
        expect(sentence).toContain(part)
      }
      expect(recordedCalls()).toBe('')
      const after = snapshot()
      if (command !== 'task run') {
        expect(after).toEqual(before)
        return
      }
      expect(after.filter((line) => line.startsWith('repo/'))).toEqual(
        before.filter((line) => line.startsWith('repo/'))
      )
      const written = after.filter((line) => !before.includes(line) && !line.endsWith('/'))
      for (const line of written) expect(line).toStartWith('home/.vinaya/')
    })
  }

  const answers = (args: string[]) => {
    const result = vinaya(args, oldEnv)
    expect(`${result.stdout}\n${result.stderr}`).not.toContain(`needs Bun ${MINIMUM_BUN_VERSION}`)
    return result
  }

  test('help and a usage error answer for each command', () => {
    for (const command of COMMANDS_THAT_NEED_BUN) {
      expect(answers([...command.split(' '), '--help']).status).toBe(0)
      expect(answers([...command.split(' '), '--nonsense']).status).toBe(2)
    }
  }, 120_000)

  test('batch run --all --dry-run and task continue --list are not refused', () => {
    expect(answers(['batch', 'run', '--all', '--dry-run']).status).not.toBe(3)
    expect(answers(['task', 'continue', '--list']).status).not.toBe(3)
  })
})

describe('the minimum version in the documents', () => {
  test('the README and the guide for existing projects each name it', () => {
    const readme = readFileSync(fromHere('../../README.md'), 'utf8')
      .split('\n')
      .find((text) => text.includes('need Bun'))
    expect(readme).toContain(`${MINIMUM_BUN_VERSION} or later`)
    expect(readme).toContain('older')
    const row = readFileSync(fromHere('../../../vinaya-portal/src/content/docs-tree/existing-project.md'), 'utf8')
      .split('\n')
      .find((text) => text.startsWith('| Bun '))
    expect(row).toContain(`${MINIMUM_BUN_VERSION} or later`)
  })
})

describe('the one list and the tested version', () => {
  test('the tested version is the one the root manifest names', () => {
    const manifest = JSON.parse(readFileSync(fromHere('../../../../package.json'), 'utf8')) as {
      packageManager: string
    }
    expect(`bun@${TESTED_BUN_VERSION}`).toBe(manifest.packageManager)
  })

  test('the README names every command of the list as needing Bun', () => {
    const line = readFileSync(fromHere('../../README.md'), 'utf8')
      .split('\n')
      .find((text) => text.includes('need Bun'))
    for (const command of COMMANDS_THAT_NEED_BUN) expect(line).toContain(`\`vinaya ${command}\``)
    expect(line).toContain('https://bun.sh')
    expect(line).toContain(TESTED_BUN_VERSION)
  })
})
