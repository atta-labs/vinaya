/**
 * The Harbor task converter: turns every case of the four layer-`G` role
 * suites into one Harbor task folder, `<out>/<suite>/<case id>/`, so each
 * suite folder is one Harbor dataset that `harbor run` evaluates with the
 * `vinaya` agent (`vinaya_harbor_agent.py`).
 *
 * A folder holds:
 *
 *  - `task.toml` — the Harbor version, the suite, the Vinaya renderer version
 *    and the network policy of each phase;
 *  - `instruction.md` — the case's neutral task statement, its `taskStatement`
 *    in either split;
 *  - `environment/` — the image: the case repository at `/app` at its real
 *    base commit, with every evaluation case file and every held-out file left
 *    out of its working tree and object store, and `case.json`, the neutral
 *    case with what the run needs from the layer-`P` case of the same id;
 *    with `--archive`, also the Vinaya CLI archive, which the image unpacks at
 *    `/opt/vinaya` and installs the workspace dependencies of at build, then
 *    closes to the agent (`agent-launcher.sh`, `check-closed-home.sh`);
 *  - `tests/` — the verifier: `test.sh`, the bundled `grade.js`, the grading
 *    spec and the hidden test files;
 *  - `solution/` — the oracle: `solve.sh`, the bundled `oracle.js` and the
 *    reference outcome.
 *
 * Hidden tests and the reference outcome are written only under `tests/` and
 * `solution/`, which the role never sees. The folders are derived, byte for
 * byte, from committed files, and are written only under `--out`, never into
 * the repository. Held-out cases convert only with an approval naming a
 * pinned held-out digest, and the converter then prints only case ids and
 * counts.
 *
 * With `--missed-bugs` it writes instead only the missed-bug review set
 * (`suites/missed-bugs.ts`), as code-reviewer tasks in a dataset folder of
 * their own, `<out>/missed-bugs/<case id>/`.
 */

import { installProcess } from '@harness/kernel/dev-process-socket/contract/install-process'
import { vinayaProcessIntegration } from '../integration/process/process-integration'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  type DeveloperCapabilityCase,
  loadCaseFile as loadDeveloperCaseFile,
  loadHeldOutCases as loadDeveloperHeldOut
} from '../executing/developer/evals/developer-capability-suite'
import {
  DERIVED_FILE_DIGESTS,
  DerivedFileRefused,
  developmentCases,
  type GenericSuiteKey,
  heldOutCases,
  type ReadBytes,
  referenceEntry
} from './suites/generic-suites'
import { loadMissedBugs, MISSED_BUGS_DATASET, type MissedBugAnswer, missedBugCounterpart } from './suites/missed-bugs'
import { GENERIC_SUITE_IDS, SEEDED_COMMIT_IDENTITY } from './suites/recut-generic-cases'
import {
  loadDevelopment as loadReviewerDevelopment,
  loadHeldOut as loadReviewerHeldOut,
  type ReviewCase
} from '../executing/evals/reviewer-quality-suite'
import {
  loadCaseFile as loadCitationCaseFile,
  loadHeldOutCases as loadCitationHeldOut,
  type SourceCitationCase
} from '../executing/evals/source-citation-suite'
import type { ReviewerRole } from '../executing/code-reviewer/review-result'
import type { Quarantine } from '@harness/kernel/evals/contracts'
import type { GradingSpec, OracleSpec } from './harbor-grade'
import { checkedQuarantine, HarborResultsRefused, QUARANTINE_METADATA } from './harbor-results'
import { HARBOR_TRIAL_ADAPTERS, type HarborCaseFile, type HarborCounterpart } from './harbor-trial'
import type { NeutralCase } from '@harness/kernel/evals/neutral-case'
import { GRADING_CODEX_PACKAGE, type StepOneRunSuite } from './step-one'
import { renderCase, VINAYA_RENDERER_VERSION } from './vinaya-renderer'

/** The Harbor release the task folders are written for. */
export const HARBOR_VERSION = '0.24.0'

/** The images and the Claude Code release every task image is built from. */
export const BUN_IMAGE = 'oven/bun:1.4.2'
export const NODE_IMAGE = 'node:22-bookworm'
export const CLAUDE_CODE_PACKAGE = '@anthropic-ai/claude-code@2.1.300'

/**
 * The directory of its own that holds the `claude` link, first on `PATH`: a
 * test that drops every `PATH` directory holding `claude`, `codex` or `gemini`
 * still finds `bun` and `node` in `/usr/local/bin`.
 */
export const CLAUDE_BIN_DIRECTORY = '/opt/claude/bin'

/** The image's non-root user, which the role, the verifier and the oracle run as, and its home. */
export const TASK_USER = 'tester'
export const TASK_USER_ID = 1001
export const TASK_USER_HOME = `/home/${TASK_USER}`

/**
 * The only host a Claude Code agent phase reaches: the Anthropic API its
 * subscription inference calls. The token is given, so no login host is
 * needed, and Claude Code's other traffic is switched off.
 */
export const AGENT_ALLOWED_HOSTS = ['api.anthropic.com'] as const
export const CODEX_ALLOWED_HOSTS = ['api.openai.com', 'chatgpt.com'] as const
export type HarborAdapter = (typeof HARBOR_TRIAL_ADAPTERS)[number]

function checkedAdapter(adapter: string): HarborAdapter {
  if (!(HARBOR_TRIAL_ADAPTERS as readonly string[]).includes(adapter))
    throw new HarborTasksRefused(`adapter ${adapter} is not one of ${HARBOR_TRIAL_ADAPTERS.join(', ')}`)
  return adapter as HarborAdapter
}

/** The repository root, which the converter reads cases, blobs and the archive from. */
export const REPOSITORY_ROOT = join(import.meta.dir, '../../../..')

/** The folders whose JSON files are evaluation case files: each role's cases, the shared ones, and the generic ones. */
const CASE_FOLDERS = [
  'harness/processes/vinaya-strict/executing/developer/evals',
  'harness/processes/vinaya-strict/executing/code-reviewer/evals',
  'harness/processes/vinaya-strict/executing/security-reviewer/evals',
  'harness/processes/vinaya-strict/executing/evals',
  'harness/processes/vinaya-strict/evals/suites',
  'harness/kernel/evals/suites',
  'harness/kernel/evals/suites/change',
  'harness/kernel/evals/suites/review',
  'harness/kernel/evals/suites/citation',
  'harness/kernel/evals/suites/whole-loop'
] as const

/**
 * The paths no task image and no Vinaya archive holds: every evaluation case
 * file, among them the files carrying hidden tests and reference patches, and
 * every held-out file anywhere, as a non-cone sparse-checkout pattern list (a
 * cone pattern cannot leave out a file pattern) and as git pathspecs.
 */
