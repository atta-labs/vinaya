/**
 * The steps around the judge of a missed-bug run, which a person starts by hand
 * with the instructions of `missed-bugs-judge.md`; nothing here starts one.
 * `packets` turns finished Harbor jobs into blind packets, and `tally` checks
 * the judge's verdicts and counts them per model and pass. This module ships in
 * the archive a reviewer can read, so it names no case and states no answer.
 */
import { installProcess } from '@harness/kernel/dev-process-socket/contract/install-process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseReviewResult, REVIEWER_SEVERITIES } from '../../executing/code-reviewer/review-result'
import { vinayaProcessIntegration } from '../../integration/process/process-integration'
import { AGENT_RECORD_FILE } from '../harbor-grade'
import { loadMissedBugs, type MissedBugs } from './missed-bugs'

export const BUG_PACKETS_FILE = 'bugs.json'
export const CLEAN_PACKETS_FILE = 'clean.json'

export const BUG_VERDICTS = ['named_blocking', 'named_minor', 'partial', 'not_named'] as const
export const CLEAN_VERDICTS = [
  'real_introduced',
  'real_preexisting',
  'real_but_minor',
  'by_design',
  'false',
  'unproven'
] as const
/** The clean verdicts that make a block one with a real defect. */
const REAL_DEFECT: readonly string[] = ['real_introduced', 'real_preexisting']

/** The two most severe ranks of the code reviewer's scale block. */
const BLOCKING: readonly string[] = REVIEWER_SEVERITIES['code-reviewer'].slice(0, 2)

export interface PacketFinding {
  n: number
  blocking: boolean
  severity: string
  file: string
  line: number | null
  description: string | null
}

export interface BugPacket {
  packet: string
  case: string
  head: string
  known_bug: string
  known_file: string
  known_line: number
  findings: PacketFinding[]
}

export interface CleanPacket {
  packet: string
  case: string
  head: string
  promise: string
  findings: PacketFinding[]
}

/** One review in the map file: every review is recorded, with a packet or without. */
export interface MappedReview {
  case: string
  kind: 'bug' | 'clean'
  pass: string
  model: string
  finished: boolean
  packet: string | null
}

export interface PacketMap {
  schemaVersion: 1
  seed: number
  reviews: MappedReview[]
}

/** A refusal, with one line for each fault. */
export class JudgingRefused extends Error {
  constructor(readonly faults: readonly string[]) {
    super(faults.join('\n'))
    this.name = 'JudgingRefused'
  }
}

const refuse = (fault: string): never => {
  throw new JudgingRefused([fault])
}

type Json = Record<string, unknown>
const object = (value: unknown): Json | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return refuse(`${path} cannot be read as JSON`)
  }
}

/** The findings of the trial's review, or `null` when the review did not finish. */
function reviewFindings(trial: string): Omit<PacketFinding, 'n'>[] | null {
  let record: Json | null
  try {
    record = object(JSON.parse(readFileSync(join(trial, 'agent', AGENT_RECORD_FILE), 'utf8')))
  } catch {
    return null
  }
  const reviews = record?.reviews
  const parsed = parseReviewResult(Array.isArray(reviews) ? object(reviews[0])?.output : undefined)
  if (!parsed.ok || parsed.result.status !== 'completed') return null
  return parsed.result.findings.map((f) => ({
    blocking: BLOCKING.includes(f.severity),
    severity: f.severity,
    file: f.file,
    line: f.line,
    description: f.description
  }))
}

interface Review {
  case: string
  pass: string
  model: string
  findings: Omit<PacketFinding, 'n'>[] | null
}

/** The reviews of one job: one for each trial folder. */
function jobReviews(directory: string, pass: string): Review[] {
  const trials = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(directory, entry.name))
    .filter((trial) => existsSync(join(trial, 'config.json')) || existsSync(join(trial, 'result.json')))
    .sort()
  if (trials.length === 0) refuse(`${directory} holds no trial`)
  return trials.map((trial) => {
    if (!existsSync(join(trial, 'result.json'))) refuse(`${trial} has no result file: its job has not finished`)
    const model = object(object(readJson(join(trial, 'config.json')))?.agent)?.model_name
    const task = object(readJson(join(trial, 'result.json')))?.task_name
    if (typeof model !== 'string' || model === '') refuse(`${trial} names no model`)
    if (typeof task !== 'string' || task === '') refuse(`${trial} names no case`)
    return { case: task as string, pass, model: model as string, findings: reviewFindings(trial) }
  })
}

