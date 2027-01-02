// Publishes the public site, from `.github/workflows/site-publish.yml`.
//
// Vercel builds the branch `site` as production and nothing on a push to the default branch
// (`apps/vinaya-portal/vercel.json`). This program alone writes `site`: a commit of its own with
// the content of the default branch's newest commit and one more file (`PUBLISHED_FILE`), that
// commit as its parent, whose message names it. A fresh commit is needed for the reasons a preview
// needs one (`site-preview.ts`).
//
// What the site shows is Vercel's finished deployment in GitHub's environment `Production`. A
// publication is pushed when a file the site is built from changed since that commit, and again as
// long as the last one was refused, cancelled, failed or left without an end. No other state is
// kept than the branch's commit, and the one Issue the first failure opens.
//
// It talks to GitHub's API with the job's own token and reads the history of the checkout.

import { spawnSync } from 'node:child_process'
import { isBuiltin } from 'node:module'
import { posix } from 'node:path'
import { codeBlock } from './code-block.js'
import {
  type Api,
  ApiError,
  type Deps as PreviewDeps,
  escaped,
  freshCommit,
  githubApi,
  isVisible,
  reason,
  type Status,
  VERCEL_AUTHOR,
  vercelRefusal
} from './site-preview.js'

const PORTAL = 'apps/vinaya-portal'
export const SITE_BRANCH = 'site'
/** The one file a publication's commit adds, on the branch `site` only. */
export const PUBLISHED_FILE = `${PORTAL}/src/published-commit.txt`
export const ISSUE_LABEL = 'site-publish-failed'
export const ISSUE_MARKER = '<!-- vinaya:site-publish -->'
const ISSUE_TITLE = 'The website could not be published'
const ISSUE_AUTHOR = 'github-actions[bot]'
const ASK_EVERY_MS = 15_000
const ASK_FOR_MS = 15 * 60_000
const PAGE = 100
const DEPLOYMENT_PAGE = 30
const DEPLOYMENT_PAGES = 3

/** Files outside the site's folders that its build reads without importing them. */
const BUILD_FILES = new Set([
  'bun.lock',
  'bunfig.toml',
  'package.json',
  'tsconfig.json',
  'turbo.json',
  'vercel.json',
  '.npmrc',
  '.vercelignore',
  // `next.config.ts` names it as a text, as the loader of the harness's sources.
  `${PORTAL}/scripts/typescript-sources-loader.cjs`
])

// ── The checkout's history ──────────────────────────────────────────────────

export type Repo = {
  head(): string
  has(sha: string): boolean
  isAncestor(older: string, newer: string): boolean
  /** Every path added, changed or removed between two commits; a rename is both. */
  changed(from: string, to: string): string[]
  files(sha: string): string[]
  read(sha: string, path: string): string
}

