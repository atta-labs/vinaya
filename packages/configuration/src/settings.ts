/**
 * Every setting the Configuration screen shows, in its order and in plain words. The values are not here: the server
 * reads them from the repository's configuration and answers them by `id` (`ConfigurationAnswer`).
 */

import type { SettingEntry, SettingReading } from './answer'

export type NumberUnit = { singular: string; plural: string }

export const NUMBER_UNITS = {
  rounds: { singular: 'round', plural: 'rounds' },
  files: { singular: 'file', plural: 'files' },
  tasks: { singular: 'task', plural: 'tasks' },
  hours: { singular: 'hour', plural: 'hours' },
  minutes: { singular: 'minute', plural: 'minutes' },
  days: { singular: 'day', plural: 'days' },
  seconds: { singular: 'second', plural: 'seconds' },
  merges: { singular: 'merge', plural: 'merges' },
  perDay: { singular: 'a day', plural: 'a day' },
  runs: { singular: 'run', plural: 'runs' },
  times: { singular: 'time', plural: 'times' }
} as const

/** Whether a reading is a number, scientific notation included, rather than words such as "No limit". */
export function isNumberText(value: string): boolean {
  return !Number.isNaN(Number(value))
}

export function numberUnit(value: string, unit: NumberUnit): string {
  return Number(value) === 1 ? unit.singular : unit.plural
}

/** How a setting's value is drawn. A `sides` value is `true` when the second option is picked. */
export type SettingControl =
  | { kind: 'switch' }
  | { kind: 'sides'; options: readonly [string, string] }
  | { kind: 'select'; options: readonly string[] }
  | { kind: 'number'; unit: NumberUnit }
  | { kind: 'text' }
  | { kind: 'plain' }
  /** A setting Vinaya does not have yet. */
  | { kind: 'soon' }

export type Setting = {
  id: string
  name: string
  line: string
  control: SettingControl
  /** Smaller settings that belong to this one, shown under it while it is on. */
  more?: readonly { label: string; control: SettingControl }[]
  /** What a person gets from it. */
  gives: string
  /** What applies when nothing is set. */
  standard: string
  /** Its exact name in the configuration, or where else it is set. */
  key: string
  /** Its page on the docs site, under `/docs/`. */
  doc: string
  /** The docs do not explain it yet; `doc` is the nearest page. */
  undocumented?: boolean
  /**
   * A developer's own file may change it, for their computer only: to `any` value, or only to a more `careful` one.
   * The team can lock it (`hardSettings`).
   */
  own?: 'any' | 'careful'
}

export type SettingSection = { id: string; title: string; line: string; settings: readonly Setting[] }
export type ConfigurationPart = {
  id: 'harness' | 'log' | 'brain'
  name: string
  does: string
  sections: readonly SettingSection[]
}

