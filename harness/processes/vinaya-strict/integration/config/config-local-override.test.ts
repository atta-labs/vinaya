import { installVinayaCheckRegistry } from '../../checks/registry'
installVinayaCheckRegistry()
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { policyDigest } from '../../tools/task-contract/review-input-manifest'
import { diagnoseLocalOverride } from '../../../../../apps/cli/src/commands/doctor.js'
import {
  loadTrustAnchorConfigOrThrow,
  LOCAL_NARROWING_KEYS,
  LOCAL_OVERRIDABLE_KEYS,
  readAgentLocalPortsSetting,
  readAgentPackageServersSetting,
  readCouncilStartSetting,
  readScopeBoundarySetting,
  readFactoryModeSetting,
  readVibeAutoMergeSetting,
  readPlanAutoApprove,
  resolveLocalPacingOverride,
  type VinayaConfig,
  VinayaConfigSchema,
  withPersonalSettings
} from './compose.js'
import { reviewPolicyForLoop } from '../../loops/dev-review/driver/developer-dispatch.js'

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })

let root: string
let worktree: string
let savedEnv: Record<string, string | undefined>

const writeLocal = (body: unknown) => writeFileSync(join(root, 'vinaya.config.local.json'), JSON.stringify(body))
const defaultBranchConfig = (): VinayaConfig =>
  ({
    reviewPolicy: { codeReviewThreshold: 'MAJOR', securityThreshold: 'HIGH', maxRounds: 3, maxTaskMinutes: 180 }
  }) as VinayaConfig

beforeEach(() => {
  savedEnv = { VINAYA_ROLE: process.env.VINAYA_ROLE, GITHUB_ACTIONS: process.env.GITHUB_ACTIONS }
  delete process.env.VINAYA_ROLE
  delete process.env.GITHUB_ACTIONS
  root = realpathSync(mkdtempSync(join(tmpdir(), 'local-override-')))
  git(root, 'init', '-q')
  git(root, '-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init')
  worktree = join(root, '.worktrees', 'wt')
  git(root, 'worktree', 'add', '-q', '-b', 'wt', worktree)
})

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(root, { recursive: true, force: true })
})

