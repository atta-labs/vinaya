import { defaultBranchSettingsFrom, settingsFrom } from '@harness/kernel/config/loader/config-provider.js'
import { afterAll, beforeAll, describe, expect, setSystemTime, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  installConfigProvider,
  type ProvidedConfig,
  uninstallConfigProvider
} from '../config/loader/config-provider.js'
import * as localCopyWriter from './local-copy-writer.js'
import {
  createLogSink,
  LOG_DESTINATION_ANCHOR_MAX_RETRIES,
  LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS,
  type LogSinkOverrides,
  processLocalCopyPlace,
  resetTrustAnchorConfigMemo,
  resolveProcessOtlpAddress
} from './log-sink.js'
import { resolveOtlpAddress } from './otlp-address.js'
import { registerRole, restoreRoleRegistry, type RoleRegistrySnapshot, saveRoleRegistry } from './roles.js'

let saved: RoleRegistrySnapshot
beforeAll(() => {
  saved = saveRoleRegistry()
  registerRole('developer', { reading: 'developer', title: 'Developer', reviews: false })
})
afterAll(() => restoreRoleRegistry(saved))

const tmp = (): string => mkdtempSync(join(tmpdir(), 'vinaya-local-copy-'))

describe('the local copy has no converted earlier-format writer', () => {
  test('the module keeps the sender and the folder rule, and exports no writer of converted events', () => {
    expect(typeof localCopyWriter.createLocalCopySender).toBe('function')
    expect(typeof localCopyWriter.resolveLocalCopyFolder).toBe('function')
    expect('createLocalCopyWriter' in localCopyWriter).toBe(false)
  })
})

describe('the keep window beside the local copy folder', () => {
  test("a repository's window is read from its settings, and an unattended or handed-directory process keeps the default", () => {
    const cwd = tmp()
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify({ logs: { keepDays: 12 } }))
    const base = { home: tmp(), cwd, handedRuntimeDir: undefined, unattended: false }
    expect(localCopyWriter.resolveLocalCopySettings(base, 'a/b')?.keepDays).toBe(12)
    expect(localCopyWriter.resolveLocalCopySettings({ ...base, unattended: true }, 'a/b')?.keepDays).toBe(90)
    expect(localCopyWriter.resolveLocalCopySettings({ ...base, handedRuntimeDir: tmp() }, 'a/b')?.keepDays).toBe(90)
  })
})

describe('how long a command waits on sending', () => {
  test('the sending time and the undelivered window are read from the settings beside the keep window', () => {
    const cwd = tmp()
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify({ logs: { sendSeconds: 7, keepUnsentDays: 45 } }))
    const base = { home: tmp(), cwd, handedRuntimeDir: undefined, unattended: false }
    expect(localCopyWriter.resolveLocalCopySettings(base, 'a/b')).toMatchObject({ sendSeconds: 7, keepUnsentDays: 45 })
  })

  test("a drain gives up on a server that never answers after the place's own seconds, not the default three", async () => {
    const folder = tmp()
    mkdirSync(join(folder, 'a-b'))
    writeFileSync(join(folder, 'a-b', 'run~w~000000000000.logs.jsonl'), '{"n":1}\n')
    let asked = 0
    const sender = localCopyWriter.createLocalCopySender({
      warn: () => {},
      address: () => ({ kind: 'address', url: 'http://127.0.0.1:9' }),
      fetch: () => {
        asked += 1
        return new Promise<Response>(() => {})
      }
    })
    sender.remember({ folder, repository: 'a/b', sendSeconds: 1 })
    const started = performance.now()
    await sender.drain()
    const waited = performance.now() - started
    expect(asked).toBe(1)
    expect(waited).toBeGreaterThan(900)
    expect(waited).toBeLessThan(2500)
  })
})

