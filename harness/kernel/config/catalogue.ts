import { LOG_SETTINGS } from '@attalabs/vinaya-log-sdk/settings-catalogue'
import type { OwnFilePolicy, Setting } from '@attalabs/vinaya-settings'
import type { z } from 'zod'
import {
  DEFAULT_TASK_RUNNER,
  engineRunnerName,
  fixedKernelFragment,
  type KernelConfigLeaves,
  kernelConfigFragment,
  logsKeys,
  MISSION_CONTROL_DEFAULT_MINUTES,
  type TaskRunner
} from './schema/config-schema.js'

/*
 * The settings of the kernel's keys, one entry each. Valid values are the schema's own (`schema/config-schema.ts`),
 * for the Log's entries too, whose names and defaults lie beside the Log's code. A website can load this file: it and what it imports need `zod` alone.
 */

type Facts<T> = Pick<Setting<T>, 'name' | 'help' | 'group' | 'default'> & {
  schema: z.ZodType<unknown, z.ZodTypeDef, unknown>
} & Partial<Pick<Setting<T>, 'machineFile' | 'ownFile' | 'writtenBy' | 'public' | 'unattended'>>

function entry<T, C extends 'checkout' | 'default-branch'>(readFrom: C, facts: Facts<T>): Setting<T, C> {
  return {
    machineFile: 'may-set',
    ownFile: { may: 'nothing' },
    writtenBy: 'team',
    public: true,
    ...facts,
    schema: facts.schema as z.ZodType<T, z.ZodTypeDef, unknown>,
    readFrom
  }
}

const checkout = <T>(facts: Facts<T>) => entry<T, 'checkout'>('checkout', facts)

const fixed = fixedKernelFragment()
const rings = fixed.rings.unwrap().shape
const findings = fixed.findings.unwrap().shape
const missionControl = fixed.missionControl.unwrap().innerType().shape
const council = fixed.council.unwrap().shape

export const RING_SETTINGS = {
  forgeWriteInterception: checkout<boolean>({
    name: 'rings.ring1_forgeWriteInterception',
    help: 'Whether a write to the code host is checked before it is sent.',
    group: 'Enforcement',
    schema: rings.ring1_forgeWriteInterception,
    default: true
  }),
  asyncAudits: checkout<boolean>({
    name: 'rings.ring2_asyncAudits',
    help: 'Whether the audits that follow a push or a merge run.',
    group: 'Enforcement',
    schema: rings.ring2_asyncAudits,
    default: true
  })
} as const

export const CI_SETUP_SETTING = checkout<string | undefined>({
  name: 'ci.setup',
  help: 'A command the generated check workflows run first.',
  group: 'Install',
  schema: fixed.ci.unwrap().shape.setup,
  default: undefined,
  // A command written into the repository's workflows: only its own file may give it.
  machineFile: 'ignored'
})

export const LOG_PUBLISH_SETTING = checkout<undefined>({
  name: 'logPublish',
  help: 'Removed: a file that still holds it is refused. Use `logs`.',
  group: 'Log',
  schema: fixed.logPublish,
  default: undefined
})

export const RUNTIME_DIR_SETTING = checkout<string | undefined>({
  name: 'runtimeDir',
  help: "The folder every file of a task's run lives under.",
  group: 'Runs',
  schema: fixed.runtimeDir,
  default: undefined,
  unattended: 'both-copies',
  // A machine-wide folder carries no repository segment.
  machineFile: 'ignored',
  public: false
})

export const RUNNER_SETTING = checkout<TaskRunner>({
  name: 'runner',
  help: 'The task runner.',
  group: 'Runs',
  // The Engine's earlier name is read as the Engine.
  schema: fixed.runner.unwrap().transform(engineRunnerName),
  default: DEFAULT_TASK_RUNNER
})

const findingsEntry = (key: keyof typeof findings, fallback: number, help: string) =>
  checkout<number>({
    name: `findings.${key}`,
    help,
    group: 'Findings',
    schema: findings[key].unwrap(),
    default: fallback
  })

export const FINDINGS_SETTINGS = {
  minRuns: findingsEntry('minRuns', 5, 'The fewest runs kept before any finding is returned.'),
  count: findingsEntry('count', 3, 'How many occurrences make a repeated finding.'),
  rounds: findingsEntry('rounds', 5, 'The round count above which a task is over.'),
  minutes: findingsEntry('minutes', 120, 'The run minutes above which a task is over.')
} as const

const missionControlEntry = (key: keyof typeof missionControl, fallback: number, help: string) =>
  checkout<number>({
    name: `missionControl.${key}`,
    help,
    group: 'Mission Control',
    schema: missionControl[key].unwrap(),
    default: fallback
  })

