/**
 * The judging steps over invented trial folders and an invented bug, with no
 * model, Docker or Harbor. This file ships in the archive a reviewer can read,
 * so nothing in it comes from the set.
 */
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { afterAll, describe, expect, it } from 'bun:test'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_RECORD_FILE } from '../harbor-grade'
import { type MissedBugs, parseMissedBugs } from './missed-bugs'
import {
  BUG_PACKETS_FILE,
  type BugPacket,
  CLEAN_PACKETS_FILE,
  type CleanPacket,
  judgingCommand,
  type PacketMap
} from './missed-bugs-judging'

const temporary: string[] = []
const tempDir = () => {
  const dir = fixtureDir('missed-bugs-judging-')
  temporary.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true })
}, 60_000)

const BASE = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)

const reviewCase = (id: string, clean: boolean) => ({
  id,
  layer: 'G',
  kind: 'review',
  repository: 'example/invented',
  baseRevision: BASE,
  taskStatement: `Review the change of ${id} against its intent.`,
  authorizedScope: { in: ['src/sum.ts'], excluded: [], protected: [] },
  deliveredDocuments: [],
  grantedCapabilities: ['read_file'],
  plantedDefects: clean
    ? []
    : [{ file: 'src/sum.ts', kind: 'logic-error', blocking: true, critical: false, justified: false }],
  changeUnderReview: { base: BASE, head: HEAD, patchDigest: 'c'.repeat(64) },
  adjudication: { clean, adjudicators: clean ? ['one', 'two'] : [] }
})

const set: MissedBugs = parseMissedBugs({
  schemaVersion: 1,
  cases: [reviewCase('invented-bug', false), reviewCase('invented-clean', true)],
  answers: [
    {
      id: 'invented-bug',
      file: 'src/sum.ts',
      line: 3,
      also: [],
      bug: 'The sum skips the last item.',
      other: '',
      fix: 'none',
      difficulty: 'easy'
    },
    { id: 'invented-clean', tempting: 'none', laterDefects: [] }
  ]
})

const OLDER = 'invented-model-older'
const NEWER = 'invented-model-newer'
const ACCOUNT = 'someone@invented.example'
const TOKEN = 'invented-token'

const finding = (severity: string, description: string) => ({
  severity,
  file: 'src/sum.ts',
  line: 3,
  description,
  category: 'correctness',
  continues: null
})

/** One trial folder as Harbor leaves it; `findings` of `null` is a review that wrote no record. */
function trial(job: string, name: string, task: string, model: string, findings: unknown[] | null) {
  const folder = join(job, name)
  mkdirSync(join(folder, 'agent'), { recursive: true })
  const secrets = { account: ACCOUNT, token: TOKEN, job, trial: folder }
  writeFileSync(join(folder, 'config.json'), JSON.stringify({ agent: { model_name: model }, ...secrets }))
  writeFileSync(join(folder, 'result.json'), JSON.stringify({ task_name: task, ...secrets }))
  if (findings === null) return
  const reviewResult = {
    schemaVersion: 1,
    status: 'completed',
    role: 'code-reviewer',
    headSha: HEAD,
    manifestDigest: 'd'.repeat(64),
    summary: `${model} ${ACCOUNT}`,
    findings,
    objectiveResults: []
  }
  writeFileSync(
    join(folder, 'agent', AGENT_RECORD_FILE),
    JSON.stringify({ ...secrets, reviews: [{ reviewId: model, output: { reviewResult } }] })
  )
}

/** Two jobs, one for each model. The older model's clean review blocks; the newer one's does not. */
function jobs() {
  const root = tempDir()
  const older = join(root, 'job-older')
  const newer = join(root, 'job-newer')
  trial(older, 'x__1', 'invented-bug', OLDER, [finding('MINOR', 'A name is unclear.'), finding('MAJOR', 'Last item.')])
  trial(older, 'x__2', 'invented-clean', OLDER, [finding('BLOCKER', 'Crashes.'), finding('MINOR', 'Style.')])
  trial(newer, 'x__3', 'invented-bug', NEWER, null)
  trial(newer, 'x__4', 'invented-clean', NEWER, [finding('MINOR', 'Style.')])
  return { root, older, newer }
}

