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
 * The lines of a job log that carry a check's report: the selection safety check's `MISS` and `UNMEASURED` lines with
 * their indented details, the test independence check's report and messages, and the runner's own error lines.
 */
export function reportLinesOf(log: string): string[] {
  const lines = log.split('\n').map((line) =>
    line
      .replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /, '')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal colour codes are what is removed
      .replace(/\u001b\[[\d;]*[A-Za-z]/g, '')
      .replace(/\r$/, '')
  )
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

/** Outside text as a code block no content of it can end, cut to `limit` characters. */
export function codeBlock(text: string, limit: number): string {
  const cut = text.length > limit ? `${text.slice(0, limit)}\n[cut: ${text.length - limit} more characters]` : text
  // A hidden marker quoted by a log must not read as the reporter's own.
  const inert = cut.replaceAll('<!--', '<! --')
  const longest = Math.max(2, ...(inert.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}text\n${inert}\n${fence}`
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
  const sections = input.failed.map((job) => {
    const log = input.readLog(job)
    const lines = log === null ? null : reportLinesOf(log)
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
    `**Red night, ${input.date}.** ${input.failed.length} job(s) did not succeed:`,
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
        return gh(['api', `repos/${repository}/actions/jobs/${job.id}/logs`])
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
