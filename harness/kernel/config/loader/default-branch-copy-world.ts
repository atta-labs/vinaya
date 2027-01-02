import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

// A test world for the reads of the default branch's file: a real repository
// whose `origin` is `o/r`, and a stand-in `gh` first on `PATH` that answers a
// conditional request as the forge does. The working directory is the checkout.

const SET_ASIDE = ['GITHUB_REPOSITORY', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE'] as const

export const REPO = 'o/r'

export const encode = (text: string): string => Buffer.from(text, 'utf-8').toString('base64')

export function fingerprint(text: string): string {
  const bytes = Buffer.from(text, 'utf-8')
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
}

/** What `gh api --include` prints, and the code it ends with: 1 for any status but a success. */
export function answer(status: string, headers: string[] = [], body = ''): { out: string; code: number } {
  const out = [`HTTP/2.0 ${status}`, ...headers.map((h) => `${h}\r`), '\r', body].join('\n')
  return { out, code: status.startsWith('2') ? 0 : 1 }
}

export function defaultBranchWorld(options: { file?: string; content: string; originHead?: boolean }) {
  const file = options.file ?? 'vinaya.config.json'
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'default-branch-copy-')))
  const root = join(base, 'checkout')
  const bin = join(base, 'bin')
  mkdirSync(root)
  mkdirSync(bin)

  const saved = Object.fromEntries(['PATH', ...SET_ASIDE].map((name) => [name, process.env[name]]))
  const cwd = process.cwd()
  for (const name of SET_ASIDE) delete process.env[name]
  process.env.PATH = `${bin}${delimiter}${saved.PATH ?? ''}`

  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'user.name', 'Test')
  git('config', 'commit.gpgsign', 'false')
  git('remote', 'add', 'origin', `https://github.com/${REPO}.git`)
  writeFileSync(join(root, file), options.content)
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  if (options.originHead ?? true) {
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  }
  process.chdir(root)

  const log = join(base, 'gh.log')
  const at = (name: string) => join(base, name)

  /** The stand-in: `conditional` for a request with `--include`, else `plain`. A `match` answers 304 to that header. */
  function script(
    conditional: { out: string; code: number },
    plain: { out: string; err?: string; code?: number },
    match?: string
  ): void {
    writeFileSync(log, '')
    writeFileSync(at('conditional'), conditional.out)
    writeFileSync(at('plain'), plain.out)
    writeFileSync(at('plain.err'), plain.err ?? '')
    const unchanged = match
      ? `case "$*" in *'If-None-Match: "${match}"'*) printf 'HTTP/2.0 304 Not Modified\\r\\nEtag: "${match}"\\r\\n\\r\\n'; exit 1 ;; esac\n`
      : ''
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh\necho "$*" >> '${log}'\n${unchanged}case "$*" in *--include*) cat '${at('conditional')}'; exit ${conditional.code} ;; esac\ncat '${at('plain')}'\ncat '${at('plain.err')}' >&2\nexit ${plain.code ?? 0}\n`
    )
    chmodSync(join(bin, 'gh'), 0o755)
  }

  /** The forge holds `content` on its default branch. */
  function serve(content: string): void {
    const sha = fingerprint(content)
    const body = JSON.stringify({ sha, encoding: 'base64', content: encode(content) })
    script(answer('200 OK', [`Etag: "${sha}"`], body), { out: `${encode(content)}\n` }, sha)
  }

  serve(options.content)

  return {
    root,
    bin,
    base,
    git,
    script,
    serve,
    /** One line for each `gh` call made since the last `script` or `serve`. */
    calls: (): string[] => readFileSync(log, 'utf-8').split('\n').filter(Boolean),
    cleanup(): void {
      process.chdir(cwd)
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      rmSync(base, { recursive: true, force: true })
    }
  }
}
