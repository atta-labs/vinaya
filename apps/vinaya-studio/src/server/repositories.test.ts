import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  parseLaunchContext,
  readCheckedOutBranch,
  repositoryViews,
  resolveReadHeaders,
  resolveStudioRepositories
} from './repositories.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A repository root holding the given `vinaya.config.json` text, or none. */
function checkout(config: string | null): string {
  const root = mkdtempSync(join(tmpdir(), 'studio-repo-'))
  roots.push(root)
  if (config !== null) writeFileSync(join(root, 'vinaya.config.json'), config)
  return root
}

const home = '/home/someone/.vinaya'
const remote = { owner: 'acme', repo: 'widgets' }

describe('resolveStudioRepositories', () => {
  test('a repository with no logs setting reads the default local folder for its own identity', () => {
    const root = checkout('{}')
    const [repo] = resolveStudioRepositories([{ root, remote }], { env: {}, home })
    expect(repo?.source).toEqual({
      ok: true,
      spec: {
        kind: 'folder',
        folderRoot: join(home, 'runtime', 'acme-widgets', 'logs'),
        repoDir: join(home, 'runtime', 'acme-widgets', 'logs', 'acme-widgets')
      }
    })
  })

  test('a configured folder is used as written', () => {
    const root = checkout(JSON.stringify({ logs: { folder: '/var/vinaya/logs' } }))
    const [repo] = resolveStudioRepositories([{ root, remote }], { env: {}, home })
    expect(repo?.source).toEqual({
      ok: true,
      spec: { kind: 'folder', folderRoot: '/var/vinaya/logs', repoDir: join('/var/vinaya/logs', 'acme-widgets') }
    })
  })

  const OTLP = 'https://log.example/v1/repos/acme/widgets/otlp'
  const serverConfig = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      logs: {
        url: 'https://log.example/v1/repos/acme/widgets/events',
        headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' },
        otlp: { url: OTLP, headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' } },
        readHeaders: { authorization: 'Bearer ${VINAYA_LOG_READ_TOKEN}' },
        ...extra
      }
    })

  test('two selected roots each resolve under their own configuration, in one call', () => {
    const a = checkout(JSON.stringify({ logs: { folder: '/logs/a' } }))
    const b = checkout(serverConfig())
    const repos = resolveStudioRepositories(
      [
        { root: a, remote: { owner: 'o', repo: 'a' } },
        { root: b, remote: { owner: 'o', repo: 'b' } }
      ],
      { env: { VINAYA_LOG_READ_TOKEN: 'read-secret' }, home }
    )
    expect(repos.map((r) => (r.source.ok ? r.source.spec.kind : r.source.code))).toEqual(['folder', 'server'])
  })

  test('logs.otlp chooses its records route with the raw read headers, never the ingest headers', () => {
    const root = checkout(serverConfig())
    const [repo] = resolveStudioRepositories([{ root, remote }], {
      env: { VINAYA_LOG_READ_TOKEN: 'read-secret', VINAYA_LOG_TOKEN: 'ingest-secret' },
      home
    })
    expect(repo?.source).toEqual({
      ok: true,
      spec: { kind: 'server', url: OTLP, readHeaders: { authorization: 'Bearer ${VINAYA_LOG_READ_TOKEN}' } }
    })
    expect(JSON.stringify(repo)).not.toContain('VINAYA_LOG_TOKEN')
    expect(JSON.stringify(repo)).not.toContain('secret')
    expect(JSON.stringify(repositoryViews(repo ? [repo] : []))).not.toContain('read-secret')
  })

  test('with no logs.otlp the run copies in the local Log folder are read, even when logs.url sends events', () => {
    const root = checkout(
      JSON.stringify({
        logs: {
          url: 'https://log.example/r/events',
          readHeaders: { authorization: 'Bearer ${VINAYA_LOG_READ_TOKEN}' }
        }
      })
    )
    const [repo] = resolveStudioRepositories([{ root, remote }], { env: {}, home })
    expect(repo?.source).toEqual({
      ok: true,
      spec: {
        kind: 'folder',
        folderRoot: join(home, 'runtime', 'acme-widgets', 'logs'),
        repoDir: join(home, 'runtime', 'acme-widgets', 'logs', 'acme-widgets')
      }
    })
  })

  test('a missing read credential is reported by name, never falls back to a folder, and shows no value', () => {
    const root = checkout(serverConfig())
    const [repo] = resolveStudioRepositories([{ root, remote }], { env: { VINAYA_LOG_TOKEN: 'ingest-secret' }, home })
    expect(repo?.source.ok).toBe(false)
    if (repo?.source.ok === false) {
      expect(repo.source.code).toBe('missing_read_credential')
      expect(repo.source.message).toContain('VINAYA_LOG_READ_TOKEN')
      expect(repo.source.message).not.toContain('ingest-secret')
    }
    expect(JSON.stringify(repositoryViews(repo ? [repo] : []))).not.toContain('ingest-secret')
  })

  test('logs.otlp with no logs.readHeaders is a stated missing credential: the ingest headers are never used to read', () => {
    const root = checkout(
      JSON.stringify({ logs: { otlp: { url: OTLP, headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' } } } })
    )
    const [repo] = resolveStudioRepositories([{ root, remote }], { env: { VINAYA_LOG_TOKEN: 'ingest-secret' }, home })
    expect(repo?.source).toMatchObject({ ok: false, code: 'missing_read_credential' })
    if (repo?.source.ok === false) expect(repo.source.message).toContain('logs.readHeaders')
  })

  test('the read headers resolve on the server only, and a missing variable is named, never valued', () => {
    expect(resolveReadHeaders({ authorization: 'Bearer ${A}' }, { A: 'value' })).toEqual({
      authorization: 'Bearer value'
    })
    expect(() => resolveReadHeaders({ authorization: 'Bearer ${A} ${B}' }, { A: 'value' })).toThrow(/set B /)
  })

  test('an invalid configuration is reported, not replaced by the default folder', () => {
    const notJson = checkout('{ nope')
    const badSchema = checkout(JSON.stringify({ logs: { folder: 'relative/path' } }))
    const both = checkout(JSON.stringify({ logs: { folder: '/x', url: 'https://log.example/events' } }))
    for (const root of [notJson, badSchema, both]) {
      const [repo] = resolveStudioRepositories([{ root, remote }], { env: {}, home })
      expect(repo?.source.ok).toBe(false)
      if (repo?.source.ok === false) expect(repo.source.code).toBe('invalid_config')
    }
  })

  test('logs: false is reported as disabled', () => {
    const [repo] = resolveStudioRepositories([{ root: checkout('{"logs":false}'), remote }], { env: {}, home })
    expect(repo?.source).toMatchObject({ ok: false, code: 'logs_disabled' })
  })

  test('a repository with no remote reads the unresolved folder', () => {
    const root = checkout('{}')
    const [repo] = resolveStudioRepositories([{ root, remote: null }], { env: {}, home })
    expect(repo?.source).toMatchObject({
      ok: true,
      spec: { kind: 'folder', repoDir: expect.stringContaining('unresolved') }
    })
  })

  test('resolving never changes the working directory', () => {
    const before = process.cwd()
    resolveStudioRepositories([{ root: checkout('{}'), remote }], { env: {}, home })
    expect(process.cwd()).toBe(before)
  })
})

describe('the checked-out branch', () => {
  test('is read from the root git head file, and travels on the repository view', () => {
    const root = checkout('{}')
    mkdirSync(join(root, '.git'))
    writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/feature/board-branch\n')
    expect(readCheckedOutBranch(root)).toBe('feature/board-branch')
    const [repo] = resolveStudioRepositories([{ root, remote }], { env: {}, home })
    expect(repo?.branch).toBe('feature/board-branch')
    expect(repositoryViews(repo ? [repo] : [])[0]?.branch).toBe('feature/board-branch')
  })

  test("a linked worktree's .git file points at the git directory whose head is read", () => {
    const root = checkout('{}')
    const gitDir = join(root, 'elsewhere', 'worktrees', 'one')
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/task/one\n')
    writeFileSync(join(root, '.git'), 'gitdir: elsewhere/worktrees/one\n')
    expect(readCheckedOutBranch(root)).toBe('task/one')
    writeFileSync(join(root, '.git'), `gitdir: ${gitDir}\n`)
    expect(readCheckedOutBranch(root)).toBe('task/one')
  })

  test('is unknown when the head file is missing, detached or unreadable', () => {
    const missing = checkout('{}')
    expect(readCheckedOutBranch(missing)).toBeNull()

    const detached = checkout('{}')
    mkdirSync(join(detached, '.git'))
    writeFileSync(join(detached, '.git', 'HEAD'), 'e0c1f805bd0af192445ef2930226b1116379b9b3\n')
    expect(readCheckedOutBranch(detached)).toBeNull()

    const dangling = checkout('{}')
    writeFileSync(join(dangling, '.git'), 'gitdir: /nowhere/at/all\n')
    expect(readCheckedOutBranch(dangling)).toBeNull()

    const garbage = checkout('{}')
    writeFileSync(join(garbage, '.git'), 'not a pointer')
    expect(readCheckedOutBranch(garbage)).toBeNull()
    const [repo] = resolveStudioRepositories([{ root: garbage, remote }], { env: {}, home })
    expect(repo?.branch).toBeNull()
  })
})

describe('parseLaunchContext', () => {
  const secret = 'A'.repeat(43)

  test('reads the launcher document', () => {
    expect(parseLaunchContext(JSON.stringify({ secret, repositories: [{ root: '/r', remote }] }))).toEqual({
      secret,
      repositories: [{ root: '/r', remote }]
    })
  })

  test('refuses what is not a launcher document', () => {
    for (const text of [
      'nope',
      '{}',
      JSON.stringify({ secret, repositories: [] }),
      JSON.stringify({ secret, repositories: [{ root: 'relative', remote: null }] }),
      JSON.stringify({ secret, repositories: [{ root: '/r', remote: { owner: 1 } }] })
    ]) {
      expect(() => parseLaunchContext(text)).toThrow()
    }
  })
})