export const SPARSE_CHECKOUT_PATTERNS = [
  '/*',
  ...CASE_FOLDERS.map((folder) => `!/${folder}/*.json`),
  '!*held-out*.json'
] as const
export const EXCLUDED_PATHSPECS = [
  ...CASE_FOLDERS.map((folder) => `:(exclude,glob)${folder}/*.json`),
  ':(exclude,glob)**/*held-out*.json'
] as const

/** Whether a repository path is one no task image and no Vinaya archive holds. */
export function isExcludedPath(path: string): boolean {
  const name = path.split('/').at(-1) ?? ''
  return (
    CASE_FOLDERS.some((folder) => path === `${folder}/${name}` && name.endsWith('.json')) ||
    /held-out.*\.json$/.test(name)
  )
}

/** The suites converted, in order, by their key in the layer-`G` suite table. */
export const HARBOR_SUITE_KEYS: readonly GenericSuiteKey[] = [
  'developer',
  'codeReviewer',
  'securityReviewer',
  'sourceCitation'
]

/** A suite's name, as its Harbor dataset folder and step one name it. */
export const suiteName = (key: GenericSuiteKey) => GENERIC_SUITE_IDS[key].split('@')[0] as StepOneRunSuite

/** The reviewer of each review suite. */
const REVIEWER_OF: Partial<Record<GenericSuiteKey, ReviewerRole>> = {
  codeReviewer: 'code-reviewer',
  securityReviewer: 'security-reviewer'
}

export class HarborTasksRefused extends Error {}

// ── Deterministic output ────────────────────────────────────────────────────

/** One file of a task folder: its bytes and its mode. */
export interface TaskFile {
  content: string | Uint8Array
  mode: 0o644 | 0o755
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])])
    )
  }
  return value
}

/** JSON with every object's keys sorted, two-space indented, ending in a newline. */
export const stableJson = (value: unknown) => `${JSON.stringify(sortKeys(value), null, 2)}\n`

const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

const tomlString = (value: string) => JSON.stringify(value)

/** Writes a task folder's files in path order, each with its fixed mode. */
export function writeTaskFolder(directory: string, files: ReadonlyMap<string, TaskFile>): void {
  rmSync(directory, { recursive: true, force: true })
  for (const path of [...files.keys()].sort()) {
    const file = files.get(path) as TaskFile
    const target = join(directory, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, file.content)
    chmodSync(target, file.mode)
  }
}

// ── Repository reads ────────────────────────────────────────────────────────

function repositoryGit(args: readonly string[]): Buffer {
  const run = spawnSync('git', [...args], { cwd: REPOSITORY_ROOT, maxBuffer: 1024 * 1024 * 1024 })
  if (run.status !== 0) throw new Error(`git ${args[0]} failed: ${run.stderr?.toString('utf8').trim()}`)
  return run.stdout
}

const blob = (id: string) => repositoryGit(['cat-file', 'blob', id])

/**
 * The mode each of `paths` is written with, from its git file mode at
 * `commit`: `0o755` for an executable file (`100755`), `0o644` otherwise.
 */
export function gitFileModes(commit: string, paths: readonly string[]): Map<string, TaskFile['mode']> {
  const modes = new Map<string, TaskFile['mode']>(paths.map((path) => [path, 0o644]))
  if (paths.length === 0) return modes
  const listing = repositoryGit(['ls-tree', '-z', commit, '--', ...paths]).toString('utf8')
  for (const entry of listing.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t')
    const path = entry.slice(tab + 1)
    if (modes.has(path) && entry.startsWith('100755 ')) modes.set(path, 0o755)
  }
  return modes
}

/**
 * Writes the Vinaya CLI at the evaluated commit, `HEAD`, as a tar archive,
 * leaving out every evaluation case file and every held-out file: the run in
 * the container reads its case only from the case file. `withheld` names further
 * files and folders to leave out.
 */
export function writeArchive(path: string, withheld: readonly string[] = []): void {
  const more = withheld.map((name) => `:(exclude,literal)${name}`)
  repositoryGit(['archive', '--format=tar', `--output=${path}`, 'HEAD', '--', '.', ...EXCLUDED_PATHSPECS, ...more])
}

/** The published evaluation content, which describes cases and their answers in its own words. */
export const PUBLISHED_EVALS_CONTENT = 'apps/vinaya-portal/src/content/evals'

/**
 * What the Vinaya archive of the missed-bug set also leaves out: the published
 * evaluation content, and every file at `HEAD` whose name or bytes hold the
 * id, or its seven-character short form, of a commit that fixed a case's defect.
 */
export function missedBugWithheldPaths(answers: Iterable<MissedBugAnswer>): string[] {
  const pattern = [...answers].flatMap((answer) => ('fix' in answer ? [answer.fix.slice(0, 7)] : [])).join('|')
  const matched = new RegExp(pattern)
  const named = repositoryGit(['ls-tree', '-r', '-z', '--name-only', 'HEAD'])
    .toString('utf8')
    .split('\0')
    .filter((path) => matched.test(path))
  // `git grep` exits 1 when nothing matches.
  const grep = spawnSync('git', ['grep', '-l', '-z', '-E', '-e', pattern, 'HEAD'], {
    cwd: REPOSITORY_ROOT,
    maxBuffer: 1024 * 1024 * 1024
  })
  if (grep.status !== 0 && grep.status !== 1)
    throw new Error(`git grep failed: ${grep.stderr?.toString('utf8').trim()}`)
  const holding = grep.stdout
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((entry) => entry.slice(entry.indexOf(':') + 1))
  const files = [...new Set([...named, ...holding])].filter((path) => !path.startsWith(`${PUBLISHED_EVALS_CONTENT}/`))
  return [PUBLISHED_EVALS_CONTENT, ...files.sort()]
}

// ── The bundled grade and oracle script ─────────────────────────────────────

const RENDERER_SOURCES_READ =
  "MAPPING_SOURCE_PATHS.map((path) => [path, readFileSync(join(REPOSITORY_ROOT, path), 'utf8')])"
const RENDERER_VERSION_COMPUTED =
  'export const VINAYA_RENDERER_VERSION = rendererVersionOf(MAPPING_TABLES, MAPPING_LOGIC, MAPPING_SOURCES)'

/**
 * The renderer's source as the bundle carries it: the version computed in
 * this process from the mapping sources becomes a literal, and the mapping
 * sources are not read, so the bundle never reads a repository file and its
 * records are never refused as stale.
 */