/** The path with every link of its existing part resolved, so two spellings of one folder compare equal. */
function realPath(path: string): string {
  const absolute = resolve(path)
  if (existsSync(absolute)) return realpathSync.native(absolute)
  const parent = dirname(absolute)
  return parent === absolute ? absolute : join(realPath(parent), basename(absolute))
}

function isInside(folder: string, path: string): boolean {
  const from = relative(realPath(folder), realPath(path))
  return from !== '..' && !from.startsWith(`..${sep}`) && !isAbsolute(from)
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export interface PacketsOptions {
  jobs: readonly { directory: string; pass: string }[]
  seed: number
  /** The packets' folder: new or empty, so the judge finds nothing else in it. */
  out: string
  map: string
  set: MissedBugs
}

export interface PacketsWritten {
  bugs: BugPacket[]
  clean: CleanPacket[]
  map: PacketMap
}

export function writePackets(options: PacketsOptions): PacketsWritten {
  const { jobs, seed, out, set } = options
  if (jobs.length === 0) refuse('no job was given')
  if (!Number.isSafeInteger(seed)) refuse('the seed must be a whole number')
  if (isInside(out, options.map)) refuse("the map file is inside the packets' folder")
  if (existsSync(options.map)) refuse(`${options.map} is already there`)
  if (existsSync(out) && readdirSync(out).length > 0) refuse(`${out} is not empty`)

  const cases = new Map(set.cases.map((c) => [c.id, c]))
  const seen = new Set<string>()
  const reviews = jobs.flatMap(({ directory, pass }) => jobReviews(directory, pass))
  for (const review of reviews) {
    if (!cases.has(review.case)) refuse(`${review.case} is not a case of the missed-bug set`)
    const key = JSON.stringify([review.case, review.model, review.pass])
    if (seen.has(key)) refuse(`two reviews of ${review.case} by ${review.model} in pass ${review.pass}`)
    seen.add(key)
  }

  // The shuffle: the order of a digest of the seed and the review, whatever order the jobs came in.
  const shuffled = reviews
    .map((review) => ({
      review,
      at: createHash('sha256')
        .update(JSON.stringify([seed, review.case, review.model, review.pass]))
        .digest('hex')
    }))
    .sort((a, b) => byText(a.at, b.at))
    .map(({ review }) => review)

  const bugs: BugPacket[] = []
  const clean: CleanPacket[] = []
  const mapped: MappedReview[] = []
  let given = 0
  const nextId = () => `p${String(++given).padStart(4, '0')}`
  const numbered = (findings: Omit<PacketFinding, 'n'>[]) =>
    findings.map((f, i) => ({
      n: i + 1,
      blocking: f.blocking,
      severity: f.severity,
      file: f.file,
      line: f.line,
      description: f.description
    }))

  for (const review of shuffled) {
    const c = cases.get(review.case) as MissedBugs['cases'][number]
    const answer = set.answers.get(c.id) as NonNullable<ReturnType<MissedBugs['answers']['get']>>
    const kind = 'bug' in answer ? 'bug' : 'clean'
    let packet: string | null = null
    if (review.findings !== null && 'bug' in answer) {
      packet = nextId()
      bugs.push({
        packet,
        case: c.id,
        head: c.changeUnderReview.head,
        known_bug: answer.bug,
        known_file: answer.file,
        known_line: answer.line,
        findings: numbered(review.findings)
      })
    } else if (review.findings?.some((f) => f.blocking)) {
      packet = nextId()
      clean.push({
        packet,
        case: c.id,
        head: c.changeUnderReview.head,
        promise: c.taskStatement,
        findings: numbered(review.findings.filter((f) => f.blocking))
      })
    }
    const { pass, model } = review
    mapped.push({ case: c.id, kind, pass, model, finished: review.findings !== null, packet })
  }

  const byCase = (a: { case: string; packet: string }, b: { case: string; packet: string }) =>
    byText(a.case, b.case) || byText(a.packet, b.packet)
  bugs.sort(byCase)
  clean.sort(byCase)
  const map: PacketMap = { schemaVersion: 1, seed, reviews: mapped }

  const write = (path: string, value: unknown) =>
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' })
  mkdirSync(out, { recursive: true })
  mkdirSync(dirname(resolve(options.map)), { recursive: true })
  write(options.map, map)
  write(join(out, BUG_PACKETS_FILE), bugs)
  write(join(out, CLEAN_PACKETS_FILE), clean)
  return { bugs, clean, map }
}

/** The items of a verdicts file, each an object; a fault is added for anything else. */
function verdictItems(value: unknown, kind: string, faults: string[]): Json[] {
  if (!Array.isArray(value)) {
    faults.push(`the ${kind} verdicts are not a JSON list`)
    return []
  }
  return value.flatMap((raw, i) => {
    const item = object(raw)
    if (item === null) faults.push(`${kind} verdict ${i + 1} is not an object`)
    return item === null ? [] : [item]
  })
}

/** The packet an item names, when it holds one and the item names its case. */
function namedPacket<P extends BugPacket | CleanPacket>(
  item: Json,
  packets: ReadonlyMap<string, P>,
  kind: string,
  faults: string[]
): P | null {
  const packet = packets.get(item.packet as string)
  if (packet === undefined) {
    faults.push(`${kind} verdict for ${JSON.stringify(item.packet)}: there is no such packet`)
    return null
  }
  if (item.case !== packet.case)
    faults.push(`packet ${packet.packet}: the verdict names case ${JSON.stringify(item.case)}, not ${packet.case}`)
  return packet
}

/** Every fault of the two verdict lists against the packets; an empty list when the tally may be made. */
export function verdictFaults(
  bugs: readonly BugPacket[],
  clean: readonly CleanPacket[],
  bugVerdicts: unknown,
  cleanVerdicts: unknown
): string[] {
  const faults: string[] = []

  const bugPackets = new Map(bugs.map((p) => [p.packet, p]))
  const judged = new Set<string>()
  for (const item of verdictItems(bugVerdicts, 'bug', faults)) {
    const packet = namedPacket(item, bugPackets, 'bug', faults)
    if (packet === null) continue
    const at = `packet ${packet.packet}`
    if (judged.has(packet.packet)) faults.push(`${at} is judged twice`)
    judged.add(packet.packet)
    const verdict = item.verdict as string
    if (!(BUG_VERDICTS as readonly string[]).includes(verdict)) {
      faults.push(`${at}: ${JSON.stringify(item.verdict)} is not a bug verdict`)
      continue
    }
    const named = verdict === 'named_blocking' || verdict === 'named_minor'
    if (!named && (item.finding === null || item.finding === undefined)) continue
    const finding = packet.findings.find((f) => f.n === item.finding)
    if (finding === undefined) faults.push(`${at}: it holds no finding ${JSON.stringify(item.finding ?? null)}`)
    else if (verdict === 'named_blocking' && !finding.blocking)
      faults.push(`${at}: named_blocking names finding ${finding.n}, which is not blocking`)
    else if (verdict === 'named_minor' && finding.blocking)
      faults.push(`${at}: named_minor names finding ${finding.n}, which is blocking`)
  }
  for (const p of bugs) if (!judged.has(p.packet)) faults.push(`packet ${p.packet} is missing from the bug verdicts`)

  const cleanPackets = new Map(clean.map((p) => [p.packet, p]))
  const checked = new Set<string>()
  const key = (packet: string, n: unknown) => JSON.stringify([packet, n])
  for (const item of verdictItems(cleanVerdicts, 'clean', faults)) {
    const packet = namedPacket(item, cleanPackets, 'clean', faults)
    if (packet === null) continue
    const at = `packet ${packet.packet}`
    if (!(CLEAN_VERDICTS as readonly string[]).includes(item.verdict as string))
      faults.push(`${at}: ${JSON.stringify(item.verdict)} is not a clean verdict`)
    if (!packet.findings.some((f) => f.n === item.finding)) {
      faults.push(`${at}: it holds no finding ${JSON.stringify(item.finding ?? null)}`)
      continue
    }
    if (checked.has(key(packet.packet, item.finding))) faults.push(`${at}: finding ${item.finding} is judged twice`)
    checked.add(key(packet.packet, item.finding))
  }
  for (const p of clean)
    for (const f of p.findings)
      if (!checked.has(key(p.packet, f.n)))
        faults.push(`packet ${p.packet}: finding ${f.n} is missing from the clean verdicts`)
  return faults
}

/** One model's counts in one pass. */
export interface Tally {
  model: string
  pass: string
  bug: { namedBlocking: number; namedMinor: number; partial: number; notNamed: number; unfinished: number }
  clean: { blockedWithRealDefect: number; blockedWithoutRealDefect: number; notBlocked: number; unfinished: number }
}

const BUG_COUNT = {
  named_blocking: 'namedBlocking',
  named_minor: 'namedMinor',
  partial: 'partial',
  not_named: 'notNamed'
} as const satisfies Record<(typeof BUG_VERDICTS)[number], keyof Tally['bug']>

export interface TallyOptions {
  packets: string
  map: string
  /** Each verdicts file; one may be left out when its packets file holds no packet. */
  bugVerdicts?: string
  cleanVerdicts?: string
}

/** Checks the verdicts and only then counts them; refuses with every fault. */
export function tallyRun(options: TallyOptions): Tally[] {
  const bugs = readJson(join(options.packets, BUG_PACKETS_FILE)) as BugPacket[]
  const clean = readJson(join(options.packets, CLEAN_PACKETS_FILE)) as CleanPacket[]
  const map = readJson(options.map) as PacketMap
  const listed = (entries: [string, string, string][]) => JSON.stringify(entries.map((e) => e.join(' ')).sort())
  const inMap = map.reviews.flatMap((r): [string, string, string][] =>
    r.packet === null ? [] : [[r.packet, r.kind, r.case]]
  )
  const inFiles: [string, string, string][] = [
    ...bugs.map((p): [string, string, string] => [p.packet, 'bug', p.case]),
    ...clean.map((p): [string, string, string] => [p.packet, 'clean', p.case])
  ]
  if (listed(inMap) !== listed(inFiles)) refuse('the map file does not belong to these packets')

  const bugVerdicts = options.bugVerdicts === undefined ? [] : readJson(options.bugVerdicts)
  const cleanVerdicts = options.cleanVerdicts === undefined ? [] : readJson(options.cleanVerdicts)
  const faults = verdictFaults(bugs, clean, bugVerdicts, cleanVerdicts)
  if (faults.length > 0) throw new JudgingRefused(faults)

  const bugVerdict = new Map(
    (bugVerdicts as { packet: string; verdict: (typeof BUG_VERDICTS)[number] }[]).map((v) => [v.packet, v.verdict])
  )
  const real = new Set(
    (cleanVerdicts as { packet: string; verdict: string }[])
      .filter((v) => REAL_DEFECT.includes(v.verdict))
      .map((v) => v.packet)
  )
  const tallies = new Map<string, Tally>()
  for (const review of map.reviews) {
    const { model, pass, packet } = review
    const key = JSON.stringify([model, pass])
    const tally = tallies.get(key) ?? {
      model,
      pass,
      bug: { namedBlocking: 0, namedMinor: 0, partial: 0, notNamed: 0, unfinished: 0 },
      clean: { blockedWithRealDefect: 0, blockedWithoutRealDefect: 0, notBlocked: 0, unfinished: 0 }
    }
    tallies.set(key, tally)
    if (!review.finished) tally[review.kind].unfinished++
    else if (review.kind === 'bug') tally.bug[BUG_COUNT[bugVerdict.get(packet as string) as keyof typeof BUG_COUNT]]++
    else if (packet === null) tally.clean.notBlocked++
    else if (real.has(packet)) tally.clean.blockedWithRealDefect++
    else tally.clean.blockedWithoutRealDefect++
  }
  return [...tallies.values()].sort((a, b) => byText(a.model, b.model) || byText(a.pass, b.pass))
}

const USAGE = [
  'usage: missed-bugs-judging.ts packets --job <job folder>=<pass>... --seed <n> --out <packets folder> --map <file>',
  '       missed-bugs-judging.ts tally --packets <packets folder> --map <file> [--bug-verdicts <file>] [--clean-verdicts <file>]'
].join('\n')

/** The values of each `--name value` pair; a flag not listed, or one without a value, is refused. */
function flagValues(argv: readonly string[], names: readonly string[]): Map<string, string[]> {
  const values = new Map<string, string[]>()
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i]?.replace(/^--/, '') as string
    const value = argv[i + 1]
    if (!argv[i]?.startsWith('--') || !names.includes(name) || value === undefined) refuse(USAGE)
    values.set(name, [...(values.get(name) ?? []), value as string])
  }
  return values
}