describe('recording off gives every process no local copy', () => {
  const settingsAt = (settings: unknown): string => {
    const cwd = tmp()
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify(settings))
    return cwd
  }

  test('with recording off, a handed runtime directory and an unattended process both get no place', () => {
    const off = { home: tmp(), cwd: settingsAt({ logs: false }), handedRuntimeDir: undefined, unattended: false }
    expect(localCopyWriter.resolveLocalCopySettings(off, 'a/b')).toBeUndefined()
    expect(localCopyWriter.resolveLocalCopySettings({ ...off, handedRuntimeDir: tmp() }, 'a/b')).toBeUndefined()
    const branchOff = () => ({ logs: false })
    expect(
      localCopyWriter.resolveLocalCopySettings({ ...off, unattended: true, defaultBranchLogs: branchOff }, 'a/b')
    ).toBeUndefined()
    expect(
      localCopyWriter.resolveLocalCopySettings(
        { ...off, unattended: true, handedRuntimeDir: tmp(), defaultBranchLogs: branchOff },
        'a/b'
      )
    ).toBeUndefined()
  })

  test('an unattended process whose default branch turns recording off gets none while its working tree says on', () => {
    const on = { home: tmp(), cwd: settingsAt({ logs: { keepDays: 12 } }), handedRuntimeDir: undefined }
    expect(localCopyWriter.resolveLocalCopySettings({ ...on, unattended: false }, 'a/b')?.folder).toBeDefined()
    expect(
      localCopyWriter.resolveLocalCopySettings(
        { ...on, unattended: true, defaultBranchLogs: () => ({ logs: false }) },
        'a/b'
      )
    ).toBeUndefined()
  })

  test('an unattended process follows the address rule: its working tree or its default branch turns recording off, and unreadable settings leave it on', () => {
    const home = tmp()
    const defaultFolder = join(home, '.vinaya', 'runtime', 'a-b', 'logs')
    // As the OpenTelemetry address: a working tree's `logs: false` turns an unattended process's recording off too.
    const treeOff = { home, cwd: settingsAt({ logs: false }), handedRuntimeDir: undefined, unattended: true }
    expect(
      localCopyWriter.resolveLocalCopySettings({ ...treeOff, defaultBranchLogs: () => ({}) }, 'a/b')
    ).toBeUndefined()
    // A default branch whose settings cannot be read keeps the default folder, as before.
    const treeOn = { ...treeOff, cwd: settingsAt({}) }
    expect(localCopyWriter.resolveLocalCopySettings({ ...treeOn, defaultBranchLogs: () => null }, 'a/b')?.folder).toBe(
      defaultFolder
    )
    expect(localCopyWriter.resolveLocalCopySettings({ ...treeOn, defaultBranchLogs: () => ({}) }, 'a/b')?.folder).toBe(
      defaultFolder
    )
    expect(localCopyWriter.resolveLocalCopySettings(treeOn, 'a/b')?.folder).toBe(defaultFolder)
  })

  test('an attended process never reads the default branch for its off switch', () => {
    let reads = 0
    const defaultBranchLogs = () => {
      reads += 1
      return { logs: false }
    }
    const on = { home: tmp(), cwd: settingsAt({}), handedRuntimeDir: undefined, unattended: false, defaultBranchLogs }
    expect(localCopyWriter.resolveLocalCopySettings(on, 'a/b')).toBeDefined()
    expect(localCopyWriter.resolveLocalCopySettings({ ...on, handedRuntimeDir: tmp() }, 'a/b')).toBeDefined()
    expect(reads).toBe(0)
  })

  test("the process's own place reads the default branch once, synchronously, and obeys its off switch", () => {
    const previous = uninstallConfigProvider()
    const role = process.env.VINAYA_ROLE
    let reads = 0
    let quiet: boolean | undefined
    installConfigProvider({
      homeDir: tmp(),
      loadConfig: () => null,
      loadTrustAnchorConfig: (options) => {
        reads += 1
        quiet = options?.quiet
        return { logs: false } as ProvidedConfig
      },
      loadTrustAnchorConfigAsync: async () => null
    })
    resetTrustAnchorConfigMemo()
    try {
      process.env.VINAYA_ROLE = 'developer'
      expect(processLocalCopyPlace('a/b')).toBeUndefined()
      expect(processLocalCopyPlace('a/b')).toBeUndefined()
      expect(reads).toBe(1)
      expect(quiet).toBe(true)
    } finally {
      if (role === undefined) delete process.env.VINAYA_ROLE
      else process.env.VINAYA_ROLE = role
      resetTrustAnchorConfigMemo()
      uninstallConfigProvider()
      if (previous !== null) installConfigProvider(previous)
    }
  })
})

test("the local copy's synchronous default-branch read never stands in for the address's own read", async () => {
  const previous = uninstallConfigProvider()
  const role = process.env.VINAYA_ROLE
  installConfigProvider({
    homeDir: tmp(),
    loadConfig: () => null,
    loadTrustAnchorConfig: () => ({ logs: { otlp: { url: 'https://sync.example' } } }) as ProvidedConfig,
    loadTrustAnchorConfigAsync: async () => null
  })
  resetTrustAnchorConfigMemo()
  try {
    process.env.VINAYA_ROLE = 'developer'
    expect(processLocalCopyPlace('a/b')).toBeDefined()
    expect(await resolveProcessOtlpAddress({ readSettings: () => settingsFrom(null), env: () => ({}) })).toEqual({
      kind: 'none',
      reason: 'default branch settings unavailable'
    })
  } finally {
    if (role === undefined) delete process.env.VINAYA_ROLE
    else process.env.VINAYA_ROLE = role
    resetTrustAnchorConfigMemo()
    uninstallConfigProvider()
    if (previous !== null) installConfigProvider(previous)
  }
})

