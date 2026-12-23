/**
 * What each role's doctrine tells the role to run or call, declared once per
 * role, and the comparisons that keep the doctrine, the role's grants and the
 * command line in step.
 *
 * The sandbox conformance suite already declares every command the
 * Developer's doctrine names (`commands.json`) and runs it in both vendors'
 * sandboxes, so the Developer's commands are declared there and only its tools
 * are declared here. Every other role declares each command it shows too.
 *
 * Each item is one exact text, read off the doctrine by its shape and never by
 * the meaning of its sentence: a fenced command line, or a code span that is a
 * command or exactly a tool's name. A command is declared as
 *
 * - `required`: the role runs it itself, whatever runs the role;
 * - `byHand`: a person runs it when a person runs the role, and a dispatched
 *   role is handed its result instead;
 * - `search`: a search the role's file-reading tools may do instead of a shell;
 * - `mention`: named and never run by the role (a name, an anti-pattern, a
 *   command another role runs).
 *
 * A tool is declared as `required` or `mention`.
 */

import { extractCommands } from '../../integration/isolation/sandbox-conformance/command-sources'
import {
  ARCHITECT_TOOL_GRANT,
  OPERATOR_TOOL_GRANT,
  PLANNER_TOOL_GRANT,
  ROLE_TOOL_GRANTS,
  TRANCHE_ARCHIVIST_TOOL_GRANT
} from '../../integration/policies/roles'

export type RoleCommands = {
  required: readonly string[]
  byHand: readonly string[]
  search: readonly string[]
  mention: readonly string[]
}

export type RoleDeclaration = {
  role: string
  /** The doctrine map rows whose text is the role's doctrine. */
  rows: readonly string[]
  /** Whether the role has a shell of its own. */
  shell: boolean
  /** The tools its tool server grants the role; `null` when its doctrine names none of them. */
  grant: readonly string[] | null
  tools: { required: readonly string[]; mention: readonly string[] }
  /** `'conformance'`: the commands are declared in the sandbox conformance suite's own list. */
  commands: 'conformance' | RoleCommands
}

const none: readonly string[] = []

const DOCTRINE_PRINT = (role: string) => `vinaya doctrine --role ${role} --print`

const REVIEW_POST_MANIFEST = 'vinaya-review-post --export-manifest --pr <n> > <manifest-file>'

/**
 * Every launched role (the Developer, both reviewers and the Plan reviewer) is
 * checked against its generated Claude Code and Codex configurations; the rest
 * are checked against their tool grants and the command reference alone.
 */