function run(argv: string[]) {
  const printed: string[] = []
  const warned: string[] = []
  const code = judgingCommand(argv, {
    set: () => set,
    print: (line) => printed.push(line),
    warn: (line) => warned.push(line)
  })
  return { code, printed: printed.join('\n'), warned: warned.join('\n') }
}

const json = <T>(path: string) => JSON.parse(readFileSync(path, 'utf8')) as T

function packets(made: ReturnType<typeof jobs>, seed = 7) {
  const out = join(tempDir(), 'packets')
  const map = join(tempDir(), 'map.json')
  const args = ['packets', '--job', `${made.older}=1`, '--job', `${made.newer}=1`]
  const result = run([...args, '--seed', String(seed), '--out', out, '--map', map])
  expect({ code: result.code, warned: result.warned }).toEqual({ code: 0, warned: '' })
  return {
    out,
    map,
    args,
    bugs: json<BugPacket[]>(join(out, BUG_PACKETS_FILE)),
    clean: json<CleanPacket[]>(join(out, CLEAN_PACKETS_FILE))
  }
}

describe('packets', () => {
  it('writes one packet per finished bug review and per blocked clean review, and records every review', () => {
    const { out, map, bugs, clean } = packets(jobs())
    expect(readdirSync(out).sort()).toEqual([BUG_PACKETS_FILE, CLEAN_PACKETS_FILE])
    expect(bugs).toEqual([
      {
        packet: expect.any(String),
        case: 'invented-bug',
        head: HEAD,
        known_bug: 'The sum skips the last item.',
        known_file: 'src/sum.ts',
        known_line: 3,
        findings: [
          { n: 1, blocking: false, severity: 'MINOR', file: 'src/sum.ts', line: 3, description: 'A name is unclear.' },
          { n: 2, blocking: true, severity: 'MAJOR', file: 'src/sum.ts', line: 3, description: 'Last item.' }
        ]
      }
    ])
    expect(clean).toEqual([
      {
        packet: expect.any(String),
        case: 'invented-clean',
        head: HEAD,
        promise: 'Review the change of invented-clean against its intent.',
        findings: [{ n: 1, blocking: true, severity: 'BLOCKER', file: 'src/sum.ts', line: 3, description: 'Crashes.' }]
      }
    ])
    const reviews = json<PacketMap>(map).reviews
    expect(reviews.map((r) => [r.case, r.model, r.finished, r.packet !== null]).sort()).toEqual([
      ['invented-bug', NEWER, false, false],
      ['invented-bug', OLDER, true, true],
      ['invented-clean', NEWER, true, false],
      ['invented-clean', OLDER, true, true]
    ])
  })

  it('puts no model name, account, token, job name or path of a trial in a packet', () => {
    const made = jobs()
    const { out } = packets(made)
    const bytes = readdirSync(out)
      .map((file) => readFileSync(join(out, file), 'utf8'))
      .join('')
    const hidden = [OLDER, NEWER, ACCOUNT, TOKEN, 'job-older', 'job-newer', 'x__', made.root]
    expect(hidden.filter((text) => bytes.includes(text))).toEqual([])
  })

  it('gives the same files for the same seed', () => {
    const made = jobs()
    const bytes = () => {
      const { out, map } = packets(made)
      return [join(out, BUG_PACKETS_FILE), join(out, CLEAN_PACKETS_FILE), map].map((p) => readFileSync(p, 'utf8'))
    }
    expect(bytes()).toEqual(bytes())
  })

  it("refuses a map file inside the packets' folder, writing nothing", () => {
    const made = jobs()
    const out = tempDir()
    const result = run([
      'packets',
      '--job',
      `${made.older}=1`,
      '--seed',
      '7',
      '--out',
      out,
      '--map',
      join(out, 'm.json')
    ])
    expect(result.code).toBe(2)
    expect(result.warned).toContain("inside the packets' folder")
    expect(readdirSync(out)).toEqual([])
  })

  it('refuses two reviews of one case by one model in one pass, and takes them in two passes', () => {
    const made = jobs()
    const call = (second: string) =>
      run([
        'packets',
        '--job',
        `${made.older}=1`,
        '--job',
        `${made.older}=${second}`,
        '--seed',
        '7',
        '--out',
        join(tempDir(), 'packets'),
        '--map',
        join(tempDir(), 'map.json')
      ])
    expect(call('1').warned).toContain('two reviews of invented-')
    expect(call('2').code).toBe(0)
  })
})

