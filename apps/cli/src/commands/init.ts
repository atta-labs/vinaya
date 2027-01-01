// `vinaya init` + `vinaya init product` — the non-destructive installer.
//
// Contract: detect (git repo + gh auth) → build the typed op set
// → print what will be written (every line with `--diff`) → confirm (unless --yes) → apply forward, and
// record ownership into the `managed` manifest so `vinaya eject` can reverse
// it exactly. `--dry-run` prints the same and writes nothing. Nothing
// runs on package install (no postinstall); PATH is never touched; branch
// protection is printed, never applied.

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_VENDORS, type AgentVendor, isAgentVendor } from '@harness/kernel/adapters/agents/agent-vendors.js'
import {
  AUTO_APPROVE_NOTE,
  buildInitOps,
  CONFIG_PATH,
  type HookDir,
  holdsLogSdkSource,
  type InitContext,
  TRACKED_HOOK_DIR
} from '@harness/workflow/integration/artifacts.js'
import { detectVendoredVinaya } from '@harness/workflow/tools/self-host.js'
import {
  type ManagedManifest,
  readRepoCiSetup,
  readRepoCommitFormat,
  VinayaConfigSchema,
  allowBrokenSettings,
  brokenSettingsMessage,
  findBrokenSettings
} from '@harness/workflow/integration/config/compose.js'
import {
  type CommitFormat,
  commitLine,
  describeCommitFormat
} from '@harness/workflow/tools/task-contract/brief-validation'
import {
  checkGhAuth,
  customHooksPath,
  detectGitRepo,
  ghLabelGateway,
  type RepoInfo,
  resolveHookDir,
  setCoreHooksPath
} from '@harness/kernel/connectors/git/detect.js'
import {
  applyInstall,
  type LabelGateway,
  planInstall,
  renderInstallDiff,
  type InstallPlan
} from '@harness/kernel/gates/ops.js'
import { closeStdin, promptYesNoAnswer } from '@harness/kernel/effects/prompt.js'
import {
  applyConfigProjectEntry,
  applyRegistryRow,
  planConfigProjectEntry,
  planRegistryRow,
  renderConfigProjectEntryDiffLine,
  renderRegistryRowDiffLine
} from '@harness/workflow/artifacts/registry-write.js'
import type { BunCheck } from '../lib/require-bun.js'

export type InitDeps = {
  detectRepo: () => Promise<RepoInfo | null>
  checkGhAuth: () => Promise<boolean>
  labelGateway: (repoRoot: string) => LabelGateway
  hookDirFor: (repoRoot: string) => HookDir
  customHooksPath: (repoRoot: string) => Promise<string | null>
  setHooksPath: (repoRoot: string, dir: string) => Promise<void>
  /** `null` means nobody answered: the input ended without a line. */
  confirm: (question: string) => Promise<boolean | null>
  /** Whether there is a Bun and how old, and what to say of it. Omitted, nothing is said. */
  bun?: BunCheck | undefined
}

/** What to say after an install about the Bun on this host: that there is none, or that it is too old; else null. */
function noticeAboutBun(bun: BunCheck): string | null {
  const path = bun.find()
  if (path === null) return bun.missingNotice()
  const version = bun.version?.(path) ?? null
  return version === null ? null : (bun.oldNotice?.(version) ?? null)
}

function realDeps(bun?: BunCheck): InitDeps {
  return {
    bun,
    detectRepo: detectGitRepo,
    checkGhAuth,
    labelGateway: ghLabelGateway,
    hookDirFor: resolveHookDir,
    customHooksPath,
    setHooksPath: setCoreHooksPath,
    confirm: (q) => promptYesNoAnswer(q, false)
  }
}

type Flags = { dryRun: boolean; yes: boolean; diff: boolean }
function flags(args: string[]): Flags {
  return { dryRun: args.includes('--dry-run'), yes: args.includes('--yes'), diff: args.includes('--diff') }
}

/**
 * `--agents=<comma-list|all|none>` (default `all`) — which agent-native
 * emitters `vinaya init` writes. No interactive prompt: `init`
 * is scriptable/CI-safe today (spec D3's remoteless graceful-skip depends on
 * that), and prompting would break it. `upgrade`/`doctor` never take this
 * flag — they read the selection back from `managed.agents` instead (see
 * `lib/config.ts`'s `resolveAgentVendors`), so only `init` ever sets it.
 */