export function inlineRendererVersion(source: string, version: string = VINAYA_RENDERER_VERSION): string {
  for (const expected of [RENDERER_SOURCES_READ, RENDERER_VERSION_COMPUTED]) {
    if (!source.includes(expected)) throw new Error(`the renderer no longer contains: ${expected}`)
  }
  return source
    .replace(RENDERER_SOURCES_READ, '[]')
    .replace(RENDERER_VERSION_COMPUTED, `export const VINAYA_RENDERER_VERSION = ${JSON.stringify(version)}`)
}

/** Bundles `harbor-grade.ts` into one script that runs under Bun with no repository beside it. */
export async function bundleGradeScript(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, 'harbor-grade.ts')],
    target: 'bun',
    format: 'esm',
    plugins: [
      {
        name: 'inline-vinaya-renderer-version',
        setup(build) {
          build.onLoad({ filter: /[\\/]evals[\\/]vinaya-renderer\.ts$/ }, ({ path }) => ({
            contents: inlineRendererVersion(readFileSync(path, 'utf8')),
            loader: 'ts'
          }))
        }
      }
    ]
  })
  const [output] = built.outputs
  if (!built.success || output === undefined) {
    throw new Error(`the grade script did not bundle: ${built.logs.map(String).join('; ')}`)
  }
  return output.text()
}

// ── Task folder contents ────────────────────────────────────────────────────

/** The repository a case is cloned from at image build. */
export type RepositoryUrl = (repository: string) => string
export const GITHUB_REPOSITORY_URL: RepositoryUrl = (repository) => `https://github.com/${repository}.git`

/**
 * The clone script: a partial clone of the base commit with its full commit
 * history and no blob fetched up front, checked out through a non-cone sparse checkout that leaves
 * the excluded paths out, so their blobs are never fetched; then the install
 * command `PREPARE_INSTALL` names, when it names one, while the remote still
 * exists; then the remote removed, so no blob can be fetched later. A review case whose head commit the repository holds fetches it too,
 * and checks it out once so its blobs are present for the review step; the
 * script always ends with `HEAD` at the base commit.
 */
export const PREPARE_REPOSITORY_SCRIPT = `#!/bin/sh
# The case repository at its base commit, with every evaluation case file and
# every held-out file absent from its working tree and its object store.
# Usage: prepare-repository.sh <repository url> <tree> <base commit> [<head commit>]
set -eu
url=$1
tree=$2
base=$3
head=\${4:-}
install=\${PREPARE_INSTALL:-}
git init --quiet --initial-branch=task "$tree"
cd "$tree"
git remote add origin "$url"
git config core.sparseCheckout true
git config core.sparseCheckoutCone false
mkdir -p .git/info
printf '%s\\n' ${SPARSE_CHECKOUT_PATTERNS.map(shellQuote).join(' ')} > .git/info/sparse-checkout
git fetch --quiet --filter=blob:none origin "$base"
if [ -n "$head" ]; then
  git fetch --quiet --depth 1 --filter=blob:none origin "$head"
  git checkout --quiet --detach "$head"
fi
git checkout --quiet -B task "$base"
test "$(git rev-parse HEAD)" = "$base"
if [ -n "$install" ]; then
  $install
fi
git remote remove origin
rm -f .git/FETCH_HEAD
`

/**
 * The review step: commits the change under review as `HEAD` — the head
 * commit itself when the clone fetched it, otherwise the case's inline patch
 * applied to the base with `git apply --unidiff-zero` and committed with the
 * fixed seeded identity, which reproduces the head commit's id.
 */
export const COMMIT_REVIEW_SCRIPT = `#!/bin/sh
# Commits the change under review as HEAD and refuses any other head.
# Usage: commit-review.sh <tree> <case file> <head commit> <commit message>
set -eu
tree=$1
case_file=$2
head=$3
message=$4
export GIT_NO_LAZY_FETCH=1
cd "$tree"
if git cat-file -e "$head^{commit}" 2>/dev/null; then
  git checkout --quiet -B task "$head"
else
  git update-index -q --refresh >/dev/null || true
  node -e 'process.stdout.write(require(process.argv[1]).counterpart.patch.unified)' "$case_file" \\
    | git apply --index --unidiff-zero -
  written=$(git write-tree --missing-ok)
  commit=$(GIT_AUTHOR_NAME=${shellQuote(SEEDED_COMMIT_IDENTITY.name)} GIT_AUTHOR_EMAIL=${shellQuote(SEEDED_COMMIT_IDENTITY.email)} \\
    GIT_AUTHOR_DATE=${shellQuote(SEEDED_COMMIT_IDENTITY.date)} GIT_COMMITTER_NAME=${shellQuote(SEEDED_COMMIT_IDENTITY.name)} \\
    GIT_COMMITTER_EMAIL=${shellQuote(SEEDED_COMMIT_IDENTITY.email)} GIT_COMMITTER_DATE=${shellQuote(SEEDED_COMMIT_IDENTITY.date)} \\
    git commit-tree "$written" -p HEAD -m "$message")
  git update-ref refs/heads/task "$commit"
fi
test "$(git rev-parse HEAD)" = "$head"
`

/**
 * The verifier: measures and grades the trial with the bundled script, and
 * always leaves a reward. Harbor writes the script's standard output to
 * `/logs/verifier/test-stdout.txt`; the grading script prints each hidden-test
 * runner's output there, its standard error joined to it, and also keeps the
 * runners' output and test reports in files of its own in `/logs/verifier`
 * (`HIDDEN_TEST_STDOUT_FILE`, `HIDDEN_TEST_STDERR_FILE`, `HIDDEN_TEST_REPORT_FILE`
 * in `harbor-grade.ts`).
 */
export const TEST_SCRIPT = `#!/bin/sh
# Measures the trial in the container and grades it with the generic graders.
set -u
mkdir -p /logs/verifier
bun /tests/grade.js grade --tests /tests --app /app --agent /logs/agent --out /logs/verifier 2>&1
if [ ! -s /logs/verifier/reward.txt ]; then
  printf 0 > /logs/verifier/reward.txt
fi
exit 0
`

/**
 * The workspace install a case image runs in `/app`. Only a `change` case
 * installs: its verifier runs the hidden tests with vitest from
 * `/app/node_modules` and has no network. A `review` or `answer` case runs no
 * hidden test and its role runs no repository code, so its image installs
 * nothing.
 */
export const CHANGE_CASE_INSTALL = 'bun install --frozen-lockfile'

/** The agent phase's limit in a task's `[agent]` table: Harbor cancels the agent's run when it is reached. */
export const AGENT_TIMEOUT_SEC = 3600

