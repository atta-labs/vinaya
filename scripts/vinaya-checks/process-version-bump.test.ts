import { afterAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  compareSemVer,
  definitionChangedBeyondVersion,
  governedChanges,
  governedFiles,
  parseProcessDefinition,
  parseSemVer,
  withRequiredProcessVersion
} from './process-version-bump'

const CHECK = 'atta-labs/process-version-bump'
const DIR = 'harness/processes/vinaya-strict'

const definition = (version: string | null, roles = ['executing/developer', 'executing/code-reviewer']) =>
  [
    'id: vinaya',
    'name: Vinaya',
    ...(version === null ? [] : [`version: ${version}`]),
    'flow: executing/dev-review.flow.yaml',
    'roles:',
    ...roles.map((r) => `  - ${r}`),
    ''
  ].join('\n')

describe('semantic versions', () => {
  test('parses and orders versions', () => {
    const v = (s: string) => parseSemVer(s) ?? (null as never)
    expect(compareSemVer(v('0.2.0'), v('0.1.0'))).toBeGreaterThan(0)
    expect(compareSemVer(v('0.1.0'), v('0.1.0'))).toBe(0)
    expect(compareSemVer(v('0.0.9'), v('0.1.0'))).toBeLessThan(0)
    expect(compareSemVer(v('1.0.0'), v('0.99.99'))).toBeGreaterThan(0)
    expect(compareSemVer(v('1.0.0'), v('1.0.0-rc.1'))).toBeGreaterThan(0)
    expect(compareSemVer(v('1.0.0-rc.2'), v('1.0.0-rc.1'))).toBeGreaterThan(0)
    expect(compareSemVer(v('1.0.0-rc.10'), v('1.0.0-rc.9'))).toBeGreaterThan(0)
    expect(parseSemVer('0.1')).toBeNull()
    expect(parseSemVer('v0.1.0')).toBeNull()
    expect(parseSemVer('01.0.0')).toBeNull()
  })
})

describe('governed files', () => {
  test('every flow a definition names under flows is governed', () => {
    const def = parseProcessDefinition(
      'version: 0.2.0\nflows:\n  v1: executing/dev-review.flow.yaml\n  v2: executing/dev-review-v2.flow.yaml\nroles:\n  - executing/developer\n',
      'head'
    )
    const files = governedFiles(def)
    expect(files.has(`${DIR}/executing/dev-review.flow.yaml`)).toBe(true)
    expect(files.has(`${DIR}/executing/dev-review-v2.flow.yaml`)).toBe(true)
  })

  test('come from the flow and roles the process definition names', () => {
    const files = governedFiles(
      parseProcessDefinition(definition('0.1.0', ['executing/developer', 'x/new-role']), 'head')
    )
    expect([...files].sort()).toEqual(
      [
        `${DIR}/executing/actions.ts`,
        `${DIR}/executing/dev-review.flow.yaml`,
        `${DIR}/executing/developer/doctrine.md`,
        `${DIR}/executing/developer/grants.yaml`,
        `${DIR}/executing/developer/output.schema.json`,
        `${DIR}/x/new-role/doctrine.md`,
        `${DIR}/x/new-role/grants.yaml`,
        `${DIR}/x/new-role/output.schema.json`
      ].sort()
    )
  })

  test('a process definition change limited to its version line is not governed', () => {
    expect(definitionChangedBeyondVersion(definition('0.1.0'), definition('0.2.0'))).toBe(false)
    expect(definitionChangedBeyondVersion(definition('0.1.0'), definition('0.1.0', ['executing/developer']))).toBe(true)
  })
})