describe('resolveLocalPacingOverride', () => {
  it('allowlist holds exactly the three pacing keys', () => {
    expect([...LOCAL_OVERRIDABLE_KEYS]).toEqual([
      'reviewPolicy.maxRounds',
      'reviewPolicy.maxTaskMinutes',
      'reviewPolicy.readyPushTimeoutMinutes'
    ])
  })

  it('applies an allowlisted override from the primary checkout', () => {
    writeLocal({ reviewPolicy: { maxRounds: 5, maxTaskMinutes: 0, readyPushTimeoutMinutes: 60 } })
    const local = resolveLocalPacingOverride(root)
    expect(local?.maxRounds).toBe(5)
    expect(local?.maxTaskMinutes).toBe(0)
    expect(local?.readyPushTimeoutMinutes).toBe(60)
    expect(local?.ignoredKeys).toEqual([])
  })

  it('a local readyPushTimeoutMinutes is ignored for a role process and in CI', () => {
    writeLocal({ reviewPolicy: { readyPushTimeoutMinutes: 60 } })
    expect(resolveLocalPacingOverride(root)?.readyPushTimeoutMinutes).toBe(60)
    process.env.VINAYA_ROLE = 'developer'
    expect(resolveLocalPacingOverride(root)).toBeNull()
    delete process.env.VINAYA_ROLE
    process.env.GITHUB_ACTIONS = 'true'
    expect(resolveLocalPacingOverride(root)).toBeNull()
  })

  it('ignores unlisted keys with one warning naming them', () => {
    writeLocal({ reviewPolicy: { maxRounds: 4, codeReviewThreshold: 'MINOR' }, principals: ['x'] })
    const err = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const local = resolveLocalPacingOverride(root)
      resolveLocalPacingOverride(root)
      expect(local?.maxRounds).toBe(4)
      expect(local?.ignoredKeys).toEqual(['reviewPolicy.codeReviewThreshold', 'principals'])
      expect(err).toHaveBeenCalledTimes(1)
      const message = String(err.mock.calls[0]?.[0])
      expect(message).toContain('reviewPolicy.codeReviewThreshold')
      expect(message).toContain('principals')
    } finally {
      err.mockRestore()
    }
  })

  it('is ignored for a role process', () => {
    writeLocal({ reviewPolicy: { maxRounds: 9 } })
    process.env.VINAYA_ROLE = 'developer'
    expect(resolveLocalPacingOverride(root)).toBeNull()
  })

  it('is ignored in CI', () => {
    writeLocal({ reviewPolicy: { maxRounds: 9 } })
    process.env.GITHUB_ACTIONS = 'true'
    expect(resolveLocalPacingOverride(root)).toBeNull()
  })

  it('is ignored from inside a task worktree, with or without a copy there', () => {
    writeLocal({ reviewPolicy: { maxRounds: 9 } })
    expect(resolveLocalPacingOverride(worktree)).toBeNull()
    writeFileSync(join(worktree, 'vinaya.config.local.json'), JSON.stringify({ reviewPolicy: { maxRounds: 9 } }))
    expect(resolveLocalPacingOverride(worktree)).toBeNull()
  })

  it('is ignored when the file is a symlink', () => {
    const target = join(root, 'elsewhere.json')
    writeFileSync(target, JSON.stringify({ reviewPolicy: { maxRounds: 9 } }))
    symlinkSync(target, join(root, 'vinaya.config.local.json'))
    expect(resolveLocalPacingOverride(root)).toBeNull()
  })

  it('is ignored for a repository with no primary working tree', () => {
    const bare = realpathSync(mkdtempSync(join(tmpdir(), 'local-override-bare-')))
    try {
      git(bare, 'init', '-q', '--bare')
      writeFileSync(join(bare, 'vinaya.config.local.json'), JSON.stringify({ reviewPolicy: { maxRounds: 9 } }))
      expect(resolveLocalPacingOverride(bare)).toBeNull()
      const sep = join(bare, 'tree')
      mkdirSync(sep)
      git(sep, 'init', '-q', '--separate-git-dir', join(bare, 'gitdir'))
      writeFileSync(join(sep, 'vinaya.config.local.json'), JSON.stringify({ reviewPolicy: { maxRounds: 9 } }))
      expect(resolveLocalPacingOverride(sep)).toBeNull()
    } finally {
      rmSync(bare, { recursive: true, force: true })
    }
  })

  it('refuses an invalid local value', () => {
    writeLocal({ reviewPolicy: { maxRounds: 0 } })
    expect(() => resolveLocalPacingOverride(root)).toThrow(/maxRounds/)
    writeLocal({ reviewPolicy: { maxTaskMinutes: -1 } })
    expect(() => resolveLocalPacingOverride(root)).toThrow(/maxTaskMinutes/)
    writeLocal({ reviewPolicy: { maxRounds: '5' } })
    expect(() => resolveLocalPacingOverride(root)).toThrow(/maxRounds/)
    for (const bad of [0, -3, 2.5, '30']) {
      writeLocal({ reviewPolicy: { readyPushTimeoutMinutes: bad } })
      expect(() => resolveLocalPacingOverride(root)).toThrow(/reviewPolicy\.readyPushTimeoutMinutes/)
    }
  })
})

describe('reviewPolicyForLoop with a local file', () => {
  it('moves only the two pacing fields; thresholds and policyDigest stay on the default branch', () => {
    const base = reviewPolicyForLoop(() => defaultBranchConfig())
    const cwd = process.cwd()
    writeLocal({ reviewPolicy: { maxRounds: 5, codeReviewThreshold: 'MINOR', securityThreshold: 'LOW' } })
    process.chdir(root)
    const err = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const policy = reviewPolicyForLoop(() => defaultBranchConfig())
      expect(policy.maxRounds).toBe(5)
      expect(policy.maxTaskMinutes).toBe(180)
      expect(policy.codeReviewThreshold).toBe('MAJOR')
      expect(policy.securityThreshold).toBe('HIGH')
      expect(policyDigest(policy)).toBe(policyDigest({ ...base }))
    } finally {
      err.mockRestore()
      process.chdir(cwd)
    }
  })

  it('the local readyPushTimeoutMinutes wins over the default branch value for a local run', () => {
    const cwd = process.cwd()
    writeLocal({ reviewPolicy: { readyPushTimeoutMinutes: 75 } })
    process.chdir(root)
    try {
      const withBranchValue = reviewPolicyForLoop(
        () => ({ reviewPolicy: { readyPushTimeoutMinutes: 30 } }) as VinayaConfig
      )
      expect(withBranchValue.readyPushTimeoutMinutes).toBe(75)
      expect(reviewPolicyForLoop(() => defaultBranchConfig()).readyPushTimeoutMinutes).toBe(75)
      process.env.GITHUB_ACTIONS = 'true'
      expect(
        reviewPolicyForLoop(() => ({ reviewPolicy: { readyPushTimeoutMinutes: 30 } }) as VinayaConfig)
          .readyPushTimeoutMinutes
      ).toBe(30)
    } finally {
      process.chdir(cwd)
    }
  })
})

