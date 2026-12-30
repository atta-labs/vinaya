export const AGENT_VENDOR_NAMES = ['claude', 'codex'] as const
export type AgentVendor = (typeof AGENT_VENDOR_NAMES)[number]

export function isAgentVendor(value: string): value is AgentVendor {
  return (AGENT_VENDOR_NAMES as readonly string[]).includes(value)
}

/** A model name an Issue may carry to a launch: it never starts with a dash, so no command line can read it as a flag. */
const PLAIN_MODEL_NAME = /^[A-Za-z0-9][\w.:/-]*$/

export function isPlainModelName(model: string): boolean {
  return PLAIN_MODEL_NAME.test(model)
}

/** Claude's CLI aliases and full name prefix identify its models. Codex has no equivalent naming convention. */
const CLAUDE_MODEL_ALIASES = new Set(['fable', 'opus', 'sonnet', 'haiku'])

export function identifyVendorFromModelShape(model: string): AgentVendor | null {
  const lower = model.toLowerCase()
  if (CLAUDE_MODEL_ALIASES.has(lower) || lower.startsWith('claude-')) return 'claude'
  return null
}
