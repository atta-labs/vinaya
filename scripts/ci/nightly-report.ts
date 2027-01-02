/**
 * Says how a night of a nightly test check went, on one Issue per check. The last job of each such workflow runs it
 * after every other job ended, whatever the outcome.
 *
 * It asks for the run's jobs and their logs, so the checks themselves know nothing about it. A night on which any job
 * did not succeed opens the check's Issue, or adds a comment to the one already open. A night on which every job
 * succeeded adds one comment to an open Issue, once per run of good nights. It never closes an Issue.
 *
 *   bun scripts/ci/nightly-report.ts --check <name> --title <title> --report-job <job name>
 *
 * It reads `GITHUB_REPOSITORY`, `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`, `GITHUB_SERVER_URL` and `GH_TOKEN`. Any failure
 * to read the jobs or to write the Issue ends the program non-zero; a log that cannot be read only leaves its lines out.
 */
import { spawnSync } from 'node:child_process'
import { resolveTracker } from '../../harness/kernel/adapters/tracker/resolve-tracker.js'
import type { Task, Tracker } from '../../harness/kernel/adapters/tracker/tracker.js'
import { codeBlock } from './code-block.js'

export { codeBlock }

export const REPORT_LABEL = 'nightly-check-red'
/** The login the workflow's automatic token writes as; only its Issues and comments are the reporter's own. */
export const REPORT_AUTHOR = 'github-actions[bot]'

const JOB_EXCERPT_CHARS = 6000
const ALL_EXCERPTS_CHARS = 40_000
const LOG_MAX_BYTES = 64 * 1024 * 1024

export type Job = { id: number; name: string; conclusion: string | null; started_at?: string | null }

export const issueMarker = (check: string) => `<!-- nightly-report:${check} -->`
const nightMarker = (check: string, night: 'red' | 'good', run: string) =>
  `<!-- nightly-report:${check}:${night} run=${run} -->`

/**
 * Every terminal code a log can carry: window titles, links and other strings up to their end, control sequences, the
 * shorter escapes, and at last any control character left, the tab and the line end apart.
 */