describe('the version a governed edit needs, as the controller generates it', () => {
  const BASE = definition('0.4.2')
  const governed = `${DIR}/executing/dev-review.flow.yaml`
  const binding = `${DIR}/executing/actions.ts`

  test('a governed edit at the merged version raises the patch above it', () => {
    expect(withRequiredProcessVersion(BASE, BASE, [governed])).toBe(definition('0.4.3'))
    expect(withRequiredProcessVersion(BASE, BASE, [binding])).toBe(definition('0.4.3'))
  })

  test('a candidate below the merged version rises above the merged version, never above its own', () => {
    expect(withRequiredProcessVersion(definition('0.5.0'), definition('0.4.0'), [binding])).toBe(definition('0.5.1'))
  })

  test('a candidate already above the merged version is left alone, so the bump is monotonic', () => {
    const raised = definition('0.9.0')
    expect(withRequiredProcessVersion(BASE, raised, [binding])).toBe(raised)
    const generated = withRequiredProcessVersion(BASE, BASE, [binding])
    expect(withRequiredProcessVersion(BASE, generated, [binding])).toBe(generated)
  })

  test('no governed file changed leaves the definition as it is', () => {
    expect(withRequiredProcessVersion(BASE, BASE, [`${DIR}/loops/dev-review/loop.md`, 'README.md'])).toBe(BASE)
  })

  test('a definition edit beyond its version line is governed; a version-only edit is not', () => {
    const edited = definition('0.4.2', ['executing/developer'])
    expect(withRequiredProcessVersion(BASE, edited, [`${DIR}/process.yaml`])).toBe(
      definition('0.4.3', ['executing/developer'])
    )
    expect(withRequiredProcessVersion(BASE, definition('0.4.3'), [`${DIR}/process.yaml`])).toBe(definition('0.4.3'))
    expect(governedChanges(BASE, BASE, [`${DIR}/process.yaml`])).toEqual([])
  })

  test('a version that is not semantic stops the generator rather than guessing', () => {
    expect(() => withRequiredProcessVersion(definition('2'), BASE, [binding])).toThrow()
  })
})

