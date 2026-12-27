// The stored answers of the generated command guard: each row is one call and, for each role and coding agent,
// whether the guard allowed or refused it. A test replays every row, so a change to the guard's texts cannot
// move a decision unseen. A row never stores a refusal's text.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GUARD_REASONS, type GuardReason, guardMessage } from '@harness/kernel/isolation/guard-reasons'
import { generateClaudeSettings } from '../claude-code/settings'
import { generateCodexConfig } from '../codex/config'
import type { RoleGrants } from '../manifest'
import { generatedFile } from './generated-capabilities'

export type GuardAgent = 'claude' | 'codex'
export const GUARD_AGENTS: readonly GuardAgent[] = ['claude', 'codex']

export interface GuardCall {
  /** The branch the probe repository has checked out. */
  branch: 'task' | 'main'
  tool: string
  /** The tool's input; `${WORKTREE}`, `${SCRATCH}` and `${OUTSIDE}` stand for the probe folders. */
  input: Record<string, unknown>
}

export interface StoredGuardCall extends GuardCall {
  /** By role: Claude's answer, then Codex's. */
  answers: Record<string, string>
}

export interface GuardProbe {
  /** Each call of `calls`, decided by the hook generated for `grants`: what the guard printed, empty when allowed. */
  run(grants: RoleGrants, agent: GuardAgent, calls: readonly GuardCall[]): Promise<string[]>
  /** The folder the hook of `grants` is generated into, for `branch`. */
  generatedDir(grants: RoleGrants, agent: GuardAgent, branch: GuardCall['branch']): string
  folders(branch: GuardCall['branch']): Record<'WORKTREE' | 'SCRATCH' | 'OUTSIDE', string>
}

function probeFolders(base: string, branch: GuardCall['branch']) {
  const at = (...parts: string[]) => join(base, branch, ...parts)
  const folders = { WORKTREE: at('worktree'), SCRATCH: at('scratch'), OUTSIDE: at('outside') }
  for (const folder of Object.values(folders)) mkdirSync(folder, { recursive: true })
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(['git', '-C', folders.WORKTREE, ...args])
    if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString()}`)
  }
  git('init', '-b', 'main')
  git('config', 'user.email', 'probe@example.invalid')
  git('config', 'user.name', 'Probe')
  writeFileSync(join(folders.WORKTREE, 'tracked'), 'x')
  git('add', 'tracked')
  git('commit', '-m', 'initial')
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  if (branch === 'task') git('checkout', '-b', 'task')
  symlinkSync(folders.OUTSIDE, join(folders.WORKTREE, 'escape'))
  return folders
}

export function createGuardProbe(): GuardProbe {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'guard-answers-')))
  const folders = { task: probeFolders(base, 'task'), main: probeFolders(base, 'main') }
  const generatedDir: GuardProbe['generatedDir'] = (grants, agent, branch) =>
    join(base, branch, 'generated', grants.role, agent)

  const hooks = new Map<string, string>()
  const hookFor = (grants: RoleGrants, agent: GuardAgent, branch: GuardCall['branch']): string => {
    const dir = generatedDir(grants, agent, branch)
    const existing = hooks.get(dir)
    if (existing !== undefined) return existing
    const { WORKTREE, SCRATCH } = folders[branch]
    const paths = {
      generatedDir: dir,
      outputSchemaPath: join(dir, 'output.schema.json'),
      outputSchema: {},
      variables: {
        WORKTREE,
        SCRATCH,
        BUN_INSTALL_CACHE: join(base, 'bun-cache'),
        GIT_COMMON_DIR: join(WORKTREE, '.git')
      }
    }
    const config = agent === 'claude' ? generateClaudeSettings(grants, paths) : generateCodexConfig(grants, paths)
    mkdirSync(join(dir, 'hooks'), { recursive: true })
    const hook = join(dir, 'hooks', 'pre-tool-use.mjs')
    writeFileSync(hook, generatedFile(config, 'hooks/pre-tool-use.mjs'))
    hooks.set(dir, hook)
    return hook
  }

  const decide = async (grants: RoleGrants, agent: GuardAgent, call: GuardCall): Promise<string> => {
    const probe = folders[call.branch]
    const input = JSON.parse(JSON.stringify(call.input), (_key, value) =>
      typeof value === 'string'
        ? value.replace(/\$\{(WORKTREE|SCRATCH|OUTSIDE)\}/g, (_, name: keyof typeof probe) => probe[name])
        : value
    )
    const child = Bun.spawn(['node', hookFor(grants, agent, call.branch)], {
      cwd: probe.WORKTREE,
      stdin: Buffer.from(JSON.stringify({ tool_name: call.tool, tool_input: input })),
      stdout: 'pipe'
    })
    const [output, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited])
    if (exitCode !== 0) throw new Error(`the guard exited ${exitCode} on ${JSON.stringify(call)}`)
    return output
  }

  return {
    generatedDir,
    folders: (branch) => folders[branch],
    async run(grants, agent, calls) {
      const out: string[] = []
      let next = 0
      const worker = async () => {
        while (next < calls.length) {
          const at = next++
          out[at] = await decide(grants, agent, calls[at] as GuardCall)
        }
      }
      await Promise.all(Array.from({ length: 8 }, worker))
      return out
    }
  }
}

export const answerOf = (output: string): 'allow' | 'deny' =>
  output.includes('"permissionDecision":"deny"') ? 'deny' : 'allow'

/** The reason whose message `output` carries, or null when it carries the text of none. */
export function refusalReasonOf(output: string, tool: string): GuardReason | null {
  const text = JSON.parse(output).hookSpecificOutput.permissionDecisionReason
  return (Object.keys(GUARD_REASONS) as GuardReason[]).find((reason) => guardMessage(reason, tool) === text) ?? null
}

export function readStoredGuardCalls(path: string): StoredGuardCall[] {
  return JSON.parse(readFileSync(path, 'utf8'))
}

/** Each call's answers as the guard gives them now, for one role: Claude's, then Codex's. */
export async function guardAnswers(
  probe: GuardProbe,
  grants: RoleGrants,
  calls: readonly GuardCall[]
): Promise<string[]> {
  const [claude, codex] = await Promise.all(GUARD_AGENTS.map((agent) => probe.run(grants, agent, calls)))
  return calls.map((_, at) => `${answerOf(claude?.[at] ?? '')} ${answerOf(codex?.[at] ?? '')}`)
}