export function parseAgentsFlag(args: string[]): { ok: true; agents: Set<AgentVendor> } | { ok: false; error: string } {
  const arg = args.find((a) => a.startsWith('--agents='))
  if (!arg) return { ok: true, agents: new Set(AGENT_VENDORS) }
  const value = arg.slice('--agents='.length)
  if (value === 'all') return { ok: true, agents: new Set(AGENT_VENDORS) }
  if (value === 'none') return { ok: true, agents: new Set() }
  const parts = value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  const invalid = parts.filter((p) => !isAgentVendor(p))
  if (invalid.length > 0) {
    return {
      ok: false,
      error:
        `Error: --agents: unknown vendor(s) '${invalid.join("', '")}'. ` +
        `Valid values: ${AGENT_VENDORS.join(', ')}, all, none.`
    }
  }
  return { ok: true, agents: new Set(parts as AgentVendor[]) }
}

/** The notes of these groups are steps the person takes; every other note is something to know. */
const STEP_GROUPS = {
  trust: 'Review trust (printed, never applied)',
  protection: 'Branch protection (printed, never applied)'
}

/** What the plan writes, by path: the short form of `renderInstallDiff`. A refusal is always named. */
export function renderInstallSummary(plan: InstallPlan): string {
  const written: string[] = []
  const changed: string[] = []
  const refused: string[] = []
  let labels = 0
  let kept = 0
  for (const e of plan.entries) {
    if (e.kind === 'print') continue
    if (e.kind === 'create-label') labels += 1
    else if (e.kind === 'create-file') {
      if (e.action === 'create') written.push(e.op.path)
      else if (e.action === 'skip-owned') kept += 1
      else refused.push(`  ✖ REFUSE ${e.op.path} — foreign content exists at this path; not overwritten`)
    } else if (e.kind === 'managed-block') {
      if (e.action === 'skip-present') kept += 1
      else if (e.action === 'refuse-non-shell')
        refused.push(`  ✖ REFUSE ${e.op.path} — the existing hook is not a shell script`)
      else if (e.action === 'refuse-unclear') refused.push(`  ✖ REFUSE ${e.op.path} — unclear Vinaya marker lines`)
      else if (e.action === 'append' && e.replacement !== undefined)
        changed.push(`  ~ write the managed block in ${e.op.path} (project lines kept)`)
      else if (e.action === 'append')
        changed.push(`  ~ append managed block to ${e.op.path} (existing content untouched)`)
      else written.push(e.op.path)
    } else {
      const c = e.classification
      if (c.action === 'create') written.push(e.op.path)
      else if (c.action === 'merge')
        changed.push(`  ~ merge  hooks into ${e.op.path} (every other setting and hook kept)`)
      else if (c.action === 'unchanged') kept += 1
      else if (c.action === 'refuse') refused.push(`  ✖ REFUSE ${e.op.path} — ${c.message}`)
    }
  }
  const lines = written.map((path) => `  + ${path}`)
  lines.push(...changed)
  if (kept > 0) lines.push(`  = ${kept} already in place`)
  if (labels > 0) lines.push(`  + ${labels} labels on the code host (only the missing ones)`)
  lines.push(...refused)
  return `${lines.join('\n')}\n`
}

/** What a person adds by hand to a file of their own that `init` would not change, so their agent finds Vinaya. */
const POINTER_LINES: Record<string, string> = {
  'AGENTS.md': 'This repository is governed by Vinaya. Run `vinaya doctrine` and read the file it prints first.',
  'CLAUDE.md': '@AGENTS.md'
}

