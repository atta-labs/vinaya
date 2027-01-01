import { describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { boundaryPinnedFiles, DEFAULT_COLLISION_THRESHOLD } from '../tools/task-contract/issue-validation'
import { NO_GATE_CUTOVERS } from '../tools/task-contract/gate-cutovers'
import type { CheckError } from '@harness/kernel/gates/checks/contract'
import { resolveDoctrineRoot } from '../tools/doctrine/resolve-doctrine'
import { doctrineSource } from '../tools/doctrine/doctrine-map'
import type { BriefSection } from '../integration/config/compose'
import { validateForgeWrite, validateIssueContent } from '../tools/task-contract/forge/forge-write'

/**
 * The Issue-rationale template is the body every planner copies, and the Issue
 * gate is what refuses a body. The two used to drift: the template asked for a
 * sentence the gate refuses and lacked a section the gate requires, and
 * nothing noticed until a real Issue was refused. This fills every template
 * placeholder with one minimal task and runs the result through the same two
 * in-process validators `vinaya issue create` runs, with injected readers, so
 * it never reaches the forge. A new placeholder with no filler, or a filler no
 * placeholder uses, fails here too, so the fill below tracks the template.
 */

const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..')
const root = resolveDoctrineRoot()
if (root === null) throw new Error('no doctrine root resolves from this checkout')
const template = readFileSync(join(root, doctrineSource('templates/issue-rationale-template.md')), 'utf8')

const PINNED_FILE = 'apps/demo/src/greeting.ts'
const DOC_SOURCE = 'apps/demo/README.md'

/** One minimal task: the value each `[KEY — guidance]` placeholder becomes. */
const FILL: Record<string, string> = {
  TITLE: 'demo-v1 1 — The greeting names its caller',
  SUMMARY:
    'The greeting now says your name. It matters because a greeting should feel personal. You have nothing to do.',
  TIER: '1',
  PROJECT: 'demo',
  TYPE: 'feat',
  AGENT: 'claude',
  MODEL: 'sonnet',
  REPAIRS: '#12, #34',
  OBJECTIVE: 'The greeting names the caller it was asked to greet.',
  'SECOND OBJECTIVE': 'An empty caller name is answered with the generic greeting.',
  SOURCE: DOC_SOURCE,
  MECHANISM: 'the greeting wording the demo promises',
  'CITED OBJECTIVES': 'O1',
  'DOCUMENTATION NOTE': '',
  BOUNDARY: 'The greeting function learns the caller name; the command-line wrapper around it is a separate task.',
  'PINNED FILES': `\`${PINNED_FILE}\``,
  OUT: 'the command-line wrapper.',
  SIZING:
    'Passes all four tests: one verification story (the greeting unit test), one function, one file, one failure mode.',
  'BLAST RADIUS': 'demo only; no shared package changes.',
  'DEPENDENCY RATIONALE': '`Depends-on: —`; `Conflicts-with: —`. No other open task touches the demo greeting.',
  TRAPS: 'do NOT trim the caller name inside the greeting; the caller trims it.',
  'AGENT CLASS': 'fast — one pure function and its test.',
  'STOP-AND-ESCALATE': 'if the greeting needs a locale, escalate severity:strategy.',
  DOCS: 'no-doc-surface — the greeting carries no documentation of its own.',
  'DATA SOURCES': `O1: reads \`${PINNED_FILE}\`; writes \`${PINNED_FILE}\`. O2: reads \`${PINNED_FILE}\`; writes \`${PINNED_FILE}\`.`,
  'SURFACE IN': 'apps/demo/src, apps/demo/tests',
  'SURFACE OUT': 'apps/demo/cli',
  'PART OUTCOME': 'The greeting returns a sentence naming the caller.',
  'SECOND PART OUTCOME': 'An empty caller name yields the generic greeting.',
  'TEST PLAN NOTE': '',
  COMMAND: 'bun test apps/demo/tests/greeting.test.ts',
  EXPECTED: '0 fail',
  'TEST OBJECTIVES': 'O1, O2',
  'STOP CONDITION': 'The greeting cannot name the caller without changing its signature.',
  'CHECK DECISIONS': '`changeset-coverage`: one patch changeset for the demo package.',
  ORIGIN: 'Principal-directed, as the smallest task this template can carry.'
}

const PLACEHOLDER_RE = /\[([A-Z][A-Z -]*[A-Z])(?: — [^\]]*)?\]/g