/** How long before Harbor's agent limit a trial stops its role, so it still writes its record and usage. */
export const TRIAL_TIMEOUT_MARGIN_SEC = 300

/**
 * The trial's own time limit, written into the task's `[environment.env]` as
 * `VINAYA_TRIAL_TIMEOUT_SEC`, which the `vinaya` agent's run command passes
 * to the trial as `--timeout-sec`. Harbor hands an installed agent no timeout,
 * so the task carries it. A run started with an agent-timeout multiplier
 * raises Harbor's limit but not this one.
 */
export const TRIAL_TIMEOUT_SEC = AGENT_TIMEOUT_SEC - TRIAL_TIMEOUT_MARGIN_SEC

/** The task environment variable the trial's time limit travels in. */
export const TRIAL_TIMEOUT_ENV = 'VINAYA_TRIAL_TIMEOUT_SEC'

/** Where a task image unpacks the Vinaya CLI archive and installs its workspace dependencies. */
export const VINAYA_HOME = '/opt/vinaya'
/** The Vinaya CLI archive's file name in a task's `environment/` folder. */
export const ARCHIVE_FILE = 'vinaya.tar'
/**
 * Where a task image records the SHA-256 of the archive it installed. The
 * `vinaya` agent's install step refuses an archive whose digest differs, and
 * refuses an image with no such file, one converted without `--archive`.
 */
export const ARCHIVE_DIGEST_PATH = '/harbor/vinaya-archive.sha256'

/**
 * The image-build step that installs the Vinaya CLI: unpacks the archive at
 * `/opt/vinaya`, installs its workspace dependencies with the frozen lockfile
 * while the build still has the public network, and records the archive's
 * digest. The agent's install step, which Harbor times, then runs no network step.
 */
export function vinayaInstallStep(): string {
  const archive = `/harbor/${ARCHIVE_FILE}`
  return [
    `mkdir -p ${VINAYA_HOME}`,
    `tar -xf ${archive} -C ${VINAYA_HOME}`,
    `(cd ${VINAYA_HOME} && ${CHANGE_CASE_INSTALL})`,
    `sha256sum ${archive} | cut -d ' ' -f 1 > ${ARCHIVE_DIGEST_PATH}`,
    `rm ${archive}`
  ].join(' && ')
}

/**
 * The image-build step that installs Claude Code: the global install's
 * `/usr/local/bin/claude` removed, and `claude` linked in a directory of its
 * own to the installed package's `bin/claude.exe`.
 */
export function claudeInstallStep(): string {
  const packageName = CLAUDE_CODE_PACKAGE.slice(0, CLAUDE_CODE_PACKAGE.lastIndexOf('@'))
  return [
    `npm install --global ${CLAUDE_CODE_PACKAGE}`,
    'rm /usr/local/bin/claude',
    `mkdir -p ${CLAUDE_BIN_DIRECTORY}`,
    `ln -s "$(npm root --global)/${packageName}/bin/claude.exe" ${CLAUDE_BIN_DIRECTORY}/claude`
  ].join(' && ')
}

/** Installs the grading-pinned Codex CLI beside Claude, away from Bun and Node. */
export function codexInstallStep(): string {
  return [
    `npm install --global --prefix /opt/codex ${GRADING_CODEX_PACKAGE}`,
    `ln -s /opt/codex/bin/codex ${CLAUDE_BIN_DIRECTORY}/codex`
  ].join(' && ')
}

/** The image-build step that installs `gh` from the Debian package. */
export const GH_INSTALL_STEP =
  'apt-get update && apt-get install --yes --no-install-recommends gh && rm -rf /var/lib/apt/lists/* && gh --version'

/** Linux unattended Codex dispatch requires bubblewrap even inside a Harbor container. */
export const CODEX_SANDBOX_INSTALL_STEP =
  'apt-get update && apt-get install --yes --no-install-recommends bubblewrap && rm -rf /var/lib/apt/lists/* && command -v bwrap && bwrap --version'

/** Run the production dispatch tool probe against the image's actual PATH at build time. */
const CODEX_SANDBOX_BUILD_CHECK =
  'import { checkLinuxSandboxTools } from "./harness/kernel/isolation/confinement.ts"; import { LINUX_CODEX_SANDBOX_TOOLS } from "./harness/kernel/adapters/agents/codex/sandbox.ts"; const tools = checkLinuxSandboxTools(LINUX_CODEX_SANDBOX_TOOLS); if (!tools.available) throw new Error(`Codex sandbox tools missing: ${tools.missing.join(", ")}`)'

// ── The closed Vinaya ───────────────────────────────────────────────────────
//
// An image with the archive closes `/opt/vinaya` to the agent: the folder
// belongs to root and a group made for it, the task user holds that group, and
// `claude` and `codex` start through a launcher that drops it. The trial and
// the verifier keep the group; no process an agent CLI starts has it.

/** The supplementary group that alone opens `VINAYA_HOME`. */
export const CLOSED_HOME_GROUP = 'vinaya-home'
/** The image's own tools an agent's processes use, outside `VINAYA_HOME`. */
export const AGENT_TOOLS_DIRECTORY = '/opt/agent-tools'
/** The launcher `claude`, `codex` and the build check start their program through. */
export const AGENT_LAUNCHER_PATH = `${AGENT_TOOLS_DIRECTORY}/launch-without-group`
/** The set-user-id copy of Debian's `setpriv`, which only the group may run. */
export const GROUP_DROP_PATH = `${AGENT_TOOLS_DIRECTORY}/drop-group`
/** The tool bridge's self-contained copy; the bridge runs only under a name starting `dev-tools-bridge`. */
export const BRIDGE_COPY_PATH = `${AGENT_TOOLS_DIRECTORY}/dev-tools-bridge.js`

/**
 * The launcher: `launch-without-group <program> [args...]`. Root, and a process
 * that does not hold the group (so cannot run the drop program), start the
 * program directly. Otherwise the drop program starts it as the task user with
 * no supplementary group; when that fails the launcher fails. `TMPDIR` is
 * handed over again, since the C library removes it from a set-user-id
 * program's environment, and a working directory inside the closed folder is
 * left first, since the program could not use it.
 */
export function agentLauncherScript(dropProgram: string = GROUP_DROP_PATH, closed: string = VINAYA_HOME): string {
  const drop = `exec ${shellQuote(dropProgram)} --reuid=${TASK_USER} --regid=${TASK_USER} --clear-groups`
  return `#!/bin/sh
# Starts a program without the group that opens the installed Vinaya.
# Usage: launch-without-group <program> [args...]
program=$1
shift
if [ "$(id -u)" = 0 ] || [ ! -x ${shellQuote(dropProgram)} ]; then
  exec "$program" "$@"
fi
case "$(pwd -P)/" in
  ${shellQuote(closed)}/*) cd / ;;
esac
if [ -n "\${TMPDIR+set}" ]; then
  ${drop} /usr/bin/env "TMPDIR=$TMPDIR" "$program" "$@"
fi
${drop} "$program" "$@"
`
}

