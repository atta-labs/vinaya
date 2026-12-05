import {
  siAnthropic,
  siApple,
  siAsana,
  siClaude,
  siCloudflare,
  siDatadog,
  siGithub,
  siGithubcopilot,
  siGitlab,
  siGrafana,
  siJira,
  siLanggraph,
  siLinear,
  siLinux,
  siOpenai
} from 'simple-icons'
import { cn } from '@vinaya/ui'

/**
 * Brand marks, the way the portal draws them: simple-icons paths painted in
 * `currentColor`, and, for a brand simple-icons does not carry, the brand's own
 * published mark fitted to the same 24 × 24 box. Everything that is not a brand
 * is a lucide icon.
 */
export type Brand =
  | 'langgraph'
  | 'linear'
  | 'jira'
  | 'claude'
  | 'anthropic'
  | 'codex'
  | 'apple'
  | 'linux'
  | 'asana'
  | 'cloudflare'
  | 'github'
  | 'gitlab'
  | 'datadog'
  | 'grafana'
  | 'copilot'
  | 'coderabbit'
  | 'greptile'

/* CodeRabbit's mark as simple-icons 16 ships it (CC0); the installed simple-icons predates it, and its newer versions
   drop the OpenAI mark drawn for Codex, so the path is carried here. */
const CODERABBIT =
  'M23.9913 13.0494C23.7481 6.864 18.747 1.8204 12.5667 1.535 5.678 1.2229 0 6.7106 0 13.5252c0 2.6011.8247 5.0066 2.231 6.968.8089 1.1314 2.0724 1.8451 3.4417 1.9614-2.0143-2.284-.3013-4.1924-.3013-4.1924-.7983.386-1.1261 1.6865-1.1261 1.6865-1.512-.9305-1.1631-2.0407-1.1631-2.0407.0951-.2326.3119-.8723 1.475-.6397 2.2522-7.4173 9.6695-3.5527 9.6695-3.5527-.1163-.2327-.5023-1.5544-.5023-1.5544-4.8162-.6978-6.4445-4.113-6.4445-4.113 4.4673-1.3587 7.1847 2.3314 7.1847 2.3314-1.2424-3.0293-4.2294-1.824-5.0066-6.7935 5.1864.8618 5.937 4.9273 6.0428 5.8049.074-.1692.4864-.3965 2.1887-.296 2.6381.1532 4.737 2.8337 4.737 2.8337 0 5.4347-6.6402 4.1236-6.6402 8.2314 0 .9623 1.0468.9041 1.3957 1.3693.2855.3807.164.8036.1057.941h.6292c1.4909 0 2.9077-.6872 3.7853-1.8926 1.5279-2.0988 2.3949-4.7105 2.2891-7.5337zm-8.3953 9.4264c-1.1525-.3806-2.268-2.9817-3.6532-2.9817 1.9403 1.1683 1.1156 2.7174.957 2.9817h2.7015z'

/* Greptile's own published mark, fitted to 24 × 24: simple-icons carries no Greptile icon. */
const GREPTILE =
  'M15.244 2.847L11.046 6.626L8.141 9.111L11.876 12.605L15.788 9.260L12.759 6.427L15.975 3.531L22.235 9.385L11.728 18.371L1.694 8.985L12.201 0L15.244 2.847ZM12.258 19.231L22.455 10.367L22.455 15.136L12.258 24ZM1.514 9.998L11.396 19.213L11.396 23.982L1.514 14.767Z'

const paths: Record<Brand, string> = {
  linear: siLinear.path,
  jira: siJira.path,
  langgraph: siLanggraph.path,
  claude: siClaude.path,
  anthropic: siAnthropic.path,
  codex: siOpenai.path,
  apple: siApple.path,
  linux: siLinux.path,
  asana: siAsana.path,
  cloudflare: siCloudflare.path,
  datadog: siDatadog.path,
  grafana: siGrafana.path,
  github: siGithub.path,
  gitlab: siGitlab.path,
  copilot: siGithubcopilot.path,
  coderabbit: CODERABBIT,
  greptile: GREPTILE
}

/** A brand's simple-icons path (24 × 24), for drawings that paint the mark themselves (the life-cycle scene). */
export const brandPath = (brand: Brand): string => paths[brand]

export function BrandIcon({ brand, className }: { brand: Brand; className?: string }) {
  return (
    <svg viewBox='0 0 24 24' fill='currentColor' aria-hidden='true' className={cn('size-4 shrink-0', className)}>
      <path d={paths[brand]} />
    </svg>
  )
}
