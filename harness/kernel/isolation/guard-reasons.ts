// Why the command guard refuses a call: one closed list, each reason with what was refused and a permitted way
// to do the same work. The names are the Log's `command-guard` refusal reasons; this table is their texts.
import type { REFUSAL_REASONS } from '@attalabs/vinaya-log-sdk/contract'

/** The check name the guard's judged calls are recorded under. */
export const GUARD_CHECK = 'command-guard'

/** The file, in a launch's generated folder, the guard adds one line to for each call it judged. */
export const GUARD_CALLS_FILE = 'guard-calls.jsonl'

export type GuardReason = (typeof REFUSAL_REASONS)[typeof GUARD_CHECK][number]

export interface GuardText {
  /** What was refused; `{tool}` stands for the tool's name, the only part of a call a message ever quotes. */
  refused: string
  /** A permitted way to do the same work. It never names a way around a hook, force push or default-branch rule. */
  instead: string
}

export const GUARD_REASONS: Readonly<Record<GuardReason, GuardText>> = {
  'here-document': {
    refused: 'a here-document or here-string',
    instead:
      'where this role may write files, write the file with the file tool, then run it, with every git command kept out of it and run directly; otherwise pass the text as plain arguments'
  },
  'command-substitution': {
    refused: 'command substitution',
    instead: 'run the inner command on its own, then write its value out in the next command'
  },
  'process-substitution': {
    refused: 'process substitution',
    instead:
      'use a pipe; where this role may write files, you can also save the text with the file tool and pass that file'
  },
  'open-quote': {
    refused: 'a quote or escape that is never closed',
    instead:
      'close every quote; where this role may write files, you can also save the text with the file tool and pass that file'
  },
  'background-work': {
    refused: 'work that would run in the background',
    instead: 'run the command in the foreground and wait for it'
  },
  'force-push': {
    refused: 'a force push',
    instead: 'add new commits on top of the branch and publish them the ordinary way'
  },
  'hook-bypass': {
    refused: 'skipping the hooks',
    instead: 'fix what the hook reports; there is no way around it'
  },
  'default-branch': {
    refused: 'a commit or push on the default branch, or one whose branch cannot be told',
    instead: 'work on the task branch, and run the commit or push as a command of its own'
  },
  'inline-program': {
    refused: 'a program given inside the command',
    instead:
      'where this role may write files, save a script in a writable folder and run it, with every git command kept out of it and run directly; otherwise run plain commands one at a time'
  },
  'indirect-command': {
    refused: 'a command that runs another command indirectly',
    instead: 'run each command directly by its name, with its arguments written out'
  },
  'variable-command': {
    refused: 'a command name or a Git argument built from a variable or pattern',
    instead: 'write it out in full'
  },
  'hidden-git-options': {
    refused: 'Git settings or options that change what git does',
    instead: 'run plain git commands, with the repository settings and hooks as they are'
  },
  'output-into-file': {
    refused: 'output redirected into a file, by a role that writes no file',
    instead: 'run the command without the redirect and read its output'
  },
  'denied-command': {
    refused: 'a command this role is denied',
    instead: 'use a tool or command the role is granted for the same work'
  },
  'command-not-allowed': {
    refused: 'a command that is not on the allowed list of this role',
    instead: 'use an allowed command or the file tools'
  },
  'tool-not-allowed': {
    refused: 'the {tool} tool, which this launch is not allowed',
    instead: 'do the work with the tools the role is granted'
  },
  subagent: {
    refused: 'a subagent, whose work can outlive this turn',
    instead: 'do the work yourself in this turn'
  },
  'outside-writable-folders': {
    refused: 'a path outside the folders this call may use, or one that cannot be checked',
    instead: 'name a plain path inside the task worktree or the scratch folder, where the role may use it'
  },
  'protected-git-place': {
    refused: 'a write to a place that makes git start a program',
    instead: 'leave hooks and Git settings as they are, change other files, and fix what a hook reports'
  },
  other: {
    refused: 'a call the guard cannot allow',
    instead: 'use a plain command or a file tool'
  },
  unknown: {
    refused: 'a call the guard cannot allow',
    instead: 'use a plain command or a file tool'
  }
}

/** The message the agent sees for one refusal. The generated hook builds the same text from the same table. */
export function guardMessage(reason: GuardReason, tool = ''): string {
  const { refused, instead } = GUARD_REASONS[reason]
  return `Refused: ${refused.replace('{tool}', tool)}. Instead: ${instead}.`
}
