import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeEffective, codexEffective } from '@harness/kernel/adapters/agents/fixtures/generated-capabilities'
import { generateClaudeSettings } from '@harness/kernel/adapters/agents/claude-code/settings'
import { generateCodexConfig } from '@harness/kernel/adapters/agents/codex/config'
import { loadRoleGrants, mcpRule, type RoleGrants } from '@harness/kernel/adapters/agents/manifest'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import type { GeneratedAgentConfig } from '@harness/kernel/isolation/policy'
import { COMMANDS } from '../../integration/commands'
import { PROGRAMS } from '../programs'
import {
  compareDeclaration,
  compareGrant,
  compareLaunch,
  compareNames,
  DECLARATIONS,
  knownTools,
  LAUNCHED_ROLES,
  type RoleDeclaration,
  type VendorView
} from './doctrine-commands'
import { doctrineRepoPath } from './doctrine-map'

const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..', '..')
const vinaya = loadProcess(join(import.meta.dir, '..', '..'))
const TOOLS = knownTools()
const COMMAND_NAMES = new Set(COMMANDS.map((command) => command.name))
const PROGRAM_BINS = new Set([...PROGRAMS.values()].map((program) => program.bin))

const declaration = (role: string): RoleDeclaration => {
  const found = DECLARATIONS.find((entry) => entry.role === role)
  if (!found) throw new Error(`no declaration for ${role}`)
  return found
}
const textsOf = (entry: RoleDeclaration): string[] =>
  entry.rows.map((row) => readFileSync(join(REPO_ROOT, doctrineRepoPath(row)), 'utf8'))

// ── The generated Claude Code and Codex configuration of each launched role ──

const workspace = mkdtempSync(join(tmpdir(), 'doctrine-commands-'))
const VARIABLES = {
  WORKTREE: workspace,
  SCRATCH: workspace,
  BUN_INSTALL_CACHE: workspace,
  GIT_COMMON_DIR: workspace,
  GIT_DIR: workspace
}

function serverOf(grants: RoleGrants, tool: string): string | undefined {
  return Object.entries(grants.tools.mcp).find(([, tools]) => tools.includes(tool))?.[0]
}

function viewsOf(role: string): VendorView[] {
  const paths = vinaya.provided?.roles?.[role]
  if (paths?.grants === undefined || paths.outputSchema === undefined) throw new Error(`${role} is not launched`)
  const grants = loadRoleGrants(paths.grants)
  const generation = {
    generatedDir: workspace,
    outputSchemaPath: paths.outputSchema,
    outputSchema: JSON.parse(readFileSync(paths.outputSchema, 'utf8')),
    variables: VARIABLES
  }
  const configs: Record<'claude' | 'codex', GeneratedAgentConfig> = {
    claude: generateClaudeSettings(grants, generation),
    codex: generateCodexConfig(grants, generation)
  }
  const hookFor = (vendor: 'claude' | 'codex') => {
    const path = join(workspace, `${role}-${vendor}-hook.mjs`)
    writeFileSync(path, configs[vendor].files['hooks/pre-tool-use.mjs'] ?? '')
    return path
  }
  const hooks = { claude: hookFor('claude'), codex: hookFor('codex') }
  // A placeholder is a plain word before the hook is asked: the shell reads angle brackets as redirection.
  const refuses = (vendor: 'claude' | 'codex') => (command: string) =>
    Bun.spawnSync(['node', hooks[vendor]], {
      cwd: workspace,
      stdin: Buffer.from(
        JSON.stringify({ tool_name: 'Bash', tool_input: { command: command.replace(/<[^>]*>/g, 'x') } })
      )
    })
      .stdout.toString()
      .includes('"permissionDecision":"deny"')
  const claudeSettings = JSON.parse(configs.claude.files['role-settings.json'] as string) as {
    permissions: { allow: string[]; deny: string[] }
  }
  const codexToml = configs.codex.files['config.toml'] as string
  return [
    {
      vendor: 'Claude Code',
      grantsTool: (tool) => {
        const server = serverOf(grants, tool)
        if (server === undefined) return false
        const rule = mcpRule(server, tool)
        return claudeSettings.permissions.allow.includes(rule) && !claudeSettings.permissions.deny.includes(rule)
      },
      refusesCommand: refuses('claude'),
      readsFiles: claudeEffective(configs.claude).read_files === 'allow'
    },
    {
      vendor: 'Codex',
      grantsTool: (tool) => {
        const server = serverOf(grants, tool)
        if (server === undefined) return false
        const block =
          new RegExp(`^\\[mcp_servers\\.${server}\\]\\n((?:(?!\\[).*\\n?)*)`, 'm').exec(codexToml)?.[1] ?? ''
        const enabled = /enabled_tools = (\[[^\]]*\])/.exec(block)?.[1]
        return enabled !== undefined && (JSON.parse(enabled) as string[]).includes(tool)
      },
      refusesCommand: refuses('codex'),
      readsFiles: codexEffective(configs.codex).read_files === 'allow'
    }
  ]
}