/** The block a planner copies — everything below the divider that follows the template's own heading. */
function copiedBlock(text: string): string {
  const withoutFrontmatter = text.replace(/^---\n[\s\S]*?\n---\n/, '')
  const divider = withoutFrontmatter.indexOf('\n---\n')
  if (divider === -1) throw new Error('the template carries no divider above the block to copy')
  return withoutFrontmatter.slice(divider + '\n---\n'.length)
}

const block = copiedBlock(template)
const placeholderKeys = [...block.matchAll(PLACEHOLDER_RE)].map((m) => m[1] as string)
const fillWith = (values: Record<string, string>): string =>
  block.replace(PLACEHOLDER_RE, (_whole, key: string) => values[key] ?? `[UNFILLED ${key}]`)
const filled = fillWith(FILL)

/** The repository's own Issue section list — the set `vinaya issue create` validates against. */
function issueSections(): BriefSection[] {
  const config = JSON.parse(readFileSync(join(REPO_ROOT, 'vinaya.config.json'), 'utf8')) as {
    briefSchema: { issue: { sections: BriefSection[] } }
  }
  return config.briefSchema.issue.sections
}

const CHECKOUT: Record<string, string> = {
  [DOC_SOURCE]: '# Demo\n',
  [PINNED_FILE]: 'export function greeting(name: string): string {\n  return `Hello, ${name}`\n}\n'
}

/** `singleFix` grades the body as a single-fix Issue: no tranche label, a plain title, the single-fix rationale form. */
function gate(
  body: string,
  singleFix = false,
  tree: { files: Record<string, string>; resolves: (glob: string) => boolean; pinned: string[] } = {
    files: CHECKOUT,
    resolves: () => true,
    pinned: [PINNED_FILE]
  }
): CheckError[] {
  const retryCommand = 'vinaya issue create --validate-only …'
  return [
    ...validateForgeWrite({
      body,
      title: singleFix ? 'Feat(demo): The greeting names its caller' : '[demo-v1] 1 — The greeting names its caller',
      sections: issueSections(),
      changedFiles: [],
      retryCommand,
      issueNumber: null,
      gateCutovers: NO_GATE_CUTOVERS,
      singleFix
    }),
    ...validateIssueContent({
      body,
      labels: singleFix ? ['vinaya/type:feat'] : ['vinaya/tranche:demo-v1'],
      sharedPackages: [],
      projectPaths: [{ name: 'demo', path: 'apps/demo' }],
      retryCommand,
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: tree.resolves,
      readFile: (path) => tree.files[path] ?? null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: tree.pinned,
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: { file: null, binary: 'vinaya', commands: [], text: '' },
      configReference: { files: [], keys: [], text: '' },
      pinnedFileImporters: [],
      existsInTree: () => false,
      trackedFiles: Object.keys(tree.files)
    })
  ]
}

