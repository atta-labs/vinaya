import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  type AmendDepsDeps,
  type AmendDepsFlags,
  appliesTaskIssueGate,
  createRefusalReason,
  edgesEqual,
  formatFinding,
  formatLeftoverPrint,
  type LeftoverFacts,
  locateBody,
  parseAmendArgs,
  parseEdgeFlag,
  printLeftoverStatus,
  readSharedPackages,
  resolveMilestoneToAttach,
  resolveShippableArgs,
  resolveTitleForLeftoverCheck,
  runAmendDeps,
  taskIdFromTitle,
  validateAmendFlags
} from './open-issue'
import { makeCheckError } from '@harness/workflow/tools/task-contract/forge/forge-write'
import type { CheckError } from '@harness/kernel/gates/checks/contract'
import { createIssue, editIssue } from './planner-operations'

// The gate reads the repository `gh` acts on; the stand-in commands here answer for this one.
const savedGhRepo = process.env.GH_REPO
beforeAll(() => {
  process.env.GH_REPO = 'test-owner/test-repo'
})
afterAll(() => {
  if (savedGhRepo === undefined) delete process.env.GH_REPO
  else process.env.GH_REPO = savedGhRepo
})

describe('appliesTaskIssueGate (task-run-v1 21, #541, round 2 review SECURITY HIGH)', () => {
  it('applies on a vinaya/tranche:* label alone, even with a body carrying no task-shaped content', () => {
    expect(appliesTaskIssueGate(['vinaya/tranche:fixture'], 'just an ordinary body')).toBe(true)
  })

  it('applies on a labelless body that carries an ## Objectives heading — a backlog Issue, not a bypass', () => {
    const body = ['## Objectives', '', 'O1. Do the thing.', ''].join('\n')
    expect(appliesTaskIssueGate([], body)).toBe(true)
  })

  it('applies on a labelless body carrying a Planner rationale field, no Objectives heading needed', () => {
    const body = '**Boundary** — some rationale text naming the scope.'
    expect(appliesTaskIssueGate([], body)).toBe(true)
  })

  it('does NOT apply to a labelless, non-task-shaped body — an ordinary Issue passes through unvalidated, unchanged from before this task', () => {
    expect(appliesTaskIssueGate([], 'just an ordinary bug report')).toBe(false)
  })

  it('does NOT apply when body is null and no label is present (create with no body yet)', () => {
    expect(appliesTaskIssueGate([], null)).toBe(false)
  })
})

describe('locateBody', () => {
  it('reads --body-file <path> and records the file source with its arg index', () => {
    const dir = mkdtempSync(join(tmpdir(), 'open-issue-test-'))
    const p = join(dir, 'body.md')
    writeFileSync(p, 'hello from file', 'utf8')
    const result = locateBody(['--title', 't', '--body-file', p])
    expect(result).toEqual({
      body: 'hello from file',
      source: { kind: 'file', argIndex: 3, inlineForm: false }
    })
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads -F <path> the same as --body-file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'open-issue-test-'))
    const p = join(dir, 'body.md')
    writeFileSync(p, 'short flag', 'utf8')
    const result = locateBody(['-F', p])
    expect(result?.body).toBe('short flag')
    expect(result?.source).toEqual({ kind: 'file', argIndex: 1, inlineForm: false })
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads --body-file=<path> inline-equals form', () => {
    const dir = mkdtempSync(join(tmpdir(), 'open-issue-test-'))
    const p = join(dir, 'body.md')
    writeFileSync(p, 'equals form', 'utf8')
    const result = locateBody([`--body-file=${p}`])
    expect(result?.body).toBe('equals form')
    expect(result?.source).toEqual({ kind: 'file', argIndex: 0, inlineForm: true })
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads --body/-b as an inline value, not a file source', () => {
    const result = locateBody(['--body', 'literal body text'])
    expect(result).toEqual({ body: 'literal body text', source: { kind: 'inline' } })
  })

  it('reads --body=<value> inline-equals form', () => {
    const result = locateBody(['--body=literal equals'])
    expect(result).toEqual({ body: 'literal equals', source: { kind: 'inline' } })
  })

  it('returns null when no body argument is present', () => {
    expect(locateBody(['--title', 'no body here'])).toBeNull()
  })
})

describe('resolveShippableArgs', () => {
  it('materializes a file-sourced body to a fresh temp file with identical bytes, and cleans it up', () => {
    const bodyResult = {
      body: 'validated content',
      source: { kind: 'file' as const, argIndex: 1, inlineForm: false }
    }
    const { finalArgs, cleanup } = resolveShippableArgs(['--body-file', '/some/original/path'], bodyResult)
    const shipPath = finalArgs[1] as string
    expect(shipPath).not.toBe('/some/original/path')
    expect(readFileSync(shipPath, 'utf8')).toBe('validated content')
    cleanup()
    expect(existsSync(shipPath)).toBe(false)
  })

  it('rewrites the --body-file=<path> inline-equals form to point at the temp file', () => {
    const bodyResult = {
      body: 'inline-equals content',
      source: { kind: 'file' as const, argIndex: 0, inlineForm: true }
    }
    const { finalArgs, cleanup } = resolveShippableArgs(['--body-file=/original/path'], bodyResult)
    expect(finalArgs[0]).toMatch(/^--body-file=/)
    const shipPath = (finalArgs[0] as string).slice('--body-file='.length)
    expect(shipPath).not.toBe('/original/path')
    expect(readFileSync(shipPath, 'utf8')).toBe('inline-equals content')
    cleanup()
    expect(existsSync(shipPath)).toBe(false)
  })

  it('leaves args untouched for an inline --body value — no temp file created', () => {
    const bodyResult = { body: 'inline body', source: { kind: 'inline' as const } }
    const original = ['--body', 'inline body']
    const { finalArgs, cleanup } = resolveShippableArgs(original, bodyResult)
    expect(finalArgs).toEqual(original)
    expect(finalArgs).toBe(original)
    expect(() => cleanup()).not.toThrow()
  })

  it('leaves args untouched when there is no body at all', () => {
    const original = ['--title', 'x']
    const { finalArgs, cleanup } = resolveShippableArgs(original, null)
    expect(finalArgs).toEqual(original)
    expect(() => cleanup()).not.toThrow()
  })
})