export const DECLARATIONS: readonly RoleDeclaration[] = [
  {
    role: 'developer',
    rows: ['roles/developer.md', 'roles/developer/reference.md'],
    shell: true,
    grant: ROLE_TOOL_GRANTS.developer,
    tools: {
      required: [
        'fetch_documentation',
        'run_checks',
        'repair_plan',
        'publish_changes',
        'open_pull_request',
        'update_pull_request_body',
        'refresh_evidence',
        'read_pull_request'
      ],
      mention: none
    },
    commands: 'conformance'
  },
  {
    role: 'code-reviewer',
    rows: ['roles/reviewer.md'],
    shell: false,
    // Its doctrine names no tool: the one tool it is granted is delivered by its dispatch prompt.
    grant: null,
    tools: { required: none, mention: none },
    commands: {
      required: none,
      byHand: [
        'vinaya doctrine --role reviewer --print',
        'gh pr view',
        'gh pr diff',
        'gh issue view',
        'gh pr view --json headRefOid',
        'git diff',
        'git diff <base>...<sha> | git patch-id --stable',
        REVIEW_POST_MANIFEST,
        'vinaya-review-post --role code-reviewer --pr <n> --verdict APPROVE|REQUEST_CHANGES --manifest-file <manifest-file> --brief-conformance <text> --spec-conformance <text> --findings-file <path> --objectives-file <path> --scope <text> --tests <text> --docs <text> --task-id <task-id> --model <model> --tokens-in <n|-> --tokens-out <n|-> --cost <text|->'
      ],
      search: ["rg -l -F '@attalabs/<pkg>' -g 'package.json'"],
      mention: [
        'vinaya-dispatch code-reviewer --agent <vendor>',
        'vinaya-dev-review-loop',
        'vinaya-review-post',
        'vinaya-review-post --role code-reviewer',
        'gh pr comment',
        'vinaya-check review-gate'
      ]
    }
  },
  {
    role: 'security-reviewer',
    rows: ['roles/security.md'],
    shell: false,
    grant: null,
    tools: { required: none, mention: none },
    commands: {
      required: none,
      byHand: [
        'vinaya doctrine --role security --print',
        'gh pr view',
        'gh pr diff',
        'gh issue view',
        'gh pr view --json headRefOid',
        'git diff <base>...<sha> | git patch-id --stable',
        'vinaya-check --all --diff-only',
        'gitleaks git --redact --log-opts "origin/main..HEAD"',
        'npx ecc-agentshield scan <agent-config-dir>',
        REVIEW_POST_MANIFEST,
        'vinaya-review-post --role security --pr <n> --verdict PASS|FAIL --manifest-file <manifest-file> --findings-file <path> --objectives-file <path> --config-scan <text> --secrets <text> --secrets-evidence-file <path> --task-id <task-id> --model <model> --tokens-in <n|-> --tokens-out <n|-> --cost <text|->'
      ],
      search: none,
      mention: [
        'vinaya-dispatch security --agent <vendor>',
        'vinaya-dev-review-loop',
        'vinaya-review-post',
        'vinaya-review-post --role security',
        'gh pr comment',
        'vinaya-check review-gate'
      ]
    }
  },
  {
    role: 'plan-reviewer',
    rows: ['roles/plan-reviewer.md'],
    shell: false,
    grant: ROLE_TOOL_GRANTS['plan-reviewer'],
    tools: { required: none, mention: none },
    commands: { required: none, byHand: [DOCTRINE_PRINT('plan-reviewer')], search: none, mention: none }
  },
  {
    role: 'operator',
    rows: ['roles/operator.md'],
    shell: false,
    grant: OPERATOR_TOOL_GRANT,
    tools: { required: OPERATOR_TOOL_GRANT, mention: none },
    commands: { required: none, byHand: [DOCTRINE_PRINT('operator')], search: none, mention: ['vinaya task status'] }
  },
  {
    role: 'planner',
    rows: ['roles/planner.md'],
    shell: true,
    grant: PLANNER_TOOL_GRANT,
    tools: { required: PLANNER_TOOL_GRANT, mention: none },
    commands: {
      required: none,
      byHand: [
        DOCTRINE_PRINT('planner'),
        'vinaya doctrine --template issue-rationale --print',
        'vinaya-check coherence'
      ],
      search: none,
      mention: ['vinaya-planner-tools', 'vinaya-task-brief', 'vinaya task run', 'vinaya task run --issue <n>']
    }
  },
  {
    role: 'architect',
    rows: ['roles/architect.md'],
    shell: true,
    grant: ARCHITECT_TOOL_GRANT,
    tools: { required: ARCHITECT_TOOL_GRANT, mention: none },
    commands: { required: none, byHand: [DOCTRINE_PRINT('architect')], search: none, mention: none }
  },
  {
    role: 'archivist',
    rows: ['roles/archivist.md'],
    shell: true,
    grant: null,
    tools: { required: none, mention: none },
    commands: {
      required: [
        'vinaya-archive',
        'gh issue close <N>',
        "gh issue view <N> --json state | jq '.state'",
        'vinaya-check no-disk-state',
        'vinaya-tokens --phase "<task-id>: archive" --role Archivist'
      ],
      byHand: [DOCTRINE_PRINT('archivist')],
      search: none,
      mention: ['gh issue close', 'git worktree remove']
    }
  },
  {
    role: 'tranche-archivist',
    rows: ['roles/tranche-archivist.md'],
    shell: true,
    grant: TRANCHE_ARCHIVIST_TOOL_GRANT,
    tools: { required: TRANCHE_ARCHIVIST_TOOL_GRANT, mention: none },
    commands: {
      required: [
        'gh pr list --state open --json number,headRefName',
        'gh pr list --state merged --json number,title,headRefName,mergedAt',
        'gh issue list --state open',
        'gh issue list --label "vinaya/tranche:<name>" --state open',
        'gh issue list --label "vinaya/tranche:<slug>" --state open',
        'gh issue list --label "vinaya/tranche:<slug>" --milestone <slug>',
        'gh api repos/{owner}/{repo}/branches | jq \'.[] | select(.name | startswith("task/<tranche>")) | .name\''
      ],
      byHand: [DOCTRINE_PRINT('tranche-archivist')],
      search: none,
      mention: [
        'gh api',
        'git push origin --delete <branch>',
        'vinaya-archive tranche',
        'vinaya-archive tranche <slug>',
        'vinaya-archive tranche <slug> --yes',
        'vinaya-archive tranches --yes'
      ]
    }
  }
]