/** The run's own policy, from the primary checkout, with `branch` as the default branch's configuration. */
function runPolicy(branch: Record<string, unknown> | string, cwd: string = root) {
  const content = typeof branch === 'string' ? branch : JSON.stringify(branch)
  const before = process.cwd()
  process.chdir(cwd)
  try {
    return reviewPolicyForLoop(() => loadTrustAnchorConfigOrThrow(() => Buffer.from(content).toString('base64')))
  } finally {
    process.chdir(before)
  }
}

/** Every line written to standard error while `body` runs. */
function errorLines(body: () => void): string[] {
  const err = spyOn(console, 'error').mockImplementation(() => {})
  try {
    body()
    return err.mock.calls.map((call) => String(call[0]))
  } finally {
    err.mockRestore()
  }
}

const team = { reviewPolicy: { maxRounds: 3, maxTaskMinutes: 180 } }

describe('the settings the team locks', () => {
  it('count only as the default branch holds them', () => {
    const list = ['reviewPolicy.maxRounds']
    writeLocal({ reviewPolicy: { maxRounds: 9 } })
    writeFileSync(join(root, 'vinaya.config.json'), JSON.stringify({ hardSettings: list }))
    errorLines(() => expect(runPolicy(team).maxRounds).toBe(9))
    rmSync(join(root, 'vinaya.config.json'))
    writeLocal({ hardSettings: list, reviewPolicy: { maxRounds: 9 } })
    errorLines(() => expect(runPolicy(team).maxRounds).toBe(9))
    // The personal file unlocks nothing either.
    writeLocal({ hardSettings: [], reviewPolicy: { maxRounds: 9 } })
    errorLines(() => expect(runPolicy({ ...team, hardSettings: list }).maxRounds).toBe(3))
  })

  for (const list of [['reviewPolicy.maxRounds'], ['reviewPolicy']]) {
    for (const personal of [1, 9]) {
      it(`keeps the team's value against a personal ${personal} when ${list[0]} is locked, and says so once`, () => {
        writeLocal({ reviewPolicy: { maxRounds: personal, maxTaskMinutes: 60 } })
        const lines = errorLines(() => {
          const policy = runPolicy({ ...team, hardSettings: list })
          expect(policy.maxRounds).toBe(3)
          expect(policy.maxTaskMinutes).toBe(list[0] === 'reviewPolicy' ? 180 : 60)
          runPolicy({ ...team, hardSettings: list })
        })
        const named = lines.filter((line) => line.includes('reviewPolicy.maxRounds'))
        expect(named).toHaveLength(1)
        expect(named[0]).toContain('the team locked it')
      })
    }
  }

  it('does not read a locked value, and names a locked setting that cannot be personal only as locked', () => {
    writeLocal({ factoryMode: true, reviewPolicy: { maxRounds: 0 } })
    const lines = errorLines(() =>
      expect(runPolicy({ ...team, hardSettings: ['factoryMode', 'reviewPolicy'] }).maxRounds).toBe(3)
    )
    expect(lines).toHaveLength(2)
    expect(lines.every((line) => line.includes('the team locked it'))).toBe(true)
  })

  it('use no personal value while the default branch holds a file that names no usable list', () => {
    writeLocal({ reviewPolicy: { maxRounds: 9 } })
    const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      for (const broken of ['not json', JSON.stringify({ hardSettings: ['reviewPolicy.maxRound'] })]) {
        const lines = errorLines(() => expect(runPolicy(broken).maxRounds).toBe(8))
        for (const line of lines) expect(line).toContain('could not be read')
      }
    } finally {
      stdout.mockRestore()
    }
    errorLines(() => expect(runPolicy(team).maxRounds).toBe(9))
  })
})