const views = new Map(LAUNCHED_ROLES.map((role) => [role, viewsOf(role)]))
const viewsFor = (role: string): VendorView[] => views.get(role) as VendorView[]

// ── What each role's doctrine shows is what the role declares ───────────────

describe('every role the process declares has one declaration', () => {
  test('the declared roles are the process roles', () => {
    expect(DECLARATIONS.map((entry) => entry.role).sort()).toEqual(Object.keys(vinaya.provided?.roles ?? {}).sort())
  })
  test('the launched roles are the roles the process launches', () => {
    const launched = Object.entries(vinaya.provided?.roles ?? {}).flatMap(([role, paths]) =>
      paths.grants !== undefined && paths.outputSchema !== undefined ? [role] : []
    )
    expect([...LAUNCHED_ROLES].sort()).toEqual(launched.sort())
  })
})

for (const entry of DECLARATIONS) {
  describe(`${entry.role}: its doctrine, its grants and the command line agree`, () => {
    test('every command and tool its doctrine shows is declared once, and every declared one is shown', () => {
      expect(compareDeclaration(entry, textsOf(entry), TOOLS)).toEqual([])
    })
    test('it requires every tool it is granted and no other, and no shell command without a shell', () => {
      expect(compareGrant(entry)).toEqual([])
    })
    test('every required or by-hand command names a Vinaya command and program that exist', () => {
      expect(compareNames(entry, COMMAND_NAMES, PROGRAM_BINS)).toEqual([])
    })
    if (LAUNCHED_ROLES.includes(entry.role))
      test('both vendors grant what it requires, run what it requires and read for what it searches', () => {
        expect(compareLaunch(entry, viewsFor(entry.role))).toEqual([])
      })
  })
}

// ── One planted fault per rule, each refused by name ─────────────────────────

