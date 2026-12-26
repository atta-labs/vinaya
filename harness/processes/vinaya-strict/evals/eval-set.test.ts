// A whole eval set is shown as a plan first and run only once confirmed. No
// model, no container and no paid program: each program the command would start
// is a stand-in function that writes the files the real one leaves, over the
// committed set files and a throwaway checkout.
import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { type EvalSetDeps, evalSetCommand, type Program, type Running, startProgram } from './eval-set'

const MODEL = 'claude-sonnet-5-6'
const TOKEN = 'token-secret-value'
const HOUR = 60 * 60 * 1000
const SETS = resolve(import.meta.dir, '../../../../apps/vinaya-portal/src/content/evals/sets')

const setPath = (id: string) => join(SETS, `${id}.json`)
const caseIds = (id: string): string[] =>
  (JSON.parse(readFileSync(setPath(id), 'utf8')) as { cases: { id: string }[] }).cases.map((c) => c.id)

const scratch: string[] = []
afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true })
})

function write(path: string, content: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
}

function git(root: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  const ran = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd: root,
    env,
    encoding: 'utf8'
  })
  if (ran.status !== 0) throw new Error(ran.stderr)
  return ran.stdout.trim()
}

/** How a stand-in try ends. */
type Ending = 'finished' | 'failed' | 'outOfTime' | 'limit' | 'cancelled' | 'unknown' | 'hang'

interface Start {
  kind: 'convert' | 'proof' | 'trial' | 'loop' | 'suite'
  argv: string[]
  env: NodeJS.ProcessEnv
  caseId: string
  signals: NodeJS.Signals[]
}

const option = (argv: string[], name: string) => argv[argv.indexOf(name) + 1] as string

class World {
  readonly root = mkdtempSync(join(tmpdir(), 'eval-set-test-'))
  readonly checkout = join(this.root, 'checkout')
  readonly folder = join(this.root, 'run')
  readonly handOver = join(this.root, 'hand-over')
  readonly starts: Start[] = []
  out: string[] = []
  errors: string[] = []
  offset = 0
  env: NodeJS.ProcessEnv = { CLAUDE_CODE_OAUTH_TOKEN: TOKEN }
  /** The ending of each try of a case, in turn; `finished` once the list is used up. */
  endings: Record<string, Ending[]> = {}
  failingProofs: string[] = []
  interrupt: (name: NodeJS.Signals) => void = () => {}
  private readonly base = Date.now() + 10_000

  constructor() {
    scratch.push(this.root)
    write(join(this.checkout, 'file.txt'), 'one')
    git(this.checkout, 'init', '--quiet')
    git(this.checkout, 'add', '.')
    git(this.checkout, 'commit', '--quiet', '-m', 'one')
  }

  get commit() {
    return git(this.checkout, 'rev-parse', 'HEAD')
  }

  private now = () => this.base + this.offset

  private deps(): EvalSetDeps {
    return {
      checkoutRoot: this.checkout,
      now: this.now,
      env: this.env,
      start: (program) => this.start(program),
      onInterrupt: (handler) => {
        this.interrupt = handler
        return () => {}
      },
      pollMs: 2,
      print: (line) => void this.out.push(line),
      warn: (line) => void this.errors.push(line)
    }
  }

  args(set: string, over: Record<string, string> = {}): string[] {
    const values = {
      set: setPath(set),
      model: MODEL,
      tries: '1',
      folder: this.folder,
      'hand-over': this.handOver,
      ...(set === 'whole-loop' ? { sandbox: 'owner/sandbox' } : {}),
      ...over
    }
    return Object.entries(values).flatMap(([name, value]) => [`--${name}`, value])
  }

  run(argv: string[]): Promise<number> {
    this.out = []
    this.errors = []
    return evalSetCommand(argv, this.deps())
  }

  /** Shows the plan and gives its id. */
  async plan(set: string, over: Record<string, string> = {}): Promise<string> {
    const code = await this.run(this.args(set, over))
    if (code !== 0) throw new Error(this.errors.join('\n'))
    return (this.out.find((line) => line.startsWith('run id: ')) as string).slice('run id: '.length)
  }

  confirm(set: string, id: string, over: Record<string, string> = {}): Promise<number> {
    return this.run(this.args(set, { confirm: id, ...over }))
  }

  paid(): Start[] {
    return this.starts.filter((s) => s.kind === 'trial' || s.kind === 'loop' || s.kind === 'suite')
  }