describe('a personal file that changes nothing', () => {
  const reads = (cwd: string) => () => {
    for (let read = 0; read < 2; read++) expect(runPolicy(team, cwd).maxRounds).toBe(3)
  }

  it('is one git tracks: the team limits and one line', () => {
    writeLocal({ reviewPolicy: { maxRounds: 9 } })
    git(root, 'add', '-f', 'vinaya.config.local.json')
    const lines = errorLines(reads(root))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('git tracks it')
  })

  it('is one found by a command in a linked worktree: the team limits and one line', () => {
    writeLocal({ reviewPolicy: { maxRounds: 9 } })
    const lines = errorLines(reads(worktree))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('linked worktree')
  })

  it('says nothing to a dispatched agent or a CI job', () => {
    writeLocal({ reviewPolicy: { maxRounds: 9 } })
    git(root, 'add', '-f', 'vinaya.config.local.json')
    for (const variable of ['VINAYA_ROLE', 'GITHUB_ACTIONS']) {
      process.env[variable] = 'true'
      expect(errorLines(() => [reads(root)(), reads(worktree)()])).toEqual([])
      delete process.env[variable]
    }
  })
})

describe('diagnoseLocalOverride', () => {
  const branch = (config: Record<string, unknown>) => async (): Promise<{ kind: 'config'; config: VinayaConfig }> => ({
    kind: 'config',
    config: config as VinayaConfig
  })

  it('reports nothing without a file and names the overridden values with one', async () => {
    expect(await diagnoseLocalOverride(root, branch({}))).toEqual([])
    writeLocal({ reviewPolicy: { maxRounds: 5 } })
    const findings = await diagnoseLocalOverride(root, branch({}))
    expect(findings).toHaveLength(1)
    expect(findings[0]?.message).toContain('reviewPolicy.maxRounds=5')
    expect((await diagnoseLocalOverride(worktree, branch({})))[0]?.message).toContain('linked worktree')
  })

  it('lists one value in use and three not used, each with its reason', async () => {
    writeLocal({ factoryMode: true, principals: 'me', reviewPolicy: { maxRounds: 5, maxTaskMinutes: 60 } })
    const [finding] = await diagnoseLocalOverride(
      root,
      branch({ hardSettings: ['factoryMode', 'reviewPolicy.maxTaskMinutes'] })
    )
    expect(finding?.message).toContain('in use for local runs: reviewPolicy.maxRounds=5.')
    expect(finding?.message).toContain('factoryMode (locked by the team)')
    expect(finding?.message).toContain('reviewPolicy.maxTaskMinutes (locked by the team)')
    expect(finding?.message).toContain('principals (not a setting that can be personal)')
    git(root, 'add', '-f', 'vinaya.config.local.json')
    const [tracked] = await diagnoseLocalOverride(root, branch({}))
    expect(tracked?.message).toContain('reviewPolicy.maxRounds (a file git tracks)')
    expect(tracked?.message).not.toContain('in use')
  })

  it('warns on an invalid file', async () => {
    writeLocal({ reviewPolicy: { maxRounds: 0 } })
    expect((await diagnoseLocalOverride(root, branch({})))[0]?.severity).toBe('warn')
  })
})

const switches = [
  {
    key: 'planning.autoApprove',
    team: (on: boolean, hardSettings?: string[]) => ({ planning: { autoApprove: on }, hardSettings }),
    personal: (value: unknown) => ({ planning: { autoApprove: value } }),
    read: (config: unknown, folder: string) => readPlanAutoApprove(() => config as VinayaConfig, folder),
    locks: ['planning.autoApprove', 'planning']
  },
  {
    key: 'factoryMode',
    team: (on: boolean, hardSettings?: string[]) => ({ factoryMode: on, hardSettings }),
    personal: (value: unknown) => ({ factoryMode: value }),
    read: (config: unknown, folder: string) => readFactoryModeSetting(config as VinayaConfig, folder),
    locks: ['factoryMode']
  },
  {
    key: 'vibeAutoMerge',
    team: (on: boolean, hardSettings?: string[]) => ({ vibeAutoMerge: on, hardSettings }),
    personal: (value: unknown) => ({ vibeAutoMerge: value }),
    read: (config: unknown, folder: string) => readVibeAutoMergeSetting(config as VinayaConfig, folder),
    locks: ['vibeAutoMerge']
  }
]