/** The roles the harness launches, each with its own generated Claude Code and Codex configuration. */
export const LAUNCHED_ROLES: readonly string[] = ['developer', 'code-reviewer', 'security-reviewer', 'plan-reviewer']

/** Every tool any role's server grants: a code span that is exactly one of these names is a tool the doctrine shows. */
export function knownTools(): ReadonlySet<string> {
  return new Set<string>([
    ...Object.values(ROLE_TOOL_GRANTS).flat(),
    ...OPERATOR_TOOL_GRANT,
    ...PLANNER_TOOL_GRANT,
    ...ARCHITECT_TOOL_GRANT,
    ...TRANCHE_ARCHIVIST_TOOL_GRANT
  ])
}

/** A code span or fenced line that starts one of these words is a command the conformance extraction does not read. */
const EXTRA_HEAD = /^(?:rg|npx|gitleaks|task)\s/

/** Every command and every tool a doctrine text shows, each once, in first-seen order. */
export function doctrineItems(text: string, tools: ReadonlySet<string>): { commands: string[]; tools: string[] } {
  const clean = text.replace(/<!--[\s\S]*?-->/g, '')
  const fences = /```[^\n]*\n([\s\S]*?)```/g
  const candidates: string[] = []
  for (const fence of clean.matchAll(fences)) {
    const joined = (fence[1] ?? '').replace(/\\\n\s*/g, '')
    for (const line of joined.split('\n')) candidates.push(line.trim())
  }
  for (const span of clean.replace(fences, '').matchAll(/`([^`\n]+)`/g)) candidates.push((span[1] ?? '').trim())
  const commands = [...extractCommands(clean), ...candidates.filter((c) => EXTRA_HEAD.test(c))]
  return {
    commands: [...new Set(commands)],
    tools: [...new Set(candidates.filter((c) => tools.has(c)))]
  }
}

function declaredCommands(declaration: RoleDeclaration): string[] {
  if (declaration.commands === 'conformance') return []
  const { required, byHand, search, mention } = declaration.commands
  return [...required, ...byHand, ...search, ...mention]
}

function compareList(role: string, noun: string, shown: readonly string[], declared: readonly string[]): string[] {
  const problems: string[] = []
  const counts = new Map<string, number>()
  for (const text of declared) counts.set(text, (counts.get(text) ?? 0) + 1)
  for (const text of shown)
    if (!counts.has(text))
      problems.push(`${role}: the ${noun} \`${text}\` is shown by the doctrine and declared nowhere`)
  for (const [text, count] of counts) {
    if (count > 1) problems.push(`${role}: the ${noun} \`${text}\` is declared ${count} times`)
    if (!shown.includes(text))
      problems.push(`${role}: the ${noun} \`${text}\` is declared and absent from the doctrine`)
  }
  return problems
}