describe('the check run against a git branch', () => {
  const roots: string[] = []
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
  })

  // A repository whose `main` holds a process at version 0.1.0, checked out on
  // a `feature` branch cut from it. `dir` is the process folder at the base.
  const fixture = (dir = DIR) => {
    const root = mkdtempSync(join(tmpdir(), 'process-version-bump-test-'))
    roots.push(root)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
    const write = (file: string, body: string) => {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), body)
    }
    git('init', '-q', '-b', 'main')
    git('config', 'user.email', 't@t.t')
    git('config', 'user.name', 't')
    git('config', 'commit.gpgsign', 'false')
    write(`${dir}/process.yaml`, definition('0.1.0'))
    write(`${dir}/executing/dev-review.flow.yaml`, 'steps: []\n')
    write(`${dir}/executing/actions.ts`, 'export const actions = {}\n')
    for (const role of ['developer', 'code-reviewer']) {
      write(`${dir}/executing/${role}/doctrine.md`, '# doctrine\n')
      write(`${dir}/executing/${role}/grants.yaml`, 'grants: []\n')
      write(`${dir}/executing/${role}/output.schema.json`, '{}\n')
      write(`${dir}/executing/${role}/README.md`, '# readme\n')
    }
    write(`${dir}/tests/a.test.ts`, 'export {}\n')
    git('add', '.')
    git('commit', '-q', '-m', 'base')
    git('checkout', '-q', '-b', 'feature')
    const commit = (files: Record<string, string>) => {
      for (const [file, body] of Object.entries(files)) write(file, body)
      git('add', '.')
      git('commit', '-q', '-m', 'change')
    }
    const run = (env: Record<string, string> = { BASE_SHA: 'main' }) => {
      const result = Bun.spawnSync(['bun', join(import.meta.dir, 'process-version-bump.ts')], {
        cwd: root,
        env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
        stderr: 'pipe',
        stdout: 'pipe'
      })
      const stderr = result.stderr.toString().trim()
      return {
        exitCode: result.exitCode,
        stdout: result.stdout.toString(),
        findings: stderr ? stderr.split('\n').map((l) => JSON.parse(l)) : []
      }
    }
    return { root, git, commit, run }
  }

  test('accept: a role grants file changes and the version rises', () => {
    const f = fixture()
    f.commit({
      [`${DIR}/executing/developer/grants.yaml`]: 'grants: [read]\n',
      [`${DIR}/process.yaml`]: definition('0.2.0')
    })
    const result = f.run()
    expect(result.findings).toEqual([])
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('from 0.1.0 to 0.2.0')
  })

  test('reject: the flow file changes and the version stays', () => {
    const f = fixture()
    f.commit({ [`${DIR}/executing/dev-review.flow.yaml`]: 'steps: [one]\n' })
    const result = f.run()
    expect(result.exitCode).toBe(1)
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]).toMatchObject({
      schema: 1,
      check: CHECK,
      severity: 'error',
      file: `${DIR}/executing/dev-review.flow.yaml`
    })
    expect(result.findings[0].message).toContain('base 0.1.0, head 0.1.0')
  })

  test('reject: the action bindings change and the version is lowered', () => {
    const f = fixture()
    f.commit({
      [`${DIR}/executing/actions.ts`]: 'export const actions = { a: 1 }\n',
      [`${DIR}/process.yaml`]: definition('0.0.9')
    })
    const result = f.run()
    expect(result.exitCode).toBe(1)
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]).toMatchObject({ severity: 'error', file: `${DIR}/executing/actions.ts` })
    expect(result.findings[0].message).toContain('base 0.1.0, head 0.0.9')
  })

  test('reject: a role added to the process definition without a version rise names the definition', () => {
    const f = fixture()
    f.commit({
      [`${DIR}/process.yaml`]: definition('0.1.0', ['executing/developer', 'executing/code-reviewer', 'x/new']),
      [`${DIR}/x/new/doctrine.md`]: '# new\n'
    })
    const result = f.run()
    expect(result.exitCode).toBe(1)
    expect(result.findings.map((x) => x.file).sort()).toEqual([`${DIR}/process.yaml`, `${DIR}/x/new/doctrine.md`])
  })

  test('skip: only a role README and a process test change', () => {
    const f = fixture()
    f.commit({
      [`${DIR}/executing/developer/README.md`]: '# changed\n',
      [`${DIR}/tests/a.test.ts`]: 'export const changed = 1\n'
    })
    const result = f.run()
    expect(result.findings).toEqual([])
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('skipped')
  })

  test('skip: only the version line of the process definition changes', () => {
    const f = fixture()
    f.commit({ [`${DIR}/process.yaml`]: definition('0.0.1') })
    const result = f.run()
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('skipped')
  })

  // A branch that moves the whole process folder from `processes/sample` to the governed folder.
  const moved = (version: string) => {
    const f = fixture('processes/sample')
    mkdirSync(dirname(join(f.root, DIR)), { recursive: true })
    f.git('mv', 'processes/sample', DIR)
    f.commit({ [`${DIR}/process.yaml`]: definition(version) })
    return f
  }

  test('accept: the process folder moves and the version rises, read from the definition it moved from', () => {
    const result = moved('0.1.1').run()
    expect(result.findings).toEqual([])
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('from 0.1.0 to 0.1.1')
  })

  test('reject: the process folder moves and the version stays', () => {
    const result = moved('0.1.0').run()
    expect(result.exitCode).toBe(1)
    expect(result.findings.map((x) => x.file)).toContain(`${DIR}/executing/dev-review.flow.yaml`)
    expect(result.findings[0].message).toContain('base 0.1.0, head 0.1.0')
  })

  test('error: the process definition at the head has no version', () => {
    const f = fixture()
    f.commit({
      [`${DIR}/executing/dev-review.flow.yaml`]: 'steps: [one]\n',
      [`${DIR}/process.yaml`]: definition(null)
    })
    const result = f.run()
    expect(result.exitCode).toBe(1)
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]).toMatchObject({ check: CHECK, severity: 'error', file: `${DIR}/process.yaml` })
    expect(result.findings[0].message).toContain('at the head has no version')
  })

  test('error: a version that is not a semantic version', () => {
    const f = fixture()
    f.commit({ [`${DIR}/process.yaml`]: definition('2') })
    const result = f.run()
    expect(result.exitCode).toBe(1)
    expect(result.findings[0]).toMatchObject({ severity: 'error' })
    expect(result.findings[0].message).toContain('not a semantic version')
  })

  test('error: no base can be resolved', () => {
    const f = fixture()
    f.git('branch', '-q', '-D', 'main')
    f.commit({ [`${DIR}/executing/dev-review.flow.yaml`]: 'steps: [one]\n' })
    const result = f.run({ BASE_SHA: 'no-such-ref' })
    expect(result.exitCode).toBe(1)
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]).toMatchObject({ check: CHECK, severity: 'error' })
    expect(result.findings[0].message).toContain('Could not resolve a base')
  })
})