export function gitRepo(folder: string): Repo {
  const git = (args: string[]) => {
    const done = spawnSync('git', args, { cwd: folder, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    if (done.status !== 0) throw new Error(`git ${args[0]} failed: ${done.error?.message ?? done.stderr.trim()}`)
    return done.stdout
  }
  const ok = (args: string[]) => spawnSync('git', args, { cwd: folder }).status === 0
  const list = (text: string) => text.split('\0').filter(Boolean)
  return {
    head: () => git(['rev-parse', 'HEAD']).trim(),
    has: (sha) => ok(['cat-file', '-e', `${sha}^{commit}`]),
    isAncestor: (older, newer) => ok(['merge-base', '--is-ancestor', older, newer]),
    changed: (from, to) => list(git(['diff', '--name-only', '--no-renames', '-z', from, to])),
    files: (sha) => list(git(['ls-tree', '-r', '--name-only', '-z', sha])),
    read: (sha, path) => git(['cat-file', 'blob', `${sha}:${path}`])
  }
}

// ── What the site's code imports ────────────────────────────────────────────

const CODE = /\.(tsx?|mts|cts|jsx?|mjs|cjs)$/
const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.json', '.d.ts']
const DEPENDENCY_KINDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']

type Manifest = {
  name?: string
  workspaces?: string[]
  main?: string
  exports?: unknown
  [kind: string]: unknown
}

type Alias = { pattern: string; targets: string[]; base: string }

export type Sources = {
  /** Every file reached from the site's code, and the manifests of the workspaces that hold one. */
  files: Set<string>
  /** Imports that lead nowhere this program can see, as `<file>: <what>`. */
  unresolved: string[]
}

/** Every target of an export, under whatever condition: the build may take any of them. */
function targetsOf(entry: unknown): string[] {
  if (typeof entry === 'string') return [entry]
  if (Array.isArray(entry)) return entry.flatMap(targetsOf)
  if (!entry || typeof entry !== 'object') return []
  return Object.entries(entry).flatMap(([condition, value]) => (condition === 'types' ? [] : targetsOf(value)))
}

/** The part a `*` of the pattern stands for, or null when the name does not match. */
function match(pattern: string, name: string): string | null {
  const star = pattern.indexOf('*')
  if (star < 0) return pattern === name ? '' : null
  const [before, after] = [pattern.slice(0, star), pattern.slice(star + 1)]
  if (name.length < before.length + after.length || !name.startsWith(before) || !name.endsWith(after)) return null
  return name.slice(before.length, name.length - after.length)
}

export function sourcesOfSite(repo: Repo, sha: string): Sources {
  const tree = new Set(repo.files(sha))
  const json = <T>(path: string) => JSON.parse(repo.read(sha, path)) as T
  const root = json<Manifest>('package.json')

  const workspaces = new Map<string, { folder: string; manifest: Manifest }>()
  const declared = new Set<string>()
  const folders: string[] = []
  const declare = (manifest: Manifest) => {
    for (const kind of DEPENDENCY_KINDS) {
      for (const name of Object.keys((manifest[kind] as Record<string, string>) ?? {})) declared.add(name)
    }
  }
  declare(root)
  for (const pattern of root.workspaces ?? []) {
    const glob = new Bun.Glob(`${pattern}/package.json`)
    for (const path of tree) {
      if (!glob.match(path)) continue
      const manifest = json<Manifest>(path)
      const folder = posix.dirname(path)
      folders.push(folder)
      declare(manifest)
      if (manifest.name) workspaces.set(manifest.name, { folder, manifest })
    }
  }

  const aliases: Alias[] = [`${PORTAL}/tsconfig.json`, 'tsconfig.json']
    .filter((path) => tree.has(path))
    .flatMap((path) => {
      const options = json<{ compilerOptions?: { paths?: Record<string, string[]> } }>(path).compilerOptions
      const entries = Object.entries(options?.paths ?? {}).sort(([a], [b]) => b.length - a.length)
      return entries.map(([pattern, targets]) => ({ pattern, targets, base: posix.dirname(path) }))
    })

  /** The file a path names, as the build looks for it: the sources name each other by their built names. */
  function fileAt(path: string): string | null {
    const clean = posix.normalize(path)
    const stem = clean.replace(/\.(m|c)?jsx?$/, '')
    const candidates = [
      clean,
      ...(stem === clean ? [] : ['.ts', '.tsx', '.mts', '.cts'].map((ext) => stem + ext)),
      ...EXTENSIONS.map((ext) => clean + ext),
      ...EXTENSIONS.map((ext) => `${clean}/index${ext}`)
    ]
    return candidates.find((candidate) => tree.has(candidate)) ?? null
  }

  function inWorkspace(folder: string, manifest: Manifest, subpath: string): string[] {
    const exports = manifest.exports
    let targets: string[] = []
    if (exports === undefined) {
      targets = [subpath === '.' ? (manifest.main ?? './index') : subpath]
    } else {
      const map =
        typeof exports === 'object' && exports !== null && Object.keys(exports).some((key) => key.startsWith('.'))
          ? (exports as Record<string, unknown>)
          : { '.': exports }
      for (const [pattern, entry] of Object.entries(map)) {
        const part = match(pattern, subpath)
        if (part === null) continue
        targets = targetsOf(entry).map((target) => target.replaceAll('*', part))
        break
      }
    }
    const found = targets.flatMap((target) => fileAt(posix.join(folder, target)) ?? [])
    if (found.length > 0) return found
    // A package that names its built files only: their sources.
    return targets.flatMap(
      (target) => fileAt(posix.join(folder, target.replace(/^(\.\/)?dist\//, 'src/').replace(/\.d\.ts$/, ''))) ?? []
    )
  }

  /** The files one import stands for; empty for what is no file of this repository, null when it cannot be told. */
  function resolve(from: string, specifier: string): string[] | null {
    const name = specifier.replace(/[?#].*$/, '')
    if (name === '.' || name === '..' || name.startsWith('./') || name.startsWith('../')) {
      const found = fileAt(posix.join(posix.dirname(from), name))
      return found ? [found] : null
    }
    if (isBuiltin(specifier) || specifier === 'bun' || specifier.startsWith('bun:')) return []
    for (const alias of aliases) {
      const part = match(alias.pattern, name)
      if (part === null) continue
      const found = alias.targets.flatMap(
        (target) => fileAt(posix.join(alias.base, target.replaceAll('*', part))) ?? []
      )
      return found.length > 0 ? found.slice(0, 1) : null
    }
    const parts = name.split('/')
    const packageName = parts.slice(0, name.startsWith('@') ? 2 : 1).join('/')
    const workspace = workspaces.get(packageName)
    if (workspace) {
      const subpath = `.${name.slice(packageName.length)}`
      const found = inWorkspace(workspace.folder, workspace.manifest, subpath)
      return found.length > 0 ? found : null
    }
    return declared.has(packageName) ? [] : null
  }

  const files = new Set<string>()
  const unresolved: string[] = []
  const queue: string[] = []
  const add = (path: string) => {
    if (files.has(path)) return
    files.add(path)
    if (CODE.test(path) && !path.endsWith('.d.ts')) queue.push(path)
  }

  // The site's own code; its tests, scripts and notes are no part of the build.
  for (const path of tree) {
    const own = path.startsWith(`${PORTAL}/src/`) ? isVisible(path) : posix.dirname(path) === PORTAL
    if (own && CODE.test(path) && !/\.(test|spec)\./.test(path)) add(path)
  }

  for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
    const loader = /\.tsx$/.test(path) ? 'tsx' : /\.[mc]?ts$/.test(path) ? 'ts' : 'jsx'
    let imports: { path: string }[]
    try {
      imports = new Bun.Transpiler({ loader }).scanImports(repo.read(sha, path))
    } catch (error) {
      unresolved.push(`${path}: ${reason(error)}`)
      continue
    }
    for (const { path: specifier } of imports) {
      const found = resolve(path, specifier)
      if (found === null) unresolved.push(`${path}: ${specifier}`)
      else for (const file of found) add(file)
    }
  }

  // A workspace's manifest and compiler settings decide what its imports lead to.
  for (const folder of folders) {
    if (![...files].some((path) => path.startsWith(`${folder}/`))) continue
    for (const name of ['package.json', 'tsconfig.json']) files.add(`${folder}/${name}`)
  }
  return { files, unresolved }
}

type Judgement = { publish: string } | { unknown: string } | null

/** Whether a file the site is built from differs between the two commits. */
export function judge(repo: Repo, shown: string, head: string): Judgement {
  const changed = repo.changed(shown, head)
  if (changed.length === 0) return null
  const plain = changed.find((path) => isVisible(path) || BUILD_FILES.has(path))
  if (plain !== undefined) return { publish: `${plain} changed` }
  // Both sides: a file that was removed or renamed away was imported by the older one.
  const sides = [sourcesOfSite(repo, shown), sourcesOfSite(repo, head)]
  const imported = changed.find((path) => sides.some((side) => side.files.has(path)))
  if (imported !== undefined) return { publish: `${imported} changed, which the site's code imports` }
  const lost = sides.flatMap((side) => side.unresolved)[0]
  return lost === undefined ? null : { unknown: `an import cannot be followed, ${lost}` }
}

// ── GitHub and Vercel ───────────────────────────────────────────────────────

export type Deps = Pick<PreviewDeps, 'env' | 'fetch' | 'sleep' | 'now' | 'log'> & { repo: Repo }

type Read<T> = { ok: true; value: T } | { ok: false; why: string }

async function read<T>(work: () => Promise<T>): Promise<Read<T>> {
  try {
    return { ok: true, value: await work() }
  } catch (error) {
    return { ok: false, why: reason(error) }
  }
}

type Deployment = { id: number; sha: string; environment: string; creator: { login: string } | null }

/** A publication's commit on `site`, and the commit of the default branch it publishes. */
type Attempt = { sha: string; source: string }

type Outcome = { published: true } | { published: false; words?: string; preview?: boolean }

type Failure = { source: string; sha: string | null; by: 'vercel' | 'github' | 'setting'; words: string }

/** `before` is the deployed commit the public site showed when the publication failed. */
type Note = { state: 'failed' | 'published'; source: string; before?: string }

/** The commit of the default branch the public site shows, and the commit Vercel deployed for it. */
type Shown = { source: string; deployed: string }

type FailureIssue = { number: number; last: Note | null }

const NOTE = /^<!-- vinaya:site-publish:(failed|published) source=([0-9a-f]+)(?: before=([0-9a-f]+))? -->\r?$/m

const note = ({ state, source, before }: Note) =>
  `<!-- vinaya:site-publish:${state} source=${source}${before ? ` before=${before}` : ''} -->`

function sourceIn(message: string): string | null {
  return /^Vinaya-Site-Source: ([0-9a-f]+)$/m.exec(message)?.[1] ?? null
}

function github(deps: Deps) {
  const api: Api = githubApi(deps, 'site-publish')

  const source = async (sha: string) => sourceIn((await api<{ message: string }>('GET', `git/commits/${sha}`)).message)

  /** The commit `site` holds now; null when there is no such branch or this program did not write it. */
  async function lastAttempt(): Promise<Attempt | null> {
    let sha: string
    try {
      sha = (await api<{ object: { sha: string } }>('GET', `git/ref/heads/${SITE_BRANCH}`)).object.sha
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null
      throw error
    }
    const from = await source(sha)
    return from === null ? null : { sha, source: from }
  }

  /** Vercel's newest word on the deployment of one commit; null while it has none. */
  async function finished(deployment: Deployment): Promise<Status | null> {
    const statuses = await api<Status[]>('GET', `deployments/${deployment.id}/statuses?per_page=${PAGE}`)
    return statuses.find((s) => ['success', 'failure', 'error'].includes(s.state)) ?? null
  }

  /** What the public site shows now. */
  async function shown(attempt: Attempt | null): Promise<Shown> {
    for (let page = 1; page <= DEPLOYMENT_PAGES; page++) {
      const list = await api<Deployment[]>(
        'GET',
        `deployments?environment=Production&per_page=${DEPLOYMENT_PAGE}&page=${page}`
      )
      for (const deployment of list) {
        if (deployment.environment !== 'Production' || deployment.creator?.login !== VERCEL_AUTHOR) continue
        if ((await finished(deployment))?.state !== 'success') continue
        if ((await vercelRefusal(api, deployment.sha)) !== null) continue
        const deployed = deployment.sha
        if (deployed === attempt?.sha) return { source: attempt.source, deployed }
        return { source: (await source(deployed)) ?? deployed, deployed }
      }
      if (list.length < DEPLOYMENT_PAGE) break
    }
    throw new Error('GitHub lists no finished deployment of the public site')
  }

  /** What became of one publication's commit, as far as Vercel has said. */
  async function outcome(sha: string): Promise<Outcome | null> {
    const all = await api<Deployment[]>('GET', `deployments?sha=${sha}&per_page=${PAGE}`)
    const vercel = all.filter((d) => d.sha === sha && d.creator?.login === VERCEL_AUTHOR)
    const production = vercel.filter((d) => d.environment === 'Production')
    for (const deployment of production) {
      const status = await finished(deployment)
      if (!status) continue
      if (status.state !== 'success') {
        return { published: false, words: `Vercel says: ${status.description || status.state}` }
      }
      const refusal = await vercelRefusal(api, sha)
      return refusal === null ? { published: true } : { published: false, words: refusal }
    }
    if (production.length === 0 && vercel.some((d) => d.environment === 'Preview')) {
      return { published: false, preview: true }
    }
    // A deployment Vercel refuses to make leaves only a status on the commit.
    const refusal = await vercelRefusal(api, sha)
    return refusal === null ? null : { published: false, words: refusal }
  }

  /** The open Issue about failed publications, and what it was last told. */
  async function openIssue(): Promise<FailureIssue | null> {
    type Written = { number: number; body?: string | null; user: { login: string } | null; pull_request?: unknown }
    const open = await api<Written[]>('GET', `issues?labels=${ISSUE_LABEL}&state=open&per_page=${PAGE}`)
    const issue = open
      .filter((i) => !i.pull_request && i.user?.login === ISSUE_AUTHOR && i.body?.includes(ISSUE_MARKER))
      .sort((a, b) => a.number - b.number)[0]
    if (!issue) return null
    const bodies = [issue.body ?? '']
    for (let page = 1; ; page++) {
      const comments = await api<Written[]>('GET', `issues/${issue.number}/comments?per_page=${PAGE}&page=${page}`)
      bodies.push(...comments.filter((c) => c.user?.login === ISSUE_AUTHOR).map((c) => c.body ?? ''))
      if (comments.length < PAGE) break
    }
    const notes = bodies.flatMap((body) => {
      const found = NOTE.exec(body)
      return found ? [{ state: found[1] as Note['state'], source: found[2] as string, before: found[3] }] : []
    })
    return { number: issue.number, last: notes.at(-1) ?? null }
  }

  return { api, lastAttempt, shown, outcome, openIssue }
}

const NO_END = 'no answer from Vercel: the deployment was neither finished nor refused'

function failureOf(attempt: Attempt, outcome: Outcome | null): Failure {
  const base = { source: attempt.source, sha: attempt.sha }
  if (outcome && !outcome.published && outcome.preview) {
    return {
      ...base,
      by: 'setting',
      words:
        'Vercel made a preview in place of the public site. Set the production branch of the Vercel project to ' +
        `\`${SITE_BRANCH}\` (the project's Settings, Environments, Production, Branch Tracking).`
    }
  }
  return { ...base, by: 'vercel', words: (outcome && !outcome.published && outcome.words) || NO_END }
}

/** Publishes when it has to. False when a publication failed. */
export async function publish(deps: Deps): Promise<boolean> {
  const { env, repo, log } = deps
  const forge = github(deps)
  const { api } = forge
  const say = (text: string) => log(escaped(text))
  const warn = (text: string) => log(`::warning::${escaped(text)}`)
  const time = () => new Date(deps.now()).toISOString()

  const merge = env.GITHUB_EVENT_NAME === 'push'
  const byHand = env.GITHUB_EVENT_NAME === 'workflow_dispatch'
  const head = repo.head()

  let untold = false
  /** What the Issue could not be told never stops a publication: the run ends red, and the next one tells it. */
  async function tell(work: () => Promise<void>): Promise<void> {
    const told = await read(work)
    if (told.ok) return
    untold = true
    warn(`The Issue about failed publications cannot be written: ${told.why}`)
  }

  /** One Issue for the first failure; later ones say nothing until a publication has succeeded in between. */
  async function report(failure: Failure): Promise<void> {
    warn(`The publication of ${failure.source} failed. ${failure.words}`)
    await tell(() => write(failure))
  }

  async function write(failure: Failure): Promise<void> {
    const issue = await forge.openIssue()
    if (issue?.last?.state === 'failed') return
    const text = [
      note({ state: 'failed', source: failure.source, before: deployed }),
      '**The publication of the website failed.**',
      '',
      `- Commit: ${failure.source}${failure.sha ? ` (pushed to \`${SITE_BRANCH}\` as ${failure.sha})` : ''}`,
      `- Time: ${time()}`,
      '',
      failure.by === 'setting'
        ? failure.words
        : `${failure.by === 'github' ? 'GitHub' : 'Vercel'}'s words:\n\n${codeBlock(failure.words, 4000)}`,
      '',
      'The next merge and an hourly run try again. The publication that succeeds is noted here.'
    ].join('\n')
    if (issue) {
      await api('POST', `issues/${issue.number}/comments`, { body: text })
      return
    }
    try {
      await api('POST', 'labels', {
        name: ISSUE_LABEL,
        color: 'B60205',
        description: 'The website could not be published'
      })
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 422)) throw error
    }
    await api('POST', 'issues', {
      title: ISSUE_TITLE,
      labels: [ISSUE_LABEL],
      body: `${ISSUE_MARKER}\n${text}`
    })
  }

  async function noteSuccess(issue: FailureIssue, source: string): Promise<void> {
    await tell(() =>
      api('POST', `issues/${issue.number}/comments`, {
        body: `${note({ state: 'published', source })}\n**The website is published again**, with commit ${source}, ${time()}.`
      })
    )
  }

  // What was published last, and what came of it.
  const attempt = await read(forge.lastAttempt)
  const listed = await read(() => forge.shown(attempt.ok ? attempt.value : null))
  let shown = listed.ok && repo.has(listed.value.source) ? listed.value.source : null
  const deployed = listed.ok ? listed.value.deployed : undefined
  const contains = (source: string) => shown !== null && repo.has(source) && repo.isAncestor(source, shown)

  let failed: Failure | null = null
  // Unless the site shows that very commit: a publication of a commit it already shows can fail too.
  if (attempt.ok && attempt.value && attempt.value.sha !== deployed) {
    const last = attempt.value
    const came = await read(() => forge.outcome(last.sha))
    if (!came.ok) warn(`What came of the last publication cannot be read: ${came.why}`)
    else if (came.value?.published) shown ??= repo.has(last.source) ? last.source : null
    else failed = failureOf(last, came.value)
  }

  const issue = await read(forge.openIssue)
  if (!issue.ok) warn(`The Issue about failed publications cannot be read: ${issue.why}`)
  let owed = false
  if (issue.ok && issue.value?.last?.state === 'failed') {
    const { source, before } = issue.value.last
    // A publication succeeded only when the site shows another deployment than at the failure. A commit that is no
    // longer in the history counts as published with whatever the site shows.
    const since = contains(source) && (before === undefined || deployed !== before)
    if (!failed && shown !== null && (since || !repo.has(source))) await noteSuccess(issue.value, shown)
    else owed = true
  }
  if (failed) await report(failed)

  let why: string | null = null
  if (byHand) why = 'it was started by hand'
  else if (failed || owed) why = 'the last publication failed'
  else if (shown === null) {
    const cause = listed.ok ? `the commit ${listed.value.source} is not in the history` : listed.why
    if (merge) why = `what the site shows now cannot be told: ${cause}`
    else warn(`What the site shows now cannot be told: ${cause}`)
  } else if (shown !== head) {
    let judgement: Judgement
    try {
      judgement = judge(repo, shown, head)
    } catch (error) {
      judgement = { unknown: reason(error) }
    }
    if (judgement && 'publish' in judgement) why = judgement.publish
    else if (judgement && merge) why = `what the site is built from cannot be told: ${judgement.unknown}`
    else if (judgement) warn(`What the site is built from cannot be told: ${judgement.unknown}`)
  }
  if (why === null) {
    say('Nothing to publish.')
    return !untold
  }
  say(`Publishing ${head}: ${why}.`)

  const run = `${env.GITHUB_RUN_ID}.${env.GITHUB_RUN_ATTEMPT}`
  let sha: string
  try {
    sha = await freshCommit(api, {
      source: head,
      path: PUBLISHED_FILE,
      content: `Publication of ${head}, run ${run}\n`,
      message: [
        'Publication of the website',
        '',
        `Vinaya-Site-Source: ${head}`,
        // Makes the commit new when the same content is published again.
        `Vinaya-Site-Run: ${run}`
      ].join('\n')
    })
    try {
      await api('PATCH', `git/refs/heads/${SITE_BRANCH}`, { sha, force: true })
    } catch (error) {
      const missing =
        error instanceof ApiError &&
        (error.status === 404 || (error.status === 422 && error.message.includes('Reference does not exist')))
      if (!missing) throw error
      await api('POST', 'git/refs', { ref: `refs/heads/${SITE_BRANCH}`, sha })
    }
  } catch (error) {
    await report({ source: head, sha: null, by: 'github', words: reason(error) })
    return false
  }

  const pushed = { sha, source: head }
  const deadline = deps.now() + ASK_FOR_MS
  let asked: Read<Outcome | null>
  for (;;) {
    asked = await read(() => forge.outcome(sha))
    if ((asked.ok && asked.value !== null) || deps.now() >= deadline) break
    await deps.sleep(ASK_EVERY_MS)
  }

  // A read that got no answer says nothing about the publication; the next run asks again.
  if (!asked.ok) {
    warn(`What came of the publication of ${head} cannot be read: ${asked.why}`)
    return false
  }
  const came = asked.value
  if (!came?.published) {
    await report(failureOf(pushed, came))
    return false
  }
  say(`The website shows ${head}.`)
  await tell(async () => {
    const open = await forge.openIssue()
    if (open?.last?.state === 'failed') await noteSuccess(open, head)
  })
  return !untold
}

if (import.meta.main) {
  try {
    const done = await publish({
      env: process.env,
      fetch,
      sleep: (ms) => Bun.sleep(ms),
      now: Date.now,
      log: (line) => console.log(line),
      repo: gitRepo(process.cwd())
    })
    process.exitCode = done ? 0 : 1
  } catch (error) {
    console.log(`::error::${escaped(`The publication did not finish: ${reason(error)}`)}`)
    process.exitCode = 1
  }
}