describe('the stops a personal file adds', () => {
  const file = () => join(root, 'vinaya.config.local.json')

  for (const { key, team: branch, personal, read, locks } of switches) {
    describe(key, () => {
      it('a false holds the switch, and without the file it reads as the team has it', () => {
        expect(read(branch(true), root)).toMatchObject({ on: true })
        expect(read(branch(true), root).personal).toBeUndefined()
        writeLocal(personal(false))
        expect(read(branch(true), root)).toMatchObject({ on: false })
        expect(read(branch(true), root).personal).toContain(`${file()} holds it: it sets ${key} to false`)
        writeLocal({ [key]: false })
        expect(read(branch(true), root).on).toBe(false)
      })

      it("a true leaves the team's value, off and on, and gives one line", () => {
        writeLocal(personal(true))
        const lines = errorLines(() => {
          expect(read(branch(false), root)).toMatchObject({ on: false })
          expect(read(branch(true), root)).toMatchObject({ on: true })
          expect(read(branch(true), root).personal).toBeUndefined()
        })
        expect(lines).toHaveLength(1)
        expect(lines[0]).toContain('a personal file can only add a stop')
      })

      for (const lock of locks) {
        it(`locked as ${lock}, a false is not used and one line says so; a broken file is not either`, () => {
          writeLocal(personal(false))
          const lines = errorLines(() => {
            expect(read(branch(true, [lock]), root).on).toBe(true)
            expect(read(branch(true, [lock]), root).on).toBe(true)
          })
          expect(lines).toHaveLength(1)
          expect(lines[0]).toContain(`${key} is not used: the team locked it.`)
          writeFileSync(file(), '{')
          expect(read(branch(true, [lock]), root).on).toBe(true)
          for (const other of switches.filter((s) => s.key !== key)) {
            expect(other.read(other.team(true, [lock]), root).on).toBe(false)
          }
        })
      }

      it('holds from a linked worktree and with a role set', () => {
        writeLocal(personal(false))
        expect(read(branch(true), worktree).on).toBe(false)
        process.env.VINAYA_ROLE = 'developer'
        process.env.GITHUB_ACTIONS = 'true'
        expect(read(branch(true), root).on).toBe(false)
        expect(read(branch(true), worktree).on).toBe(false)
      })

      it('holds, with its reason, for every file that cannot be trusted', () => {
        const held = () => {
          const reading = read(branch(true), root)
          expect(reading.on).toBe(false)
          return reading.personal ?? ''
        }
        writeFileSync(file(), '{')
        expect(held()).toContain('not valid JSON')
        writeFileSync(file(), '[]')
        expect(held()).toContain('not a JSON object')
        writeLocal(personal('false'))
        expect(held()).toContain('neither true nor false')
        writeLocal(personal(true))
        chmodSync(file(), 0o000)
        expect(held()).toContain('cannot be read')
        chmodSync(file(), 0o600)
        git(root, 'add', '-f', 'vinaya.config.local.json')
        expect(held()).toContain('git tracks it')
        git(root, 'rm', '-q', '--cached', 'vinaya.config.local.json')
        rmSync(file())
        symlinkSync(join(root, 'nowhere.json'), file())
        expect(held()).toContain('it is a link')
        rmSync(file())
        mkdirSync(file())
        expect(held()).toContain('not a regular file')
      })
    })
  }

  it('calls only the limits unused when the same file also holds a stop', () => {
    writeLocal({ factoryMode: false, reviewPolicy: { maxRounds: 9 } })
    const lines = errorLines(() => expect(runPolicy(team, worktree).maxRounds).toBe(3))
    expect(lines).toEqual([`⚠ The limits in ${file()} are not used: this command runs in a linked worktree.`])
  })

  it('leaves the pacing reader silent about them for a run, and vinaya doctor names them', async () => {
    writeLocal({ factoryMode: false, reviewPolicy: { maxRounds: 5 } })
    expect(errorLines(() => expect(runPolicy(team).maxRounds).toBe(5))).toEqual([])
    const read = async () => ({ kind: 'config' as const, config: {} as VinayaConfig })
    expect((await diagnoseLocalOverride(root, read))[0]?.message).toContain('factoryMode=false')
    expect((await diagnoseLocalOverride(worktree, read))[0]?.message).toContain('factoryMode is off here')
  })
})

const choices = [
  { key: 'dispatch.agent', team: 'claude', own: 'codex', bad: 'gemini', limit: true },
  { key: 'batch.maxCapacity', team: 3, own: 7, bad: 0, limit: true },
  {
    key: 'planning.reviewModel',
    team: { claude: 'team-model' },
    own: { claude: 'own-model' },
    bad: { claude: ' ' },
    limit: false
  },
  { key: 'planning.reviewRoundLimit', team: 2, own: 5, bad: 1.5, limit: false },
  { key: 'dispatch.timeoutMs', team: 1000, own: 2000, bad: 0, limit: true },
  { key: 'dispatch.reviewerTimeoutMs', team: 1000, own: 2000, bad: '900', limit: true },
  { key: 'report.commandTimeoutMs', team: 1000, own: 3_600_000, bad: 3_600_001, limit: true },
  { key: 'council.maxRuns', team: 20, own: 2, bad: 2.5, limit: true }
] as const

