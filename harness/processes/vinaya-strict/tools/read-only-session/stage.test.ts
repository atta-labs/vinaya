import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageRevision } from './stage'

let repo: string
let revision: string
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', repo, ...args], {
    encoding: 'utf8'
  }).trim()

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'read-only-stage-test-'))
  git('init', '-q')
  mkdirSync(join(repo, 'src'))
  writeFileSync(join(repo, 'a.ts'), 'one\ntwo\nthree\n')
  writeFileSync(join(repo, 'src', 'b.ts'), 'b\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  revision = git('rev-parse', 'HEAD')
})
afterAll(() => rmSync(repo, { recursive: true, force: true }))

describe('the read-only copy', () => {
  test('holds the commit files and the extra files, and neither can be written', () => {
    const staged = stageRevision(repo, revision, tmpdir(), [
      { path: 'finding.md', text: 'a\nb\n' },
      { path: 'notes/deep.txt', text: 'deep' }
    ])
    try {
      expect(readFileSync(join(staged.dir, 'a.ts'), 'utf8')).toBe('one\ntwo\nthree\n')
      expect(readFileSync(join(staged.dir, 'finding.md'), 'utf8')).toBe('a\nb\n')
      expect(readFileSync(join(staged.dir, 'notes', 'deep.txt'), 'utf8')).toBe('deep')
      expect(staged.lineCount('finding.md')).toBe(2)
      expect(() => writeFileSync(join(staged.dir, 'a.ts'), 'edited')).toThrow()
      expect(() => writeFileSync(join(staged.dir, 'finding.md'), 'edited')).toThrow()
      expect(() => writeFileSync(join(staged.dir, 'new.ts'), 'x')).toThrow()
    } finally {
      staged.remove()
    }
    expect(existsSync(staged.root)).toBe(false)
  })

  test('without extra files it holds the commit alone', () => {
    const staged = stageRevision(repo, revision)
    try {
      expect(staged.lineCount('a.ts')).toBe(3)
      expect(staged.lineCount('finding.md')).toBeNull()
    } finally {
      staged.remove()
    }
  })

  const refused: [string, string][] = [
    ['an absolute path', '/etc/extra.txt'],
    ['a path that climbs out of the folder', '../outside.txt'],
    ['a path that climbs out after a step in', 'src/../../outside.txt'],
    ['a path of the commit', 'a.ts'],
    ['a path of the commit in a subfolder', 'src/b.ts'],
    ['an empty path', '']
  ]
  for (const [name, path] of refused) {
    test(`refuses ${name} and leaves nothing staged`, () => {
      const parent = mkdtempSync(join(tmpdir(), 'read-only-stage-parent-'))
      try {
        expect(() => stageRevision(repo, revision, parent, [{ path, text: 'x' }])).toThrow(/extra file/)
        expect(existsSync(join(parent, '..', 'outside.txt'))).toBe(false)
        expect(execFileSync('ls', [parent], { encoding: 'utf8' })).toBe('')
      } finally {
        rmSync(parent, { recursive: true, force: true })
      }
    })
  }

  test('refuses an extra path through a symlink the commit tracks, and writes nothing outside', () => {
    const outside = mkdtempSync(join(tmpdir(), 'read-only-stage-outside-'))
    const other = mkdtempSync(join(tmpdir(), 'read-only-stage-linked-'))
    try {
      execFileSync('git', ['init', '-q', other])
      symlinkSync(outside, join(other, 'link'))
      writeFileSync(join(other, 'f.txt'), 'x')
      const g = (...a: string[]) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', other, ...a], {
          encoding: 'utf8'
        }).trim()
      g('add', '.')
      g('commit', '-q', '-m', 'link')
      expect(() => stageRevision(other, g('rev-parse', 'HEAD'), tmpdir(), [{ path: 'link/x.md', text: 'x' }])).toThrow(
        /symbolic link/
      )
      expect(existsSync(join(outside, 'x.md'))).toBe(false)
    } finally {
      rmSync(outside, { recursive: true, force: true })
      rmSync(other, { recursive: true, force: true })
    }
  })

  test('refuses the same extra path twice', () => {
    expect(() =>
      stageRevision(repo, revision, tmpdir(), [
        { path: 'dup.md', text: '1' },
        { path: 'dup.md', text: '2' }
      ])
    ).toThrow(/extra file/)
  })

  test('refuses a revision that is not a full commit id', () => {
    expect(() => stageRevision(repo, '--output=/tmp/x')).toThrow(/not a full commit id/)
  })
})
