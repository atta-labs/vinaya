import type { ComponentType } from 'react'
import { AGENT_ICONS, type IconProps, VinayaMarkIcon } from '@vinaya/ui'
import { VinayaHarnessIcon, VinayaEngineIcon, GetStartedIcon, FeaturesIcon, DevProcessIcon, CliIcon } from './harness'
import { LogIcon, NarrationIcon, TelemetryIcon, RunBrainIcon, SelfImprovementIcon, ConfigurationIcon } from './features'
import {
  IntegrationIcon,
  ThinkingIcon,
  ExecutingIcon,
  RetrospectingIcon,
  GatesIcon,
  UsingItIcon,
  GuidesIcon,
  ReferenceIcon,
  PartsIcon,
  LifeCycleIcon
} from './subjects'
import { VinayaProcessIcon } from './process'
import { FindingsIcon, ProposalsIcon, VinayaBrainIcon } from './brain'
import {
  SandboxIcon,
  ClaudeOrCodexIcon,
  SandboxedAgentsIcon,
  DesktopAppIcon,
  TrackerIcon,
  ForgeIcon,
  MachineIcon,
  ReviewedIcon,
  WhoDecidesIcon,
  InScopeIcon,
  EvidenceIcon,
  FactoryModeIcon,
  LogServerIcon,
  OwnChecksIcon,
  ComplexWorkIcon,
  MediumWorkIcon,
  SimpleTaskIcon,
  HotIssueIcon,
  ToolCatalogueIcon,
  MissionControlIcon,
  OwnLoopIcon,
  LogSdkIcon,
  EventsIcon,
  DeliveryIcon,
  ShippingIcon,
  ArchitectAndPlannerIcon,
  PlannerAndReviewerIcon,
  DeveloperAndReviewersIcon,
  ArchivistAndImproverIcon
} from './topics'

// Product, agent and index-subject drawings share one registry across menus, pages and docs.
type Icon = ComponentType<IconProps>

export const ELEMENT_ICONS = {
  'vinaya-mark': VinayaMarkIcon,
  'vinaya-harness': VinayaHarnessIcon,
  'vinaya-engine': VinayaEngineIcon,
  'vinaya-brain': VinayaBrainIcon,
  ...AGENT_ICONS,
  'architect-and-planner': ArchitectAndPlannerIcon,
  'planner-and-reviewer': PlannerAndReviewerIcon,
  'developer-and-reviewers': DeveloperAndReviewersIcon,
  'archivist-and-improver': ArchivistAndImproverIcon,
  log: LogIcon,
  telemetry: TelemetryIcon,
  'run-brain': RunBrainIcon,
  'self-improvement': SelfImprovementIcon,
  findings: FindingsIcon,
  proposals: ProposalsIcon,
  configuration: ConfigurationIcon,
  'dev-process': DevProcessIcon,
  cli: CliIcon,
  'get-started': GetStartedIcon,
  features: FeaturesIcon,
  integration: IntegrationIcon,
  thinking: ThinkingIcon,
  executing: ExecutingIcon,
  retrospecting: RetrospectingIcon,
  gates: GatesIcon,
  'using-it': UsingItIcon,
  guides: GuidesIcon,
  reference: ReferenceIcon,
  parts: PartsIcon,
  'life-cycle': LifeCycleIcon,
  'vinaya-process': VinayaProcessIcon,
  sandbox: SandboxIcon,
  'claude-or-codex': ClaudeOrCodexIcon,
  'sandboxed-agents': SandboxedAgentsIcon,
  narration: NarrationIcon,
  'desktop-app': DesktopAppIcon,
  tracker: TrackerIcon,
  forge: ForgeIcon,
  machine: MachineIcon,
  reviewed: ReviewedIcon,
  'who-decides': WhoDecidesIcon,
  'in-scope': InScopeIcon,
  evidence: EvidenceIcon,
  'factory-mode': FactoryModeIcon,
  'log-server': LogServerIcon,
  'own-checks': OwnChecksIcon,
  'complex-work': ComplexWorkIcon,
  'medium-work': MediumWorkIcon,
  'simple-task': SimpleTaskIcon,
  'hot-issue': HotIssueIcon,
  'tool-catalogue': ToolCatalogueIcon,
  'mission-control': MissionControlIcon,
  'own-loop': OwnLoopIcon,
  'log-sdk': LogSdkIcon,
  events: EventsIcon,
  delivery: DeliveryIcon,
  shipping: ShippingIcon
} satisfies Record<string, Icon>