export const CONFIGURATION_PARTS: readonly ConfigurationPart[] = [
  {
    id: 'harness',
    name: 'Harness',
    does: 'Runs the AI agents that build your product.',
    sections: [
      {
        id: 'who-decides',
        title: 'Who decides',
        line: 'What Vinaya does alone, and what waits for you.',
        settings: [
          {
            id: 'planning.autoApprove',
            name: 'Start a plan without asking me',
            line: 'When a plan made from a document passes its check, the work starts at once.',
            control: { kind: 'switch' },
            gives: 'Work starts sooner. You do not wait to press a button for every plan.',
            standard: 'Off. A new project starts with On',
            key: 'planning.autoApprove',
            doc: 'process/guides/from-a-document',
            own: 'careful'
          },
          {
            id: 'factoryMode',
            name: 'Add finished work without asking me',
            line: 'Work that passed every check and both reviews goes into your product.',
            control: { kind: 'switch' },
            gives: 'Finished work reaches your product day and night, without you.',
            standard: 'Off',
            key: 'factoryMode',
            doc: 'features/configuration/the-file-and-its-keys#factorymode',
            own: 'careful'
          },
          {
            id: 'vibeAutoMerge',
            name: 'Add work you shipped without asking me',
            line: 'Work you built with an agent and shipped goes into your product once it passes every check and both reviews.',
            control: { kind: 'switch' },
            gives: 'You ship your work and do not come back to press the merge button.',
            standard: 'Off',
            key: 'vibeAutoMerge',
            doc: 'features/configuration/the-file-and-its-keys#vibeautomerge',
            own: 'careful'
          },
          {
            id: 'riskyChanges',
            name: 'Parts that wait for a person',
            line: 'Changes to these parts wait for a person to merge, even when Vinaya can merge other work.',
            control: { kind: 'plain' },
            gives: 'You can see which parts always wait. The configuration file lists the paths and who to ask.',
            standard: 'None',
            key: 'riskyChanges',
            doc: 'features/configuration/the-file-and-its-keys#riskychanges'
          },
          {
            id: 'hardSettings',
            name: 'Settings nobody may change alone',
            line: 'For these, every developer uses the team’s value.',
            control: { kind: 'plain' },
            gives: 'The rules that matter most are the same for the whole team.',
            standard: 'None',
            key: 'hardSettings',
            doc: 'features/configuration/the-file-and-its-keys#hardsettings'
          },
          {
            id: 'scopeBoundary',
            name: 'An agent changes a file it was not asked to change',
            line: 'Refuse it, or allow it and write it down.',
            control: { kind: 'sides', options: ['Refuse', 'Allow'] },
            gives: 'With Allow, a small extra change does not stop the work. You still see it in the record.',
            standard: 'Refused',
            key: 'scopeBoundary',
            doc: 'features/configuration/the-file-and-its-keys#scopeboundary',
            own: 'careful'
          },
          {
            id: 'principals',
            name: 'Who may say yes',
            line: 'The GitHub names of the people who can approve and answer.',
            control: { kind: 'text' },
            gives: 'A clear answer to "who may say yes?". Agents cannot approve their own work.',
            standard: 'Nobody',
            key: 'principals',
            doc: 'features/configuration/the-file-and-its-keys#principals'
          },
          {
            id: 'releaseActor',
            name: 'Who may release a new version',
            line: 'Only this GitHub account can start a release.',
            control: { kind: 'text' },
            gives: 'No agent and no other person can start a release by mistake.',
            standard: 'The GitHub robot account',
            key: 'releaseActor',
            doc: 'features/configuration/the-file-and-its-keys#releaseactor'
          }
        ]
      },
      {
        id: 'ai-agents',
        title: 'AI agents',
        line: 'Which AI does which job.',
        settings: [
          {
            id: 'dispatch.agent',
            name: 'Which AI writes the code',
            line: 'Used when you do not name one at the start.',
            control: { kind: 'sides', options: ['Claude', 'Codex'] },
            gives: 'You do not have to name an agent every time.',
            standard: 'None',
            key: 'dispatch.agent',
            doc: 'features/configuration/the-file-and-its-keys#dispatch',
            own: 'any'
          },
          {
            id: 'planning.reviewAgent',
            name: 'Which AI checks the plan',
            line: 'Before work starts, an AI looks for mistakes in the plan. The other AI can see what the first one missed.',
            control: { kind: 'sides', options: ['Same AI', 'The other AI'] },
            gives: 'A second company can see mistakes that the first one misses.',
            standard: 'The same AI that wrote the plan',
            key: 'planning.reviewAgent',
            doc: 'features/configuration/the-file-and-its-keys#planning'
          },
          {
            id: 'planning.reviewModel',
            name: 'Model that checks the plan',
            line: 'Leave it empty and the AI uses its own.',
            control: { kind: 'text' },
            gives: 'You can pay for a stronger model only where plans are checked.',
            standard: 'The AI’s own choice',
            key: 'planning.reviewModel',
            doc: 'features/configuration/the-file-and-its-keys#planning',
            own: 'any'
          },
          {
            id: 'roles',
            name: 'Instructions for each job',
            line: 'Each agent has one job: planner, developer or reviewer. Each job has a page of instructions, and you can write your own.',
            control: { kind: 'plain' },
            gives: 'The agents work the way your team works.',
            standard: 'Vinaya’s own instructions',
            key: 'roles.<name>',
            doc: 'features/configuration/the-file-and-its-keys#roles'
          }
        ]
      },
      {
        id: 'reviews',
        title: 'Reviews',
        line: 'How strict Vinaya is with the work.',
        settings: [
          {
            id: 'reviewPolicy.codeReviewThreshold',
            name: 'Which code problems stop the work',
            line: 'A reviewer finds problems. These ones must be fixed first.',
            control: { kind: 'select', options: ['Only the worst', 'Serious and worse', 'All, small ones too'] },
            gives: 'Stricter means cleaner code, but more rounds and more cost.',
            standard: 'Only the worst',
            key: 'reviewPolicy.codeReviewThreshold',
            doc: 'features/configuration/the-file-and-its-keys#reviewpolicy'
          },
          {
            id: 'reviewPolicy.securityThreshold',
            name: 'Which security problems stop the work',
            line: 'The same, for the security reviewer.',
            control: { kind: 'select', options: ['Only critical', 'High and worse', 'Medium and worse', 'All'] },
            gives: 'Stricter means safer code, but more rounds and more cost.',
            standard: 'High and worse',
            key: 'reviewPolicy.securityThreshold',
            doc: 'features/configuration/the-file-and-its-keys#reviewpolicy'
          },
          {
            id: 'reviewPolicy.maxRounds',
            name: 'How often code may go back',
            line: 'After this many rounds of review and repair, Vinaya asks you.',
            control: { kind: 'number', unit: NUMBER_UNITS.rounds },
            gives: 'The work cannot go round and round for ever.',
            standard: '8 rounds',
            key: 'reviewPolicy.maxRounds',
            own: 'any',
            doc: 'features/configuration/the-file-and-its-keys#reviewpolicy'
          },
          {
            id: 'planning.reviewRoundLimit',
            name: 'How often a plan may go back',
            line: 'After this many rounds, Vinaya asks you.',
            control: { kind: 'number', unit: NUMBER_UNITS.rounds },
            gives: 'A weak plan comes to you early.',
            standard: '2 rounds',
            key: 'planning.reviewRoundLimit',
            doc: 'features/configuration/the-file-and-its-keys#planning',
            own: 'any'
          },
          {
            id: 'planning.collisionThreshold',
            name: 'Files two tasks may share',
            line: 'Above this, the plan must say that the tasks can get in each other’s way.',
            control: { kind: 'number', unit: NUMBER_UNITS.files },
            gives: "Two tasks do not break each other's work.",
            standard: '3 files',
            key: 'planning.collisionThreshold',
            doc: 'features/configuration/the-file-and-its-keys#planning'
          },
          {
            id: 'securityScan',
            name: 'Extra security scan',
            line: 'An outside tool looks at the code too. This is the command it runs.',
            control: { kind: 'text' },
            gives: 'One more look at security, by a tool that is not an AI agent.',
            standard: 'None',
            key: 'securityScan',
            doc: 'features/configuration/the-file-and-its-keys#securityscan'
          },
          {
            id: 'checks',
            name: 'Your own checks',
            line: 'Small programs that say yes or no to a change. Add yours to the built-in ones.',
            control: { kind: 'plain' },
            gives: 'Your own rules are checked on every change, like the built-in ones.',
            standard: 'Built-in checks only',
            key: 'checks.<name>',
            doc: 'features/configuration/the-file-and-its-keys#checks'
          },
          {
            id: 'checks.options',
            name: 'Options of each check',
            line: 'Which files it reads, its time limit, and if it stops the work or only warns.',
            control: { kind: 'plain' },
            gives: 'A check can be strict in one project and only warn in another.',
            standard: 'Different per check',
            key: 'checks.<name>.run, scope, include, args, env, timeoutMs, advisory ...',
            doc: 'features/configuration/the-file-and-its-keys#checks'
          }
        ]
      },
      {
        id: 'limits',
        title: 'Limits',
        line: 'How much runs, and for how long.',
        settings: [
          {
            id: 'batch.maxCapacity',
            name: 'Tasks at the same time',
            line: 'How many tasks run together.',
            control: { kind: 'number', unit: NUMBER_UNITS.tasks },
            gives: 'More tasks finish sooner. They also use more of your AI plan at once.',
            standard: '1 task',
            key: 'batch.maxCapacity',
            doc: 'features/configuration/the-file-and-its-keys#batch',
            own: 'any'
          },
          {
            id: 'reviewPolicy.maxTaskMinutes',
            name: 'Longest time for one task',
            line: 'After this, Vinaya stops and asks you.',
            control: { kind: 'number', unit: NUMBER_UNITS.hours },
            gives: 'A task that is stuck comes to you. It does not run all week.',
            standard: '3 hours',
            key: 'reviewPolicy.maxTaskMinutes',
            own: 'any',
            doc: 'features/configuration/the-file-and-its-keys#reviewpolicy'
          },
          {
            id: 'dispatch.timeoutMs',
            name: 'Longest turn for the agent that writes',
            line: 'One turn is one stretch of work without a stop.',
            control: { kind: 'number', unit: NUMBER_UNITS.hours },
            gives: 'An agent that hangs is stopped.',
            standard: '4 hours',
            key: 'dispatch.timeoutMs',
            doc: 'features/configuration/the-file-and-its-keys#dispatch',
            own: 'any'
          },
          {
            id: 'dispatch.reviewerTimeoutMs',
            name: 'Longest turn for a reviewer',
            line: 'The same, for the agent that reads the code.',
            control: { kind: 'number', unit: NUMBER_UNITS.minutes },
            gives: 'A review that hangs is stopped.',
            standard: '20 minutes',
            key: 'dispatch.reviewerTimeoutMs',
            doc: 'features/configuration/the-file-and-its-keys#dispatch',
            own: 'any'
          },
          {
            id: 'report.commandTimeoutMs',
            name: 'Longest test command',
            line: 'For one command that shows the work is right.',
            control: { kind: 'number', unit: NUMBER_UNITS.minutes },
            gives: 'A slow command cannot block the work.',
            standard: '15 minutes',
            key: 'report.commandTimeoutMs',
            doc: 'features/configuration/the-file-and-its-keys#report',
            own: 'any'
          },
          {
            id: 'reviewPolicy.readyPushTimeoutMinutes',
            name: 'Longest wait at the end',
            line: 'For the last step, when the work is sent to GitHub.',
            control: { kind: 'number', unit: NUMBER_UNITS.minutes },
            gives: 'The last step cannot hang.',
            standard: '20 minutes',
            key: 'reviewPolicy.readyPushTimeoutMinutes',
            own: 'any',
            doc: 'features/configuration/the-file-and-its-keys#reviewpolicy'
          }
        ]
      },
      {
        id: 'computers',
        title: 'Computers',
        line: 'What agents can use while they work.',
        settings: [
          {
            id: 'agentLocalPorts',
            name: 'Agents may start your app',
            line: 'An agent can run the app on the computer and try it.',
            control: { kind: 'switch' },
            gives: 'Agents can open your app on this computer and try it.',
            standard: 'Off',
            key: 'agentLocalPorts',
            doc: 'process/sandboxed-agents',
            own: 'careful'
          },
          {
            id: 'agentPackageServers',
            name: 'Extra download addresses',
            line: 'Agents download packages from npm only. Add another address here.',
            control: { kind: 'text' },
            gives: 'Agents can use your private packages.',
            standard: 'None, only npm',
            key: 'agentPackageServers',
            doc: 'process/sandboxed-agents',
            own: 'careful'
          },
          {
            id: 'ci.setup',
            name: 'Prepare the test computer',
            line: 'Commands that run before the checks start on GitHub.',
            control: { kind: 'plain' },
            gives: 'The check server has all it needs before the checks start.',
            standard: 'None',
            key: 'ci.setup',
            doc: 'features/configuration/the-file-and-its-keys#ci'
          },
          {
            id: 'runtimeDir',
            name: 'Folder for work in progress',
            line: 'Where a run keeps its files while it works.',
            control: { kind: 'text' },
            gives: 'You can move the working files to a bigger disk.',
            standard: 'A folder in your home folder',
            key: 'runtimeDir',
            doc: 'features/configuration/the-file-and-its-keys#runtimedir'
          }
        ]
      },
      {
        id: 'texts-and-tests',
        title: 'Texts and tests',
        line: 'The rules of your team.',
        settings: [
          {
            id: 'rings.ring1_forgeWriteInterception',
            name: 'Check the text of tasks and changes',
            line: 'A text with missing parts is refused.',
            control: { kind: 'switch' },
            gives: 'Every change and task has the parts a reviewer needs.',
            standard: 'On',
            key: 'rings.ring1_forgeWriteInterception',
            doc: 'features/configuration/the-file-and-its-keys#rings'
          },
          {
            id: 'briefSchema',
            name: 'Parts each text must have',
            line: 'For example: what changed, and how to test it.',
            control: { kind: 'plain' },
            gives: 'Every text looks the same, so nothing is forgotten.',
            standard: 'Nothing',
            key: 'briefSchema',
            doc: 'features/configuration/the-file-and-its-keys#briefschema'
          },
          {
            id: 'rings.ring2_asyncAudits',
            name: 'Tidy up after finished work',
            line: 'Stores the finished task and looks for old branches.',
            control: { kind: 'switch' },
            gives: 'The project stays tidy, and finished work is easy to find.',
            standard: 'On',
            key: 'rings.ring2_asyncAudits',
            doc: 'features/configuration/the-file-and-its-keys#rings'
          },
          {
            id: 'commits',
            name: 'Format of commit messages',
            line: 'A commit message is the short note saved with each change.',
            control: { kind: 'plain' },
            gives: 'The history of the project is easy to read.',
            standard: 'Vinaya’s format',
            key: 'commits',
            doc: 'process/gates/ring0-commit-checks'
          },
          {
            id: 'prePush.alwaysRun',
            name: 'Tests that always run',
            line: 'They run each time, whatever changed.',
            control: { kind: 'plain' },
            gives: 'The most important tests can never be skipped.',
            standard: 'None',
            key: 'prePush.alwaysRun',
            doc: 'features/configuration/the-file-and-its-keys#prepush'
          },
          {
            id: 'prePush.advisoryWorkflows',
            name: 'Checks that may fail',
            line: 'If one of these fails, the work still goes on.',
            control: { kind: 'plain' },
            gives: 'A check that often fails for no reason does not stop the work.',
            standard: 'None',
            key: 'prePush.advisoryWorkflows',
            doc: 'features/configuration/the-file-and-its-keys#prepush'
          },
          {
            id: 'proseGates.rules',
            name: 'Writing rules',
            line: 'How texts must be written, for example with no long sentences.',
            control: { kind: 'plain' },
            gives: 'Texts read well, in the way your team likes.',
            standard: 'Vinaya’s rules',
            key: 'proseGates.rules',
            doc: 'features/configuration/the-file-and-its-keys#prosegates'
          },
          {
            id: 'proseGates.paths',
            name: 'Folders the writing rules read',
            line: 'Where your docs and product texts are.',
            control: { kind: 'plain' },
            gives: 'The rules read only the folders you choose.',
            standard: 'Vinaya’s folders',
            key: 'proseGates paths (productPaths, specPaths, sourceComments ...)',
            doc: 'features/configuration/the-file-and-its-keys#prosegates'
          },
          {
            id: 'decisionRecords.path',
            name: 'Folder for big decisions',
            line: 'Where the team writes down why something was decided.',
            control: { kind: 'text' },
            gives: 'You can always find why something was decided.',
            standard: 'Off',
            key: 'decisionRecords.path',
            doc: 'features/configuration/the-file-and-its-keys#decisionrecords'
          },
          {
            id: 'blastRadius.extraDomains',
            name: 'Areas that need more care',
            line: 'A plan that touches one of these is checked more.',
            control: { kind: 'plain' },
            gives: 'Plans are more careful where a mistake costs most.',
            standard: 'None',
            key: 'blastRadius.extraDomains',
            doc: 'features/configuration/the-file-and-its-keys#blastradius'
          },
          {
            id: 'projects',
            name: 'Names of your projects',
            line: 'Only used as labels in the records.',
            control: { kind: 'plain' },
            gives: 'The record says which project a task belongs to.',
            standard: 'None',
            key: 'projects',
            doc: 'features/configuration/the-file-and-its-keys#projects'
          }
        ]
      },
      {
        id: 'set-in-another-place',
        title: 'Set in another place',
        line: 'You choose these when you start work, in GitHub, or on one computer.',
        settings: [
          {
            id: 'ai-for-one-start',
            name: 'AI for one start',
            line: 'You pick Claude or Codex when you start the work.',
            control: { kind: 'plain' },
            gives: 'You can use the agent that still has room in its plan.',
            standard: 'Must be chosen',
            key: '--agent (on build, batch run, task run)',
            doc: 'process/executing/the-loop'
          },
          {
            id: 'model-for-one-start',
            name: 'Model for one start',
            line: 'You can try another model one time.',
            control: { kind: 'plain' },
            gives: 'You can try another model once, and change nothing else.',
            standard: 'The agent’s own choice',
            key: '--model',
            doc: 'process/executing/the-loop'
          },
          {
            id: 'how-hard-the-ai-thinks',
            name: 'How hard the AI thinks',
            line: 'Low, medium, high or extra high, for one start.',
            control: { kind: 'plain' },
            gives: 'More thinking helps with hard work. It is slower and costs more.',
            standard: 'Medium',
            key: '--effort',
            doc: 'process/executing/the-loop'
          },
          {
            id: 'tasks-together-for-one-start',
            name: 'Tasks together, for one start',
            line: 'A lower number than the usual one.',
            control: { kind: 'plain' },
            gives: 'You can start small when the computer is busy.',
            standard: '1 task',
            key: '--capacity',
            doc: 'process/executing/batches'
          },
          {
            id: 'ai-and-model-for-one-task',
            name: 'AI and model for one task',
            line: 'A task can name its own.',
            control: { kind: 'plain' },
            gives: 'A hard task gets a strong model, and an easy one a cheap model.',
            standard: 'None',
            key: 'Issue lines **Agent:** and **Model:**',
            doc: 'process/thinking/tranches-and-tasks'
          },
          {
            id: 'size-of-the-model-for-one-task',
            name: 'Size of the model for one task',
            line: 'Big, middle or fast. The plan suggests it.',
            control: { kind: 'plain' },
            gives: 'You pay for a big model only when the task needs it.',
            standard: 'None',
            key: 'Issue "Suggested agent-class"',
            doc: 'process/thinking/tranches-and-tasks'
          },
          {
            id: 'hold-one-task',
            name: 'Hold one task',
            line: 'A label on the task in GitHub. It waits until you remove the label.',
            control: { kind: 'plain' },
            gives: 'One task waits, and the others go on.',
            standard: 'No label',
            key: 'label vinaya/blocked',
            doc: 'process/tracker'
          },
          {
            id: 'let-one-change-skip-a-check',
            name: 'Let one change skip a check',
            line: 'A label that a person puts on one change.',
            control: { kind: 'plain' },
            gives: 'A person can help one change through, and it stays visible.',
            standard: 'No label',
            key: 'labels waiver:review, waiver:docs, override:docs',
            doc: 'process/gates/ring1-pull-request-checks'
          },
          {
            id: 'stop-all-new-work',
            name: 'Stop all new work',
            line: 'A command that stops new tasks on one computer.',
            control: { kind: 'plain' },
            gives: 'A quick stop button when something is wrong.',
            standard: 'Not stopped',
            key: 'vinaya pause / --lift',
            doc: 'process/executing/pauses-and-rulings'
          },
          {
            id: 'vinaya.config.local.json',
            name: 'Your own settings',
            line: 'A small file on one computer. It changes some settings, only there.',
            control: { kind: 'plain' },
            gives: 'You work your way on your computer, and the team keeps its own settings.',
            standard: 'None changed',
            key: 'vinaya.config.local.json',
            doc: 'features/configuration/the-file-and-its-keys#general-rules'
          },
          {
            id: 'ai-tools-that-know-this-project',
            name: 'AI tools that know this project',
            line: 'Set up one time, with a command.',
            control: { kind: 'plain' },
            gives: 'Claude and Codex both know the rules of this project.',
            standard: 'Asked at the first setup',
            key: 'vinaya init --agents',
            doc: 'features/configuration/setup-commands'
          }
        ]
      }
    ]
  },
  {
    id: 'log',
    name: 'Log',
    does: 'Keeps a record of everything the agents did.',
    sections: [
      {
        id: 'what-is-recorded',
        title: 'What is recorded',
        line: 'The record is what the Brain learns from.',
        settings: [
          {
            id: 'logs',
            name: 'Record every run',
            line: 'Without a record, the Brain has nothing to show.',
            control: { kind: 'switch' },
            gives: 'You see what every agent did. Without it, the Brain has nothing to show.',
            standard: 'On',
            key: 'logs: false',
            doc: 'features/configuration/the-file-and-its-keys#logs'
          },
          {
            id: 'tokens.collect',
            name: 'How AI use is counted',
            line: 'The command that says how many tokens a run used.',
            control: { kind: 'text' },
            gives: 'You know how much AI each task used.',
            standard: 'Vinaya’s own way',
            key: 'tokens.collect',
            doc: 'features/configuration/the-file-and-its-keys#tokens'
          },
          {
            id: 'logs.events',
            name: 'Your own kinds of records',
            line: 'Record something that only your team needs.',
            control: { kind: 'plain' },
            gives: 'You can record things that only your team needs.',
            standard: 'None',
            key: 'logs.events',
            doc: 'features/log/custom-events'
          }
        ]
      },
      {
        id: 'where-it-goes',
        title: 'Where it goes',
        line: 'One computer, a team server, or your own tool.',
        settings: [
          {
            id: 'logs.url',
            name: 'Send records to a Vinaya log server',
            line: 'Then the whole team sees the same records.',
            control: { kind: 'switch' },
            more: [{ label: 'Address', control: { kind: 'text' } }],
            gives: 'The whole team sees the same records.',
            standard: 'None',
            key: 'logs.url',
            doc: 'features/configuration/the-file-and-its-keys#logs'
          },
          {
            id: 'logs.otlp',
            name: 'Send records in the OpenTelemetry format',
            line: 'A common format that many monitoring tools can read.',
            control: { kind: 'switch' },
            more: [{ label: 'Address', control: { kind: 'text' } }],
            gives: 'You can see the runs in a tool you already use.',
            standard: 'None',
            key: 'logs.otlp',
            doc: 'features/configuration/the-file-and-its-keys#logs'
          },
          {
            id: 'keys-for-the-log-server',
            name: 'Keys for the log server',
            line: 'Kept on each computer, never in the config file and never on this page.',
            control: { kind: 'plain' },
            gives: 'Only people and computers you trust can read or send records.',
            standard: 'Not present',
            key: 'env VINAYA_LOG_TOKEN, VINAYA_LOG_READ_TOKEN',
            doc: 'features/log/redaction-and-trust'
          }
        ]
      },
      {
        id: 'the-copy-on-a-computer',
        title: 'The copy on a computer',
        line: 'Each computer keeps its own copy for some time.',
        settings: [
          {
            id: 'logs.keepDays',
            name: 'Keep the copy on a computer for',
            line: 'Older records are removed from that computer.',
            control: { kind: 'number', unit: NUMBER_UNITS.days },
            gives: 'Old copies do not fill the disk.',
            standard: '90 days',
            key: 'logs.keepDays',
            doc: 'features/configuration/the-file-and-its-keys#logs'
          },
          {
            id: 'logs.keepUnsentDays',
            name: 'Keep records that were not sent for',
            line: 'When the network is down, they wait here.',
            control: { kind: 'number', unit: NUMBER_UNITS.days },
            more: [{ label: 'Longest try to send', control: { kind: 'number', unit: NUMBER_UNITS.seconds } }],
            gives: 'No record is lost when the network is down.',
            standard: '30 days, 3 seconds',
            key: 'logs.keepUnsentDays, logs.sendSeconds',
            doc: 'features/configuration/the-file-and-its-keys#logs'
          },
          {
            id: 'logs.folder',
            name: 'Folder for the copy',
            line: 'Leave it empty to use Vinaya’s private folder.',
            control: { kind: 'text' },
            gives: 'You decide where the records are on the computer.',
            standard: 'Vinaya’s private folder',
            key: 'logs.folder',
            doc: 'features/configuration/the-file-and-its-keys#logs'
          }
        ]
      }
    ]
  },
  {
    id: 'brain',
    name: 'Brain',
    does: 'Learns from the record and finds ways to work better.',
    sections: [
      {
        id: 'problems',
        title: 'Problems',
        line: 'How the Brain finds what costs you time.',
        settings: [
          {
            id: 'council.automatic',
            name: 'Look for the cause of problems',
            line: 'An AI studies one problem and suggests how to fix it.',
            control: { kind: 'switch' },
            more: [
              {
                label: 'Model',
                control: { kind: 'select', options: ['Claude Sonnet 5.6', 'Claude Opus 5.6', 'gpt-6.2-sol'] }
              },
              { label: 'Start after', control: { kind: 'number', unit: NUMBER_UNITS.merges } },
              { label: 'At most', control: { kind: 'number', unit: NUMBER_UNITS.perDay } },
              { label: 'Longest time', control: { kind: 'number', unit: NUMBER_UNITS.minutes } }
            ],
            gives: 'You get the likely cause of a problem, and an idea to fix it.',
            standard: 'Off',
            key: 'council.automatic',
            doc: 'features/proposals',
            own: 'careful',
            undocumented: true
          },
          {
            id: 'council.maxRuns',
            name: 'Past runs it may read',
            line: 'More runs give a better answer and cost more.',
            control: { kind: 'number', unit: NUMBER_UNITS.runs },
            gives: 'More runs give a better answer. They also cost more.',
            standard: '20 runs',
            key: 'council.maxRuns',
            doc: 'features/configuration/the-file-and-its-keys#council',
            own: 'any'
          },
          {
            id: 'findings',
            name: 'When a problem counts',
            line: 'It came back this often, or one task passed these limits.',
            control: { kind: 'number', unit: NUMBER_UNITS.times },
            more: [
              { label: 'Rounds in one task, more than', control: { kind: 'number', unit: NUMBER_UNITS.rounds } },
              { label: 'Time for one task, more than', control: { kind: 'number', unit: NUMBER_UNITS.minutes } },
              { label: 'Start after', control: { kind: 'number', unit: NUMBER_UNITS.runs } }
            ],
            gives: 'You see problems that come back, not every small one.',
            standard: 'The same',
            key: 'findings.minRuns, count, rounds, minutes',
            doc: 'features/configuration/the-file-and-its-keys#findings'
          }
        ]
      },
      {
        id: 'help',
        title: 'Help',
        line: 'What the Brain does when you are needed.',
        settings: [
          {
            id: 'council.advisor',
            name: 'Prepare an answer when a task is stuck',
            line: 'One AI writes an answer, another one checks it. You decide.',
            control: { kind: 'switch' },
            more: [
              {
                label: 'Writes the answer',
                control: { kind: 'select', options: ['Claude Sonnet 5.6', 'Claude Opus 5.6', 'gpt-6.2-sol'] }
              },
              {
                label: 'Checks the answer',
                control: { kind: 'select', options: ['Claude Sonnet 5.6', 'Claude Opus 5.6', 'gpt-6.2-sol'] }
              },
              { label: 'At most', control: { kind: 'number', unit: NUMBER_UNITS.perDay } }
            ],
            gives: 'You only read and decide. You do not start from nothing.',
            standard: 'Off',
            key: 'council.advisor',
            doc: 'process/executing/pauses-and-rulings',
            own: 'careful',
            undocumented: true
          },
          {
            id: 'use-good-ideas-without-asking-me',
            name: 'Use good ideas without asking me',
            line: 'Not built yet. Today you say yes or no to each idea.',
            control: { kind: 'soon' },
            gives: 'Later, Vinaya could use good ideas without waiting for you.',
            standard: 'Off',
            key: 'No key yet',
            doc: 'features/proposals'
          }
        ]
      },
      {
        id: 'this-website',
        title: 'This website',
        line: 'The page you are looking at.',
        settings: [
          {
            id: 'where-this-website-runs',
            name: 'Where this website runs',
            line: 'On one computer, or on a server for the whole team. Chosen when it starts.',
            control: { kind: 'plain' },
            gives: 'On a server, the whole team can open it, also on a phone.',
            standard: 'This computer only',
            key: 'brain --serve --host-name --port; env HOSTNAME, PORT',
            doc: 'features/brain/run'
          },
          {
            id: 'missionControl',
            name: 'When a quiet task looks stuck',
            line: 'The time before Mission Control shows a warning.',
            control: { kind: 'plain' },
            gives: 'You see quickly that a task needs you.',
            standard: '5 and 10 minutes',
            key: 'missionControl',
            doc: 'features/configuration/the-file-and-its-keys#missioncontrol'
          }
        ]
      }
    ]
  }
]

