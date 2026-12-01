import type { ComponentType } from 'react'
import type { IconProps } from './icon-motion'
import {
  AgentIcon,
  ArchitectIcon,
  PlannerIcon,
  DeveloperIcon,
  ReviewerIcon,
  SecurityReviewerIcon,
  OperatorIcon,
  ArchivistIcon,
  TrancheArchivistIcon,
  ImproverIcon
} from './agents'
import { VinayaHarnessIcon, GetStartedIcon, FeaturesIcon, DevProcessIcon, CliIcon } from './harness'
import { LogIcon, NarrationIcon, TelemetryIcon, StudioIcon, SelfImprovementIcon, ConfigurationIcon } from './features'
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
  ArchitectAndPlannerIcon,
  DeveloperAndReviewersIcon,
  ArchivistAndImproverIcon
} from './topics'

// Product, agent and index-subject drawings share one registry across menus, pages and docs.
type Icon = ComponentType<IconProps>

export const ELEMENT_ICONS = {
  'vinaya-harness': VinayaHarnessIcon,
  'vinaya-brain': VinayaBrainIcon,
  agent: AgentIcon,
  architect: ArchitectIcon,
  planner: PlannerIcon,
  developer: DeveloperIcon,
  reviewer: ReviewerIcon,
  'security-reviewer': SecurityReviewerIcon,
  operator: OperatorIcon,
  archivist: ArchivistIcon,
  'tranche-archivist': TrancheArchivistIcon,
  improver: ImproverIcon,
  'architect-and-planner': ArchitectAndPlannerIcon,
  'developer-and-reviewers': DeveloperAndReviewersIcon,
  'archivist-and-improver': ArchivistAndImproverIcon,
  log: LogIcon,
  telemetry: TelemetryIcon,
  studio: StudioIcon,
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
  delivery: DeliveryIcon
} satisfies Record<string, Icon>

export type Element = keyof typeof ELEMENT_ICONS

/** Each element's docs page. */
const DOCS_PAGE: Record<string, Element> = {
  '/docs/start': 'vinaya-harness',
  '/docs/start/get-started': 'get-started',
  '/docs/start/cli': 'cli',
  '/docs/features': 'features',
  '/docs/features/log': 'log',
  '/docs/features/telemetry': 'telemetry',
  '/docs/features/studio': 'studio',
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
  'what-you-get': 'gates',
  'three-stages': 'life-cycle',
  capabilities: 'gates',
  'under-the-hood': 'dev-process',
  start: 'get-started',
  agents: 'agent',
  roles: 'agent',
  'self-improve': 'self-improvement',
  'self-improving': 'self-improvement',
  // the top bar's rows and the pages they lead to, by their titles
  'from-your-cli': 'cli',
  'from-your-desktop-app': 'desktop-app',
  'claude-code-or-codex': 'claude-or-codex',
  'agents-in-a-sandbox': 'sandbox',
  'from-your-tracker': 'tracker',
  'to-your-forge': 'forge',
  'local-or-remote': 'machine',
  'nothing-merges-unreviewed': 'reviewed',
  'every-task-stays-in-scope': 'in-scope',
  'evidence-is-always-current': 'evidence',
  'all-the-checks': 'gates',
  'your-log-server': 'log-server',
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
 * The icon of the product, agent or subject a name names ("Log", "Security Reviewer", "The Vinaya harness",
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
