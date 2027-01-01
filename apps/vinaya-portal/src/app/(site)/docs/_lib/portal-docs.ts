/**
 * Public docs follow the Linear initiatives and portal menu. The existing
 * addresses remain stable for links, search and bookmarks.
 */

/** A docs page. `source` names the Markdown file in `src/content/docs-tree/` that renders it; a page without one is hand-written. */
export type DocsPage = { title: string; href: string; line: string; source?: string; children?: DocsPage[] }
/** A titled group of pages in a docs set's sidebar. */
type DocsSection = { title: string; pages: DocsPage[] }
/** One docs set, with its own sidebar and its entry page at `href`. `prefixes` are other paths it owns. */
export type DocsGroup = {
  id: 'start' | 'factory' | 'process' | 'brain' | 'log' | 'configuration' | 'reference'
  title: string
  href: string
  prefixes?: string[]
  line: string
  sections: DocsSection[]
}

/** A Markdown-backed child page under `base`. */
const md = (base: string, slug: string, title: string, line: string, source: string): DocsPage => ({
  title,
  href: `${base}/${slug}`,
  line,
  source
})

const S = '/docs/start'
const F = '/docs/features'
const C = `${S}/cli`
const D = '/docs/dev-process'
const P = '/docs/process'
const I = `${P}/integration`