/** The settings a row shows besides the one its id names. */
const ALSO_SHOWN: Readonly<Record<string, readonly string[]>> = {
  'planning.reviewModel': ['planning.reviewModel.claude', 'planning.reviewModel.codex'],
  securityScan: ['securityScan.command'],
  briefSchema: ['briefSchema.pr.sections', 'briefSchema.issue.sections', 'briefSchema.milestone.sections'],
  commits: ['commits.pattern', 'commits.template'],
  'proseGates.paths': [
    'proseGates.doctrineRoot',
    'proseGates.readerFacingPrefix',
    'proseGates.readerFacingSuffix',
    'proseGates.legacySlugDir',
    'proseGates.sourceComments.globs',
    'proseGates.sourceComments.allowlist',
    'proseGates.sourceComments.severity',
    'proseGates.specPaths',
    'proseGates.productPaths',
    'proseGates.published.allow'
  ],
  'logs.otlp': ['logs.otlp.url'],
  'logs.keepUnsentDays': ['logs.sendSeconds'],
  findings: ['findings.minRuns', 'findings.count', 'findings.rounds', 'findings.minutes'],
  missionControl: ['missionControl.quietMinutes', 'missionControl.presumedDeadMinutes']
}

/** The names in the setting list that the row `id` may show. */
export const shownByRow = (id: string): readonly string[] => [id, ...(ALSO_SHOWN[id] ?? [])]

