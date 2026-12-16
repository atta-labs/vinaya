import { afterAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanEngineRevision } from '../bin/run-lifecycle'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()

const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), 'engine-source-clean-'))
  roots.push(root)
  git(root, 'init', '-b', 'stable')
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'README.md'), 'original')
  writeFileSync(join(root, 'src', 'a.ts'), 'export {}')
  git(root, 'add', '.')
  git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-m', 'fixture')
  return root
}

const message = (root: string): string => {
  try {
    cleanEngineRevision(root)
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

describe('Engine source clean read', () => {
  test('an untracked folder of images under a new top-level directory reads clean', () => {
    const root = fixture()
    mkdirSync(join(root, 'shots', 'deep'), { recursive: true })
    writeFileSync(join(root, 'shots', 'one.png'), 'x')
    writeFileSync(join(root, 'shots', 'deep', 'two.png'), 'x')
    expect(cleanEngineRevision(root)).toBe(git(root, 'rev-parse', 'HEAD'))
  })

  test('an untracked file at the root refuses and is named', () => {
    const root = fixture()
    writeFileSync(join(root, 'stray.env'), 'x')
    expect(message(root)).toBe('the Engine source checkout is dirty: "stray.env"')
  })

  test('an untracked file inside a tracked top-level directory refuses and is named', () => {
    const root = fixture()
    mkdirSync(join(root, 'src', 'sub'))
    writeFileSync(join(root, 'src', 'sub', 'shot.png'), 'x')
    expect(message(root)).toBe('the Engine source checkout is dirty: "src/sub/shot.png"')
  })

  test('a changed tracked file refuses and is named, with or without a leading status space', () => {
    const root = fixture()
    writeFileSync(join(root, 'README.md'), 'changed')
    expect(message(root)).toBe('the Engine source checkout is dirty: "README.md"')
    git(root, 'add', 'README.md')
    expect(message(root)).toBe('the Engine source checkout is dirty: "README.md"')
  })

  test('a stray folder beside a changed tracked file names only the tracked change', () => {
    const root = fixture()
    mkdirSync(join(root, 'shots'))
    writeFileSync(join(root, 'shots', 'one.png'), 'x')
    writeFileSync(join(root, 'src', 'a.ts'), 'changed')
    expect(message(root)).toBe('the Engine source checkout is dirty: "src/a.ts"')
  })

  test('more paths than the bound are counted, not listed', () => {
    const root = fixture()
    for (let index = 0; index < 8; index++) writeFileSync(join(root, `stray-${index}.txt`), 'x')
    const text = message(root)
    expect(text.startsWith('the Engine source checkout is dirty: ')).toBe(true)
    expect(text.endsWith(' and 3 more')).toBe(true)
    expect(text.match(/"stray-/g)?.length).toBe(5)
  })
})