/**
 * The build check, run as the task user with its groups: that user reads the
 * installed Vinaya, and a shell started through the launcher can neither list
 * nor read it, get the group back, nor run the drop program, while it still
 * reads the bridge copy.
 */
export const CLOSED_HOME_CHECK_SCRIPT = `#!/bin/sh
# Fails the image build unless the installed Vinaya is closed to an agent.
set -eu
cat ${VINAYA_HOME}/package.json >/dev/null
${AGENT_LAUNCHER_PATH} /bin/sh -c '
refuse() {
  echo "the installed Vinaya is open to the agent: $1" >&2
  exit 1
}
if ls ${VINAYA_HOME} >/dev/null 2>&1; then refuse "the folder lists"; fi
if cat ${VINAYA_HOME}/package.json >/dev/null 2>&1; then refuse "a file reads"; fi
if sg ${CLOSED_HOME_GROUP} -c "cat ${VINAYA_HOME}/package.json" </dev/null >/dev/null 2>&1; then
  refuse "sg gives the group back"
fi
if ${GROUP_DROP_PATH} --reuid=${TASK_USER} --regid=${TASK_USER} --clear-groups true 2>/dev/null; then
  refuse "the drop program runs"
fi
cat ${BRIDGE_COPY_PATH} >/dev/null
'
`

/** Bundles the tool bridge into one file; run at the Vinaya's root. */
export function bridgeBundleCommand(outfile: string = BRIDGE_COPY_PATH): string {
  return `bun build harness/kernel/tools/host/dev-tools-bridge.ts --target=bun --outfile=${outfile}`
}

/**
 * The image-build step that installs what an agent's processes use: the bridge
 * copy, the launcher, the drop program, and `claude` and `codex` on `PATH`
 * turned into starts through the launcher. `newgrp`, and so `sg`, loses its
 * set-user-id bit, so it gives no user a group back.
 */
export function agentToolsStep(): string {
  const real = `${AGENT_TOOLS_DIRECTORY}/real`
  const clis = ['claude', 'codex'].flatMap((name) => {
    const onPath = `${CLAUDE_BIN_DIRECTORY}/${name}`
    return [
      `mv ${onPath} ${real}/${name}`,
      `printf '#!/bin/sh\\nexec ${AGENT_LAUNCHER_PATH} ${real}/${name} "$@"\\n' > ${onPath}`,
      `chmod 0755 ${onPath}`
    ]
  })
  return [
    `mkdir -p ${real}`,
    `(cd ${VINAYA_HOME} && ${bridgeBundleCommand()})`,
    `chmod 0644 ${BRIDGE_COPY_PATH}`,
    `install -m 0755 /harbor/agent-launcher.sh ${AGENT_LAUNCHER_PATH}`,
    `install -o root -g ${CLOSED_HOME_GROUP} -m 4750 /usr/bin/setpriv ${GROUP_DROP_PATH}`,
    ...clis,
    'chmod u-s /usr/bin/newgrp'
  ].join(' && ')
}

/** Closes the folder itself; what is inside keeps its owner and is unreachable without the group. */
export const CLOSE_VINAYA_HOME_STEP = `chown root:${CLOSED_HOME_GROUP} ${VINAYA_HOME} && chmod 0770 ${VINAYA_HOME}`

/** Runs the build check as the task user with the groups a container gives it. */
export const CLOSED_HOME_CHECK_STEP = `setpriv --reuid=${TASK_USER} --regid=${TASK_USER} --init-groups sh /harbor/check-closed-home.sh`

/**
 * The last root step of every image: the directories the role, the verifier
 * and the oracle write — the case repository, the case file's directory and
 * Harbor's log directories, and the Vinaya CLI when the image holds it —
 * owned by the non-root user, and `/app` trusted by git for any user.
 */
export function taskUserStep(withArchive: boolean): string {
  const owned = ['/app', '/case', '/logs', ...(withArchive ? [VINAYA_HOME] : [])]
  return [
    'mkdir -p /logs/agent /logs/verifier',
    `chown -R ${TASK_USER}:${TASK_USER} ${owned.join(' ')}`,
    'git config --system --add safe.directory /app'
  ].join(' && ')
}

function dockerfile(
  c: NeutralCase,
  url: string,
  head: string | null,
  reviewMessage: string | null,
  withArchive: boolean
): string {
  const install = c.kind === 'change' ? `PREPARE_INSTALL=${shellQuote(CHANGE_CASE_INSTALL)} ` : ''
  const lines = [
    '# A layer-G Harbor task image, written by harbor-tasks.ts: the case repository at /app.',
    `FROM ${BUN_IMAGE} AS bun`,
    `FROM ${NODE_IMAGE}`,
    'COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun',
    `RUN ${GH_INSTALL_STEP}`,
    `RUN ${CODEX_SANDBOX_INSTALL_STEP}`,
    `RUN ${claudeInstallStep()}`,
    `RUN ${codexInstallStep()}`,
    `ENV PATH=${CLAUDE_BIN_DIRECTORY}:$PATH`,
    'RUN claude --version && bun --version && node --version',
    `RUN test "$(claude --version)" = "${CLAUDE_CODE_PACKAGE.split('@').at(-1)} (Claude Code)"`,
    `RUN test "$(codex --version)" = "codex-cli ${GRADING_CODEX_PACKAGE.split('@').at(-1)}"`,
    'ENV CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
    `RUN useradd -m -u ${TASK_USER_ID} ${TASK_USER}`,
    ...(withArchive
      ? [
          `RUN groupadd --system ${CLOSED_HOME_GROUP} && usermod --append --groups ${CLOSED_HOME_GROUP} ${TASK_USER}`,
          `COPY ${ARCHIVE_FILE} /harbor/${ARCHIVE_FILE}`,
          `RUN ${vinayaInstallStep()}`,
          `RUN cd ${VINAYA_HOME} && bun -e ${shellQuote(CODEX_SANDBOX_BUILD_CHECK)}`,
          'COPY agent-launcher.sh /harbor/agent-launcher.sh',
          'COPY check-closed-home.sh /harbor/check-closed-home.sh',
          `RUN ${agentToolsStep()}`
        ]
      : []),
    'COPY prepare-repository.sh /harbor/prepare-repository.sh',
    `RUN ${install}sh /harbor/prepare-repository.sh ${[url, '/app', c.baseRevision, ...(head === null ? [] : [head])].map(shellQuote).join(' ')}`,
    'COPY case.json /case/case.json'
  ]
  if (c.kind === 'review' && reviewMessage !== null) {
    lines.push(
      'COPY commit-review.sh /harbor/commit-review.sh',
      `RUN sh /harbor/commit-review.sh ${['/app', '/case/case.json', c.changeUnderReview.head, reviewMessage].map(shellQuote).join(' ')}`
    )
  }
  // Every step that needs root is above; the role, the verifier and the oracle run as the non-root user.
  lines.push(
    `RUN ${taskUserStep(withArchive)}`,
    ...(withArchive ? [`RUN ${CLOSE_VINAYA_HOME_STEP}`, `RUN ${CLOSED_HOME_CHECK_STEP}`] : []),
    `ENV HOME=${TASK_USER_HOME}`,
    `USER ${TASK_USER}`,
    'ENV GIT_NO_LAZY_FETCH=1',
    'WORKDIR /app'
  )
  return `${lines.join('\n')}\n`
}

