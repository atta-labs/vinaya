/**
 * The package's hooks entry, `@attalabs/vinaya-log-sdk/hooks`: the part that installs the command hooks of the two
 * coding-agent hosts — their event lists, command lines and trust steps, and the merge and inspection of a host's
 * hook file. Every name it exports is also exported by the root entry.
 */
export {
  CLAUDE_CODE_COMMAND,
  CLAUDE_CODE_EVENTS,
  CODEX_COMMAND,
  CODEX_EVENTS,
  CODEX_HOOKS_FILE,
  CODEX_TRUST_STEPS,
  type CommandHook,
  type HookEventState,
  inspectCommandHook,
  logHookHost,
  mergeCommandHooks
} from './hooks/install.js'