/** Text as one shell word that keeps every character: nothing inside single quotes is expanded. */
const quotedWord = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`

/**
 * The commit command a person is given, as the commit-msg hook will accept it. A project with a format of its own gets
 * a line made from its template; when no such line is accepted, the command carries no message and `writeItYourself`
 * says what the person's first line must follow.
 */
export function printedCommit(
  format: CommitFormat | null,
  summary: string
): { command: string; writeItYourself: string | null } {
  if (format === null) return { command: `git commit -m "Chore: ${summary}"`, writeItYourself: null }
  const line = commitLine(format, summary)
  if (line !== null) return { command: `git commit -m ${quotedWord(line)}`, writeItYourself: null }
  return {
    command: 'git commit',
    writeItYourself: `Write the first line of this commit yourself: it must follow ${describeCommitFormat(format)}.`
  }
}

/** What the person does after the install, in order, with the commit message the commit-msg hook accepts. */
export function renderNextSteps(
  plan: InstallPlan,
  branch: { current: string | null; base: string | null },
  format: CommitFormat | null
): string {
  const notes: string[] = []
  const trust: string[] = []
  const protection: string[] = []
  for (const e of plan.entries) {
    if (e.kind === 'print') {
      const { group, message } = e.op
      if (group === STEP_GROUPS.trust) trust.push(message)
      else if (group === STEP_GROUPS.protection) protection.push(message)
      else notes.push(message)
    } else if (e.kind === 'hook-merge' && ['create', 'merge'].includes(e.classification.action)) {
      if (e.op.notice !== undefined) notes.push(e.op.notice)
    } else if (e.kind === 'create-file' && e.action === 'refuse-foreign') {
      const line = POINTER_LINES[e.op.path]
      if (line !== undefined) notes.push(`Your ${e.op.path} was not changed. Add this line to it: ${line}`)
    }
  }
  // Only for the file this run creates: a configuration that was already there is left as it was.
  if (plan.entries.some((e) => e.kind === 'create-file' && e.op.path === CONFIG_PATH && e.action === 'create')) {
    notes.push(AUTO_APPROVE_NOTE)
  }
  // Each file by its path, never a whole folder: a folder can hold a file of the person's own that must not be staged.
  const paths = new Set<string>()
  for (const e of plan.entries) {
    if (e.kind === 'print' || e.kind === 'create-label') continue
    const refused =
      (e.kind === 'create-file' && e.action === 'refuse-foreign') ||
      (e.kind === 'hook-merge' && e.classification.action === 'refuse')
    if (refused && POINTER_LINES[e.op.path] === undefined) continue
    if (!e.op.path.startsWith('.git/')) paths.add(e.op.path)
  }
  const onOwnBranch = branch.current !== null && branch.base !== null && branch.current !== branch.base
  const commit = printedCommit(format, 'Install vinaya')
  // `--fill` alone takes the commit's line as the title, which keeps Vinaya's format and not the project's.
  const pullRequest = format === null ? 'gh pr create --fill' : 'gh pr create --title "Chore: Install vinaya" --fill'
  const convention =
    format === null
      ? [
          'Every commit message here is `Type: Description`, such as `Fix: Correct the total`.',
          'If your project has a commit format of its own, add it under `commits` in vinaya.config.json before you commit.'
        ]
      : [commit.writeItYourself ?? `Every commit message here follows ${describeCommitFormat(format)}.`]
  const steps = [
    ...trust,
    [
      onOwnBranch
        ? `Commit the install on this branch (\`${branch.current}\`) and open its pull request:`
        : 'Commit the install on a branch of its own and open its pull request:',
      '',
      ...(onOwnBranch ? [] : ['  git switch -c chore/install-vinaya']),
      `  git add ${[...paths].sort().join(' \\\n    ')}`,
      `  ${commit.command}`,
      '  git push -u origin HEAD',
      `  ${pullRequest}`,
      '',
      ...convention,
      'Merge that pull request before you turn branch protection on.'
    ].join('\n'),
    ...protection
  ]
  const indented = (text: string, pad: string): string =>
    text
      .split('\n')
      .map((line) => (line === '' ? line : `${pad}${line}`))
      .join('\n')
  return [
    ...(notes.length > 0 ? ['Good to know:', '', ...notes.map((n) => `${indented(n, '  ')}\n`)] : []),
    'What you do next, in order:',
    '',
    ...steps.map((step, i) => `${i + 1}. ${indented(step, '   ').trimStart()}\n`)
  ].join('\n')
}