export const DOCS_NAV: DocsGroup[] = [
  {
    id: 'start',
    title: 'Docs',
    href: S,
    line: 'Harness setup and Log-only setup',
    sections: [
      {
        title: 'Start',
        pages: [
          {
            title: 'Overview',
            href: S,
            line: 'Documentation for Vinaya Harness and Vinaya Brain',
            source: 'start-overview.md'
          },
          md(S, 'get-started', 'Harness setup', 'Install, upgrade, check, remove', '1.1.0-get-started.md'),
          md(
            S,
            'existing-project',
            'Use Vinaya in a project you already have',
            'Add Vinaya to a project you have',
            'existing-project.md'
          ),
          md(S, 'log-only', 'Log-only setup', 'Use the Log from your own workflow', 'log-only-setup.md')
        ]
      }
    ]
  },
  {
    id: 'factory',
    title: 'Vinaya Factory',
    href: `${S}/factory`,
    line: 'From a document to merged code',
    sections: [
      {
        title: 'Vinaya Factory',
        pages: [
          md(S, 'factory', 'Software factory', 'Five stages, three stations and their switches', 'software-factory.md')
        ]
      }
    ]
  },
  {
    id: 'process',
    title: 'Vinaya Harness',
    href: P,
    line: 'Ways of work, stages, agents and gates',
    sections: [
      {
        title: 'Start',
        pages: [
          {
            title: 'Overview',
            href: P,
            line: 'The process from product work to merge and back',
            source: '1.2-overview.md'
          }
        ]
      },
      {
        title: 'Ways of work',
        pages: [
          md(
            `${P}/guides`,
            'from-a-goal',
            'Complex work',
            'Complex work: a milestone, tranches, many tasks',
            'guide-from-a-goal.md'
          ),
          md(
            `${P}/guides`,
            'from-a-tranche',
            'Medium work',
            'Medium work: one feature, several tasks',
            'guide-from-a-tranche.md'
          ),
          md(
            `${P}/guides`,
            'from-a-document',
            'From a document',
            'One command, from a document to a running batch',
            'guide-from-a-document.md'
          ),
          md(
            `${P}/guides`,
            'from-one-issue',
            'Simple task',
            'A single fix as a backlog Issue',
            'guide-from-one-issue.md'
          ),
          md(`${P}/guides`, 'vibe-issue', 'Vibe issue', 'Work live with one agent, then ship it', 'guide-vibe-issue.md')
        ]
      },
      {
        title: 'Stages',
        pages: [
          {
            title: 'Thinking',
            href: `${P}/thinking`,
            line: 'What enters execution',
            source: '1.2.1-thinking.md',
            children: [
              md(
                `${P}/thinking`,
                'goals-and-milestones',
                'Goals and milestones',
                'The Architect and the Goal',
                '1.2.1.1-goals-and-milestones.md'
              ),
              md(
                `${P}/thinking`,
                'tranches-and-tasks',
                'Tranches and tasks',
                'The Planner, tranches and Issues',
                '1.2.1.2-tranches-and-tasks.md'
              ),
              md(`${P}/thinking`, 'issue-kinds', 'Issue kinds', 'Planned, backlog, vibe', '1.2.1.3-issue-kinds.md'),
              md(
                `${P}/thinking`,
                'readiness-and-frozen-brief',
                'Readiness and the frozen brief',
                'Checked facts and the brief',
                '1.2.1.4-readiness-and-frozen-brief.md'
              )
            ]
          },
          {
            title: 'Executing',
            href: `${P}/executing`,
            line: 'One Issue in, one mergeable pull request out',
            source: '1.2.2-executing.md',
            children: [
              md(`${P}/executing`, 'the-loop', 'The loop', 'Developer, reviewers, rounds', '1.2.2.1-the-loop.md'),
              md(`${P}/executing`, 'batches', 'Batches', 'Many Issues within capacity', '1.2.2.2-batches.md'),
              md(
                `${P}/executing`,
                'vibe-issue',
                'Vibe issue',
                'The Principal and an agent, live',
                '1.2.2.3-vibe-issue.md'
              ),
              md(
                `${P}/executing`,
                'the-operator',
                'The Operator',
                'Six tools to run a task',
                '1.2.2.4-the-operator.md'
              ),
              md(
                `${P}/executing`,
                'pauses-and-rulings',
                'Pauses and rulings',
                'Who acts when a run stops',
                '1.2.2.5-pauses-and-rulings.md'
              ),
              md(
                `${P}/executing`,
                'parent-and-integration-branches',
                'Parent and integration branches',
                'Where work lands',
                '1.2.2.6-parent-and-integration-branches.md'
              )
            ]
          },
          {
            title: 'Retrospecting',
            href: `${P}/retrospecting`,
            line: 'Archiving after merge',
            source: '1.2.3-retrospecting.md',
            children: [
              md(`${P}/retrospecting`, 'task-close', 'Task close', 'The Archivist on merge', '1.2.3.1-task-close.md'),
              md(
                `${P}/retrospecting`,
                'tranche-and-milestone-close',
                'Tranche and Milestone close',
                'The Tranche Archivist',
                '1.2.3.2-tranche-and-milestone-close.md'
              ),
              md(`${P}/retrospecting`, 'ring2-audits', 'Ring 2 audits', 'Drift after merge', '1.2.3.3-ring2-audits.md')
            ]
          }
        ]
      },
      {
        title: 'Agents',
        pages: [
          { title: 'Roles', href: `${P}/roles`, line: 'Who does what, and the hand-offs', source: '1.2.5-roles.md' },
          {
            title: 'Working with it',
            href: `${P}/working-with-it`,
            line: 'The three commands, rulings, Mission Control',
            source: '1.2.6-working-with-it.md'
          }
        ]
      },
      {
        title: 'Capabilities',
        pages: [
          md(
            P,
            'sandboxed-agents',
            'Sandboxed agents',
            'Separate worktrees and agent permissions',
            'sandboxed-agents.md'
          ),
          md(P, 'tracker', 'Tracker', 'GitHub Issues and Milestones', 'tracker.md'),
          md(P, 'forge', 'Forge', 'Branches, pull requests, checks and merge', 'forge.md'),
          {
            title: 'Gates',
            href: `${P}/gates`,
            line: 'The rings and all 37 checks',
            source: '1.2.4-gates.md',
            children: [
              md(
                `${P}/gates`,
                'ring0-commit-checks',
                'Ring 0 commit checks',
                'Eleven checks at commit',
                '1.2.4.1-ring0-commit-checks.md'
              ),
              md(
                `${P}/gates`,
                'ring0-push-checks',
                'Ring 0 push checks',
                'Fourteen checks at push',
                '1.2.4.2-ring0-push-checks.md'
              ),
              md(
                `${P}/gates`,
                'ring1-pull-request-checks',
                'Ring 1 pull request checks',
                'Seven checks on the pull request',
                '1.2.4.3-ring1-pull-request-checks.md'
              ),
              md(
                `${P}/gates`,
                'ring1-issue-checks',
                'Ring 1 Issue checks',
                'Five checks at Issue write',
                '1.2.4.4-ring1-issue-checks.md'
              ),
              md(
                `${P}/gates`,
                'mechanisms-outside-the-registry',
                'Mechanisms outside the registry',
                'Hooks, workflows and audits beyond the 37 checks',
                '1.2.4.5-gate-mechanisms.md'
              )
            ]
          }
        ]
      }
    ]
  },
  {
    id: 'brain',
    title: 'Vinaya Brain',
    href: `${F}/brain`,
    line: 'See, measure, learn and improve',
    sections: [
      {
        title: 'Vinaya Brain',
        pages: [
          {
            title: 'Overview',
            href: `${F}/brain`,
            line: 'What the Brain shows, measures, finds and proposes',
            source: 'brain-overview.md'
          },
          {
            title: 'Telemetry',
            href: `${F}/telemetry`,
            line: 'The engine under Statistics and findings',
            source: 'telemetry.md'
          },
          {
            title: 'Run Vinaya Brain',
            href: `${F}/brain/run`,
            line: 'On your machine, or on a server for your team',
            source: '1.1.2-run-brain.md',
            children: [
              md(
                `${F}/brain`,
                'mission-control',
                'Mission Control',
                'The live view of work in flight',
                '1.1.2.1-mission-control.md'
              ),
              md(
                `${F}/brain`,
                'statistics',
                'Statistics',
                'Ten questions answered from the Log',
                '1.1.2.2-statistics.md'
              ),
              md(
                `${F}/brain`,
                'many-repositories',
                'Many repositories',
                'One page across repositories',
                '1.1.2.3-many-repositories.md'
              )
            ]
          },
          md(`${F}/brain`, 'findings', 'Findings', 'What keeps repeating across runs', 'brain-findings.md'),
          {
            title: 'Proposals',
            href: `${F}/proposals`,
            line: 'One finding, one proposed change, one decision',
            source: '1.1.4-self-improvement.md'
          }
        ]
      }
    ]
  },
  {
    id: 'log',
    title: 'Log',
    href: `${F}/log`,
    line: 'The record of each run',
    sections: [
      {
        title: 'Guides',
        pages: [
          {
            title: 'Overview',
            href: `${F}/log`,
            line: 'The record of every run',
            source: '1.1.1-log.md'
          },
          md(`${F}/log`, 'narration', 'Narration', 'Read a run in plain language', 'log-narration.md'),
          md(`${F}/log`, 'delivery', 'Delivery', 'The local copy, and where it is sent', '1.1.1.2-delivery.md'),
          md(`${F}/log`, 'sdk', 'Log SDK', 'Record your own loop or workflow', '1.1.1.6-log-sdk.md')
        ]
      },
      {
        title: 'Reference',
        pages: [
          md(
            `${F}/log`,
            'event-contract',
            'Event contract',
            'Runs, spans, events and names',
            '1.1.1.1-event-contract.md'
          ),
          md(`${F}/log`, 'custom-events', 'Custom events', 'Declare your own events', '1.1.1.3-custom-events.md'),
          md(
            `${F}/log`,
            'redaction-and-trust',
            'Redaction and trust',
            'Secrets and provenance',
            '1.1.1.5-redaction-and-trust.md'
          )
        ]
      }
    ]
  },
  {
    id: 'configuration',
    title: 'Configuration',
    href: `${F}/configuration`,
    line: 'Settings and trust',
    sections: [
      {
        title: 'Configuration',
        pages: [
          {
            title: 'Configuration',
            href: `${F}/configuration`,
            line: 'The harness keys of vinaya.config.json',
            source: '1.1.5-configuration.md',
            children: [
              md(
                `${F}/configuration`,
                'the-file-and-its-keys',
                'The file and its keys',
                'Every key, its owner and default',
                '1.1.5.1-the-file-and-its-keys.md'
              ),
              md(`${F}/configuration`, 'trust', 'Trust', 'What is read from the default branch', '1.1.5.2-trust.md'),
              md(
                `${F}/configuration`,
                'setup-commands',
                'Setup commands',
                'init, doctor, upgrade, eject',
                '1.1.5.3-setup-commands.md'
              )
            ]
          }
        ]
      }
    ]
  },
  {
    id: 'reference',
    title: 'Reference',
    href: '/docs/reference/overview',
    line: 'CLI, Dev Process, integrations and checks',
    sections: [
      {
        title: 'Start',
        pages: [
          md('/docs/reference', 'overview', 'Reference', 'Find commands, contracts and checks', 'reference-overview.md')
        ]
      },
      {
        title: 'Under the hood',
        pages: [
          {
            title: 'Dev Process',
            href: `${D}/overview`,
            line: 'The contract between the harness and a workflow',
            source: '1.1.3-dev-process.md'
          },
          md(
            D,
            'process-contract',
            'Process contract',
            'What every process must define, including the generic gates',
            '1.1.3.1-process-contract.md'
          ),
          md(D, 'adapters', 'Adapters', 'Tracker, forge, agents and the Log', '1.1.3.2-adapters.md'),
          md(D, 'loader', 'Loader', 'Install, pin, upgrade, resume', '1.1.3.3-loader.md'),
          md(D, 'conformance', 'Conformance', 'Proving a different process runs unchanged', '1.1.3.4-conformance.md'),
          md(D, 'logging', 'Logging', 'What a process supplies so the Log records its runs', 'dev-process-logging.md')
        ]
      },
      {
        title: 'CLI',
        pages: [
          {
            title: 'Harness commands',
            href: C,
            line: 'Install, run tasks, work live, rulings, Vinaya Brain',
            source: '1.1.6-cli.md'
          },
          md(C, 'vinaya-process', 'Vinaya process commands', 'The three agent commands', 'cli-vinaya-process.md')
        ]
      },
      {
        title: 'Integration',
        pages: [
          md(
            I,
            'process-contract',
            'Process contract',
            'The six elements, identities, declarations',
            'integration-process-contract.md'
          ),
          md(I, 'adapters', 'Adapters', 'GitHub, claude or codex, the Log destination', 'integration-adapters.md'),
          md(I, 'loader', 'Loader', 'Package, selection, pinning', 'integration-loader.md'),
          md(I, 'conformance', 'Conformance', 'When Vinaya conforms', 'integration-conformance.md'),
          md(I, 'logging', 'Logging', 'Log records mapped to the generic families', 'integration-logging.md')
        ]
      },
      {
        title: 'Reference',
        pages: [
          { title: 'Checks catalog', href: `${P}/checks`, line: 'All 37 checks, filterable' },
          {
            title: 'Events',
            href: `${P}/events`,
            line: 'Every span and event of the Log',
            source: '1.2-log-event-reference.md'
          },
          {
            title: 'Vinaya keys',
            href: `${P}/vinaya-keys`,
            line: 'The process keys of vinaya.config.json',
            source: '1.2.7-vinaya-keys.md'
          },
          {
            title: 'Glossary',
            href: `${P}/glossary`,
            line: 'Plain definitions of the words the docs use',
            source: 'glossary.md'
          }
        ]
      }
    ]
  }
]

