import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seatServerRegistrations } from '@harness/workflow/integration/adapters'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'

// Start the task tool server from an installed copy of the packed CLI with `node`, as every seat's generated MCP
// configuration starts it in an adopter repository, and read its answer to an MCP `initialize` request. `npm pack`
// uses the package's publish allowlist, and the fixture supplies the installed runtime dependencies.

const CLI = join(import.meta.dir, '..', '..')
const PROGRAM = 'vinaya-task-tools-serve'

let base: string
let installed: string
let manifest: { bin: Record<string, string>; engines: { node: string } }

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'packed-task-tools-node-'))
  const env = stripVinayaEnv()
  const stage = join(base, 'stage')
  for (const script of ['scripts/build.ts', 'scripts/bundle-doctrine.ts']) {
    const built = spawnSyncBudgeted('bun', [script, '--out', stage], { cwd: CLI, env, encoding: 'utf8' }, 60_000)
    if (built.status !== 0) throw new Error(`${script} failed:\n${built.stdout}${built.stderr}`)
  }
  const out = join(base, 'pack')
  mkdirSync(out)
  const packed = spawnSyncBudgeted(
    'npm',
    ['pack', '--json', '--ignore-scripts', '--pack-destination', out],
    { cwd: stage, env, encoding: 'utf8' },
    60_000
  )
  if (packed.status !== 0) throw new Error(`pack failed:\n${packed.stdout}${packed.stderr}`)
  const filename = (JSON.parse(packed.stdout) as { filename: string }[])[0]?.filename
  if (!filename) throw new Error(`pack reported no tarball:\n${packed.stdout}`)
  const extract = join(base, 'extract')
  mkdirSync(extract)
  const unpacked = spawnSyncBudgeted('tar', ['-xzf', join(out, filename), '-C', extract], { env, encoding: 'utf8' })
  if (unpacked.status !== 0) throw new Error(`extracting the tarball failed:\n${unpacked.stdout}${unpacked.stderr}`)
  const modules = join(base, 'install', 'node_modules')
  mkdirSync(join(modules, '@attalabs'), { recursive: true })
  installed = join(modules, '@attalabs', 'vinaya')
  renameSync(join(extract, 'package'), installed)
  manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))
  // Supply the packed install with the same private SDK and dependencies as the build.
  renameSync(join(stage, 'node_modules'), join(installed, 'node_modules'))
}, 120_000)

afterAll(() => {
  if (base) rmSync(base, { recursive: true, force: true })
})

/** The `[major, minor, patch]` a `v22.13.0` or `>=22.13` string names; missing parts read as 0. */
function versionParts(text: string): [number, number, number] {
  const match = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(text)
  if (match === null) throw new Error(`not a version: ${text}`)
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)]
}

function atLeast(found: [number, number, number], floor: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if (found[i] !== floor[i]) return (found[i] as number) > (floor[i] as number)
  }
  return true
}

describe('the packed task tool server under node', () => {
  it("runs on a node at or above the package's own engine floor", () => {
    const version = spawnSyncBudgeted('node', ['--version'], { env: stripVinayaEnv(), encoding: 'utf8' }).stdout.trim()
    const floor = manifest.engines.node
    if (!atLeast(versionParts(version), versionParts(floor)))
      throw new Error(`the node on PATH is ${version}, older than the package's engine floor ${floor}`)
  })

  it('answers an MCP initialize request for every seat, naming the seat server', () => {
    const program = join(installed, manifest.bin[PROGRAM] as string)
    const work = join(base, 'work')
    mkdirSync(work, { recursive: true })
    const initialize = `${JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'conformance', version: '0' } }
    })}\n`
    for (const { serverName, invocation } of seatServerRegistrations(null)) {
      // The generated launch is `npx --yes -p <package> <program> [seat arguments]`; this runs the same program and
      // arguments from the installed package with `node`, as `npx` does.
      const programAt = invocation.args.indexOf(PROGRAM)
      expect(programAt).toBeGreaterThan(-1)
      const served = spawnSyncBudgeted(
        'node',
        [program, ...invocation.args.slice(programAt + 1)],
        { cwd: work, env: stripVinayaEnv(), encoding: 'utf8', input: initialize },
        30_000,
        `${PROGRAM} for ${serverName}`
      )
      const answer = served.stdout
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as { id?: number; result?: { serverInfo?: { name?: string } } })
        .find((message) => message.id === 1)
      if (answer?.result === undefined)
        throw new Error(
          `${serverName} gave no initialize result (exit ${served.status}):\n--- stdout ---\n${served.stdout}\n--- stderr ---\n${served.stderr}`
        )
      expect(answer.result.serverInfo?.name).toBe(serverName)
    }
  }, 120_000)
})