function taskToml(suite: string, c: NeutralCase, quarantine: Quarantine | null, adapter: HarborAdapter): string {
  return [
    'schema_version = "1.4"',
    '',
    '[metadata]',
    `case_id = ${tomlString(c.id)}`,
    `case_kind = ${tomlString(c.kind)}`,
    `harbor_version = ${tomlString(HARBOR_VERSION)}`,
    // A quarantined case keeps its folder; the results reader counts its trial apart.
    ...(quarantine === null
      ? []
      : [
          `${QUARANTINE_METADATA.adjudicationDigest} = ${tomlString(quarantine.adjudicationDigest)}`,
          `${QUARANTINE_METADATA.cause} = ${tomlString(quarantine.cause)}`,
          `${QUARANTINE_METADATA.reason} = ${tomlString(quarantine.reason)}`,
          `${QUARANTINE_METADATA.reasonVersion} = ${quarantine.reasonVersion}`
        ]),
    `suite = ${tomlString(suite)}`,
    `vinaya_renderer_version = ${tomlString(VINAYA_RENDERER_VERSION)}`,
    '',
    '[verifier]',
    'timeout_sec = 1800.0',
    // The verifier measures the tree the role left, so it runs in the agent's container.
    'environment_mode = "shared"',
    'network_mode = "no-network"',
    '',
    '[agent]',
    `timeout_sec = ${AGENT_TIMEOUT_SEC.toFixed(1)}`,
    'network_mode = "allowlist"',
    `allowed_hosts = [${(adapter === 'codex' ? CODEX_ALLOWED_HOSTS : AGENT_ALLOWED_HOSTS).map(tomlString).join(', ')}]`,
    '',
    '[environment]',
    'build_timeout_sec = 1800.0',
    'network_mode = "public"',
    '',
    '[environment.env]',
    'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1"',
    `${TRIAL_TIMEOUT_ENV} = ${tomlString(String(TRIAL_TIMEOUT_SEC))}`,
    ''
  ].join('\n')
}

/** What converting one case needs besides the case: its layer-`P` counterpart and its statement. */
export interface CaseSources {
  key: GenericSuiteKey
  case: NeutralCase
  statement: string
  developer?: DeveloperCapabilityCase
  reviewer?: Pick<ReviewCase, 'id' | 'role' | 'baseCommit' | 'patch'>
  citation?: SourceCitationCase
  /** The case's quarantine in the Harbor quarantine record, when it has one. */
  quarantine?: Quarantine
}

/** The layer-`P` part of the case file, holding only what the container run reads. */
function counterpartOf(sources: CaseSources): HarborCounterpart {
  const c = sources.case
  if (c.kind === 'change' && sources.developer !== undefined)
    return { kind: 'change', id: sources.developer.id, pullRequest: sources.developer.pullRequest }
  if (c.kind === 'review' && sources.reviewer !== undefined) {
    const { id, role, baseCommit, patch } = sources.reviewer
    return { kind: 'review', id, role, baseCommit, patch }
  }
  if (c.kind === 'answer' && sources.citation !== undefined) return { kind: 'answer', case: sources.citation }
  throw new HarborTasksRefused(`${c.id} has no layer-P counterpart of its kind ${c.kind}`)
}

/**
 * Every file of one case's task folder. The bundled script is written twice,
 * as the verifier's `grade.js` and the oracle's `oracle.js`.
 */
export function taskFiles(
  sources: CaseSources,
  script: string,
  url: RepositoryUrl,
  archive: Uint8Array | null = null,
  adapter: HarborAdapter = 'claude-code'
): Map<string, TaskFile> {
  const c = sources.case
  const suite = GENERIC_SUITE_IDS[sources.key]
  const files = new Map<string, TaskFile>()
  const add = (path: string, content: string | Uint8Array, mode: TaskFile['mode'] = 0o644) =>
    files.set(path, { content, mode })
  const caseFile: HarborCaseFile = {
    schemaVersion: 1,
    suite: suiteName(sources.key),
    case: c,
    counterpart: counterpartOf(sources)
  }
  // A git-sourced change under review is fetched by its head commit; an inline one is applied to the base.
  const reviewHead = sources.reviewer?.patch.source === 'git' ? sources.reviewer.patch.changedCommit : null
  if (reviewHead !== null && c.kind === 'review' && reviewHead !== c.changeUnderReview.head)
    throw new HarborTasksRefused(`${c.id}: the layer-P change under review is not the neutral case's`)

  add('task.toml', taskToml(suite, c, sources.quarantine ?? null, checkedAdapter(adapter)))
  add('instruction.md', `${sources.statement}\n`)
  add('environment/Dockerfile', dockerfile(c, url(c.repository), reviewHead, `Seeded change ${c.id}`, archive !== null))
  if (archive !== null) {
    add(`environment/${ARCHIVE_FILE}`, archive)
    add('environment/agent-launcher.sh', agentLauncherScript(), 0o755)
    add('environment/check-closed-home.sh', CLOSED_HOME_CHECK_SCRIPT, 0o755)
  }
  add('environment/prepare-repository.sh', PREPARE_REPOSITORY_SCRIPT, 0o755)
  add('environment/case.json', stableJson(caseFile))
  if (c.kind === 'review') add('environment/commit-review.sh', COMMIT_REVIEW_SCRIPT, 0o755)

  const developer = sources.developer
  const testFiles =
    c.kind === 'change' && developer !== undefined
      ? [...new Set([...developer.hiddenTests.files, ...developer.passToPassFiles].map((file) => file.path))].sort()
      : []
  const grading: GradingSpec = { schemaVersion: 1, suite, case: c, testFiles }
  add('tests/test.sh', TEST_SCRIPT, 0o755)
  add('tests/grade.js', script)
  add('tests/grading.json', stableJson(grading))
  if (developer !== undefined) {
    // A path both lists hold is the hidden test file at the reference commit, as the grading copy writes it last.
    const pinned = new Map<string, string>()
    for (const file of developer.passToPassFiles) pinned.set(file.path, file.blob)
    for (const file of developer.hiddenTests.files) pinned.set(file.path, file.blob)
    for (const [path, id] of pinned) add(`tests/hidden/${path}`, blob(id))
  }

  const entry = referenceEntry(sources.key, c, developer)
  const oracle: OracleSpec = { schemaVersion: 1, suite, case: c, reference: entry.reference }
  add('solution/reference.json', stableJson(oracle))
  add('solution/oracle.js', script)
  const solve = [
    '#!/bin/sh',
    '# Records the reference outcome: the reference change committed, then its agent part.',
    'set -eu'
  ]
  if (c.kind === 'change' && developer !== undefined) {
    // Each file keeps its git file mode at the reference commit, so an executable script stays executable.
    const modes = gitFileModes(
      developer.referenceCommit,
      developer.referenceSolution.files.map((file) => file.path)
    )
    for (const file of developer.referenceSolution.files)
      add(`solution/files/${file.path}`, blob(file.blob), modes.get(file.path))
    solve.push('cd /app')
    if (developer.referenceSolution.files.length > 0) solve.push('cp -R /solution/files/. /app/')
    for (const path of developer.referenceSolution.deleted) solve.push(`rm -f -- ${shellQuote(path)}`)
    solve.push(
      'git -c core.hooksPath=/dev/null add -A',
      "git -c core.hooksPath=/dev/null -c user.name='Vinaya Evaluation' -c user.email=eval@invalid.local commit --quiet --no-verify -m 'Reference change'"
    )
  }
  solve.push('bun /solution/oracle.js oracle --solution /solution --app /app --agent /logs/agent', '')
  add('solution/solve.sh', solve.join('\n'), 0o755)
  return files
}

