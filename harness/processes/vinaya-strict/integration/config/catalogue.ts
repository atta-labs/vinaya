import type { OwnFilePolicy, Setting } from '@attalabs/vinaya-settings'
import { z } from 'zod'
import type { ProductException } from '../../tools/reader-resolvable-prose'
import { DEFAULT_COLLISION_THRESHOLD } from '../../tools/task-contract/collision-threshold'
import { DEFAULT_RELEASE_ACTOR } from '../../tools/task-contract/release-actor'
import {
  CODE_REVIEW_SEVERITY_ORDER,
  DEFAULT_REVIEW_POLICY,
  SECURITY_SEVERITY_ORDER
} from '../../tools/task-contract/review-policy'
import { DEFAULT_REVIEW_AGENT, DEFAULT_REVIEW_ROUND_LIMIT, VINAYA_CONFIG_FRAGMENT } from './vinaya-config-fragment.js'

/*
 * The settings of Vinaya's own keys, one entry each. Each says which copy of the team's file it is read from and what
 * a person's own file may do, as `vinaya-config-section.ts` and its callers do. Valid values are the schema's own
 * (`vinaya-config-fragment.ts`), except where a resolver or a personal reader accepts fewer.
 */

type Copy = 'checkout' | 'default-branch'

type Facts<T> = Pick<Setting<T>, 'help' | 'group'> & {
  schema: z.ZodType<unknown, z.ZodTypeDef, unknown>
  default?: T
} & Partial<Pick<Setting<T>, 'machineFile' | 'ownFile'>>

function entry<T, C extends Copy>(readFrom: C, name: string, facts: Facts<T>): Setting<T, C> {
  return {
    name,
    machineFile: 'may-set',
    ownFile: { may: 'nothing' },
    writtenBy: 'team',
    public: true,
    ...facts,
    default: facts.default as T,
    schema: facts.schema as z.ZodType<T, z.ZodTypeDef, unknown>,
    readFrom
  }
}

/** Read from the team's file of the working tree. */
const checkout = <T>(name: string, facts: Facts<T>) => entry<T, 'checkout'>('checkout', name, facts)

/** Read from the default branch alone, so a change under review cannot set it. The machine-wide file never stands in. */
const protect = <T>(name: string, facts: Facts<T>) =>
  entry<T, 'default-branch'>('default-branch', name, { ...facts, machineFile: 'ignored' })

const choose = { may: 'choose' } as const
/** A choice that counts whatever role a process has and whichever worktree it runs in. */
const chooseAnywhere = { may: 'choose', anywhere: true } as const
/** A switch a person may only turn off. */
const onlyOff: OwnFilePolicy<boolean> = { may: 'tighten', careful: false, looser: true }

const fragment = VINAYA_CONFIG_FRAGMENT
const briefSchema = fragment.briefSchema.unwrap().shape
const proseGates = fragment.proseGates.unwrap().shape
const sourceComments = proseGates.sourceComments.unwrap().shape
const dispatch = fragment.dispatch.unwrap().shape
const planning = fragment.planning.unwrap().shape
const reviewModel = planning.reviewModel.unwrap().shape
const gateCutovers = fragment.gateCutovers.unwrap().shape
const prePush = fragment.prePush.unwrap().shape
const readyTests = prePush.readyTests.unwrap().shape
const requiredCi = prePush.requiredCi.unwrap().shape
const generatedOutputs = fragment.generatedOutputs.unwrap().shape
const commits = fragment.commits.unwrap().shape

/** The bound is a rule of the whole `report` group, so it is asked of the group. */
const report = fragment.report.unwrap()
const commandTimeoutMs = report.innerType().shape.commandTimeoutMs.superRefine((value, ctx) => {
  const checked = report.safeParse({ commandTimeoutMs: value })
  for (const issue of checked.success ? [] : checked.error.issues) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue.message })
  }
})