export type Element = keyof typeof ELEMENT_ICONS

/** Each element's docs page. */
const DOCS_PAGE: Record<string, Element> = {
  '/docs/start': 'vinaya-harness',
  '/docs/start/get-started': 'get-started',
  '/docs/start/factory': 'factory-mode',
  '/docs/start/cli': 'cli',
  '/docs/features': 'features',
  '/docs/features/log': 'log',
  '/docs/features/telemetry': 'telemetry',
  '/docs/features/brain/run': 'run-brain',
  '/docs/features/proposals': 'self-improvement',
  '/docs/features/configuration': 'configuration',
  '/docs/features/configuration/the-file-and-its-keys': 'configuration',
  '/docs/dev-process/overview': 'dev-process',
  '/docs/process': 'vinaya-process',
  '/docs/process/thinking': 'thinking',
  '/docs/process/executing': 'executing',
  '/docs/process/retrospecting': 'retrospecting',
  '/docs/process/gates': 'gates'
}

/** The icon of the element a docs page is about, or none for a page that is not one element. */
export function iconForHref(href: string): Icon | undefined {
  const element = DOCS_PAGE[href.split('#')[0] ?? href]
  return element ? ELEMENT_ICONS[element] : undefined
}

/** Names that differ from their element's key once lower-cased and hyphenated. */
const NAME_ALIASES: Record<string, Element> = {
  docs: 'reference',
  'ways-of-work': 'guides',
  'vibe-issue': 'hot-issue',
  'what-you-get': 'gates',
  'three-stages': 'life-cycle',
  stages: 'life-cycle',
  // the Harness's stages: Define is the process's Thinking, Build its Executing, Merge lands what was reviewed
  define: 'thinking',
  build: 'executing',
  merge: 'reviewed',
  'vinaya-factory': 'factory-mode',
  'software-factory': 'factory-mode',
  capabilities: 'gates',
  'under-the-hood': 'dev-process',
  start: 'get-started',
  agents: 'agent',
  roles: 'agent',
  // the Plan reviewer judges the Planner's draft: the plan review loop's drawing
  'plan-reviewer': 'planner-and-reviewer',
  'self-improve': 'self-improvement',
  'self-improving': 'self-improvement',
  // the top bar's rows and the pages they lead to, by their titles
  'claude-code-or-codex': 'claude-or-codex',
  'agents-in-a-sandbox': 'sandbox',
  'your-tracker': 'tracker',
  'your-forge': 'forge',
  'nothing-merges-unreviewed': 'reviewed',
  'every-task-stays-in-scope': 'in-scope',
  'evidence-is-always-current': 'evidence',
  'pull-request-checks': 'gates',
  'task-scope': 'gates',
  'evidence-freshness': 'gates',
  'all-checks': 'gates',
  'your-own-checks': 'own-checks',
  'with-your-own-loop': 'own-loop',
  'all-settings': 'configuration',
  // the harness's own loop is the infinity with the harness at its crossing
  loop: 'self-improvement',
  'how-it-is-built': 'parts',
  brain: 'vinaya-brain',
  // Statistics is what Telemetry counts, shown: it takes Telemetry's drawing
  statistics: 'telemetry',
  // the Brain's steps, by their verbs
  learn: 'findings',
  improve: 'proposals'
}

/**
 * The icon of the product, agent or subject a name names ("Log", "Security Reviewer", "The Vinaya Harness",
 * "Using it"), or none for a name with no drawing. Every heading, card, table cell and menu item that shows
 * a name finds its icon here.
 */
export function iconForName(name: string): Icon | undefined {
  const key = name
    .trim()
    .toLowerCase()
    .replace(/^the\s+/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  const element = Object.hasOwn(ELEMENT_ICONS, key) ? (key as Element) : NAME_ALIASES[key]
  return element ? ELEMENT_ICONS[element] : undefined
}

/** A docs page's icon: the element its address is about, else the one its title names. */
export const iconForPage = (page: { href: string; title: string }) => iconForHref(page.href) ?? iconForName(page.title)