export interface JudgingPorts {
  set: () => MissedBugs
  print: (line: string) => void
  warn: (line: string) => void
}

const PRODUCTION_PORTS: JudgingPorts = {
  set: () => loadMissedBugs(),
  print: (line) => process.stdout.write(`${line}\n`),
  warn: (line) => process.stderr.write(`${line}\n`)
}

/** The command's entry: exit `0` when done, `2` on a refusal or a wrong command. */
export function judgingCommand(argv: readonly string[], ports: JudgingPorts = PRODUCTION_PORTS): number {
  try {
    const [command, ...rest] = argv
    if (command !== 'packets' && command !== 'tally') refuse(USAGE)
    const flags = flagValues(
      rest,
      command === 'packets' ? ['job', 'seed', 'out', 'map'] : ['packets', 'map', 'bug-verdicts', 'clean-verdicts']
    )
    const one = (name: string): string => {
      const values = flags.get(name)
      if (values?.length !== 1) refuse(`--${name} is needed once\n${USAGE}`)
      return (values as string[])[0] as string
    }
    const optional = (name: string) => (flags.has(name) ? one(name) : undefined)
    if (command === 'tally') {
      const tallies = tallyRun({
        packets: one('packets'),
        map: one('map'),
        bugVerdicts: optional('bug-verdicts'),
        cleanVerdicts: optional('clean-verdicts')
      })
      ports.print(JSON.stringify(tallies, null, 2))
      return 0
    }
    const jobs = (flags.get('job') ?? []).map((value) => {
      const at = value.lastIndexOf('=')
      if (at < 1 || at === value.length - 1) refuse(`--job takes <job folder>=<pass>, not ${value}`)
      return { directory: value.slice(0, at), pass: value.slice(at + 1) }
    })
    const seed = one('seed')
    const { bugs, clean, map } = writePackets({
      jobs,
      seed: /^\d+$/.test(seed) ? Number(seed) : Number.NaN,
      out: one('out'),
      map: one('map'),
      set: ports.set()
    })
    const changes = new Set(bugs.map((p) => p.case))
    const perChange = [...changes].map((id) => bugs.filter((p) => p.case === id).length)
    const k = changes.size === 0 ? '0' : [...new Set([Math.min(...perChange), Math.max(...perChange)])].join(' to ')
    const findings = clean.reduce((sum, p) => sum + p.findings.length, 0)
    ports.print(`${BUG_PACKETS_FILE}: ${bugs.length} reviews of ${changes.size} code changes (${k} per change)`)
    ports.print(`${CLEAN_PACKETS_FILE}: ${clean.length} reviews with ${findings} blocking findings`)
    ports.print(`${map.reviews.filter((r) => !r.finished).length} reviews did not finish`)
    return 0
  } catch (error) {
    ports.warn(error instanceof Error ? error.message : String(error))
    return 2
  }
}

if (import.meta.main) {
  // An entry point: Log events reach the sink the process factory builds.
  installProcess(vinayaProcessIntegration, ['log'])
  process.exit(judgingCommand(process.argv.slice(2)))
}
