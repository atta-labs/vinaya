/**
 * A scratch checkout with its own personal file, for the tests of the settings a person chooses: a real git repository
 * with an `origin`, and a stand-in `gh` that answers only the read of the default branch's configuration.
 */

import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'

export type PersonalCheckout = {
  /** The primary checkout. */
  root: string
  home: string
  runtimeDir: string
  /** The personal file, at the checkout's root. */
  file: string
  env: NodeJS.ProcessEnv
  write: (personal: unknown) => void
  /** Every call the stand-in `gh` was asked, one line each. */
  ghCalls: () => string[]
  /** Runs `code` as a module in a process of its own, from `cwd`. */
  run: (code: string, options?: { cwd?: string; env?: Record<string, string> }) => ScriptResult
  cleanup: () => void
}

export type ScriptResult = { status: number; stdout: string; stderr: string }

export function personalCheckout(
  options: { team?: Record<string, unknown>; personal?: unknown } = {}
): PersonalCheckout {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-personal-')))
  const root = join(base, 'checkout')
  const home = join(base, 'home')
  const bin = join(base, 'bin')
  for (const dir of [root, home, bin]) mkdirSync(dir)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'user.name', 'Test')
  git('remote', 'add', 'origin', 'https://github.com/acme/widgets.git')
  const team = JSON.stringify(options.team ?? {})
  writeFileSync(join(root, 'vinaya.config.json'), team)
  writeFileSync(join(root, '.gitignore'), 'vinaya.config.local.json\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')

  const calls = join(base, 'gh.log')
  const content = join(base, 'content')
  writeFileSync(calls, '')
  writeFileSync(content, Buffer.from(team).toString('base64'))
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh\necho "$@" >> '${calls}'\ncase "$*" in *contents/vinaya.config.json*) cat '${content}'; exit 0;; esac\necho 'no network in this test' >&2\nexit 1\n`
  )
  chmodSync(join(bin, 'gh'), 0o755)

  const env = stripVinayaEnv()
  // The runner's repository would otherwise stand for the checkout's own `origin`.
  delete env.GITHUB_REPOSITORY
  const runtimeDir = join(base, 'runtime')
  Object.assign(env, { HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}`, VINAYA_RUNTIME_DIR: runtimeDir })

  const file = join(root, 'vinaya.config.local.json')
  const write = (personal: unknown) =>
    writeFileSync(file, typeof personal === 'string' ? personal : JSON.stringify(personal))
  if (options.personal !== undefined) write(options.personal)

  let scripts = 0
  return {
    root,
    home,
    runtimeDir,
    file,
    env,
    write,
    ghCalls: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    run: (code, run = {}) => {
      const script = join(base, `script-${scripts++}.ts`)
      writeFileSync(script, code)
      return spawnSyncBudgeted(
        process.execPath,
        [script],
        { cwd: run.cwd ?? root, env: { ...env, ...run.env }, encoding: 'utf8' },
        25_000
      )
    },
    cleanup: () => rmSync(base, { recursive: true, force: true })
  }
}

/** The value a script printed as its last line of JSON. */
export function lastJson(result: ScriptResult): unknown {
  const line = result.stdout.trim().split('\n').pop()
  if (!line) throw new Error(`the script printed nothing (exit ${result.status}):\n${result.stderr}`)
  return JSON.parse(line)
}