  private nextEnding(caseId: string): Ending {
    return this.endings[caseId]?.shift() ?? 'finished'
  }

  private start({ argv, env }: Program): Running {
    const later = () => new Date(this.now() + 1000).toISOString()
    const script = argv[1] ?? ''
    const signals: NodeJS.Signals[] = []
    const note = (kind: Start['kind'], caseId = '') => this.starts.push({ kind, argv, env, caseId, signals })
    const done = (code = 0): Running => ({ exited: Promise.resolve(code), signal: (name) => void signals.push(name) })
    const untilSignalled = (leave: () => void = () => {}): Running => {
      let end: (code: number) => void = () => {}
      const exited = new Promise<number>((done) => {
        end = done
      })
      return {
        exited,
        signal: (name) => {
          signals.push(name)
          leave()
          end(130)
        }
      }
    }

    if (script.endsWith('harbor-tasks.ts')) {
      note('convert')
      mkdirSync(this.folder, { recursive: true })
      git(this.checkout, 'archive', '--format=tar', `--output=${option(argv, '--archive')}`, 'HEAD')
      return done()
    }
    if (argv[0] === 'harbor') {
      const caseId = option(argv, '--include-task-name')
      const job = join(option(argv, '--jobs-dir'), option(argv, '--job-name'))
      const trial = join(job, `${caseId}__x`)
      if (option(argv, '--agent') === 'oracle') {
        note('proof', caseId)
        write(join(trial, 'verifier', 'reward.txt'), this.failingProofs.includes(caseId) ? '0\n' : '1\n')
        return done()
      }
      note('trial', caseId)
      const ending = this.nextEnding(caseId)
      const agent = { model_name: option(argv, '--model'), kwargs: { archive: join(this.folder, 'vinaya.tar') } }
      const leave = (how: Ending) => {
        write(join(job, 'lock.json'), { created_at: later(), trials: [{ task: { name: caseId }, agent }] })
        write(join(trial, 'lock.json'), { task: { name: caseId }, agent })
        const exception = how === 'cancelled' ? 'CancelledError' : how === 'unknown' ? 'SomethingElseError' : null
        write(join(trial, 'result.json'), {
          task_name: caseId,
          started_at: later(),
          exception_info: exception === null ? null : { exception_type: exception }
        })
        const stream =
          how === 'limit'
            ? [
                { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', isUsingOverage: false } },
                { type: 'result', is_error: true, result: 'limit' }
              ]
            : [{ type: 'result', is_error: false, modelUsage: { [MODEL]: { outputTokens: 10 } } }]
        write(join(trial, 'agent', 'vinaya-trial.txt'), stream.map((line) => JSON.stringify(line)).join('\n'))
        write(join(trial, 'agent', 'vinaya-usage.json'), { timedOut: how === 'outOfTime' })
        write(join(trial, 'agent', 'vinaya-trial-record.json'), {})
        const reward = how === 'failed' ? 0 : 1
        write(join(trial, 'verifier', 'grades.json'), {
          reward,
          verdicts: { grader: { verdict: reward ? 'pass' : 'fail' } }
        })
      }
      if (ending === 'hang') return untilSignalled(() => leave('cancelled'))
      leave(ending)
      return done()
    }
    if (script.endsWith('whole-loop.ts')) {
      const caseId = option(argv, '--case')
      note('loop', caseId)
      const ending = this.nextEnding(caseId)
      write(option(argv, '--result'), {
        schemaVersion: 2,
        caseId,
        split: 'development',
        model: option(argv, '--model'),
        checkout: { commit: this.commit, changed: false },
        startedAt: later(),
        ending: ending === 'limit' ? 'cutOff' : 'finished',
        passed: ending !== 'failed',
        verdicts: { grader: { verdict: ending === 'failed' ? 'fail' : 'pass' } },
        tokens: { output: 10 }
      })
      return done()
    }
    note('suite')
    const suite = script.endsWith('tool-selection-suite.ts') ? 'tools' : 'citation'
    const tries: object[] = []
    const save = () =>
      write(option(argv, '--tries-out'), {
        schemaVersion: 1,
        suite,
        split: 'development',
        model: option(argv, '--claude-model'),
        checkout: { commit: this.commit, changed: false },
        tries
      })
    for (const caseId of caseIds(suite)) {
      for (let attempt = 1; attempt <= Number(option(argv, '--trials')); attempt++) {
        const ending = this.nextEnding(caseId)
        tries.push({
          caseId,
          attempt,
          startedAt: later(),
          ending: ending === 'limit' ? 'cutOff' : 'finished',
          right: ending !== 'failed',
          outputTokens: 10
        })
        save()
        // The real program goes on by itself after a cut-off try.
        if (ending === 'limit') return untilSignalled()
      }
    }
    return done()
  }
}

const sorted = (values: string[]) => [...values].sort()

describe('one command runs a whole set', () => {
  for (const [set, kind] of [
    ['basics', 'trial'],
    ['developer', 'trial'],
    ['tools', 'suite'],
    ['citation', 'suite'],
    ['whole-loop', 'loop']
  ] as const) {
    it(`starts exactly the planned cases and tries of ${set} with the model given`, async () => {
      const w = new World()
      const id = await w.plan(set, { tries: '2' })
      expect(await w.confirm(set, id, { tries: '2' })).toBe(0)
      const paid = w.paid()
      expect(paid.every((s) => s.kind === kind)).toBe(true)
      if (kind === 'suite') {
        expect(paid).toHaveLength(1)
        expect(option((paid[0] as Start).argv, '--claude-model')).toBe(MODEL)
        expect(option((paid[0] as Start).argv, '--trials')).toBe('2')
      } else {
        expect(sorted(paid.map((s) => s.caseId))).toEqual(sorted(caseIds(set).flatMap((c) => [c, c])))
        expect(paid.every((s) => option(s.argv, '--model') === MODEL)).toBe(true)
      }
      const file = JSON.parse(readFileSync(join(w.handOver, `${id}.json`), 'utf8'))
      expect(Object.keys(file.cases)).toEqual(caseIds(set))
    })
  }

  for (const set of ['missed-bugs', 'whole-batch']) {
    it(`refuses the set ${set} by name, writing and starting nothing`, async () => {
      const w = new World()
      expect(await w.run(w.args(set))).toBe(2)
      expect(w.errors.join()).toContain(set)
      expect(existsSync(w.folder)).toBe(false)
      expect(w.starts).toEqual([])
    })
  }

  it('refuses a case its runner does not have, and a tool set that is not all of its program', async () => {
    const w = new World()
    for (const set of [
      { id: 'developer', public: true, scoring: 'passed', cases: [{ id: 'pr-0', kind: 'task' }] },
      { id: 'tools', public: true, scoring: 'passed', cases: [{ id: caseIds('tools')[0], kind: 'task' }] }
    ]) {
      const path = join(w.root, `${set.id}.json`)
      write(path, set)
      expect(await w.run(w.args('developer', { set: path }))).toBe(2)
    }
    expect(existsSync(w.folder)).toBe(false)
    expect(w.starts).toEqual([])
  })
})

describe('no paid try without a shown plan', () => {
  const refused = async (w: World, run: Promise<number>) => {
    expect(await run).toBe(2)
    expect(w.starts).toEqual([])
    expect(existsSync(join(w.folder, 'run'))).toBe(false)
  }

  it('shows the set, the model, the commit, the tries and no known tokens, and starts nothing', async () => {
    const w = new World()
    const id = await w.plan('basics', { tries: '2' })
    expect(w.out).toContain('set: basics')
    expect(w.out).toContain(`model: ${MODEL}`)
    expect(w.out).toContain(`commit: ${w.commit}`)
    expect(w.out).toContain('paid tries: 24 (12 cases, 2 each)')
    expect(w.out).toContain('output tokens of earlier runs: not known')
    expect(id).toMatch(/^basics-claude-sonnet-5-6-[a-z0-9-]+$/)
    expect(w.starts).toEqual([])
  })

  it('shows the tokens of earlier runs of the same set and model', async () => {
    const w = new World()
    const earlier = { set: 'basics', model: 'Claude Sonnet 5.6', outputTokens: 100 }
    write(join(w.handOver, 'a.json'), earlier)
    write(join(w.handOver, 'b.json'), { ...earlier, outputTokens: 20 })
    write(join(w.handOver, 'c.json'), { ...earlier, outputTokens: null })
    write(join(w.handOver, 'd.json'), { ...earlier, set: 'tools' })
    write(join(w.handOver, 'e.json'), { ...earlier, model: 'Claude Opus 5.5' })
    await w.plan('basics')
    expect(w.out).toContain('output tokens of earlier runs: 120')
  })

  it('starts nothing with no plan in the folder', async () => {
    const w = new World()
    await refused(w, w.confirm('basics', 'some-id'))
  })

  it('starts nothing with another id', async () => {
    const w = new World()
    await w.plan('basics')
    await refused(w, w.confirm('basics', 'another-id'))
  })

  it('starts nothing with the id of a plan that was shown again since', async () => {
    const w = new World()
    const old = await w.plan('basics')
    const shown = await w.plan('basics')
    expect(shown).not.toBe(old)
    await refused(w, w.confirm('basics', old))
  })

  it('starts nothing with a plan older than an hour', async () => {
    const w = new World()
    const id = await w.plan('basics')
    w.offset = HOUR + 1
    await refused(w, w.confirm('basics', id))
  })

  it('starts nothing with another model', async () => {
    const w = new World()
    const id = await w.plan('basics')
    await refused(w, w.confirm('basics', id, { model: 'claude-opus-5-5' }))
  })

  it('starts nothing with another number of tries', async () => {
    const w = new World()
    const id = await w.plan('basics')
    await refused(w, w.confirm('basics', id, { tries: '2' }))
  })

  it('starts nothing on another commit', async () => {
    const w = new World()
    const id = await w.plan('basics')
    write(join(w.checkout, 'file.txt'), 'two')
    git(w.checkout, 'commit', '--quiet', '-am', 'two')
    await refused(w, w.confirm('basics', id))
  })

  it('starts nothing without the login, and names its variable', async () => {
    const w = new World()
    const id = await w.plan('basics')
    w.env = {}
    await refused(w, w.confirm('basics', id))
    expect(w.errors.join()).toContain('CLAUDE_CODE_OAUTH_TOKEN')
  })

  for (const marker of ['VINAYA_ROLE', 'VINAYA_DRIVER_PID', 'VINAYA_UNATTENDED']) {
    it(`refuses with ${marker} set, with and without the option`, async () => {
      const w = new World()
      const id = await w.plan('basics')
      rmSync(w.folder, { recursive: true })
      w.env = { ...w.env, [marker]: '1' }
      await refused(w, w.run(w.args('basics')))
      expect(existsSync(w.folder)).toBe(false)
      await refused(w, w.confirm('basics', id))
      expect(w.errors.join()).toContain('refuses inside')
    })
  }
})

describe('each container case is proven first', () => {
  it('ends by name on a case whose known solution fails, before any paid try', async () => {
    const w = new World()
    w.failingProofs = ['code-test']
    const id = await w.plan('basics')
    expect(await w.confirm('basics', id)).toBe(2)
    expect(w.errors.join()).toContain('code-test')
    expect(w.paid()).toEqual([])
  })

  it('gives the proof no login, and never prints one', async () => {
    const w = new World()
    w.env = { ...w.env, ANTHROPIC_API_KEY: TOKEN, CLAUDE_FORCE_OAUTH: '1' }
    const id = await w.plan('basics')
    expect(await w.confirm('basics', id)).toBe(0)
    const proofs = w.starts.filter((s) => s.kind === 'proof')
    expect(proofs).toHaveLength(caseIds('basics').length)
    for (const proof of proofs) expect(Object.values(proof.env)).not.toContain(TOKEN)
    for (const proof of proofs) expect(proof.env.CLAUDE_FORCE_OAUTH).toBeUndefined()
    expect([...w.out, ...w.errors].join()).not.toContain(TOKEN)
    // Every proof is done before the first paid try.
    const firstPaid = w.starts.findIndex((s) => s.kind === 'trial')
    expect(w.starts.slice(firstPaid).some((s) => s.kind === 'proof')).toBe(false)
  })

  it('does not repeat a proof that passed, nor the conversion', async () => {
    const w = new World()
    w.failingProofs = ['code-test']
    const id = await w.plan('basics')
    await w.confirm('basics', id)
    const first = w.starts.length
    w.failingProofs = []
    expect(await w.confirm('basics', id)).toBe(0)
    const again = w.starts.slice(first)
    expect(again.filter((s) => s.kind === 'convert')).toEqual([])
    expect(again.filter((s) => s.kind === 'proof').map((s) => s.caseId)).toEqual(caseIds('basics').slice(2))
  })
})

describe('a stop starts nothing more', () => {
  for (const ending of ['limit', 'cancelled'] as const) {
    it(`stops at a try that ended as ${ending}`, async () => {
      const w = new World()
      w.endings = { 'code-test': [ending] }
      const id = await w.plan('basics')
      expect(await w.confirm('basics', id)).toBe(1)
      expect(w.paid().map((s) => s.caseId)).toEqual(caseIds('basics').slice(0, 4))
    })
  }

  it('goes on two hours later with the missing tries only, and never more than the plan', async () => {
    const w = new World()
    const [logic, contract, test] = caseIds('basics') as [string, string, string]
    w.endings = { [logic]: ['failed'], [contract]: ['outOfTime'], [test]: ['limit'] }
    const id = await w.plan('basics')
    expect(await w.confirm('basics', id)).toBe(1)
    const first = w.paid().length
    w.offset = 2 * HOUR
    expect(await w.confirm('basics', id)).toBe(0)
    const again = w
      .paid()
      .slice(first)
      .map((s) => s.caseId)
    expect(sorted(again)).toEqual(
      sorted(caseIds('basics').filter((c) => ![logic, contract, 'history-441'].includes(c)))
    )
    // Every case has one valid try: the one that was cut off is the only start beyond the plan.
    expect(w.paid()).toHaveLength(caseIds('basics').length + 1)
  })

  it('starts nothing again after a try with no known ending', async () => {
    const w = new World()
    w.endings = { 'code-logic': ['unknown'] }
    const id = await w.plan('basics')
    expect(await w.confirm('basics', id)).toBe(2)
    expect(w.errors.join()).toContain('over for good')
    const started = w.starts.length
    expect(await w.confirm('basics', id)).toBe(2)
    expect(w.starts).toHaveLength(started)
  })

  it('ends a tool program at its first cut-off try, and asks for a new plan', async () => {
    const w = new World()
    w.endings = { [caseIds('tools')[1] as string]: ['limit'] }
    const id = await w.plan('tools')
    expect(await w.confirm('tools', id)).toBe(1)
    expect(w.paid()[0]?.signals).toEqual(['SIGTERM'])
    expect(w.errors.join()).toContain('new plan')
    expect(await w.confirm('tools', id)).toBe(2)
    expect(w.errors.join()).toContain('new plan')
    expect(w.paid()).toHaveLength(1)
  })

  it('passes an interrupt to the running programs and starts nothing after it', async () => {
    const w = new World()
    w.endings = { 'code-logic': ['hang'], 'code-contract': ['hang'] }
    const id = await w.plan('basics')
    const ran = w.confirm('basics', id)
    while (w.paid().length < 2) await Bun.sleep(2)
    w.interrupt('SIGINT')
    expect(await ran).toBe(1)
    expect(w.paid().map((s) => s.signals)).toEqual([['SIGINT'], ['SIGINT']])
    expect(w.paid()).toHaveLength(2)
  })

  it('stops a whole-loop run at a cut-off trial and gives the next one its own attempt', async () => {
    const w = new World()
    const [first] = caseIds('whole-loop') as [string]
    w.endings = { [first]: ['limit'] }
    const id = await w.plan('whole-loop')
    expect(await w.confirm('whole-loop', id)).toBe(1)
    expect(w.paid()).toHaveLength(1)
    expect(await w.confirm('whole-loop', id)).toBe(0)
    expect(option(w.paid()[1]?.argv as string[], '--attempt')).toBe('2')
    expect(readdirSync(join(w.folder, 'whole-loop'))).toContain(`${first}-2.json`)
  })

  it('reaches a real program and what it started with a signal', async () => {
    const running = startProgram({
      argv: [process.execPath, '-e', 'setTimeout(() => {}, 15000)'],
      env: stripVinayaEnv(),
      cwd: tmpdir()
    })
    const kill = setTimeout(() => running.signal('SIGKILL'), 4000)
    running.signal('SIGTERM')
    expect(await running.exited).not.toBe(0)
    clearTimeout(kill)
  })
})

describe('a complete run is finished', () => {
  it('prints the path of the file it handed over', async () => {
    const w = new World()
    const id = await w.plan('basics')
    expect(await w.confirm('basics', id)).toBe(0)
    expect(w.out).toEqual([join(w.handOver, `${id}.json`)])
    expect(existsSync(join(w.handOver, `${id}.json`))).toBe(true)
  })

  it('prints why a run stays local and exits 3', async () => {
    const w = new World()
    const id = await w.plan('basics')
    write(join(w.handOver, `${id}.json`), { other: true })
    expect(await w.confirm('basics', id)).toBe(3)
    expect(w.errors.join()).toContain('the run stays local: another file of the run')
  })
})