const SOURCE_WORDS: Readonly<Record<SettingEntry['source'], string>> = {
  team: 'Set in the team’s file.',
  machine: 'Set in this computer’s shared file.',
  own: 'Set in your own file.',
  default: 'The default.'
}

export const MORE_SECTION_ID = 'more-settings'

/**
 * The screen's parts for one answer. A setting of the list that no row shows is drawn by its own row, in a section
 * after the Harness's others, so a new one appears with no code of its own.
 */
export function configurationParts(
  entries: readonly SettingEntry[],
  hidden: readonly string[] = []
): { parts: readonly ConfigurationPart[]; readings: Record<string, SettingReading> } {
  const rows = CONFIGURATION_PARTS.flatMap((part) => part.sections.flatMap((section) => section.settings))
  const drawn = new Set(rows.flatMap(({ id }) => shownByRow(id)))
  const added = entries.filter((entry) => !drawn.has(entry.name))
  const readings = Object.fromEntries(added.map((entry) => [entry.name, { value: entry.value }]))
  const more: SettingSection = {
    id: MORE_SECTION_ID,
    title: 'More settings',
    line: 'Every other setting, by its name in the file.',
    settings: added.map((entry) => ({
      id: entry.name,
      name: entry.name,
      line: `${entry.help} ${SOURCE_WORDS[entry.source]}`,
      control: typeof entry.value === 'boolean' ? { kind: 'switch' } : { kind: 'text' },
      gives: entry.help,
      standard: entry.standard,
      key: entry.name,
      doc: 'features/configuration/the-file-and-its-keys',
      undocumented: true
    }))
  }
  const parts = CONFIGURATION_PARTS.map((part) => {
    const own = part.id === 'harness' && added.length > 0 ? [...part.sections, more] : part.sections
    return {
      ...part,
      sections: own.map((section) => ({
        ...section,
        settings: section.settings.filter((setting) => !hidden.includes(setting.id))
      }))
    }
  })
  return { parts, readings }
}

/** The file in the project folder where a developer sets their own values; it is never committed. */
export const OWN_FILE = 'vinaya.config.local.json'

export const OWN_SETTINGS: readonly Setting[] = CONFIGURATION_PARTS.flatMap((part) =>
  part.sections.flatMap((section) => section.settings.filter((setting) => setting.own))
)