/** The branch checked out and the default branch of `origin`; `null` for what git cannot say. */
function readBranches(repoRoot: string): { current: string | null; base: string | null } {
  const read = (args: string[]): string | null => {
    const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' })
    return result.status === 0 ? result.stdout.trim() || null : null
  }
  const head = read(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  const known = ['main', 'master'].find((name) => read(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]))
  return {
    current: read(['symbolic-ref', '--quiet', '--short', 'HEAD']),
    base: head?.replace(/^origin\//, '') ?? known ?? null
  }
}

/** A product name must be a safe slug — see `runInitProduct` for what that still guards. */
const PRODUCT_NAME_RE = /^[a-z0-9][a-z0-9-]*$/

/**
 * Read the manifest of a prior install directly from `<repoRoot>/
 * vinaya.config.json` — NOT via the cwd-walking loadConfig(), which would find
 * an ancestor repo's config when init runs against a nested fixture path.
 */
function readManifest(repoRoot: string): ManagedManifest | null {
  const p = join(repoRoot, CONFIG_PATH)
  if (!existsSync(p)) return null
  try {
    return VinayaConfigSchema.parse(JSON.parse(readFileSync(p, 'utf-8'))).managed ?? null
  } catch {
    return null
  }
}

/** Write vinaya.config.json's seed with the ownership manifest injected. */
function writeManifest(repoRoot: string, manifest: ManagedManifest): void {
  const configAbs = join(repoRoot, CONFIG_PATH)
  const seed = JSON.parse(readFileSync(configAbs, 'utf-8'))
  writeFileSync(configAbs, `${JSON.stringify({ ...seed, managed: manifest }, null, 2)}\n`, 'utf-8')
}

// ---------------------------------------------------------------------------
// vinaya init
// ---------------------------------------------------------------------------
export async function runInit(args: string[], deps: InitDeps): Promise<number> {
  const { dryRun, yes, diff } = flags(args)

  const agentsFlag = parseAgentsFlag(args)
  if (!agentsFlag.ok) {
    console.error(agentsFlag.error)
    return 2
  }

  const repo = await deps.detectRepo()
  if (!repo) {
    console.error('Error: not a git repository. Run `vinaya init` from inside your repo.')
    return 1
  }

  // Install repairs around a broken machine-wide or own file. A broken team file holds the install's own record and
  // the values the generated files take, so nothing is written from it.
  const teamFile = join(repo.repoRoot, CONFIG_PATH)
  const broken = findBrokenSettings(repo.repoRoot).find((found) => found.path === teamFile)
  if (broken) {
    console.error(`Error: ${brokenSettingsMessage(broken)}`)
    return 1
  }

  // A non-standard core.hooksPath is the one hook shape we refuse to guess at
  // (Section 10 stop condition — do not invent a hook manager).
  const custom = await deps.customHooksPath(repo.repoRoot)
  if (custom) {
    console.error(`Error: this repo routes git hooks through a custom core.hooksPath (${custom}).`)
    console.error(
      'Vinaya will not guess at a non-standard hook layout. Set core.hooksPath to .husky or unset it, then re-run.'
    )
    return 1
  }

  // No `origin` remote (or it isn't a GitHub URL) — `detectGitRepo` already
  // tried and left owner/repo blank. Labels are the only op that reaches the
  // forge, so a remoteless repo can install everything else; warn and skip
  // label creation (and the gh-auth requirement it exists for) instead of
  // crashing mid-run on the first `gh label create` (spec D3).
  const noRemote = !repo.owner || !repo.repo
  if (noRemote) {
    console.warn(
      'Warning: no `origin` remote (or it is not a GitHub URL) — skipping label creation. ' +
        'Re-run `vinaya init` after adding a GitHub remote to create the recommended labels.'
    )
  }

  // gh auth is required to create labels; a real install needs it. A dry run
  // shows the plan without touching the forge, and a remoteless repo has no
  // labels to create, so neither needs it.
  if (!dryRun && !noRemote) {
    const authed = await deps.checkGhAuth()
    if (!authed) {
      console.error('Error: GitHub CLI is not authenticated. Run `gh auth login` first (or use --dry-run to preview).')
      return 1
    }
  }

  const ctx: InitContext = {
    owner: repo.owner,
    repo: repo.repo,
    hookDir: deps.hookDirFor(repo.repoRoot),
    selfHost: detectVendoredVinaya(repo.repoRoot),
    holdsLogSdkSource: holdsLogSdkSource(repo.repoRoot),
    ciSetup: readRepoCiSetup(repo.repoRoot),
    agents: agentsFlag.agents
  }
  const allOps = buildInitOps(ctx)
  const ops = noRemote ? allOps.filter((op) => op.kind !== 'create-label') : allOps
  const installed = readManifest(repo.repoRoot)
  const owned = new Set(installed?.files ?? [])
  const plan = planInstall(ops, repo.repoRoot, owned)

  const refusedHooks = plan.entries.flatMap((e) => {
    if (e.kind !== 'managed-block') return []
    if (e.action === 'refuse-non-shell') return [`${e.op.path} is not a shell script.`]
    if (e.action === 'refuse-unclear')
      return [`${e.op.path} has unclear Vinaya marker lines — remove the extra marker lines by hand.`]
    return []
  })
  if (refusedHooks.length > 0) {
    for (const refusal of refusedHooks) {
      process.stderr.write(`vinaya init: ${refusal}\n`)
    }
    process.stderr.write('Nothing was written.\n')
    return 1
  }

  if (diff) {
    process.stdout.write('vinaya init — the full diff of every intended change:\n\n')
    process.stdout.write(`${renderInstallDiff(plan)}\n`)
  } else {
    process.stdout.write('vinaya init — what it will write (every line of it: `vinaya init --dry-run --diff`):\n\n')
    process.stdout.write(`${renderInstallSummary(plan)}\n`)
  }

  if (dryRun) {
    process.stdout.write(renderNextSteps(plan, readBranches(repo.repoRoot), readRepoCommitFormat(repo.repoRoot)))
    process.stdout.write('\n--dry-run: nothing was written.\n')
    return 0
  }

  if (!yes) {
    const ok = await deps.confirm('Install these changes?')
    if (ok === null) {
      process.stderr.write(
        '\nNobody answered the question, so nothing was written. `--yes` runs it without the question.\n'
      )
      return 1
    }
    if (!ok) {
      process.stdout.write('Aborted. Nothing was written.\n')
      return 0
    }
  }

  // Persist the files+blocks manifest as soon as they are on disk (before the
  // network-bound label creation), so a label-create failure can never orphan
  // the written files with no ownership record. `agents` — the --agents
  // selection itself, not a derived file list — rides along on both writes
  // so a label-create failure can't leave it half-recorded either.
  const selectedAgents = [...ctx.agents].sort()
  const manifest = await applyInstall(plan, repo.repoRoot, deps.labelGateway(repo.repoRoot), (m) =>
    writeManifest(repo.repoRoot, { ...m, agents: selectedAgents })
  )
  writeManifest(repo.repoRoot, { ...manifest, agents: selectedAgents })

  // Tracked-hook installs are armed here, AFTER the hooks are on disk: the
  // config routes git at the tracked directory, so setting it first would
  // open a window where hooks are routed at nothing. The shared (non
  // --worktree) config covers every linked worktree of this clone; each
  // FRESH clone re-runs this one line (doctor names it until it has been run).
  if (ctx.hookDir === TRACKED_HOOK_DIR) {
    await deps.setHooksPath(repo.repoRoot, TRACKED_HOOK_DIR)
  }

  process.stdout.write('\nVinaya installed.\n\n')
  process.stdout.write(renderNextSteps(plan, readBranches(repo.repoRoot), readRepoCommitFormat(repo.repoRoot)))
  const bunNotice = deps.bun ? noticeAboutBun(deps.bun) : null
  if (bunNotice !== null) process.stdout.write(`${bunNotice}\n`)
  return 0
}

// ---------------------------------------------------------------------------
// vinaya init product <name>
// ---------------------------------------------------------------------------
/** `--path <value>` — the product's home folder, declared not derived (matches the project registry's own doctrine). Defaults to repo root. */
function pathFlag(args: string[]): string {
  const i = args.indexOf('--path')
  return i !== -1 && args[i + 1] ? (args[i + 1] as string) : '.'
}

/**
 * Unlike `name` (checked against the strict `PRODUCT_NAME_RE` slug before
 * use), `--path` is written raw into a `.vinaya/projects.md` markdown table
 * row (`registry-write.ts`'s `rowLine`) — a `|` or newline in it would
 * corrupt the table or splice in an extra fake row. Not a trust-boundary
 * issue (local CLI, input from the person running it, same trust level as
 * hand-editing the file), but cheap to reject outright.
 *
 * A backtick is a different failure from the pipe/newline pair above: it
 * doesn't corrupt the table, it corrupts the *value*. The registry writes
 * paths inside a backtick-wrapped code span, and `parseRegistry`
 * (the task contract's `parse-registry.ts`) strips backticks from every
 * cell on read — that's the registry's own convention, not a bug in the
 * parser. A declared path containing a literal backtick is therefore
 * written verbatim and read back as a different path, silently, with
 * nothing reporting the difference. Refusing it here keeps
 * every accepted path round-trip-safe without touching the parser or its
 * stripping convention.
 */
const PATH_INJECTION_RE = /[|`\r\n]/
function validPathFlag(path: string): boolean {
  return !PATH_INJECTION_RE.test(path)
}

export async function runInitProduct(args: string[], deps: InitDeps): Promise<number> {
  const { dryRun, yes } = flags(args)
  const name = args.filter((a) => !a.startsWith('--'))[0]
  if (!name) {
    console.error('Usage: vinaya init product <name> [--path <path>]')
    return 2
  }
  const productPath = pathFlag(args)
  if (!validPathFlag(productPath)) {
    console.error(
      "Error: --path must not contain '|', a backtick, or a newline (it is written into a markdown table row and must round-trip verbatim)."
    )
    return 2
  }
  const specsPath = productPath === '.' ? 'specs/' : `${productPath}/specs/`
  // Strict slug. The two things this used to guard — a
  // `governance/products/<name>/` path segment and a manifest record — are
  // both gone: the governance scaffold was cut by the minimal-manifest
  // re-ruling, and this command no longer writes the manifest at all (#72).
  // Strict because the name is written verbatim into a markdown table cell
  // and every downstream consumer compares it literally. Which characters
  // break which parser is the parsers' own business — `list-tasks.ts`'s
  // `projectsFromBody` docstring documents where they deliberately disagree.
  if (!PRODUCT_NAME_RE.test(name)) {
    console.error(
      `Error: invalid product name '${name}'. Use a lower-case slug: letters, digits, and hyphens (e.g. mobile, web-app).`
    )
    return 2
  }

  const repo = await deps.detectRepo()
  if (!repo) {
    console.error('Error: not a git repository. Run `vinaya init product` from inside your repo.')
    return 1
  }

  // `init product` extends an already-initialized repo. `vinaya.config.json`
  // in the ownership manifest is the marker that init has run (the governance/
  // projects registry that used to serve as the marker is cut — minimal
  // manifest re-ruling).
  const existing = readManifest(repo.repoRoot)
  if (!existing?.files.includes(CONFIG_PATH)) {
    console.error('Error: this repo is not Vinaya-initialized yet. Run `vinaya init` first.')
    return 1
  }

  // `init product` reaches no forge at all. Its one forge op used to be a
  // `project:<name>` label; that label is gone (#72) because project is a
  // FIELD, not a label — the `project:*` family was retired outright, and a
  // task's project is read from the Issue body's `**Project:**` field.
  // Creating a label nothing reads made `init product` require a GitHub
  // remote to do a job that is a pure local write. It no longer does: no
  // remote, no `gh`, no credentials.
  const registryPlan = planRegistryRow(repo.repoRoot, name, productPath, specsPath)
  const configPlan = planConfigProjectEntry(repo.repoRoot, { name, path: productPath })

  process.stdout.write(`vinaya init product ${name} — the full diff:\n\n`)
  process.stdout.write('── Project registry ─────────────────────────────\n')
  process.stdout.write(`${renderRegistryRowDiffLine(registryPlan)}\n\n`)
  process.stdout.write('── Config ────────────────────────────────────────\n')
  process.stdout.write(`${renderConfigProjectEntryDiffLine(configPlan)}\n\n`)

  if (dryRun) {
    process.stdout.write('--dry-run: nothing was written.\n')
    return 0
  }

  if (!yes) {
    const ok = await deps.confirm(`Scaffold governed product area '${name}'?`)
    if (ok === null) {
      process.stderr.write(
        '\nNobody answered the question, so nothing was written. `--yes` runs it without the question.\n'
      )
      return 1
    }
    if (!ok) {
      process.stdout.write('Aborted. Nothing was written.\n')
      return 0
    }
  }

  applyRegistryRow(repo.repoRoot, registryPlan, name, productPath, specsPath)
  applyConfigProjectEntry(repo.repoRoot, configPlan)
  // No manifest write: this command now creates nothing vinaya owns. The
  // registry row and the config `projects` entry are both adopter-declared
  // data, deliberately outside the manifest (so `eject` never reverses
  // either), and there is no longer a label to record.

  process.stdout.write(`\nGoverned product area '${name}' scaffolded.\n`)
  return 0
}

export async function initCommand(args: string[], bun: BunCheck): Promise<void> {
  allowBrokenSettings()
  // Released once, after the last question, or the open input keeps the process alive.
  process.exit(await runInit(args, realDeps(bun)).finally(closeStdin))
}

export async function initProductCommand(args: string[]): Promise<void> {
  process.exit(await runInitProduct(args, realDeps()).finally(closeStdin))
}

import type { SurfaceExemption } from '@harness/workflow/tools/pr-report/surface-exemption'

export const SURFACE_EXEMPTIONS: Record<string, SurfaceExemption> = {
  init: { date: '2026-09-05', callsToday: 14, retiresVia: 'sharedCommandShell' },
  'init product': { date: '2026-09-05', callsToday: 7, retiresVia: 'sharedCommandShell' }
}