export const MISSION_CONTROL_SETTINGS = {
  quietMinutes: missionControlEntry(
    'quietMinutes',
    MISSION_CONTROL_DEFAULT_MINUTES.quiet,
    'Minutes of silence after which a run is shown quiet.'
  ),
  presumedDeadMinutes: missionControlEntry(
    'presumedDeadMinutes',
    MISSION_CONTROL_DEFAULT_MINUTES.presumedDead,
    'Minutes of silence after which a run is presumed dead.'
  )
} as const

type Automatic = NonNullable<z.infer<typeof council.automatic>>
type Advisor = NonNullable<z.infer<typeof council.advisor>>

/** A person's own file may only turn the command off on their computer, by writing `false`. */
const onlyOff = <T>(): OwnFilePolicy<T | boolean | undefined> => ({ may: 'tighten', careful: false, looser: true })

/** Read from the default branch: a start spends the person's subscription. */
const councilStart = <T>(key: 'automatic' | 'advisor', help: string) =>
  entry<T | boolean | undefined, 'default-branch'>('default-branch', {
    name: `council.${key}`,
    help,
    group: 'Council',
    schema: council[key].unwrap(),
    default: undefined,
    machineFile: 'ignored',
    ownFile: onlyOff<T>()
  })

export const COUNCIL_SETTINGS = {
  maxRuns: checkout<number>({
    name: 'council.maxRuns',
    help: 'The most runs one investigation reads.',
    group: 'Council',
    schema: council.maxRuns.unwrap(),
    default: 20,
    ownFile: { may: 'choose' }
  }),
  automatic: councilStart<Automatic>('automatic', 'Turns `vinaya council next` on.'),
  advisor: councilStart<Advisor>('advisor', 'Turns `vinaya council advise` on.')
} as const

/**
 * The Log's entries as the harness accepts them: names, help and defaults are the Log's, the valid values this
 * schema's. `logs` stays last, so a bad value is reported under the key that holds it.
 */
function logEntries<Events extends z.ZodTypeAny>(events: Events, logs: z.ZodTypeAny): Setting<any>[] {
  const keys = logsKeys(events)
  const otlp = keys.otlp.unwrap().shape
  const schemas: Record<keyof typeof LOG_SETTINGS, z.ZodTypeAny> = {
    folder: keys.folder,
    url: keys.url,
    otlpUrl: otlp.url.optional(),
    otlpHeaders: otlp.headers,
    headers: keys.headers,
    readHeaders: keys.readHeaders,
    keepDays: keys.keepDays.unwrap(),
    keepUnsentDays: keys.keepUnsentDays.unwrap(),
    sendSeconds: keys.sendSeconds.unwrap(),
    events: keys.events,
    logs
  }
  return (Object.keys(LOG_SETTINGS) as (keyof typeof LOG_SETTINGS)[]).map((key) => ({
    ...LOG_SETTINGS[key],
    schema: schemas[key]
  }))
}

/** Every setting of the kernel's keys, for the names a process supplies to `kernelConfigFragment`. */
export function kernelSettings<
  Vendors extends Readonly<[string, ...string[]]>,
  Events extends z.ZodTypeAny,
  CheckFields extends z.ZodRawShape
>(leaves: KernelConfigLeaves<Vendors, Events, CheckFields>): Setting<any>[] {
  const named = kernelConfigFragment(leaves)
  const managed = named.managed.unwrap().shape
  const managedEntry = (key: keyof typeof managed, help: string) =>
    checkout<unknown>({
      name: `managed.${key}`,
      help,
      group: 'Install',
      schema: managed[key],
      default: undefined,
      writtenBy: 'vinaya'
    })

  return [
    ...Object.values(RING_SETTINGS),
    checkout<unknown>({
      name: 'checks',
      help: "The repository's own checks and replacements of core checks.",
      group: 'Checks',
      schema: named.checks,
      default: undefined,
      // A check is a command: only the repository's own file may register one.
      machineFile: 'ignored'
    }),
    managedEntry('version', 'The version of the install record.'),
    managedEntry('files', 'The files the installer owns.'),
    managedEntry('blocks', 'The managed blocks inside files of the repository.'),
    managedEntry('labels', 'The labels the installer created.'),
    managedEntry('agents', 'The agents the installer set up.'),
    CI_SETUP_SETTING,
    LOG_PUBLISH_SETTING,
    RUNTIME_DIR_SETTING,
    RUNNER_SETTING,
    ...logEntries(leaves.logEvents, named.logs),
    ...Object.values(FINDINGS_SETTINGS),
    ...Object.values(MISSION_CONTROL_SETTINGS),
    ...Object.values(COUNCIL_SETTINGS)
  ]
}