describe('stream body-file input (the live-fire bug: Issues #329/#330/#331, PRs #325/#332)', () => {
  it('ships the same bytes gh will re-read, even though the original source is gone by the time gh would re-read it', () => {
    // A real /dev/stdin subprocess reproduction is not portable across OSes
    // (confirmed: it throws ENXIO on Linux CI while working fine on macOS —
    // a platform difference in how a piped child stdin resolves that path,
    // not a Bun/Node difference this fix controls). Deleting the source file
    // immediately after the one validation read is a deterministic,
    // OS-independent stand-in for "this path is unreadable a second time" —
    // exactly the property a stream has (drained/EOF) that a regular file
    // does not. It proves the same invariant the bug report cares about:
    // the SHIPPED path must not depend on the original path still being
    // readable later, because for a stream it never is.
    const dir = mkdtempSync(join(tmpdir(), 'open-issue-stream-sim-'))
    const p = join(dir, 'body.md')
    const streamContent = 'this body came from a one-shot source, not a regular file\n'
    writeFileSync(p, streamContent, 'utf8')

    const bodyResult = locateBody(['--body-file', p])
    expect(bodyResult?.body).toBe(streamContent)

    const { finalArgs, cleanup } = resolveShippableArgs(['--body-file', p], bodyResult)
    const shipPath = finalArgs[1] as string

    // Simulate the stream being drained/gone: delete the original source
    // right after the one read that captured it, before gh would ever get
    // to re-read it.
    unlinkSync(p)

    // gh's own read of the SHIPPED path gets the full content, and
    // re-reading it again (idempotency check) still returns the same
    // content — it's a real, independent file now, not tied to the
    // original one-shot source.
    expect(readFileSync(shipPath, 'utf8')).toBe(streamContent)
    expect(readFileSync(shipPath, 'utf8')).toBe(streamContent)
    // The original path is genuinely gone — proving the fix does not
    // depend on it being re-readable (which is exactly what breaks for a
    // real stream, just via a different underlying mechanism: EOF instead
    // of ENOENT).
    expect(() => readFileSync(p, 'utf8')).toThrow()

    cleanup()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('regular-file body-file input is unaffected by the fix', () => {
  it('ships identical content to what was validated, same as before the fix', () => {
    const dir = mkdtempSync(join(tmpdir(), 'open-issue-regular-file-'))
    const p = join(dir, 'body.md')
    const content = 'a perfectly ordinary regular-file PR/Issue body\n'
    writeFileSync(p, content, 'utf8')

    const bodyResult = locateBody(['--body-file', p])
    expect(bodyResult?.body).toBe(content)

    const { finalArgs, cleanup } = resolveShippableArgs(['--body-file', p], bodyResult)
    const shipPath = finalArgs[1] as string
    // The shipped path is a NEW temp file, not the original — but its
    // content matches exactly, and the original file is untouched/unaffected.
    expect(shipPath).not.toBe(p)
    expect(readFileSync(shipPath, 'utf8')).toBe(content)
    expect(readFileSync(p, 'utf8')).toBe(content)

    cleanup()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('createRefusalReason', () => {
  it('refuses a create that carries a tranche label, naming plan_publish', () => {
    expect(createRefusalReason(['vinaya/tranche:demo'], false)).toContain('plan_publish')
  })

  it('refuses a single-Issue create too, naming plan_draft_submit', () => {
    expect(createRefusalReason(['vinaya/tier:1'], false)).toContain('plan_draft_submit')
  })

  it('lets any edit go on', () => {
    expect(createRefusalReason(['vinaya/tier:1'], true)).toBeNull()
    expect(createRefusalReason(['vinaya/tranche:demo'], true)).toBeNull()
  })
})

describe('resolveMilestoneToAttach (sample-tranche-v1 task 1 follow-up)', () => {
  const activeLookup = vi.fn((slug: string) =>
    slug === 'sample-tranche-v1' ? { number: 9, title: 'sample-tranche-v1' } : null
  )

  it('attaches the legacy Milestone TITLE when the label is present, an open Milestone matches, and no explicit --milestone was given', async () => {
    const lookup = vi.fn().mockReturnValue({ number: 9, title: 'sample-tranche-v1' })
    const result = await resolveMilestoneToAttach(
      ['vinaya/tranche:sample-tranche-v1', 'vinaya/tier:1'],
      ['--title', 't'],
      false,
      lookup
    )
    expect(result).toBe('sample-tranche-v1')
    expect(lookup).toHaveBeenCalledWith('sample-tranche-v1')
  })

  it('attaches an intent-declared Milestone by its OWN title, not the slug — gh resolves --milestone by title only', async () => {
    const lookup = vi.fn().mockReturnValue({ number: 64, title: 'Engine' })
    const result = await resolveMilestoneToAttach(
      ['vinaya/tranche:engine-agent-spawn-v1'],
      ['--title', 't'],
      false,
      lookup
    )
    expect(result).toBe('Engine')
  })

  it('returns null on edit — creation-time behavior only, never force-attaches retroactively', async () => {
    const lookup = vi.fn().mockReturnValue({ number: 9, title: 'sample-tranche-v1' })
    const result = await resolveMilestoneToAttach(['vinaya/tranche:sample-tranche-v1'], ['--title', 't'], true, lookup)
    expect(result).toBeNull()
    expect(lookup).not.toHaveBeenCalled()
  })

  it('returns null when no tranche label is present — not a task Issue', async () => {
    const lookup = vi.fn()
    const result = await resolveMilestoneToAttach(['vinaya/tier:1'], ['--title', 't'], false, lookup)
    expect(result).toBeNull()
    expect(lookup).not.toHaveBeenCalled()
  })

  it('returns null when the caller already passed an explicit --milestone flag', async () => {
    const lookup = vi.fn()
    const result = await resolveMilestoneToAttach(
      ['vinaya/tranche:sample-tranche-v1'],
      ['--milestone', 'something-else'],
      false,
      lookup
    )
    expect(result).toBeNull()
    expect(lookup).not.toHaveBeenCalled()
  })

  it('returns null when the caller passed --milestone=<value> inline-equals form', async () => {
    const lookup = vi.fn()
    const result = await resolveMilestoneToAttach(
      ['vinaya/tranche:sample-tranche-v1'],
      ['--milestone=x'],
      false,
      lookup
    )
    expect(result).toBeNull()
    expect(lookup).not.toHaveBeenCalled()
  })

  it('returns null when no Milestone exists yet for the slug (not a hard failure)', async () => {
    const lookup = vi.fn().mockReturnValue(null)
    const result = await resolveMilestoneToAttach(['vinaya/tranche:brand-new-tranche'], ['--title', 't'], false, lookup)
    expect(result).toBeNull()
  })

  it('returns null when the lookup finds no attach target (e.g. the only match is a closed legacy Milestone)', async () => {
    const lookup = vi.fn().mockReturnValue(null)
    const result = await resolveMilestoneToAttach(['vinaya/tranche:other-tranche-v1'], ['--title', 't'], false, lookup)
    expect(result).toBeNull()
  })

  it('uses the first vinaya/tranche:<slug> label when multiple are somehow present', async () => {
    const result = await resolveMilestoneToAttach(
      ['vinaya/tranche:sample-tranche-v1', 'vinaya/tranche:other-tranche'],
      ['--title', 't'],
      false,
      activeLookup
    )
    expect(result).toBe('sample-tranche-v1')
  })
})

// ---------- taskIdFromTitle (leftover-detection print, #309) -----------------

describe('taskIdFromTitle', () => {
  it('extracts the task id from a well-formed task title', () => {
    expect(taskIdFromTitle('[vinaya-ui-pages-v1] 3 — Build /compare page')).toBe('3')
  })
  it('accepts a non-numeric task id (the grammar is \\S+, not digits-only)', () => {
    expect(taskIdFromTitle('[vinaya-ui-pages-v1] 3a — Split follow-up')).toBe('3a')
  })
  it('returns null for a non-task (commitlint-style) title', () => {
    expect(taskIdFromTitle('Fix(cli): open-issue prints leftover-detection')).toBeNull()
  })
  it('returns null when the em dash is missing', () => {
    expect(taskIdFromTitle('[vinaya-ui-pages-v1] 3 no dash here')).toBeNull()
  })
})

// ---------- formatLeftoverPrint / printLeftoverStatus (edit-time leftover-detection, #309/#311) -----

describe('formatLeftoverPrint', () => {
  it('reports clean when no branch and no PR exist', () => {
    const facts: LeftoverFacts = { branchExistsRemote: false, commitsAheadOfMain: 0, openPrNumber: null }
    const msg = formatLeftoverPrint('vinaya-ui-pages-v1', '3', facts)
    expect(msg).toContain('task 3 (vinaya-ui-pages-v1) — clean')
  })

  it('reports stop and names the open PR when real work already exists (the #919 shape)', () => {
    const facts: LeftoverFacts = { branchExistsRemote: true, commitsAheadOfMain: 2, openPrNumber: 1025 }
    const msg = formatLeftoverPrint('vinaya-ui-pages-v1', '3', facts)
    expect(msg).toContain('— stop.')
    expect(msg).toContain('PR #1025 is already open for this task.')
  })

  it('reports resume when the branch exists but carries no commits yet', () => {
    const facts: LeftoverFacts = { branchExistsRemote: true, commitsAheadOfMain: 0, openPrNumber: null }
    const msg = formatLeftoverPrint('some-tranche', '7', facts)
    expect(msg).toContain('— resume.')
  })

  it('reports "could not check" without throwing when facts are null (git/gh unreachable)', () => {
    const msg = formatLeftoverPrint('some-tranche', '7', null)
    expect(msg).toContain('could not check task 7 (some-tranche) — git/gh unreachable, skipping.')
  })
})

describe('printLeftoverStatus', () => {
  it('calls the injected fetcher with the derived task branch and logs its formatted result', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const fetchFacts = vi.fn((branch: string): LeftoverFacts | null =>
      branch === 'task/vinaya-ui-pages-v1/3'
        ? { branchExistsRemote: true, commitsAheadOfMain: 2, openPrNumber: 1025 }
        : null
    )
    printLeftoverStatus('vinaya-ui-pages-v1', '3', fetchFacts)
    expect(fetchFacts).toHaveBeenCalledWith('task/vinaya-ui-pages-v1/3')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('PR #1025 is already open'))
    log.mockRestore()
  })

  it('never throws when the injected fetcher returns null', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(() => printLeftoverStatus('some-tranche', '7', () => null)).not.toThrow()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('could not check'))
    log.mockRestore()
  })
})

describe('resolveTitleForLeftoverCheck (the create-path coverage restored on review, #311 round 2)', () => {
  it('uses the argv title on create — never touches the injected fetcher', async () => {
    const fetchTitle = vi.fn(() => 'should not be called')
    const title = await resolveTitleForLeftoverCheck(
      ['--title', '[vinaya-ui-pages-v1] 3 — Build /compare'],
      false,
      null,
      fetchTitle
    )
    expect(title).toBe('[vinaya-ui-pages-v1] 3 — Build /compare')
    expect(fetchTitle).not.toHaveBeenCalled()
  })

  it('uses the argv title on edit when one is given — never touches the injected fetcher', async () => {
    const fetchTitle = vi.fn(() => 'should not be called')
    const title = await resolveTitleForLeftoverCheck(
      ['--title', '[vinaya-ui-pages-v1] 3 — Retitled'],
      true,
      '919',
      fetchTitle
    )
    expect(title).toBe('[vinaya-ui-pages-v1] 3 — Retitled')
    expect(fetchTitle).not.toHaveBeenCalled()
  })

  it('falls back to the injected fetcher on edit with no argv title — the common body-only re-plan', async () => {
    const fetchTitle = vi.fn((issueRef: string) => (issueRef === '919' ? '[vinaya-ui-pages-v1] 3 — From forge' : null))
    const title = await resolveTitleForLeftoverCheck(['--body-file', '/tmp/body.md'], true, '919', fetchTitle)
    expect(title).toBe('[vinaya-ui-pages-v1] 3 — From forge')
    expect(fetchTitle).toHaveBeenCalledWith('919')
  })

  it('returns null on create with no argv title, without ever calling the fetcher — create always requires --title to open the Issue at all, but this function must not assume that and reach for the forge', async () => {
    const fetchTitle = vi.fn(() => 'should not be called')
    const title = await resolveTitleForLeftoverCheck(['--body-file', '/tmp/body.md'], false, null, fetchTitle)
    expect(title).toBeNull()
    expect(fetchTitle).not.toHaveBeenCalled()
  })
})

// ---------- amend-deps subcommand (Issue #481, drift class #1) ----------------

const BODY_429 = readFileSync(join(__dirname, '../../../tools/task-contract/forge/fixtures/issue-429-body.md'), 'utf8')

describe('parseEdgeFlag', () => {
  it('splits a comma-joined value into trimmed ids', () => {
    expect(parseEdgeFlag('1, 2, sample-x #3')).toEqual(['1', '2', 'sample-x #3'])
  })
  it('treats every empty marker as no edges', () => {
    for (const marker of ['—', '–', '-', '', '  ']) expect(parseEdgeFlag(marker)).toEqual([])
  })
})

describe('edgesEqual', () => {
  it('is order-sensitive and length-sensitive', () => {
    expect(edgesEqual(['1', '2'], ['1', '2'])).toBe(true)
    expect(edgesEqual(['1', '2'], ['2', '1'])).toBe(false)
    expect(edgesEqual(['1'], ['1', '2'])).toBe(false)
    expect(edgesEqual([], [])).toBe(true)
  })
})

describe('parseAmendArgs', () => {
  it('parses the issue, both edge flags, note, actor, and dry-run', () => {
    const flags = parseAmendArgs([
      '481',
      '--depends-on',
      '1, 2',
      '--conflicts-with',
      '—',
      '--note',
      'why',
      '--actor',
      'Alice',
      '--dry-run'
    ])
    expect(flags).toEqual({
      issue: '481',
      dependsOn: ['1', '2'],
      conflictsWith: [],
      note: 'why',
      actor: 'Alice',
      dryRun: true
    })
  })
  it('leaves an unpassed edge field undefined (untouched)', () => {
    const flags = parseAmendArgs(['481', '--conflicts-with', '3', '--note', 'x'])
    expect(flags.dependsOn).toBeUndefined()
    expect(flags.conflictsWith).toEqual(['3'])
  })
  it('supports the --flag=value form', () => {
    const flags = parseAmendArgs(['481', '--depends-on=4,5', '--note=y'])
    expect(flags.dependsOn).toEqual(['4', '5'])
    expect(flags.note).toBe('y')
  })
})

describe('validateAmendFlags', () => {
  const base: AmendDepsFlags = { issue: '481', note: 'why', actor: 'Planner', dryRun: false }
  it('refuses when neither edge flag is present', () => {
    expect(validateAmendFlags(base)).toMatch(/at least one of/)
  })
  it('refuses an empty note', () => {
    expect(validateAmendFlags({ ...base, dependsOn: ['1'], note: '   ' })).toMatch(/non-empty `--note`/)
  })
  it('refuses a missing issue', () => {
    expect(validateAmendFlags({ ...base, issue: null, dependsOn: ['1'] })).toMatch(/target Issue number/)
  })
  it('accepts a well-formed flag set', () => {
    expect(validateAmendFlags({ ...base, dependsOn: ['1'] })).toBeNull()
  })
})

function makeDeps(overrides: Partial<AmendDepsDeps> = {}): {
  deps: AmendDepsDeps
  edited: Array<{ issue: string; body: string }>
  logs: string[]
} {
  const edited: Array<{ issue: string; body: string }> = []
  const logs: string[] = []
  const deps: AmendDepsDeps = {
    fetchLabels: () => ['vinaya/tranche:other-tranche-v1', 'vinaya/tier:1'],
    fetchBody: () => BODY_429,
    editBody: (issue, body) => edited.push({ issue, body }),
    today: () => '2026-07-13',
    log: (m) => logs.push(m),
    fail: (m) => {
      throw new Error(m)
    },
    // The validation itself is proved against the real one below; these cases are about the amendment's own steps.
    validate: async () => ({ errors: [], blocking: false, renderSkipped: null }),
    ...overrides
  }
  return { deps, edited, logs }
}

describe('runAmendDeps', () => {
  it('refuses when the target is not a task Issue (no vinaya/tranche:* label)', async () => {
    const { deps, edited } = makeDeps({ fetchLabels: () => ['vinaya/tier:1'] })
    await expect(runAmendDeps(parseAmendArgs(['429', '--depends-on', '2', '--note', 'x']), deps)).rejects.toThrow(
      /targets task Issues only/
    )
    expect(edited).toHaveLength(0)
  })

  it('refuses a missing --note (flag validation) with no forge write', async () => {
    const { deps, edited } = makeDeps()
    await expect(runAmendDeps(parseAmendArgs(['429', '--depends-on', '2']), deps)).rejects.toThrow(/non-empty `--note`/)
    expect(edited).toHaveLength(0)
  })

  it('refuses on a round-trip mismatch and writes nothing (the gate, on real data)', async () => {
    // `sample-tranche-v1 #368, 5` — the bare `5` inherits the qualifier
    // on parse (→ `sample-tranche-v1 5`), so the read-back != requested.
    const { deps, edited } = makeDeps()
    await expect(
      runAmendDeps(parseAmendArgs(['429', '--depends-on', 'sample-tranche-v1 #368, 5', '--note', 'x']), deps)
    ).rejects.toThrow(/round-trip FAILED for Depends-on/)
    expect(edited).toHaveLength(0)
  })

  it('writes nothing, and prints the finding with its check name, when the validation reports a blocking finding', async () => {
    const blocking = makeCheckError('issue-pinned-importers', 'an importer of a pinned file is undecided', 'Decide it.')
    const { deps, edited, logs } = makeDeps({
      validate: async () => ({ errors: [blocking], blocking: true, renderSkipped: null })
    })
    await expect(
      runAmendDeps(parseAmendArgs(['429', '--depends-on', '2, 3', '--note', 'Task 3 dropped.']), deps)
    ).rejects.toThrow(/Nothing written/)
    expect(edited).toHaveLength(0)
    expect(logs.some((l) => l.includes('[issue-pinned-importers]'))).toBe(true)
  })

  it('writes nothing on a blocking finding in a dry run either', async () => {
    const blocking = makeCheckError('issue-pinned-importers', 'an importer of a pinned file is undecided', 'Decide it.')
    const { deps, logs } = makeDeps({
      validate: async () => ({ errors: [blocking], blocking: true, renderSkipped: null })
    })
    await expect(
      runAmendDeps(parseAmendArgs(['429', '--depends-on', '2', '--note', 'x', '--dry-run']), deps)
    ).rejects.toThrow(/Nothing written/)
    expect(logs).not.toContain('round-trip PASS')
  })

  it('writes the amended body only when the validation, given that body and the Issue, reports no blocking finding', async () => {
    const seen: Array<{ body: string | null; labels: string[]; number: number | null }> = []
    const { deps, edited } = makeDeps({
      validate: async (body, _title, labels, _retry, number) => {
        seen.push({ body, labels, number })
        return { errors: [], blocking: false, renderSkipped: null }
      }
    })
    await runAmendDeps(parseAmendArgs(['429', '--depends-on', '2, 3', '--note', 'Task 3 dropped.']), deps)
    expect(edited).toHaveLength(1)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.body).toBe(edited[0]?.body)
    expect(seen[0]?.number).toBe(429)
    expect(seen[0]?.labels).toContain('vinaya/tranche:other-tranche-v1')
  })

  it('dry-run prints the body + round-trip PASS and performs NO forge write', async () => {
    const { deps, edited, logs } = makeDeps()
    await runAmendDeps(parseAmendArgs(['429', '--depends-on', '2, 3', '--note', 'Task 3 dropped.', '--dry-run']), deps)
    expect(edited).toHaveLength(0)
    expect(logs).toContain('round-trip PASS')
    expect(logs.some((l) => l.includes('`Depends-on: 2, 3`'))).toBe(true)
  })

  it('a real run ships the amended body once and logs the edge change', async () => {
    const { deps, edited, logs } = makeDeps()
    await runAmendDeps(parseAmendArgs(['429', '--depends-on', '2, 3', '--note', 'Task 3 dropped.']), deps)
    expect(edited).toHaveLength(1)
    expect(edited[0]?.issue).toBe('429')
    expect(edited[0]?.body).toContain('**Amendment (2026-07-13, Planner)')
    // The before-set is what the reader declares for fixture #429: since #347
    // that is its labeled span alone, not the bare `3a`/`3b` continuations.
    expect(logs.some((l) => l.includes('Depends-on: [1] → [2, 3]'))).toBe(true)
  })
})

describe('readSharedPackages', () => {
  function makeFixtureRepo(): string {
    return mkdtempSync(join(tmpdir(), 'open-issue-blast-radius-'))
  }

  it('runs live against this repo — derived packages/* + present built-in defaults, zero-file, no error', () => {
    // This repo's `vinaya.config.json` carries no `blastRadius` field — this
    // is the "brand-new adopter" shape Part 3 exists to make work. The
    // default REPO_ROOT is this checkout.
    const result = readSharedPackages()
    expect(result).toContain('packages/typescript-config')
    expect(result).toContain('packages/typescript-config')
    expect(result).toContain('bun.lock')
    expect(result).toContain('turbo.json')
    expect(result).toContain('.github/workflows')
    // This repo has no `.husky` directory (hooks are tracked elsewhere) — the
    // presence-check must not fabricate a domain for a path that isn't there.
    expect(result).not.toContain('.husky')
  })

  it('derives + defaults from a fixture repo with zero vinaya.config.json', () => {
    const dir = makeFixtureRepo()
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ workspaces: ['packages/*'] }), 'utf8')
      mkdirSync(join(dir, 'packages/foo'), { recursive: true })
      mkdirSync(join(dir, 'packages/bar'), { recursive: true })
      writeFileSync(join(dir, 'bun.lock'), '', 'utf8')
      writeFileSync(join(dir, 'turbo.json'), '{}', 'utf8')

      const result = readSharedPackages(dir)
      expect(result.sort()).toEqual(['bun.lock', 'packages/bar', 'packages/foo', 'turbo.json'].sort())
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('an empty directory (no package.json, no defaults present) derives nothing — check A stays dormant', () => {
    const dir = makeFixtureRepo()
    try {
      expect(readSharedPackages(dir)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a pnpm adopter (pnpm-workspace.yaml, no `workspaces` key in package.json) still derives packages/* domains', () => {
    // pnpm does not read a `workspaces` key from package.json at all — its
    // real workspace glob lives only in pnpm-workspace.yaml. Review finding
    // on this PR: reading only package.json silently zeroed this out for
    // every pnpm adopter.
    const dir = makeFixtureRepo()
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'root' }), 'utf8')
      writeFileSync(join(dir, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n", 'utf8')
      mkdirSync(join(dir, 'packages/foo'), { recursive: true })
      writeFileSync(join(dir, 'pnpm-lock.yaml'), '', 'utf8')

      const result = readSharedPackages(dir)
      expect(result).toContain('packages/foo')
      expect(result).toContain('pnpm-lock.yaml')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('package.json workspaces AND pnpm-workspace.yaml packages both contribute when both are present', () => {
    const dir = makeFixtureRepo()
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ workspaces: ['packages/*'] }), 'utf8')
      writeFileSync(join(dir, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n", 'utf8')
      mkdirSync(join(dir, 'packages/foo'), { recursive: true })
      mkdirSync(join(dir, 'apps/bar'), { recursive: true })

      const result = readSharedPackages(dir)
      expect(result).toContain('packages/foo')
      // apps/* has no packages/ prefix — never derived as a domain, same as
      // any other apps/*-only workspace entry.
      expect(result).not.toContain('apps/bar')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a workspace negation entry excludes exactly what it names, end to end through readSharedPackages', () => {
    const dir = makeFixtureRepo()
    try {
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ workspaces: ['packages/*', '!packages/legacy'] }),
        'utf8'
      )
      mkdirSync(join(dir, 'packages/foo'), { recursive: true })
      mkdirSync(join(dir, 'packages/legacy'), { recursive: true })

      const result = readSharedPackages(dir)
      expect(result).toContain('packages/foo')
      expect(result).not.toContain('packages/legacy')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("vinaya.config.json's blastRadius.extraDomains ADDS to the derived + default set", () => {
    const dir = makeFixtureRepo()
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ workspaces: ['packages/*'] }), 'utf8')
      mkdirSync(join(dir, 'packages/foo'), { recursive: true })
      writeFileSync(
        join(dir, 'vinaya.config.json'),
        JSON.stringify({ blastRadius: { extraDomains: ['migrations/codegen'] } }),
        'utf8'
      )

      const result = readSharedPackages(dir)
      expect(result).toContain('packages/foo')
      expect(result).toContain('migrations/codegen')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('derived domains AND vinaya.config.json extraDomains apply together, deduplicated', () => {
    const dir = makeFixtureRepo()
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ workspaces: ['packages/*'] }), 'utf8')
      mkdirSync(join(dir, 'packages/foo'), { recursive: true })
      writeFileSync(
        join(dir, 'vinaya.config.json'),
        // 'packages/foo' is already derived — declaring it again in
        // extraDomains must not produce a duplicate entry.
        JSON.stringify({ blastRadius: { extraDomains: ['packages/foo', 'codegen/out'] } }),
        'utf8'
      )

      const result = readSharedPackages(dir)
      expect(result.sort()).toEqual(['codegen/out', 'packages/foo'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// The script against the Planner tools, on one body: the real validation, behind a fake GitHub command line
// first on the path, so nothing reaches the forge and no rule is stubbed.
describe('the script decides through the validation the Planner tools call', () => {
  const SCRIPT = join(__dirname, 'open-issue.ts')
  const LABEL = 'vinaya/tranche:fixture-v1'
  const TITLE = '[fixture-v1] 1 — Fix(planner): a fixture task'
  // An importer of a pinned file the Surface neither reaches nor excludes: `open-issue.ts` imports `amend-rationale-deps.ts`.
  const PINNED = 'harness/processes/vinaya-strict/thinking/planner/tools/amend-rationale-deps.ts'
  const BODY = [
    '**Project:** vinaya',
    '',
    '## Objectives',
    '',
    'O1. The fixture decides through the one validation.',
    '',
    '## Surface',
    '',
    'in: harness/processes/vinaya-strict/tests',
    'out: —',
    '',
    '## Parts',
    '',
    'Part 1 (O1) — the only part.',
    '',
    `**Boundary** — Pinned files: \`${PINNED}\`. Out: other work.`
  ].join('\n')

  let dir = ''
  let bodyFile = ''
  let savedPath: string | undefined
  let savedRepo: string | undefined
  let savedCwd = ''

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'open-issue-gate-'))
    bodyFile = join(dir, 'body.md')
    writeFileSync(bodyFile, BODY, 'utf8')
    mkdirSync(join(dir, 'bin'))
    writeFileSync(
      join(dir, 'bin', 'gh'),
      [
        '#!/bin/sh',
        `if [ "$1" = "issue" ] && [ "$2" = "view" ]; then echo '{"number":2218,"title":"${TITLE}","body":"","labels":[{"name":"${LABEL}"}]}'; exit 0; fi`,
        `if [ "$2" = "list" ]; then echo '[]'; exit 0; fi`,
        // The same Issue, and the open Issues of no particular label, as the tracker reads them. A list by label stays unread.
        `if [ "$2" = "repos/test-owner/test-repo/issues/2218" ]; then echo '{"number":2218,"title":"${TITLE}","body":"","state":"open","labels":[{"name":"${LABEL}"}],"html_url":"https://github.com/test-owner/test-repo/issues/2218","created_at":"2026-10-18T09:00:00Z","updated_at":"2026-10-18T09:00:00Z"}'; exit 0; fi`,
        `case "$2" in repos/*/issues\\?state=open\\&per_page=*) echo '[]'; exit 0 ;; esac`,
        // The Principal read of the default branch's configuration, and an Issue with no comments.
        `if [ "$1" = "api" ] && [ "\${2#*contents/vinaya.config.json}" != "$2" ]; then echo '${Buffer.from(JSON.stringify({ principals: ['fixture-principal'] })).toString('base64')}'; exit 0; fi`,
        `if [ "$1" = "api" ] && [ "\${2#*/comments}" != "$2" ]; then echo '[]'; exit 0; fi`,
        'exit 1',
        ''
      ].join('\n')
    )
    chmodSync(join(dir, 'bin', 'gh'), 0o755)
    savedPath = process.env.PATH
    savedRepo = process.env.VINAYA_REPO
    // The script works from the repository root; the in-process side must resolve tracked files from the same root, whatever directory the test runs from.
    savedCwd = process.cwd()
    process.chdir(join(__dirname, '../../../../../..'))
    process.env.PATH = `${join(dir, 'bin')}:${process.env.PATH ?? ''}`
    process.env.VINAYA_REPO = 'test-owner/test-repo'
  })

  afterAll(() => {
    process.env.PATH = savedPath
    process.chdir(savedCwd)
    if (savedRepo === undefined) delete process.env.VINAYA_REPO
    else process.env.VINAYA_REPO = savedRepo
    rmSync(dir, { recursive: true, force: true })
  })

  /** Runs the script as a program and returns its exit code and the finding lines it printed. */
  function runScript(args: string[]): { status: number | null; findings: string[]; stderr: string } {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], {
      encoding: 'utf8',
      env: process.env,
      timeout: 240_000
    })
    const findings = r.stderr.split('\n').filter((l) => /^ {2}[✗!] \[/.test(l))
    return { status: r.status, findings, stderr: r.stderr }
  }

  const findingsOf = (outcome: Awaited<ReturnType<typeof createIssue>>): CheckError[] => {
    if (outcome.ok) throw new Error('the Planner tools accepted the body')
    return outcome.findings
  }

  const printed = (findings: CheckError[]): string[] => findings.map((e) => formatFinding(e))

  it('refuses an undecided importer on validate-only, naming the check, with the findings the Planner tools return', async () => {
    const tools = await createIssue({
      title: TITLE,
      body: readFileSync(bodyFile, 'utf8'),
      labels: [LABEL],
      validateOnly: true
    })
    expect(tools.ok).toBe(false)
    const expected = printed(findingsOf(tools))
    const importer = expected.find((l) => l.includes('Surface/importers'))
    expect(importer).toBeDefined()

    const script = runScript(['--validate-only', '--title', TITLE, '--body-file', bodyFile, '--label', LABEL])
    expect(script.status).toBe(1)
    expect(script.findings).toEqual(expected)
    expect(script.stderr).toContain(importer as string)
    expect(script.stderr).toMatch(/\[[a-z0-9-]+\] issue-validation Surface\/importers/)
  }, 300_000)

  it('refuses the same body on create with the same findings, and sends nothing to the forge', async () => {
    const tools = await createIssue({
      title: TITLE,
      body: readFileSync(bodyFile, 'utf8'),
      labels: [LABEL],
      validateOnly: true
    })
    const script = runScript(['--title', TITLE, '--body-file', bodyFile, '--label', LABEL])
    expect(script.status).toBe(1)
    expect(script.findings).toEqual(printed(findingsOf(tools)))
    expect(script.stderr).toContain('Nothing was sent to the forge')
  }, 300_000)

  it('refuses the same body on edit with the findings the Planner edit returns', async () => {
    const tools = await editIssue({ issue: '2218', body: readFileSync(bodyFile, 'utf8'), validateOnly: true })
    expect(tools.ok).toBe(false)
    const script = runScript(['edit', '2218', '--body-file', bodyFile])
    expect(script.status).toBe(1)
    // Neither side can read the task list, so both refuse for it. The reason differs: the program
    // meets the stub `gh`, while this process keeps the search path it had at import.
    const withoutReason = (line: string): string => line.replace(/(from the code host) \(.*\)(?=, so)/, '$1')
    const expected = printed(findingsOf(tools)).map(withoutReason)
    expect(expected.some((l) => l.includes('could not be read from the code host, so'))).toBe(true)
    expect(script.findings.map(withoutReason)).toEqual(expected)
  }, 300_000)

  it('runs the validation once the Log sink factory is installed: the program stops on no missing-factory error', () => {
    const script = runScript(['--validate-only', '--title', TITLE, '--body-file', bodyFile, '--label', LABEL])
    // The program ran the validation to its findings and refused on them, rather than dying on a missing factory.
    expect(script.status).toBe(1)
    expect(script.findings.length).toBeGreaterThan(0)
    expect(script.stderr).not.toMatch(/sink factory/i)
  }, 300_000)
})

describe('a task written with a person’s own options', () => {
  const OPTIONS = ['--add-assignee', '@me', '--not-a-known-option=kept', '-m', 'a milestone']
  let dir = ''
  let calls = ''
  let savedPath: string | undefined
  let savedRepo: string | undefined

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'open-issue-write-'))
    calls = join(dir, 'calls')
    const row = {
      number: 7,
      html_url: 'https://github.com/test-owner/test-repo/issues/7',
      created_at: '2026-10-18T09:00:00Z',
      updated_at: '2026-10-18T09:00:00Z',
      title: 't',
      body: '',
      state: 'open',
      labels: []
    }
    const principals = Buffer.from(JSON.stringify({ principals: ['fixture-principal'] })).toString('base64')
    writeFileSync(
      join(dir, 'gh'),
      [
        '#!/bin/sh',
        // One argument a line, and a blank line after each call.
        `{ printf '%s\\n' "$@"; echo; } >> "${calls}"`,
        `if [ "$2" = "edit" ] || [ "$2" = "create" ]; then echo https://github.com/o/r/issues/7; exit 0; fi`,
        `if [ "$2" = "list" ]; then echo '[]'; exit 0; fi`,
        `case "$2" in`,
        `  repos/*/contents/vinaya.config.json) echo '${principals}' ;;`,
        `  repos/*/issues/7) echo '${JSON.stringify(row)}' ;;`,
        `  *) echo '[]' ;;`,
        'esac',
        ''
      ].join('\n'),
      { mode: 0o755 }
    )
    savedRepo = process.env.VINAYA_REPO
    process.env.VINAYA_REPO = 'test-owner/test-repo'
    savedPath = process.env.PATH
    process.env.PATH = `${dir}:${process.env.PATH ?? ''}`
  })

  afterAll(() => {
    process.env.PATH = savedPath
    if (savedRepo === undefined) delete process.env.VINAYA_REPO
    else process.env.VINAYA_REPO = savedRepo
    rmSync(dir, { recursive: true, force: true })
  })

  const sent = (): string[][] => {
    const text = existsSync(calls) ? readFileSync(calls, 'utf8') : ''
    rmSync(calls, { force: true })
    return text
      .split('\n\n')
      .filter(Boolean)
      .map((call) => call.split('\n'))
  }

  // In a process of its own: this one keeps the search path it had when it started.
  const write = (command: 'create' | 'edit', args: string[]): void => {
    const module = require.resolve('@harness/kernel/adapters/tracker/github-issues/task-commands')
    const run = spawnSync(
      process.execPath,
      [
        '-e',
        `(await import(${JSON.stringify(module)})).writeTaskByCommand(${JSON.stringify(command)}, ${JSON.stringify(args)})`
      ],
      { encoding: 'utf8', env: process.env }
    )
    expect(run.status, run.stderr).toBe(0)
  }

  it.each(['create', 'edit'] as const)('sends exactly the %s command with every option as typed', (command) => {
    const args = command === 'edit' ? ['7', '--title', 't', ...OPTIONS] : ['--title', 't', ...OPTIONS]
    write(command, args)
    expect(sent()).toEqual([['issue', command, ...args]])
  })

  const script = (args: string[]) =>
    spawnSync(process.execPath, [join(__dirname, 'open-issue.ts'), ...args], {
      encoding: 'utf8',
      env: process.env,
      timeout: 240_000
    })

  it('sends an edit the script lets through with the extra options', () => {
    const run = script(['edit', '7', '--body', 'an ordinary note', ...OPTIONS])
    expect(run.status, run.stderr).toBe(0)
    expect(sent().filter((call) => call[1] === 'edit')).toEqual([
      ['issue', 'edit', '7', '--body', 'an ordinary note', ...OPTIONS]
    ])
  }, 300_000)

  it.each([
    ['create', []],
    ['edit', ['edit', '7']]
  ] as const)(
    'sends no %s command for a body the write gate refuses',
    (_command, lead) => {
      const body = '## Objectives\n\nO1. A task with nothing else.\n'
      const run = script([...lead, '--title', '[demo-v1] 1 — Fix(x): y', '--body', body, ...OPTIONS])
      expect(run.status).toBe(1)
      expect(run.stderr).toContain('Issue check(s)')
      expect(sent().filter((call) => call[1] === 'edit' || call[1] === 'create')).toEqual([])
    },
    300_000
  )
})