describe('the Issue-rationale template, filled as written, passes the Issue gate', () => {
  it('every placeholder has a filler, and every filler a placeholder', () => {
    expect(placeholderKeys.filter((key) => !(key in FILL))).toEqual([])
    expect(Object.keys(FILL).filter((key) => !placeholderKeys.includes(key))).toEqual([])
  })

  it('the filled body passes every Issue gate check', () => {
    expect(gate(filled).map((e) => e.message)).toEqual([])
  })

  it('the filled header holds the Repairs line', () => {
    expect(filled).toContain('\n**Repairs:** #12, #34\n')
  })

  it('the filled Boundary pins a real file, as the brief render requires', () => {
    expect(boundaryPinnedFiles(filled)).toEqual([PINNED_FILE])
  })

  it('carries a Documentation section and names the sentinel the gate accepts', () => {
    expect(block).toMatch(/^## Documentation$/m)
    expect(block).toContain('`no-doc-surface`')
  })

  it('the stop-and-escalate guidance names a protected path or an objectives change, never a path outside the Surface', () => {
    const line = block.split('\n').find((l) => l.startsWith('**Stop-and-escalate**')) ?? ''
    expect(line).toContain('only when the fix needs a protected administrative path the Surface does not cover')
    expect(line).toContain("a change of the task's objectives")
    expect(line).not.toContain('needs a path outside the Surface')
    const planner = readFileSync(join(root, doctrineSource('roles/planner/reference.md')), 'utf8')
    expect(planner).toContain(
      "the fix needs a protected administrative path the Surface does not cover, or a change of the task's objectives"
    )
    expect(planner).not.toContain('the fix needs a path outside the Surface')
  })

  it('puts the Summary before the Objectives, as the first section', () => {
    expect(filled.match(/^## .*$/gm)?.slice(0, 2)).toEqual(['## Summary', '## Objectives'])
  })

  it('the Summary placeholder asks only for steps besides the approval and the merge, and for silence when there is none', () => {
    const line = block.split('\n').find((l) => l.startsWith('[SUMMARY')) ?? ''
    expect(line).toContain(
      'Name a step for the person only when the task needs one besides the approval and the merge, such as a check by hand or a setting; when there is none, say nothing about steps, because this same text stands on the plan that waits for approval and on the pull request that waits for its merge.'
    )
  })

  it('the Issue write refuses a Summary of 81 words, naming the count', () => {
    const long = fillWith({ ...FILL, SUMMARY: Array.from({ length: 81 }, () => 'word').join(' ') })
    expect(gate(long).map((e) => e.message)).toEqual([
      'issue-validation Summary: the `## Summary` section has 81 words, and at most 80 are allowed.'
    ])
  })

  it('the single-fix form — the filled body without Sizing, Project(s) + blast radius and Dependency rationale — passes as a single-fix Issue and is refused as a tranche task', () => {
    const singleFix = filled.replace(
      /\*\*(?:Sizing|Project\(s\) \+ blast radius|Dependency rationale)\*\* — [^\n]*\n\n/g,
      ''
    )
    expect(singleFix).not.toMatch(/\*\*(?:Sizing|Project\(s\) \+ blast radius|Dependency rationale)\*\*/)
    expect(gate(singleFix, true).map((e) => e.message)).toEqual([])
    expect(
      gate(singleFix)
        .map((e) => e.message.split(':')[0])
        .filter((m) => m?.startsWith('issue-validation '))
        .sort()
    ).toEqual([
      'issue-validation Dependency rationale',
      'issue-validation Project(s) + blast radius',
      'issue-validation Sizing'
    ])
  })

  it('the template no longer offers the sentinel, and the gate refuses a filled body that uses it or leaves an objective unproven', () => {
    expect(block).not.toContain('Test plan: unit-tests-only')
    const sentinel = filled.replace(/```\n[^\n]*\n```/, 'Test plan: unit-tests-only')
    expect(
      gate(sentinel).some((e) => e.message.includes('Test plan/proof') && e.message.includes('unit-tests-only'))
    ).toBe(true)
    const unproven = filled.replace('(O1, O2)', '(O1)')
    expect(gate(unproven).some((e) => e.message.includes('O2 is proven by no'))).toBe(true)
  })

  it('the gate refuses the same body with its Documentation section removed, so the pass above is not vacuous', () => {
    const withoutDocumentation = filled.replace(/## Documentation\n[\s\S]*?(?=\n## )/, '')
    expect(gate(withoutDocumentation).some((e) => e.message.includes('Documentation'))).toBe(true)
  })
})

describe('the Issue write resolves a tranche label among more than a hundred Milestones', () => {
  const FORGE_WRITE = join(import.meta.dir, '..', 'tools', 'task-contract', 'forge', 'forge-write.ts')
  const milestone = (number: number) => ({
    number,
    title: `Sprint ${number}`,
    description: '',
    state: 'closed',
    html_url: `https://github.com/o/r/milestone/${number}`
  })
  const FIRST_PAGE = Array.from({ length: 100 }, (_, i) => milestone(i + 1))
  const SECOND_PAGE = [
    {
      number: 101,
      title: 'Product',
      description: '### Tranche intents\n- demo-v1: Greet.',
      state: 'open',
      html_url: 'https://github.com/o/r/milestone/101'
    }
  ]

  /**
   * The title the write resolves the task's labels to, from a child process whose `gh` is a stand-in command: the
   * real Milestone read runs, and only the gates after it are replaced. `secondPage` null fails that request.
   */
  function resolvedTitle(secondPage: unknown[] | null): { title: string | null; requests: string[] } {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-milestone-pages-'))
    try {
      writeFileSync(join(dir, 'page-1.json'), JSON.stringify(FIRST_PAGE))
      if (secondPage !== null) writeFileSync(join(dir, 'page-2.json'), JSON.stringify(secondPage))
      writeFileSync(
        join(dir, 'gh'),
        [
          '#!/bin/sh',
          'case "$*" in',
          `  *repos/o/r/issues/7*) echo '{"number":7,"title":"t","body":"","state":"open","labels":[],"milestone":{"number":1,"title":"Elsewhere"},"html_url":"https://github.com/o/r/issues/7","created_at":"2026-10-18T09:00:00Z","updated_at":"2026-10-18T09:00:00Z"}' ;;`,
          `  *milestones*"&page=1") echo "$2" >> '${dir}/requests'; cat '${dir}/page-1.json' ;;`,
          `  *milestones*"&page=2") echo "$2" >> '${dir}/requests'; cat '${dir}/page-2.json' ;;`,
          '  *) exit 1 ;;',
          'esac',
          ''
        ].join('\n'),
        { mode: 0o755 }
      )
      writeFileSync(
        join(dir, 'write.ts'),
        [
          `import { collectTaskIssueErrors } from ${JSON.stringify(FORGE_WRITE)}`,
          'let title: string | null = null',
          'await collectTaskIssueErrors(',
          "  'A body.', '[demo-v1] 1 — A task', ['vinaya/tranche:demo-v1'], 'retry', 7,",
          "  { kind: 'edit', issueRef: '7' },",
          '  {',
          '    computeRenderedBriefErrors: async () => ({ errors: [], skipped: null }),',
          '    runIssueChecks: async (input) => {',
          '      title = input.resolvedMilestoneTitle ?? null',
          '      return []',
          '    },',
          '    readLiveBody: () => null',
          '  }',
          ')',
          'console.log(JSON.stringify({ title }))',
          ''
        ].join('\n')
      )
      const child = spawnSyncBudgeted('bun', [join(dir, 'write.ts')], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...stripVinayaEnv(), PATH: `${dir}:${process.env.PATH ?? ''}`, VINAYA_REPO: 'o/r' },
        stdio: ['ignore', 'pipe', 'pipe']
      })
      if (child.status !== 0) throw new Error(`the write failed: ${child.stderr}`)
      const { title } = JSON.parse(child.stdout.trim().split('\n').at(-1) ?? '') as { title: string | null }
      return { title, requests: readFileSync(join(dir, 'requests'), 'utf8').trim().split('\n') }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  const PAGES = [1, 2].map((page) => `repos/o/r/milestones?state=all&per_page=100&page=${page}`)

  it('finds the title on the second page', () => {
    expect(resolvedTitle(SECOND_PAGE)).toEqual({ title: 'Product', requests: PAGES })
  })

  it('gives no title when the second page cannot be read, though the first one was', () => {
    expect(resolvedTitle(null)).toEqual({ title: null, requests: PAGES })
  })
})

describe('a task whose files are all new, in a repository that holds only documents', () => {
  const NEW_FILES = ['package.json', 'greet.ts', 'tests/greet.test.ts']
  const pinned = NEW_FILES.map((file) => `\`${file}\``).join(', ')
  const dataSources = 'O1: reads `greet.ts`; writes `greet.ts`. O2: reads `greet.ts`; writes `greet.ts`.'
  const bodyWith = (surfaceIn: string): string =>
    fillWith({
      ...FILL,
      SOURCE: 'PLAN.md',
      'PINNED FILES': pinned,
      'DATA SOURCES': dataSources,
      'SURFACE IN': surfaceIn,
      'SURFACE OUT': 'vendor',
      COMMAND: 'bun test tests/greet.test.ts'
    })

  /** Runs `use` on the gate over a real git tree that holds one document, every glob resolved by git. */
  function onDocumentTree<T>(use: (errors: (body: string) => string[]) => T): T {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-template-tree-'))
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
      git('init', '--quiet')
      writeFileSync(join(dir, 'PLAN.md'), '# Plan\n')
      git('add', 'PLAN.md')
      const tree = {
        files: { 'PLAN.md': '# Plan\n' },
        resolves: (glob: string) => git('ls-files', '--', glob).trim() !== '',
        pinned: NEW_FILES
      }
      return use((body) => gate(body, false, tree).map((e) => e.message))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('passes with the star for the top-level files and the new folder named', () => {
    onDocumentTree((errors) => expect(errors(bodyWith('*, tests'))).toEqual([]))
  })

  it('is refused without the star', () => {
    onDocumentTree((errors) =>
      expect(errors(bodyWith('tests')).join('\n')).toContain('`greet.ts`, which no `## Surface`')
    )
  })

  it('has the template say both on the Surface line itself', () => {
    const line = block.split('\n').find((l) => l.startsWith('in: [SURFACE IN')) ?? ''
    expect(line).toContain('single entry `*`')
    expect(line).toContain('A folder that does not exist yet')
  })
})