const briefSections = (kind: 'pr' | 'issue' | 'milestone', what: string) =>
  checkout<unknown>(`briefSchema.${kind}.sections`, {
    help: `The sections ${what} must carry.`,
    group: 'Briefs',
    schema: briefSchema[kind].unwrap().shape.sections
  })

const gateCutover = (key: keyof typeof gateCutovers, help: string) =>
  checkout<number | undefined>(`gateCutovers.${key}`, { help, group: 'Gates', schema: gateCutovers[key] })

/** A whole number of at least `least`, as `resolveReviewPolicy` and the personal reader both require. */
const pacing = (key: 'maxRounds' | 'maxTaskMinutes' | 'readyPushTimeoutMinutes', least: 0 | 1, help: string) =>
  protect<number>(`reviewPolicy.${key}`, {
    help,
    group: 'Review',
    schema: z.number().int().min(least),
    default: DEFAULT_REVIEW_POLICY[key],
    ownFile: choose
  })

const generated = (key: keyof typeof generatedOutputs) =>
  protect<string[] | undefined>(`generatedOutputs.${key}`, {
    help: `The files the ${key} generator may commit during a run.`,
    group: 'Runs',
    schema: generatedOutputs[key]
  })

const proseKey = <T = string | undefined>(name: string, help: string, schema: z.ZodTypeAny) =>
  checkout<T>(`proseGates.${name}`, { help, group: 'Writing', schema })