describe('a planted fault is refused by name', () => {
  const planReviewer = declaration('plan-reviewer')
  const planReviewerText = textsOf(planReviewer)
  const codeReviewer = declaration('code-reviewer')
  const operator = declaration('operator')
  const planner = declaration('planner')

  test('a command the doctrine shows and nothing declares', () => {
    const problems = compareDeclaration(planReviewer, [...planReviewerText, '`gh pr merge 1`'], TOOLS)
    expect(problems).toEqual([
      'plan-reviewer: the command `gh pr merge 1` is shown by the doctrine and declared nowhere'
    ])
  })

  test('a tool the doctrine shows and nothing declares', () => {
    const problems = compareDeclaration(planReviewer, [...planReviewerText, '`task_cancel`'], TOOLS)
    expect(problems).toEqual(['plan-reviewer: the tool `task_cancel` is shown by the doctrine and declared nowhere'])
  })

  test('a command declared twice', () => {
    const twice: RoleDeclaration = {
      ...planReviewer,
      commands: {
        required: [],
        byHand: ['vinaya doctrine --role plan-reviewer --print'],
        search: [],
        mention: ['vinaya doctrine --role plan-reviewer --print']
      }
    }
    expect(compareDeclaration(twice, planReviewerText, TOOLS)).toEqual([
      'plan-reviewer: the command `vinaya doctrine --role plan-reviewer --print` is declared 2 times'
    ])
  })

  test('a command declared and absent from the doctrine', () => {
    const absent: RoleDeclaration = {
      ...planReviewer,
      commands: {
        required: [],
        byHand: ['vinaya doctrine --role plan-reviewer --print', 'gh pr merge 1'],
        search: [],
        mention: []
      }
    }
    expect(compareDeclaration(absent, planReviewerText, TOOLS)).toEqual([
      'plan-reviewer: the command `gh pr merge 1` is declared and absent from the doctrine'
    ])
  })

  test('a pull request comment required of a dispatched reviewer is refused on both vendors', () => {
    const comments: RoleDeclaration = {
      ...codeReviewer,
      commands: { required: ['gh pr comment <n> --body <text>'], byHand: [], search: [], mention: [] }
    }
    expect(compareLaunch(comments, viewsFor('code-reviewer'))).toEqual([
      'code-reviewer: Claude Code refuses the command gh pr comment <n> --body <text>',
      'code-reviewer: Codex refuses the command gh pr comment <n> --body <text>'
    ])
  })

  test('a tool outside a launched role\u2019s configuration is not granted on either vendor', () => {
    const ungranted: RoleDeclaration = {
      ...codeReviewer,
      tools: { required: ['publish_changes'], mention: [] }
    }
    expect(compareLaunch(ungranted, viewsFor('code-reviewer'))).toEqual([
      'code-reviewer: Claude Code does not grant the tool publish_changes',
      'code-reviewer: Codex does not grant the tool publish_changes'
    ])
  })

  test('a search on a vendor that cannot read files is refused', () => {
    const blind = viewsFor('code-reviewer').map((view) =>
      view.vendor === 'Codex' ? { ...view, readsFiles: false } : view
    )
    expect(compareLaunch(codeReviewer, blind)).toEqual([
      "code-reviewer: Codex cannot read files, and the search rg -l -F '@attalabs/<pkg>' -g 'package.json' needs it"
    ])
  })

  test('a tool required outside its grant', () => {
    const outside: RoleDeclaration = {
      ...operator,
      tools: { required: [...operator.tools.required, 'publish_changes'], mention: [] }
    }
    expect(compareGrant(outside)).toEqual([
      'operator: requires the tool publish_changes, which its grant does not hold'
    ])
  })

  test('a granted tool its doctrine never requires', () => {
    const left: RoleDeclaration = {
      ...operator,
      tools: { required: operator.tools.required.filter((tool) => tool !== 'task_cancel'), mention: [] }
    }
    expect(compareGrant(left)).toEqual([
      'operator: its grant holds the tool task_cancel, which its doctrine never requires'
    ])
  })

  test('a shell command required of the Operator, which holds no shell', () => {
    const shelled: RoleDeclaration = {
      ...operator,
      commands: { required: ['git status'], byHand: [], search: [], mention: [] }
    }
    expect(compareGrant(shelled)).toEqual(['operator: holds no shell and requires the command git status'])
  })

  test('a Vinaya command the command reference does not carry', () => {
    const unknown: RoleDeclaration = {
      ...planner,
      commands: { required: [], byHand: ['vinaya nonsense --now'], search: [], mention: [] }
    }
    expect(compareNames(unknown, COMMAND_NAMES, PROGRAM_BINS)).toEqual([
      'planner: vinaya nonsense --now names the Vinaya command nonsense, which the command reference does not carry'
    ])
  })

  test('a Vinaya program that does not exist', () => {
    const unknown: RoleDeclaration = {
      ...planner,
      commands: { required: ['vinaya-nonsense --now'], byHand: [], search: [], mention: [] }
    }
    expect(compareNames(unknown, COMMAND_NAMES, PROGRAM_BINS)).toEqual([
      'planner: vinaya-nonsense --now names the program vinaya-nonsense, which does not exist'
    ])
  })
})