describe('which address answer the sender keeps', () => {
  const unreadable = { kind: 'none', reason: 'default branch settings unavailable' } as const
  const found = { kind: 'address', url: 'http://collector.example' } as const

  /** A real folder of the local copy, a sender over it, and what that sender posted. */
  function copy(address: localCopyWriter.LocalCopySenderDeps['address']) {
    const folder = tmp()
    mkdirSync(join(folder, 'a-b'))
    const posted: string[] = []
    const sender = localCopyWriter.createLocalCopySender({
      warn: () => {},
      address,
      fetch: async (_url, init) => {
        posted.push(String(init.body))
        return new Response(null, { status: 200 })
      }
    })
    sender.remember({ folder, repository: 'a/b' })
    const write = (n: number): void =>
      writeFileSync(join(folder, 'a-b', `run~w${n}~000000000000.logs.jsonl`), `{"n":${n}}\n`)
    const numbers = (): number[] => posted.map((body) => (JSON.parse(body) as { n: number }).n).sort()
    return { sender, write, numbers }
  }

  test('unreadable settings are asked again, and the record written before and the one written after are posted', async () => {
    const answers: localCopyWriter.OtlpAddressDecision[] = [unreadable, found]
    let asked = 0
    const { sender, write, numbers } = copy(() => answers[asked++] ?? found)
    write(1)
    await sender.drain()
    expect(numbers()).toEqual([])
    write(2)
    await sender.drain()
    expect(numbers()).toEqual([1, 2])
    await sender.drain()
    expect(asked).toBe(2)
  })

  test('while the settings stay unreadable nothing is posted, and every waiting record is posted once they answer', async () => {
    let answer: localCopyWriter.OtlpAddressDecision = unreadable
    let asked = 0
    const { sender, write, numbers } = copy(() => {
      asked += 1
      return answer
    })
    write(1)
    await sender.drain()
    write(2)
    await sender.drain()
    expect(asked).toBe(2)
    expect(numbers()).toEqual([])
    answer = found
    await sender.drain()
    expect(numbers()).toEqual([1, 2])
  })

  test('two sends that ask at the same time share one question', async () => {
    let asked = 0
    let answer: (decision: localCopyWriter.OtlpAddressDecision) => void = () => {}
    const { sender, write } = copy(() => {
      asked += 1
      return new Promise((resolve) => {
        answer = resolve
      })
    })
    write(1)
    const drains = Promise.all([sender.drain(), sender.drain()])
    await new Promise((resolve) => setTimeout(resolve, 10))
    answer(unreadable)
    await drains
    expect(asked).toBe(1)
  })

  const settled: [string, Parameters<typeof resolveOtlpAddress>[0]][] = [
    [
      'an address',
      {
        localSettings: settingsFrom({ logs: { otlp: { url: found.url } } }),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: false,
        env: {}
      }
    ],
    [
      'recording off',
      {
        localSettings: settingsFrom({ logs: false }),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: false,
        env: {}
      }
    ],
    [
      'no configured address',
      {
        localSettings: settingsFrom({}),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: false,
        env: {}
      }
    ],
    [
      'a missing credential',
      {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${VAR} reference is the settings syntax under test
        localSettings: settingsFrom({
          logs: { otlp: { url: found.url, headers: { authorization: 'Bearer ${TOKEN}' } } }
        }),
        trustAnchorSettings: defaultBranchSettingsFrom(null),
        unattended: false,
        env: {}
      }
    ]
  ]
  test.each(settled)('%s is asked once over several sends', async (_name, settings) => {
    let asked = 0
    const { sender, write } = copy(() => {
      asked += 1
      return resolveOtlpAddress(settings)
    })
    for (const n of [1, 2, 3]) {
      write(n)
      await sender.drain()
    }
    expect(asked).toBe(1)
  })

  /** An unattended process whose default-branch read answers what `read` gives, with the clock held by the test. */
  async function unattended(
    read: (reads: number) => ProvidedConfig | null,
    run: (process: ReturnType<typeof copy> & { reads: () => number; pass: () => void }) => Promise<void>
  ): Promise<void> {
    const previous = uninstallConfigProvider()
    const role = process.env.VINAYA_ROLE
    let reads = 0
    let clock = Date.parse('2026-09-05T00:00:00.000Z')
    installConfigProvider({
      homeDir: tmp(),
      loadConfig: () => null,
      loadTrustAnchorConfig: () => null,
      loadTrustAnchorConfigAsync: async () => read(++reads)
    })
    resetTrustAnchorConfigMemo()
    try {
      process.env.VINAYA_ROLE = 'developer'
      setSystemTime(new Date(clock))
      await run({
        ...copy(() => resolveProcessOtlpAddress({ readSettings: () => settingsFrom(null), env: () => ({}) })),
        reads: () => reads,
        pass: () => {
          clock += LOG_DESTINATION_ANCHOR_RETRY_INTERVAL_MS
          setSystemTime(new Date(clock))
        }
      })
    } finally {
      setSystemTime()
      if (role === undefined) delete process.env.VINAYA_ROLE
      else process.env.VINAYA_ROLE = role
      resetTrustAnchorConfigMemo()
      uninstallConfigProvider()
      if (previous !== null) installConfigProvider(previous)
    }
  }

  test('an unattended process whose settings read missed once posts through the same sender after the retry time', async () => {
    const answered = { logs: { otlp: { url: found.url } } } as ProvidedConfig
    await unattended(
      (reads) => (reads === 1 ? null : answered),
      async ({ sender, write, numbers, reads, pass }) => {
        write(1)
        await sender.drain()
        await sender.drain()
        expect(reads()).toBe(1)
        expect(numbers()).toEqual([])
        pass()
        write(2)
        await sender.drain()
        expect(numbers()).toEqual([1, 2])
        expect(reads()).toBe(2)
      }
    )
  })

  test('asking again starts no more settings reads than the retry limit allows', async () => {
    await unattended(
      () => null,
      async ({ sender, write, numbers, reads, pass }) => {
        write(1)
        for (let i = 0; i < LOG_DESTINATION_ANCHOR_MAX_RETRIES + 4; i += 1) {
          await sender.drain()
          await sender.drain()
          pass()
        }
        expect(reads()).toBe(1 + LOG_DESTINATION_ANCHOR_MAX_RETRIES)
        expect(numbers()).toEqual([])
      }
    )
  })
})