/** Top-level config keys by half; nested keys follow their parent. Removed keys are not shown. */
export const HARNESS_KEYS = [
  'logs',
  'runtimeDir',
  'dispatch',
  'runner',
  'principals',
  'releaseActor',
  'managed',
  'ci',
  'tokens',
  'findings',
  'council'
]
export const PROCESS_KEYS = [
  'roles',
  'briefSchema',
  'reviewPolicy',
  'factoryMode',
  'vibeAutoMerge',
  'batch',
  'scopeBoundary',
  'planning',
  'projects',
  'blastRadius',
  'checks',
  'rings',
  'prePush',
  'generatedOutputs',
  'securityScan',
  'gateCutovers',
  'proseGates',
  'decisionRecords',
  'report'
]

export const topKey = (key: string) => key.split('.')[0] ?? key

/** Every docs page in reading order: the two sets in turn, each page followed by its children. */
export const DOCS_PAGES: (DocsPage & { group: DocsGroup; section: string; parent?: DocsPage })[] = DOCS_NAV.flatMap(
  (group) =>
    group.sections.flatMap((section) =>
      section.pages.flatMap((page) => [
        { ...page, group, section: section.title },
        ...(page.children ?? []).map((child) => ({ ...child, group, section: section.title, parent: page }))
      ])
    )
)

/** The docs set a path belongs to; any other path shows Start. */
export const groupForPath = (path: string) =>
  DOCS_PAGES.find((page) => page.href === path)?.group ??
  DOCS_NAV.find((g) => [g.href, ...(g.prefixes ?? [])].some((p) => path === p || path.startsWith(`${p}/`))) ??
  DOCS_NAV[0]

/** The page at `href`, with its group and, for a child page, its parent. */
export const findDocsPage = (href: string) => DOCS_PAGES.find((p) => p.href === href)

/** The page before and after `href` in its docs set's reading order, for the pager at a page's end. */
export function pageNeighbours(href: string) {
  const page = findDocsPage(href)
  const pages = DOCS_PAGES.filter((p) => p.group === page?.group)
  const i = pages.findIndex((p) => p.href === href)
  return { prev: i > 0 ? pages[i - 1] : undefined, next: i >= 0 ? pages[i + 1] : undefined }
}

/** The anchor id of a section heading, shared by the heading and the page's contents list. */
export const sectionId = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