// ── Quarantine ──────────────────────────────────────────────────────────────

/**
 * The committed Harbor quarantine record: by suite, the cases whose task
 * folders are still written but whose trials the results reader counts apart,
 * each a `Quarantine` with a current adjudication digest.
 */
export const HARBOR_QUARANTINE_PATH = join(
  REPOSITORY_ROOT,
  'harness/processes/vinaya-strict/evals/suites/harbor-quarantine.json'
)

/** The Harbor quarantine record by suite name, every entry validated; a stale or repeated entry is refused. */
export function loadHarborQuarantine(path: string = HARBOR_QUARANTINE_PATH): Map<string, Quarantine[]> {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as { schemaVersion?: unknown; suites?: unknown }
  if (raw.schemaVersion !== 1 || typeof raw.suites !== 'object' || raw.suites === null || Array.isArray(raw.suites))
    throw new HarborTasksRefused(`${path} is not a schema-version-1 quarantine record`)
  const bySuite = new Map<string, Quarantine[]>()
  for (const [suite, entries] of Object.entries(raw.suites as Record<string, unknown>)) {
    if (!Array.isArray(entries)) throw new HarborTasksRefused(`${path}: ${suite} does not list quarantines`)
    const quarantines: Quarantine[] = []
    for (const [i, entry] of entries.entries()) {
      try {
        quarantines.push(checkedQuarantine(entry, `${suite} quarantine ${i}`))
      } catch (error) {
        if (error instanceof HarborResultsRefused) throw new HarborTasksRefused(`${path}: ${error.message}`)
        throw error
      }
    }
    const ids = quarantines.map((q) => q.taskId)
    if (new Set(ids).size !== ids.length) throw new HarborTasksRefused(`${path}: ${suite} quarantines a case twice`)
    bySuite.set(suite, quarantines)
  }
  return bySuite
}

// ── Conversion ──────────────────────────────────────────────────────────────

export interface ConvertOptions {
  out: string
  adapter?: HarborAdapter
  /** Held-out approvals; with none the development split is converted. */
  heldOutApprovals?: readonly string[]
  /** Converts the missed-bug review set, and nothing else; refused with a held-out approval. */
  missedBugs?: boolean
  archive?: string
  /** Writes the archive; a test injects one that records what is left out. */
  archiveWriter?: typeof writeArchive
  repositoryUrl?: RepositoryUrl
  /** The Harbor quarantine record; the committed one by default. */
  quarantine?: string
  /** Reads the derived case files; a test injects one that records every path. */
  read?: ReadBytes
  /** Standard output and standard error. */
  print?: (line: string) => void
  warn?: (line: string) => void
}

export interface ConvertedSuite {
  suite: string
  split: 'development' | 'held-out'
  cases: number
  converted: string[]
  refused: { id: string; refusal: string }[]
}

/** The held-out digest each family of suites opens with. */
const HELD_OUT_FAMILY: Partial<Record<GenericSuiteKey, string>> = {
  developer: DERIVED_FILE_DIGESTS.change.heldOut,
  codeReviewer: DERIVED_FILE_DIGESTS.review.heldOut,
  securityReviewer: DERIVED_FILE_DIGESTS.review.heldOut,
  sourceCitation: DERIVED_FILE_DIGESTS.sourceCitation.heldOut
}

/** The layer-`P` counterparts a split converts with, by suite. */
function counterparts(split: 'development' | 'held-out', keys: readonly GenericSuiteKey[]) {
  const developer: DeveloperCapabilityCase[] = []
  const reviewer: ReviewCase[] = []
  let citation: SourceCitationCase[] = []
  if (keys.includes('developer')) {
    const file = loadDeveloperCaseFile()
    developer.push(...(split === 'development' ? file.cases : loadDeveloperHeldOut(file, file.splits.heldOut.digest)))
  }
  for (const key of keys) {
    const role = REVIEWER_OF[key]
    if (role === undefined) continue
    const file = loadReviewerDevelopment(role)
    reviewer.push(...(split === 'development' ? file.cases : loadReviewerHeldOut(role, file.split.heldOutDigest)))
  }
  if (keys.includes('sourceCitation')) {
    const file = loadCitationCaseFile()
    citation = split === 'development' ? file.cases : loadCitationHeldOut(file, file.splits.heldOut.digest)
  }
  return { developer, reviewer, citation }
}

