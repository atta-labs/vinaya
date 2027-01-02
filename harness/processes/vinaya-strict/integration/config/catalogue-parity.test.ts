import { afterAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { COUNCIL_SETTINGS } from '@harness/kernel/config/catalogue.js'
import { CustomEventDeclarationsSchema } from '@harness/kernel/log/custom'
import { createCatalogue, defineSetting, openTrustedSettingsSync } from '@attalabs/vinaya-settings'
import { z } from 'zod'
import { readCouncilStartSetting, VinayaConfigSchema, withPersonalSettings } from './compose.js'

// The own file's effect on the kernel settings it may change: the library against the readers a run uses today.

const catalogue = createCatalogue(
  {
    teamFile: 'vinaya.config.json',
    machineFile: 'config.json',
    ownFile: 'vinaya.config.local.json',
    lockList: 'hardSettings'
  },
  [
    ...Object.values(COUNCIL_SETTINGS),
    defineSetting<string[]>({
      name: 'hardSettings',
      help: 'The settings the team locked.',
      group: 'Test',
      schema: z.array(z.string()),
      default: [],
      readFrom: 'default-branch',
      machineFile: 'ignored',
      ownFile: { may: 'nothing' },
      writtenBy: 'team',
      public: true
    })
  ]
)

const team = {
  council: {
    maxRuns: 10,
    automatic: { agent: 'claude', model: 'm', merges: 5, minutes: 60, perDay: 1 },
    advisor: { agent: 'codex', model: 'm', checkerModel: 'n', perDay: 2 }
  },
  logs: { events: CustomEventDeclarationsSchema.parse({}) }
}
const own = { council: { maxRuns: 7, automatic: false, advisor: true } }

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

// A person's own choice counts for no role and no CI job, so the test runs as a person would.
const env = {}

describe('the library answers the own file as today’s readers do', () => {
  test.each([
    ['a full file', team, undefined, []],
    ['an empty file', {}, undefined, []],
    ['an own file', team, own, []],
    ['a locked setting', team, own, ['council']],
    ['one locked setting', team, own, ['council.maxRuns']]
  ])('%s', (_label, file, mine, hardSettings) => {
    const root = mkdtempSync(join(tmpdir(), 'catalogue-parity-'))
    roots.push(root)
    const folder = join(root, 'repo')
    mkdirSync(folder)
    execFileSync('git', ['init', '-q'], { cwd: folder })
    if (mine) writeFileSync(join(folder, 'vinaya.config.local.json'), JSON.stringify(mine))
    const branch = hardSettings.length > 0 ? { ...file, hardSettings } : file
    writeFileSync(join(folder, 'vinaya.config.json'), JSON.stringify(file))

    const parsed = VinayaConfigSchema.parse(branch)
    const chosen = withPersonalSettings(VinayaConfigSchema.parse(file), ['council.maxRuns'], {
      folder,
      readTeam: () => parsed
    })
    const opened = openTrustedSettingsSync(catalogue, {
      folder,
      home: join(root, 'home'),
      env,
      fetchDefaultBranch: () => Buffer.from(JSON.stringify(branch)).toString('base64')
    })

    expect(opened.get('council.maxRuns')).toBe(chosen?.council?.maxRuns ?? 20)
    for (const setting of ['automatic', 'advisor'] as const) {
      expect(Boolean(opened.get(`council.${setting}`))).toBe(readCouncilStartSetting(setting, parsed, folder))
    }
  })
})