const TERMINAL_CODES =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal codes are what is removed
  /(?:\u001b[\]PX^_]|[\u0090\u0098\u009d-\u009f])[^\u0007\u001b\u009c\n]*(?:\u0007|\u009c|\u001b\\)|(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b[ -/]*[0-~]|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g

/**
 * The lines of a job log that carry a check's report: the selection safety check's `MISS` and `UNMEASURED` lines with
 * their indented details, the test independence check's report and messages, and the runner's own error lines.
 */
export function reportLinesOf(log: string): string[] {
  const lines = log
    .split('\n')
    .map((line) => line.replace(TERMINAL_CODES, '').replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /, ''))
  const kept: string[] = []
  let inside: 'safety' | 'independence' | null = null
  for (const line of lines) {
    if (/^(MISS|UNMEASURED) /.test(line)) inside = 'safety'
    else if (line.startsWith('### Test independence:')) inside = 'independence'
    else if (inside === 'safety' && line.startsWith('  ')) inside = 'safety'
    else if (inside === 'independence' && (line === '' || /^(- `|\*\*|\d+ file\(s\) run|No file changed)/.test(line)))
      inside = 'independence'
    else {
      inside = null
      if (!line.startsWith('vinaya independence:') && !line.startsWith('##[error]')) continue
    }
    if (line !== '') kept.push(line)
  }
  return kept
}

/**
 * What the failed jobs of the selection safety check say, one change per job: a missed test, else a measurement that
 * did not happen, else neither, which an unreadable log gives too.
 */
function changesSentence(reports: readonly (readonly string[] | null)[]): string {
  let [missed, unmeasured, unknown] = [0, 0, 0]
  for (const lines of reports) {
    if (lines?.some((line) => line.startsWith('MISS '))) missed++
    else if (lines?.some((line) => line.startsWith('UNMEASURED '))) unmeasured++
    else unknown++
  }
  return `The logs of the failed jobs say: changes with a missed test: ${missed}; changes that could not be measured: ${unmeasured}; unknown: ${unknown}.`
}

function redReport(input: {
  check: string
  run: string
  date: string
  runUrl: string
  failed: readonly Job[]
  readLog: (job: Job) => string | null
}): string {
  const budget = Math.min(JOB_EXCERPT_CHARS, Math.floor(ALL_EXCERPTS_CHARS / input.failed.length))
  const reports = input.failed.map((job) => {
    const log = input.readLog(job)
    return { job, lines: log === null ? null : reportLinesOf(log) }
  })
  const sections = reports.map(({ job, lines }) => {
    const found =
      lines === null
        ? 'Its log could not be read.'
        : lines.length === 0
          ? 'No report line found in its log.'
          : codeBlock(lines.join('\n'), budget)
    return `### ${job.name}: ${job.conclusion ?? 'no conclusion'}\n\n${found}`
  })
  return [
    nightMarker(input.check, 'red', input.run),
    ...(input.check === 'selection-safety'
      ? [
          `**Red night, ${input.date}.** ${changesSentence(reports.map(({ lines }) => lines))}`,
          '',
          `${input.failed.length} job(s) did not succeed:`
        ]
      : [`**Red night, ${input.date}.** ${input.failed.length} job(s) did not succeed:`]),
    '',
    ...input.failed.map((job) => `- ${job.name} (${job.conclusion ?? 'no conclusion'})`),
    '',
    `Run: ${input.runUrl}`,
    '',
    sections.join('\n\n')
  ].join('\n')
}

/** The check's open Issue: labelled, written by the reporter and marked for this check. The oldest, if several. */
async function openIssueOf(tracker: Tracker, check: string): Promise<Task | undefined> {
  const open = await tracker.listTasks({ labels: [REPORT_LABEL], state: 'open' })
  return open
    .filter((task) => task.author === REPORT_AUTHOR && task.body?.split(/\r?\n/).includes(issueMarker(check)))
    .sort((a, b) => Number(a.ref) - Number(b.ref))[0]
}

export async function reportNight(
  tracker: Tracker,
  input: {
    check: string
    title: string
    run: string
    runUrl: string
    jobs: readonly Job[]
    readLog: (job: Job) => string | null
    now: Date
  }
): Promise<string> {
  const { check, run, runUrl, jobs } = input
  if (jobs.length === 0) throw new Error('the run lists no job of the check, so how the night went is unknown')
  const failed = jobs.filter((job) => job.conclusion !== 'success')
  const started = jobs.flatMap((job) => (job.started_at ? [job.started_at] : [])).sort()[0]
  const date = (started ?? input.now.toISOString()).slice(0, 10)
  const issue = await openIssueOf(tracker, check)
  if (failed.length === 0 && issue === undefined) return 'good night, no open Issue: nothing written'

  const own =
    issue === undefined
      ? []
      : [
          issue.body ?? '',
          ...(await tracker.listComments(issue.ref))
            .filter((comment) => comment.author === REPORT_AUTHOR)
            .map((comment) => comment.body)
        ]
  const nights = own.flatMap((body) => {
    const found = new RegExp(`^<!-- nightly-report:${check}:(red|good) run=(\\S+) -->\\r?$`, 'm').exec(body)
    return found ? [{ night: found[1], run: found[2] }] : []
  })

  if (failed.length === 0 && issue !== undefined) {
    if (nights.at(-1)?.night === 'good') return `good night already noted on Issue ${issue.ref}: nothing written`
    await tracker.postComment(
      issue.ref,
      [
        nightMarker(check, 'good', run),
        `**Good night, ${date}.** Every job succeeded. Closing this Issue stays a person's act.`,
        '',
        `Run: ${runUrl}`
      ].join('\n')
    )
    return `good night noted on Issue ${issue.ref}`
  }

  // The same report job run again says nothing new.
  if (nights.some((n) => n.night === 'red' && n.run === run)) return `this run is already on Issue ${issue?.ref}`
  const report = redReport({ check, run, date, runUrl, failed, readLog: input.readLog })
  if (issue !== undefined) {
    await tracker.postComment(issue.ref, report)
    return `red night added to Issue ${issue.ref}`
  }
  await tracker.ensureLabel({
    name: REPORT_LABEL,
    color: 'B60205',
    description: 'A nightly test check had a red night'
  })
  const opened = await tracker.createTask({
    title: input.title,
    labels: [REPORT_LABEL],
    body: `${issueMarker(check)}\n${report}`
  })
  return `red night opened Issue ${opened.ref}`
}

// ── Command line ───────────────────────────────────────────────────────────

function gh(args: readonly string[]): string {
  const result = spawnSync('gh', [...args], { encoding: 'utf8', maxBuffer: LOG_MAX_BYTES, timeout: 120_000 })
  if (result.status !== 0)
    throw new Error(`gh ${args.join(' ')} failed: ${result.error?.message ?? result.stderr.trim()}`)
  return result.stdout
}

/**
 * A job's log as it is. A newer `gh` refuses one that holds terminal codes unless told to allow them; an older one
 * does not know that option, and only then is the log asked for without it.
 */
function readJobLog(repository: string, jobId: number): string {
  const request = ['api', `repos/${repository}/actions/jobs/${jobId}/logs`]
  try {
    return gh([...request, '--allow-escape-sequences'])
  } catch (error) {
    if (!(error as Error).message.includes('unknown flag: --allow-escape-sequences')) throw error
    return gh(request)
  }
}

/** Every job of the run's latest attempt; a list shorter than its own total is refused. */
function readJobs(repository: string, runId: string): Job[] {
  const jobs: Job[] = []
  for (let page = 1; ; page++) {
    const path = `repos/${repository}/actions/runs/${runId}/jobs?filter=latest&per_page=100&page=${page}`
    const answer = JSON.parse(gh(['api', path])) as { total_count: number; jobs: Job[] }
    jobs.push(...answer.jobs)
    if (jobs.length >= answer.total_count) return jobs
    if (answer.jobs.length === 0) throw new Error(`the run's job list ended before its ${answer.total_count} jobs`)
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const value = (flag: string) => {
    const at = argv.indexOf(flag)
    return at >= 0 ? argv[at + 1] : undefined
  }
  const [check, title, reportJob] = [value('--check'), value('--title'), value('--report-job')]
  const { GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: runId } = process.env
  if (!check || !/^[a-z-]+$/.test(check) || !title || !reportJob || !repository || !runId) {
    process.stderr.write(
      'usage: nightly-report.ts --check <name> --title <title> --report-job <job name>, with GITHUB_REPOSITORY and GITHUB_RUN_ID set\n'
    )
    return 2
  }
  const server = process.env.GITHUB_SERVER_URL ?? 'https://github.com'
  const outcome = await reportNight(resolveTracker(repository), {
    check,
    title,
    run: `${runId}.${process.env.GITHUB_RUN_ATTEMPT ?? '1'}`,
    runUrl: `${server}/${repository}/actions/runs/${runId}`,
    jobs: readJobs(repository, runId).filter((job) => job.name !== reportJob),
    readLog: (job) => {
      try {
        return readJobLog(repository, job.id)
      } catch (error) {
        process.stderr.write(`vinaya nightly report: ${(error as Error).message}\n`)
        return null
      }
    },
    now: new Date()
  })
  process.stdout.write(`vinaya nightly report: ${check} — ${outcome}\n`)
  return 0
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2))