describe('the choices a personal file makes', () => {
  const nest = (key: string, value: unknown) => {
    const [group, name] = key.split('.') as [string, string]
    return { [group]: { [name]: value } }
  }
  const settingIn = (config: VinayaConfig | null, key: string) => {
    const [group, name] = key.split('.') as [string, string]
    return (config as Record<string, Record<string, unknown>> | null)?.[group]?.[name]
  }

  for (const { key, team, own, bad, limit } of choices) {
    describe(key, () => {
      const config = () => nest(key, team) as VinayaConfig
      const read = (hardSettings: string[] = [], folder: string = root) =>
        settingIn(
          withPersonalSettings(config(), [key], { folder, readTeam: () => ({ hardSettings }) as VinayaConfig }),
          key
        )

      it("is laid over the team's value, and a locked one is not", () => {
        writeLocal(nest(key, own))
        expect(read()).toEqual(own)
        const lines = errorLines(() => {
          expect(read([key])).toEqual(team)
          expect(read([key.split('.')[0] as string])).toEqual(team)
        })
        expect(lines[0]).toContain(`${key}`)
        expect(lines[0]).toContain('the team locked it')
        writeLocal(nest(key, bad))
        errorLines(() => expect(read([key])).toEqual(team))
      })

      it('names the file and the setting when the value is bad', () => {
        writeLocal(nest(key, bad))
        const file = join(root, 'vinaya.config.local.json')
        expect(() => read()).toThrow(`${file}: ${key} is not valid`)
      })

      it(
        limit
          ? "gives the team's value to a role, a CI job and a linked worktree"
          : 'counts for a role, a CI job and a linked worktree',
        () => {
          writeLocal(nest(key, own))
          const expected = limit ? team : own
          errorLines(() => expect(read([], worktree)).toEqual(expected))
          for (const variable of ['VINAYA_ROLE', 'GITHUB_ACTIONS']) {
            process.env[variable] = 'true'
            expect(read()).toEqual(expected)
            delete process.env[variable]
          }
        }
      )

      it("is not used while git tracks the file or the team's list is unread", () => {
        writeLocal(nest(key, own))
        const lines = errorLines(() => {
          const unread = withPersonalSettings(config(), [key], {
            folder: root,
            readTeam: () => {
              throw new Error('no network')
            }
          })
          expect(settingIn(unread, key)).toEqual(team)
          git(root, 'add', '-f', 'vinaya.config.local.json')
          expect(read()).toEqual(team)
        })
        expect(lines.join('\n')).toContain('could not be read from the default branch (no network)')
        expect(lines.join('\n')).toContain('git tracks it')
      })
    })
  }

  it("accepts and refuses the number of runs as the team's file does", () => {
    for (const value of [1, 20, 0, -1, 2.5, '3', null]) {
      writeLocal({ council: { maxRuns: value } })
      const team = VinayaConfigSchema.safeParse({ council: { maxRuns: value } })
      const own = () => withPersonalSettings(null, ['council.maxRuns'], { folder: root, readTeam: () => null })
      if (team.success) expect(own()?.council?.maxRuns).toBe(value as number)
      else expect(own).toThrow(team.error.issues[0]?.message as string)
    }
  })

  it('refuses a command time above one hour with the rule of the team’s file', () => {
    writeLocal({ report: { commandTimeoutMs: 3_600_001 } })
    expect(() =>
      withPersonalSettings(null, ['report.commandTimeoutMs'], { folder: root, readTeam: () => null })
    ).toThrow('report.commandTimeoutMs is not valid (must be at most 3600000 (1 hour))')
  })

  it('has vinaya doctor list the times and the number of runs in use', async () => {
    writeLocal({
      dispatch: { timeoutMs: 2000, reviewerTimeoutMs: 3000 },
      report: { commandTimeoutMs: 4000 },
      council: { maxRuns: 5 }
    })
    const read = async () => ({ kind: 'config' as const, config: {} as VinayaConfig })
    const message = (await diagnoseLocalOverride(root, read))[0]?.message
    for (const line of [
      'dispatch.timeoutMs=2000',
      'dispatch.reviewerTimeoutMs=3000',
      'report.commandTimeoutMs=4000',
      'council.maxRuns=5'
    ]) {
      expect(message).toContain(line)
    }
    expect(message).toContain('Not used: nothing.')
  })

  it('asks for the team’s list only when the file names a setting, and once a process', () => {
    let asked = 0
    const readTeam = () => {
      asked++
      return null
    }
    const laid = () => withPersonalSettings(null, ['batch.maxCapacity'], { folder: root, readTeam })
    expect(laid()).toBeNull()
    writeLocal({ reviewPolicy: { maxRounds: 5 }, dispatch: { agent: 'codex' } })
    expect(laid()).toBeNull()
    expect(asked).toBe(0)
    writeLocal({ batch: { maxCapacity: 4 } })
    expect(laid()?.batch?.maxCapacity).toBe(4)
    expect(laid()?.batch?.maxCapacity).toBe(4)
    expect(asked).toBe(1)
  })

  it('leaves the limits reader silent about them for a run, and unchanged when called with a folder alone', () => {
    writeLocal({ dispatch: { agent: 'codex' }, reviewPolicy: { maxRounds: 5 } })
    expect(errorLines(() => expect(runPolicy(team).maxRounds).toBe(5))).toEqual([])
    errorLines(() => expect(resolveLocalPacingOverride(root)?.ignoredKeys).toEqual(['dispatch.agent']))
  })
})

