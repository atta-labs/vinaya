export const AGENT_VENDOR_NAMES = ['claude', 'codex'] as const
export type AgentVendor = (typeof AGENT_VENDOR_NAMES)[number]

export function isAgentVendor(value: string): value is AgentVendor {
  return (AGENT_VENDOR_NAMES as readonly string[]).includes(value)
}

/** Claude's CLI aliases and full name prefix identify its models. Codex has no equivalent naming convention. */
const CLAUDE_MODEL_ALIASES = new Set(['fable', 'opus', 'sonnet', 'haiku'])

export function identifyVendorFromModelShape(model: string): AgentVendor | null {
  const lower = model.toLowerCase()
  if (CLAUDE_MODEL_ALIASES.has(lower) || lower.startsWith('claude-')) return 'claude'
  return null
}