describe('the sink writes the earlier format only', () => {
  const deps = (dir: string, destination: any, extra: Partial<LogSinkOverrides> = {}): LogSinkOverrides => ({
    outboxRoot: () => join(dir, 'outbox'),
    resolveLogDestination: () => destination,
    unresolvedLogDestination: () => destination,
    readSettings: () => settingsFrom(null),
    home: () => dir,
    hostname: () => 'test-host',
    cwd: () => dir,
    now: () => new Date('2026-09-05T00:00:00.000Z'),
    env: () => ({ VINAYA_ROLE: 'developer', VINAYA_TASK: '404' }),
    resolveRepo: () => Promise.resolve({ owner: 'atta-labs', repo: 'vinaya' }),
    resolveBranchIssue: () => Promise.resolve(null),
    vinayaVersion: () => '0.0.0',
    stderr: () => {},
    runId: 'run-sink',
    ...extra
  })
  const event = {
    kind: 'dispatch' as const,
    event: 'dispatched' as const,
    payload: {},
    target_role: 'developer' as const,
    model: 'sonnet',
    effect_id: 'e1',
    prompt_hash: 'sha256:abc'
  }
  const copyFolder = (dir: string) => join(dir, '.vinaya', 'runtime', 'atta-labs-vinaya', 'logs')

  test("a folder destination keeps today's line and writes no converted copy", async () => {
    const dir = tmp()
    const sink = createLogSink(deps(dir, { kind: 'folder', folder: join(dir, 'out') }))
    sink.log(event)
    await sink.drain()
    const today = JSON.parse(readFileSync(join(dir, 'out', 'atta-labs-vinaya', '404.ndjson'), 'utf8').trim())
    expect(today.meta.run_id).toBe('run-sink')
    expect(readdirSync(join(dir, 'out', 'atta-labs-vinaya'))).toEqual(['404.ndjson'])
    expect(existsSync(copyFolder(dir))).toBe(false)
  })

  test("a server destination keeps today's line in the retry queue and writes no converted copy", async () => {
    const dir = tmp()
    const sink = createLogSink(deps(dir, { kind: 'server', url: 'http://127.0.0.1:9/ingest' }))
    sink.log(event)
    await sink.drain()
    // The drain reaches this sink's own queue and the server refuses it, so
    // the line is held aside in the same bucket for the next attempt.
    const bucket = join(dir, 'outbox', 'atta-labs-vinaya')
    const queued = readdirSync(bucket)
      .filter((name) => name.startsWith('404.') && name.endsWith('.ndjson') && !name.endsWith('.rejected.ndjson'))
      .map((name) => readFileSync(join(bucket, name), 'utf8'))
      .join('')
    expect(queued.trim().split('\n')).toHaveLength(1)
    expect(existsSync(copyFolder(dir))).toBe(false)
  })

  test('recording off writes nothing', async () => {
    const dir = tmp()
    mkdirSync(join(dir, 'out'), { recursive: true })
    const sink = createLogSink(deps(dir, { kind: 'none', reason: 'off' }))
    sink.log(event)
    sink.logSync(event)
    await sink.drain()
    expect(readdirSync(join(dir, 'out'))).toEqual([])
    expect(existsSync(copyFolder(dir))).toBe(false)
  })
})