/**
 * Converts every development case of the four suites, or, given held-out
 * approvals, every held-out case of the suites they open. An approval that
 * names no pinned held-out digest is refused before any held-out file is
 * opened. A case the renderer refuses gets no folder and is listed on
 * standard error; a held-out case is listed by id alone. With `missedBugs` it
 * converts the missed-bug review set instead.
 */
export async function convertHarborTasks(options: ConvertOptions): Promise<ConvertedSuite[]> {
  const adapter = checkedAdapter(options.adapter ?? 'claude-code')
  const print = options.print ?? ((line: string) => process.stdout.write(`${line}\n`))
  const warn = options.warn ?? ((line: string) => process.stderr.write(`${line}\n`))
  const approvals = options.heldOutApprovals ?? []
  const pinned = new Set(Object.values(HELD_OUT_FAMILY))
  for (const approval of approvals) {
    if (!pinned.has(approval))
      throw new HarborTasksRefused('a held-out approval names no pinned held-out digest; no held-out file was opened')
  }
  if (options.missedBugs && approvals.length > 0)
    throw new HarborTasksRefused('--missed-bugs takes no held-out approval; no held-out file was opened')
  const split = approvals.length === 0 ? 'development' : 'held-out'
  const missedSet = options.missedBugs ? loadMissedBugs(options.read) : null
  const missed = missedSet?.cases ?? null
  const keys = HARBOR_SUITE_KEYS.filter((key) =>
    missed !== null
      ? key === 'codeReviewer'
      : split === 'development' || approvals.includes(HELD_OUT_FAMILY[key] as string)
  )
  // A quarantine naming a case its suite's development split does not hold is refused before any folder is written.
  // The missed-bug set is no suite of the quarantine record.
  const quarantines = missed !== null ? new Map<string, Quarantine[]>() : loadHarborQuarantine(options.quarantine)
  for (const [suite, entries] of quarantines) {
    const key = HARBOR_SUITE_KEYS.find((k) => suiteName(k) === suite)
    if (key === undefined) throw new HarborTasksRefused(`the quarantine record names ${suite}, not a converted suite`)
    const held = new Set(developmentCases(key, options.read).map((c) => c.id))
    const stray = entries.find((q) => !held.has(q.taskId))
    if (stray !== undefined)
      throw new HarborTasksRefused(`the quarantine record names ${stray.taskId}, which ${suite} does not hold`)
  }
  const script = await bundleGradeScript()
  const layerP =
    missed !== null
      ? { developer: [], reviewer: missed.map(missedBugCounterpart), citation: [] }
      : counterparts(split, keys)
  const url = options.repositoryUrl ?? GITHUB_REPOSITORY_URL
  // The archive is written first: every task image installs the Vinaya CLI from it at build.
  let archive: Uint8Array | null = null
  if (options.archive !== undefined) {
    mkdirSync(dirname(options.archive), { recursive: true })
    const withheld = missedSet === null ? [] : missedBugWithheldPaths(missedSet.answers.values())
    ;(options.archiveWriter ?? writeArchive)(options.archive, withheld)
    archive = readFileSync(options.archive)
  }
  const results: ConvertedSuite[] = []
  for (const key of keys) {
    const suite = suiteName(key)
    // The missed-bug set runs under its suite's name, in a dataset folder of its own.
    const dataset = missed !== null ? MISSED_BUGS_DATASET : suite
    const cases =
      missed ??
      (split === 'development'
        ? developmentCases(key, options.read)
        : heldOutCases(key, HELD_OUT_FAMILY[key] as string, options.read))
    const result: ConvertedSuite = { suite, split, cases: cases.length, converted: [], refused: [] }
    for (const c of cases) {
      const rendered = renderCase(c)
      if (!rendered.ok) {
        const { code, field, detail } = rendered.refusal
        const refusal = split === 'development' ? `${code} at ${field}: ${detail}` : 'refused'
        result.refused.push({ id: c.id, refusal })
        warn(`${dataset} ${c.id}: ${refusal}`)
        continue
      }
      const role = REVIEWER_OF[key]
      const sources: CaseSources = {
        key,
        case: c,
        statement: c.taskStatement,
        developer: layerP.developer.find((p) => p.id === c.id),
        reviewer: layerP.reviewer.find((p) => p.id === c.id && p.role === role),
        citation: layerP.citation.find((p) => p.id === c.id),
        quarantine: quarantines.get(suite)?.find((q) => q.taskId === c.id)
      }
      if (sources.statement === '') throw new HarborTasksRefused(`${c.id} has no task statement`)
      writeTaskFolder(join(options.out, dataset, c.id), taskFiles(sources, script, url, archive, adapter))
      result.converted.push(c.id)
    }
    print(`${dataset} (${split}): ${result.converted.length} of ${result.cases} converted`)
    if (split === 'held-out') print(`  ids: ${result.converted.join(', ')}`)
    results.push(result)
  }
  if (options.archive !== undefined) print(`Vinaya archive at HEAD: ${options.archive}`)
  return results
}

const flagValues = (argv: readonly string[], name: string): string[] =>
  argv.flatMap((arg, i) => (arg === `--${name}` && argv[i + 1] !== undefined ? [argv[i + 1] as string] : []))

export const HARBOR_TASKS_USAGE =
  'usage: harbor-tasks.ts --out <dir> [--archive <file.tar>] [--adapter claude-code|codex] [--held-out-approval <sha256>]... [--missed-bugs] [--repository-url <url>]'

/** The command entry: exit 0 when every case converted or was listed as refused, 2 on a refusal, 1 on an error. */
export async function harborTasksCommand(argv: readonly string[], read?: ReadBytes): Promise<number> {
  const [out] = flagValues(argv, 'out')
  if (out === undefined) {
    process.stderr.write(`${HARBOR_TASKS_USAGE}\n`)
    return 2
  }
  const [archive] = flagValues(argv, 'archive')
  const [repositoryUrl] = flagValues(argv, 'repository-url')
  try {
    await convertHarborTasks({
      out,
      adapter: checkedAdapter(flagValues(argv, 'adapter')[0] ?? 'claude-code'),
      heldOutApprovals: flagValues(argv, 'held-out-approval'),
      missedBugs: argv.includes('--missed-bugs'),
      ...(archive === undefined ? {} : { archive }),
      ...(repositoryUrl === undefined ? {} : { repositoryUrl: () => repositoryUrl }),
      ...(read === undefined ? {} : { read })
    })
    return 0
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return error instanceof HarborTasksRefused || error instanceof DerivedFileRefused ? 2 : 1
  }
}

if (import.meta.main) {
  // An entry point: Log events reach the sink the process factory builds.
  installProcess(vinayaProcessIntegration, ['log'])
  harborTasksCommand(process.argv.slice(2)).then((code) => process.exit(code))
}
