import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseLaunchContext, repositoryViews, resolveReadHeaders, resolveStudioRepositories } from './repositories.ts'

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

  test("a repository's own silence limits are read in minutes, the one it leaves out at its default", () => {
    const silence = (config: string) =>
      resolveStudioRepositories([{ root: checkout(config), remote }], { env: {}, home })[0]?.silence
    const of = (missionControl: Record<string, number>) => silence(JSON.stringify({ missionControl }))
    expect(of({ quietMinutes: 8, presumedDeadMinutes: 20 })).toEqual({ quietMs: 480_000, deadMs: 1_200_000 })
    expect(of({ quietMinutes: 8 })).toEqual({ quietMs: 480_000, deadMs: 600_000 })
    expect(of({ presumedDeadMinutes: 20 })).toEqual({ quietMs: 300_000, deadMs: 1_200_000 })
    expect(silence('{}')).toBeUndefined()
    expect(silence('{ not json')).toBeUndefined()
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

describe('the branch', () => {
  test('is never read: a resolved repository and its view carry none', () => {
    const root = checkout('{}')
    mkdirSync(join(root, '.git'))
    writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/feature/board-branch\n')
    const [repo] = resolveStudioRepositories([{ root, remote }], { env: {}, home })
    expect(repo && 'branch' in repo).toBe(false)
    expect(
      repositoryViews(repo ? [repo] : [])[0] && 'branch' in (repositoryViews(repo ? [repo] : [])[0] as object)
    ).toBe(false)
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

  test('reads the team document: host names and repositories, no secret', () => {
    const text = JSON.stringify({
      mode: 'team',
      hostNames: ['studio.team.example', 'brain.team.example:8443'],
      repositories: [{ root: '/r', remote }]
    })
    expect(parseLaunchContext(text)).toEqual({
      mode: 'team',
      hostNames: ['studio.team.example', 'brain.team.example:8443'],
      repositories: [{ root: '/r', remote }]
    })
  })

  test('refuses a team document with no host name, a malformed one or a secret, naming the fault', () => {
    const repositories = [{ root: '/r', remote }]
    const refusal = (value: unknown) => () => parseLaunchContext(JSON.stringify(value))
    expect(refusal({ mode: 'team', repositories })).toThrow('needs at least one host name')
    expect(refusal({ mode: 'team', hostNames: [], repositories })).toThrow('needs at least one host name')
    for (const bad of ['Studio.Team.Example', 'https://studio.team.example', 'studio.team.example:99999', 7]) {
      expect(refusal({ mode: 'team', hostNames: [bad], repositories })).toThrow(
        'not a lower-case DNS name with an optional port'
      )
    }
    expect(refusal({ mode: 'team', hostNames: ['studio.team.example'], secret, repositories })).toThrow(
      'carries a secret'
    )
    expect(refusal({ mode: 'team', hostNames: ['studio.team.example'], repositories: [] })).toThrow(
      'at least one repository'
    )
    expect(refusal({ mode: 'teams', hostNames: ['studio.team.example'], repositories })).toThrow('unknown mode')
  })

  test('a laptop document naming any mode is refused as an unknown mode, never read as a laptop launch', () => {
    for (const mode of ['laptop', 'x', null, 1]) {
      expect(() =>
        parseLaunchContext(JSON.stringify({ mode, secret, repositories: [{ root: '/r', remote }] }))
      ).toThrow('unknown mode')
    }
  })
})