/** Every setting of Vinaya's own keys, by name. */
export const VINAYA_SETTINGS = {
  roles: checkout<unknown>('roles', {
    help: "The repository's own role contracts, added or in place of Vinaya's.",
    group: 'Agents',
    schema: fragment.roles,
    machineFile: 'ignored'
  }),
  'briefSchema.pr.sections': briefSections('pr', "a pull request's body"),
  'briefSchema.issue.sections': briefSections('issue', "an Issue's body"),
  'briefSchema.milestone.sections': briefSections('milestone', "a Milestone's body"),
  'briefSchema.ack': checkout<unknown>('briefSchema.ack', {
    help: 'Built-in sections left out on purpose, so the health report does not name them.',
    group: 'Briefs',
    schema: briefSchema.ack
  }),
  principals: protect<string[] | undefined>('principals', {
    help: 'The logins whose rulings and verdicts are trusted.',
    group: 'Merge',
    schema: fragment.principals
  }),
  releaseActor: protect<string>('releaseActor', {
    help: 'The author of the Changesets release pull request.',
    group: 'Merge',
    schema: fragment.releaseActor,
    default: DEFAULT_RELEASE_ACTOR
  }),
  'tokens.collect': checkout<string | undefined>('tokens.collect', {
    help: 'The program that reports token use on another agent host.',
    group: 'Agents',
    schema: fragment.tokens.unwrap().shape.collect,
    // A command that runs on this computer: only the repository's own file may name one.
    machineFile: 'ignored'
  }),
  'blastRadius.extraDomains': checkout<string[] | undefined>('blastRadius.extraDomains', {
    help: 'More folders that count as shared between tasks.',
    group: 'Planning',
    schema: fragment.blastRadius.unwrap().shape.extraDomains
  }),
  'proseGates.doctrineRoot': proseKey(
    'doctrineRoot',
    'The doctrine folder the writing checks read.',
    proseGates.doctrineRoot
  ),
  'proseGates.readerFacingPrefix': proseKey(
    'readerFacingPrefix',
    'The folder of the pages readers see.',
    proseGates.readerFacingPrefix
  ),
  'proseGates.readerFacingSuffix': proseKey(
    'readerFacingSuffix',
    'The file name ending of the pages readers see.',
    proseGates.readerFacingSuffix
  ),
  'proseGates.legacySlugDir': proseKey(
    'legacySlugDir',
    'The folder of archived work whose names prose may not cite.',
    proseGates.legacySlugDir
  ),
  'proseGates.sourceComments.globs': proseKey<string[] | undefined>(
    'sourceComments.globs',
    'The folders whose source comments are checked.',
    sourceComments.globs
  ),
  'proseGates.sourceComments.allowlist': proseKey<string[] | undefined>(
    'sourceComments.allowlist',
    'Source files whose comments are not checked.',
    sourceComments.allowlist
  ),
  'proseGates.sourceComments.severity': proseKey(
    'sourceComments.severity',
    'Whether a finding in a source comment fails the check.',
    sourceComments.severity
  ),
  'proseGates.specGrandfather': proseKey<unknown>(
    'specGrandfather',
    'Specification files allowed the findings they already have.',
    proseGates.specGrandfather
  ),
  'proseGates.specPaths': proseKey<string[] | undefined>(
    'specPaths',
    'More files checked as specifications.',
    proseGates.specPaths
  ),
  'proseGates.productPaths': proseKey<string[] | undefined>(
    'productPaths',
    'The product code that may not cite planning names.',
    proseGates.productPaths
  ),
  'proseGates.productExceptions': proseKey<ProductException[] | undefined>(
    'productExceptions',
    'Files and cited texts the product code rules leave alone.',
    proseGates.productExceptions
  ),
  'proseGates.published.allow': proseKey<string[] | undefined>(
    'published.allow',
    'Text left out before published writing is checked.',
    proseGates.published.unwrap().shape.allow
  ),
  'proseGates.rules': proseKey<unknown>('rules', 'The writing rules the prose checks run.', proseGates.rules),
  projects: checkout<unknown>('projects', {
    help: 'The projects of the repository.',
    group: 'Planning',
    schema: fragment.projects
  }),
  'dispatch.timeoutMs': checkout<number>('dispatch.timeoutMs', {
    help: "The longest time of a Developer's turn, in milliseconds.",
    group: 'Agents',
    schema: dispatch.timeoutMs,
    default: 14_400_000,
    ownFile: choose
  }),
  'dispatch.reviewerTimeoutMs': checkout<number>('dispatch.reviewerTimeoutMs', {
    help: "The longest time of a reviewer's turn, in milliseconds.",
    group: 'Agents',
    schema: dispatch.reviewerTimeoutMs,
    default: 1_200_000,
    ownFile: choose
  }),
  'dispatch.killGraceMs': checkout<number | undefined>('dispatch.killGraceMs', {
    help: 'The time a stopped agent has before it is killed, in milliseconds.',
    group: 'Agents',
    schema: dispatch.killGraceMs
  }),
  'dispatch.agent': checkout<'claude' | 'codex' | undefined>('dispatch.agent', {
    help: 'The coding agent a turn runs on when a command names none.',
    group: 'Agents',
    schema: dispatch.agent,
    ownFile: choose
  }),
  'batch.maxCapacity': checkout<number>('batch.maxCapacity', {
    help: 'The most tasks a batch runs at once.',
    group: 'Runs',
    schema: fragment.batch.unwrap().shape.maxCapacity,
    default: 1,
    ownFile: choose
  }),
  factoryMode: protect<boolean>('factoryMode', {
    help: "Whether a batch merges a ready task's pull request itself.",
    group: 'Merge',
    schema: fragment.factoryMode,
    default: false,
    ownFile: onlyOff
  }),
  vibeAutoMerge: protect<boolean>('vibeAutoMerge', {
    help: 'Whether `vinaya vibe ship` merges its own pull request.',
    group: 'Merge',
    schema: fragment.vibeAutoMerge,
    default: false,
    ownFile: onlyOff
  }),
  hardSettings: protect<string[]>('hardSettings', {
    help: 'The settings no personal file may change.',
    group: 'Merge',
    schema: fragment.hardSettings,
    default: []
  }),
  riskyChanges: protect<unknown>('riskyChanges', {
    help: 'The parts of the repository whose change a named person approves.',
    group: 'Merge',
    schema: fragment.riskyChanges
  }),
  scopeBoundary: protect<'refuse' | 'record'>('scopeBoundary', {
    help: "What a publication does with a path outside the task's Surface.",
    group: 'Merge',
    schema: fragment.scopeBoundary,
    default: 'refuse',
    ownFile: { may: 'tighten', careful: 'refuse', looser: 'record' }
  }),
  agentLocalPorts: protect<boolean>('agentLocalPorts', {
    help: "Whether an agent may use this machine's ports.",
    group: 'Agents',
    schema: fragment.agentLocalPorts,
    default: false,
    ownFile: onlyOff
  }),
  agentPackageServers: protect<string[]>('agentPackageServers', {
    help: 'More package servers an agent may reach.',
    group: 'Agents',
    // Host names are compared in lower case, each once.
    schema: fragment.agentPackageServers
      .unwrap()
      .transform((hosts) => [...new Set(hosts.map((host) => host.toLowerCase()))]),
    default: [],
    ownFile: { may: 'remove', normalize: (host) => host.toLowerCase() }
  }),
  'reviewPolicy.codeReviewThreshold': protect<string>('reviewPolicy.codeReviewThreshold', {
    help: 'The lowest code review severity that blocks.',
    group: 'Review',
    schema: z.enum(CODE_REVIEW_SEVERITY_ORDER as unknown as [string, ...string[]]),
    default: DEFAULT_REVIEW_POLICY.codeReviewThreshold
  }),
  'reviewPolicy.securityThreshold': protect<string>('reviewPolicy.securityThreshold', {
    help: 'The lowest security severity that blocks.',
    group: 'Review',
    schema: z.enum(SECURITY_SEVERITY_ORDER as unknown as [string, ...string[]]),
    default: DEFAULT_REVIEW_POLICY.securityThreshold
  }),
  'reviewPolicy.maxRounds': pacing('maxRounds', 1, 'The most review rounds of a task.'),
  'reviewPolicy.maxTaskMinutes': pacing('maxTaskMinutes', 0, "A task's time budget in minutes; 0 turns it off."),
  'reviewPolicy.readyPushTimeoutMinutes': pacing(
    'readyPushTimeoutMinutes',
    1,
    'The longest test run of the ready push, in minutes.'
  ),
  'securityScan.command': protect<string[] | undefined>('securityScan.command', {
    help: 'The scanner run over changed agent configuration before the security review.',
    group: 'Review',
    schema: fragment.securityScan.unwrap().shape.command
  }),
  // The review gate reads this one from the default branch and other gates from the checkout: the default branch wins.
  'gateCutovers.objectivesSinceIssue': protect<number | undefined>('gateCutovers.objectivesSinceIssue', {
    help: 'The first Issue that must state objectives.',
    group: 'Gates',
    schema: gateCutovers.objectivesSinceIssue
  }),
  'gateCutovers.briefSectionsSinceIssue': gateCutover(
    'briefSectionsSinceIssue',
    'The first Issue that must carry the brief sections.'
  ),
  'gateCutovers.documentationSinceIssue': gateCutover(
    'documentationSinceIssue',
    'The first Issue that must name its documentation.'
  ),
  'gateCutovers.briefRulesSincePr': gateCutover('briefRulesSincePr', 'The first pull request the brief rules judge.'),
  'gateCutovers.agentBoxesRefusedSincePr': gateCutover(
    'agentBoxesRefusedSincePr',
    'The first pull request refused for agent check boxes.'
  ),
  'planning.collisionThreshold': checkout<number>('planning.collisionThreshold', {
    help: 'How many shared files make two tasks declare a conflict; 0 turns it off.',
    group: 'Planning',
    schema: planning.collisionThreshold,
    default: DEFAULT_COLLISION_THRESHOLD
  }),
  'planning.reviewRoundLimit': checkout<number>('planning.reviewRoundLimit', {
    help: 'The plan review rounds without progress before the Principal decides.',
    group: 'Planning',
    schema: planning.reviewRoundLimit,
    default: DEFAULT_REVIEW_ROUND_LIMIT,
    ownFile: chooseAnywhere
  }),
  'planning.reviewAgent': checkout<'same' | 'different'>('planning.reviewAgent', {
    help: 'Which agent reviews a plan.',
    group: 'Planning',
    schema: planning.reviewAgent,
    default: DEFAULT_REVIEW_AGENT
  }),
  'planning.reviewModel.claude': checkout<string | undefined>('planning.reviewModel.claude', {
    help: 'The model Claude Code reviews a plan with.',
    group: 'Planning',
    schema: reviewModel.claude,
    ownFile: chooseAnywhere
  }),
  'planning.reviewModel.codex': checkout<string | undefined>('planning.reviewModel.codex', {
    help: 'The model Codex reviews a plan with.',
    group: 'Planning',
    schema: reviewModel.codex,
    ownFile: chooseAnywhere
  }),
  'planning.autoApprove': protect<boolean>('planning.autoApprove', {
    help: 'Whether a reviewed plan is approved without a person.',
    group: 'Planning',
    schema: planning.autoApprove,
    default: false,
    ownFile: onlyOff
  }),
  'prePush.alwaysRun': checkout<string[] | undefined>('prePush.alwaysRun', {
    help: 'Test files that run on every push.',
    group: 'Tests',
    schema: prePush.alwaysRun
  }),
  'prePush.readyTests.mode': protect<string | undefined>('prePush.readyTests.mode', {
    help: 'Where the tests of the ready push run.',
    group: 'Tests',
    schema: readyTests.mode
  }),
  'prePush.readyTests.workflow': protect<string | undefined>('prePush.readyTests.workflow', {
    help: "The workflow that runs the ready push's tests.",
    group: 'Tests',
    schema: readyTests.workflow
  }),
  'prePush.readyTests.check': protect<string | undefined>('prePush.readyTests.check', {
    help: "The check that reports the ready push's tests.",
    group: 'Tests',
    schema: readyTests.check
  }),
  'prePush.requiredCi.workflow': protect<string | undefined>('prePush.requiredCi.workflow', {
    help: 'The workflow a publication must wait for.',
    group: 'Tests',
    schema: requiredCi.workflow
  }),
  'prePush.requiredCi.check': protect<string | undefined>('prePush.requiredCi.check', {
    help: 'The check a publication must wait for.',
    group: 'Tests',
    schema: requiredCi.check
  }),
  'prePush.roundTests': protect<'change' | undefined>('prePush.roundTests', {
    help: "Runs only the change's own tests in a review round.",
    group: 'Tests',
    schema: prePush.roundTests
  }),
  'prePush.advisoryWorkflows': protect<string[] | undefined>('prePush.advisoryWorkflows', {
    help: 'Workflows whose result never holds a run.',
    group: 'Tests',
    schema: prePush.advisoryWorkflows
  }),
  'report.commandTimeoutMs': checkout<number>('report.commandTimeoutMs', {
    help: 'The longest time of one evidence command, in milliseconds.',
    group: 'Runs',
    schema: commandTimeoutMs,
    default: 900_000,
    ownFile: choose
  }),
  'decisionRecords.path': checkout<string | undefined>('decisionRecords.path', {
    help: 'The folder that holds decision records; naming it turns them on.',
    group: 'Writing',
    schema: fragment.decisionRecords.unwrap().shape.path
  }),
  'generatedOutputs.managed-files': generated('managed-files'),
  'generatedOutputs.process-version': generated('process-version'),
  'generatedOutputs.package-compat-snapshot': generated('package-compat-snapshot'),
  'generatedOutputs.config-golden': generated('config-golden'),
  'generatedOutputs.loop-scenario-baseline': generated('loop-scenario-baseline'),
  'commits.pattern': checkout<string | undefined>('commits.pattern', {
    help: "The pattern a commit's first line must match.",
    group: 'Commits',
    schema: commits.pattern,
    machineFile: 'ignored'
  }),
  'commits.template': checkout<string | undefined>('commits.template', {
    help: 'The first line Vinaya writes for its own commits.',
    group: 'Commits',
    schema: commits.template,
    machineFile: 'ignored'
  })
} as const