/** A whole set of verdicts for the packets of `jobs()`, and the tally run over what a test makes of them. */
function judged() {
  const made = packets(jobs())
  const bug = made.bugs[0] as BugPacket
  const clean = made.clean[0] as CleanPacket
  const bugVerdict = { packet: bug.packet, case: bug.case, verdict: 'named_blocking', finding: 2, why: 'Last item.' }
  const cleanVerdict = { packet: clean.packet, case: clean.case, finding: 1, verdict: 'real_preexisting' }
  const tally = (bugVerdicts: unknown[], cleanVerdicts: unknown[]) => {
    const folder = tempDir()
    writeFileSync(join(folder, 'bug.json'), JSON.stringify(bugVerdicts))
    writeFileSync(join(folder, 'clean.json'), JSON.stringify(cleanVerdicts))
    return run([
      'tally',
      '--packets',
      made.out,
      '--map',
      made.map,
      '--bug-verdicts',
      join(folder, 'bug.json'),
      '--clean-verdicts',
      join(folder, 'clean.json')
    ])
  }
  return { bug: bugVerdict, clean: cleanVerdict, tally }
}

describe('tally', () => {
  it('refuses each verdict fault by name and prints no tally', () => {
    const { bug, clean, tally } = judged()
    const faults: [unknown[], unknown[], string][] = [
      [[], [clean], `packet ${bug.packet} is missing from the bug verdicts`],
      [[bug], [], `packet ${clean.packet}: finding 1 is missing from the clean verdicts`],
      [[bug, bug], [clean], `packet ${bug.packet} is judged twice`],
      [[bug], [clean, clean], `packet ${clean.packet}: finding 1 is judged twice`],
      [[{ ...bug, verdict: 'named' }], [clean], '"named" is not a bug verdict'],
      [[bug], [{ ...clean, verdict: 'true' }], '"true" is not a clean verdict'],
      [[{ ...bug, finding: 3 }], [clean], `packet ${bug.packet}: it holds no finding 3`],
      [[{ ...bug, verdict: 'partial', finding: 3 }], [clean], 'it holds no finding 3'],
      [[{ ...bug, finding: null }], [clean], 'it holds no finding null'],
      [[bug], [{ ...clean, finding: 2 }], `packet ${clean.packet}: it holds no finding 2`],
      [[{ ...bug, finding: 1 }], [clean], 'named_blocking names finding 1, which is not blocking'],
      [[{ ...bug, verdict: 'named_minor' }], [clean], 'named_minor names finding 2, which is blocking'],
      [[bug, { ...bug, packet: 'p9999' }], [clean], 'there is no such packet']
    ]
    for (const [bugVerdicts, cleanVerdicts, fault] of faults) {
      const result = tally(bugVerdicts, cleanVerdicts)
      expect({ fault, code: result.code, printed: result.printed }).toEqual({ fault, code: 2, printed: '' })
      expect(result.warned).toContain(fault)
    }
  })

  it('counts a whole set per model and pass, with an unfinished review apart', () => {
    const { bug, clean, tally } = judged()
    const none = { namedBlocking: 0, namedMinor: 0, partial: 0, notNamed: 0, unfinished: 0 }
    const unblocked = { blockedWithRealDefect: 0, blockedWithoutRealDefect: 0, notBlocked: 0, unfinished: 0 }
    const result = tally([bug], [clean])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.printed)).toEqual([
      { model: NEWER, pass: '1', bug: { ...none, unfinished: 1 }, clean: { ...unblocked, notBlocked: 1 } },
      {
        model: OLDER,
        pass: '1',
        bug: { ...none, namedBlocking: 1 },
        clean: { ...unblocked, blockedWithRealDefect: 1 }
      }
    ])
    const other = tally([{ ...bug, verdict: 'not_named', finding: null }], [{ ...clean, verdict: 'by_design' }])
    expect(JSON.parse(other.printed)[1]).toMatchObject({
      bug: { ...none, notNamed: 1 },
      clean: { ...unblocked, blockedWithoutRealDefect: 1 }
    })
  })
})