const council = { agent: 'claude', model: 'm', merges: 1, minutes: 10, perDay: 1 }
const advisor = { agent: 'claude', model: 'm', checkerModel: 'n', perDay: 1 }
/** The team's widest value of each of the five, what a run reads, and what the careful reading is. */
const narrowings = [
  {
    key: 'scopeBoundary',
    team: { scopeBoundary: 'record' },
    read: readScopeBoundarySetting,
    wide: 'record',
    careful: 'refuse',
    own: { scopeBoundary: 'refuse' },
    looser: { scopeBoundary: 'record' },
    named: 'scopeBoundary record',
    listed: 'scopeBoundary=refuse'
  },
  {
    key: 'agentLocalPorts',
    team: { agentLocalPorts: true },
    read: readAgentLocalPortsSetting,
    wide: true,
    careful: false,
    own: { agentLocalPorts: false },
    looser: { agentLocalPorts: true },
    named: 'agentLocalPorts true',
    listed: 'agentLocalPorts=false'
  },
  {
    key: 'agentPackageServers',
    team: { agentPackageServers: ['pypi.org'] },
    read: readAgentPackageServersSetting,
    wide: ['pypi.org'],
    careful: [],
    own: { agentPackageServers: [] },
    looser: { agentPackageServers: ['pypi.org', 'own.example.org'] },
    named: 'agentPackageServers own.example.org',
    listed: 'agentPackageServers=none'
  },
  {
    key: 'council.automatic',
    team: { council: { automatic: council } },
    read: (config: VinayaConfig | null, folder?: string) => readCouncilStartSetting('automatic', config, folder),
    wide: true,
    careful: false,
    own: { council: { automatic: false } },
    looser: { council: { automatic: true } },
    named: 'council.automatic true',
    listed: 'council.automatic=false'
  },
  {
    key: 'council.advisor',
    team: { council: { advisor } },
    read: (config: VinayaConfig | null, folder?: string) => readCouncilStartSetting('advisor', config, folder),
    wide: true,
    careful: false,
    own: { council: { advisor: false } },
    looser: { council: { advisor: true } },
    named: 'council.advisor true',
    listed: 'council.advisor=false'
  }
] as const