/** Each difference between what the doctrine shows and what the role declares, named by role and text. */
export function compareDeclaration(
  declaration: RoleDeclaration,
  texts: readonly string[],
  tools: ReadonlySet<string>
): string[] {
  const shown = texts.map((text) => doctrineItems(text, tools))
  const shownTools = [...new Set(shown.flatMap((item) => item.tools))]
  const shownCommands = [...new Set(shown.flatMap((item) => item.commands))]
  return [
    ...compareList(declaration.role, 'tool', shownTools, [...declaration.tools.required, ...declaration.tools.mention]),
    ...(declaration.commands === 'conformance'
      ? []
      : compareList(declaration.role, 'command', shownCommands, declaredCommands(declaration)))
  ]
}

/** Each tool a role requires outside its grant or never requires inside it, and each shell command a shell-less role requires. */
export function compareGrant(declaration: RoleDeclaration): string[] {
  const problems: string[] = []
  const required = declaration.tools.required
  if (declaration.grant !== null) {
    for (const tool of required)
      if (!declaration.grant.includes(tool))
        problems.push(`${declaration.role}: requires the tool ${tool}, which its grant does not hold`)
    for (const tool of declaration.grant)
      if (!required.includes(tool))
        problems.push(`${declaration.role}: its grant holds the tool ${tool}, which its doctrine never requires`)
  }
  if (!declaration.shell && declaration.commands !== 'conformance')
    for (const command of declaration.commands.required)
      problems.push(`${declaration.role}: holds no shell and requires the command ${command}`)
  return problems
}

/** What a launched role's generated configuration for one vendor grants. */
export type VendorView = {
  vendor: string
  grantsTool(tool: string): boolean
  refusesCommand(command: string): boolean
  readsFiles: boolean
}

/** Each required tool a vendor does not grant, each required command it refuses and each search it cannot read files for. */
export function compareLaunch(declaration: RoleDeclaration, views: readonly VendorView[]): string[] {
  const problems: string[] = []
  const { role } = declaration
  for (const view of views) {
    for (const tool of declaration.tools.required)
      if (!view.grantsTool(tool)) problems.push(`${role}: ${view.vendor} does not grant the tool ${tool}`)
    if (declaration.commands === 'conformance') continue
    for (const command of declaration.commands.required)
      if (view.refusesCommand(command)) problems.push(`${role}: ${view.vendor} refuses the command ${command}`)
    for (const command of declaration.commands.search)
      if (!view.readsFiles)
        problems.push(`${role}: ${view.vendor} cannot read files, and the search ${command} needs it`)
  }
  return problems
}

/** Each required or by-hand command naming a Vinaya command the command reference lacks or a Vinaya program that does not exist. */
export function compareNames(
  declaration: RoleDeclaration,
  commandNames: ReadonlySet<string>,
  programBins: ReadonlySet<string>
): string[] {
  if (declaration.commands === 'conformance') return []
  const problems: string[] = []
  for (const command of [...declaration.commands.required, ...declaration.commands.byHand]) {
    const words = command.split(/\s+/)
    const head = words[0] ?? ''
    if (head === 'vinaya') {
      const rest: string[] = []
      for (const word of words.slice(1)) {
        if (!/^[a-z][a-z0-9-]*$/.test(word)) break
        rest.push(word)
      }
      const known = rest.some((_, i) => commandNames.has(rest.slice(0, i + 1).join(' ')))
      if (!known)
        problems.push(
          `${declaration.role}: ${command} names the Vinaya command ${rest.join(' ') || '(none)'}, which the command reference does not carry`
        )
    } else if (head.startsWith('vinaya-') && !programBins.has(head)) {
      problems.push(`${declaration.role}: ${command} names the program ${head}, which does not exist`)
    }
  }
  return problems
}