describe('the settings a personal file can only make more careful', () => {
  const file = () => join(root, 'vinaya.config.local.json')
  /** The primary checkout, a linked worktree and a process with a role. */
  const everywhere = (body: (folder: string) => void) => {
    body(root)
    body(worktree)
    process.env.VINAYA_ROLE = 'developer'
    body(root)
    delete process.env.VINAYA_ROLE
  }

  it('are these five', () => {
    expect([...LOCAL_NARROWING_KEYS]).toEqual(narrowings.map(({ key }) => key))
  })

  for (const { key, team, read, wide, careful, own, looser, named, listed } of narrowings) {
    describe(key, () => {
      const teamConfig = (hardSettings: string[] = []) => ({ ...team, hardSettings }) as unknown as VinayaConfig
      const value = (config: VinayaConfig, folder: string) => read(config, folder) as unknown

      it('takes the careful personal value everywhere on this computer', () => {
        expect(value(teamConfig(), root)).toEqual(wide)
        writeLocal(own)
        errorLines(() => everywhere((folder) => expect(value(teamConfig(), folder)).toEqual(careful)))
      })

      it('does not use a less careful value, and names it', () => {
        writeLocal(looser)
        const lines = errorLines(() => expect(value(teamConfig(), root)).toEqual(wide))
        expect(lines.join('\n')).toContain(`${file()}: ${named} is not used`)
      })

      it("keeps the team's value when locked, by its name or its group's", () => {
        for (const lock of [key, key.split('.')[0] as string]) {
          writeLocal(own)
          errorLines(() => everywhere((folder) => expect(value(teamConfig([lock]), folder)).toEqual(wide)))
          writeFileSync(file(), '{ broken')
          errorLines(() => everywhere((folder) => expect(value(teamConfig([lock]), folder)).toEqual(wide)))
        }
      })

      it('takes the careful value from a file it cannot use, and says why', () => {
        for (const [text, why] of [
          ['{ broken', 'it is not valid JSON'],
          ['[]', 'it is not a JSON object']
        ] as const) {
          writeFileSync(file(), text)
          const lines = errorLines(() => everywhere((folder) => expect(value(teamConfig(), folder)).toEqual(careful)))
          expect(lines.join('\n')).toContain(`${key} takes its careful value`)
          expect(lines.join('\n')).toContain(why)
        }
        writeLocal(own)
        chmodSync(file(), 0o000)
        const unread = errorLines(() => expect(value(teamConfig(), root)).toEqual(careful))
        expect(unread.join('\n')).toContain('it cannot be read')
        chmodSync(file(), 0o600)
        writeLocal(looser)
        git(root, 'add', '-f', 'vinaya.config.local.json')
        const tracked = errorLines(() => everywhere((folder) => expect(value(teamConfig(), folder)).toEqual(careful)))
        expect(tracked.join('\n')).toContain('git tracks it')
      })

      it('takes the careful value from a value it does not know', () => {
        const [group, name] = key.split('.') as [string, string?]
        writeLocal(name ? { [group]: { [name]: { agent: 'claude' } } } : { [group]: 7 })
        const lines = errorLines(() => expect(value(teamConfig(), root)).toEqual(careful))
        expect(lines.join('\n')).toContain(`${key} takes its careful value`)
      })

      it('is listed by vinaya doctor, from a good file, a broken one and a locked one', async () => {
        const reads =
          (hardSettings: string[] = []) =>
          async () => ({
            kind: 'config' as const,
            config: teamConfig(hardSettings)
          })
        const message = async (folder: string, hardSettings?: string[]) =>
          (await diagnoseLocalOverride(folder, reads(hardSettings)))[0]?.message ?? ''
        const places = async (check: (message: string) => void, hardSettings?: string[]) => {
          check(await message(root, hardSettings))
          check(await message(worktree, hardSettings))
          process.env.VINAYA_ROLE = 'developer'
          check(await message(root, hardSettings))
          delete process.env.VINAYA_ROLE
        }
        writeLocal(own)
        await places((text) => expect(text).toContain(listed))
        await places((text) => expect(text).not.toContain(`${listed.split('=')[0]}=`), [key])
        writeFileSync(file(), '{ broken')
        await places((text) => expect(text).toContain(`${listed} (it is not valid JSON)`))
        await places((text) => expect(text).not.toContain(`${listed.split('=')[0]}=`), [key])
        writeLocal(looser)
        await places((text) => expect(text).toContain(named))
      })
    })
  }

  it('keeps of the team’s servers those the file lists too, after the same clean-up', () => {
    const config = { agentPackageServers: ['PyPI.org', 'files.pythonhosted.org'] } as unknown as VinayaConfig
    writeLocal({ agentPackageServers: ['pypi.ORG', 'third.example.org'] })
    const lines = errorLines(() => expect(readAgentPackageServersSetting(config, root)).toEqual(['pypi.org']))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('agentPackageServers third.example.org is not used')
    writeLocal({ agentPackageServers: [] })
    expect(readAgentPackageServersSetting(config, root)).toEqual([])
  })

  it('leaves the limits reader, called with a folder alone, as it was', () => {
    writeLocal({ agentLocalPorts: false, reviewPolicy: { maxRounds: 5 } })
    errorLines(() => expect(resolveLocalPacingOverride(root)?.ignoredKeys).toEqual(['agentLocalPorts']))
    expect(errorLines(() => expect(runPolicy(team).maxRounds).toBe(5))).toEqual([])
  })
})
