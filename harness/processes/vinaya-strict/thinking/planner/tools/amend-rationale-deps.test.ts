import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { amendRationaleDeps } from './amend-rationale-deps'
import { parseRationaleDeps } from '@harness/workflow/tools/task-contract/forge/parse-rationale-deps'
import { COMMENT_MARKER_PREFIX } from '@harness/workflow/tools/legacy-markers'

const FIXTURES = join(__dirname, '../../../tools/task-contract/forge/fixtures')

/** Real Issue bodies captured verbatim via `gh issue view <n> --json body` on
 * 2026-07-13 — the actual drifted-class bodies this task
 * exists to protect. Static fixtures, not live calls: `bun test` must not
 * depend on network/gh access. */
function readBody(number: 429 | 388 | 382 | 383): string {
  return readFileSync(join(FIXTURES, `issue-${number}-body.md`), 'utf8')
}

const DATE = '2026-07-13'

/** The tranche slug the recorded Issue bodies carry, composed so the retired prefix stays spelled in one module. */
const RECORDED_SLUG = `${COMMENT_MARKER_PREFIX.old}-governance-hardening`

describe('amendRationaleDeps — round-trip against real drifted bodies', () => {
  it('#429: single labeled span + bare continuations — rewrites to the requested set', () => {
    const body = readBody(429)
    // Only the labeled span declares: this fixture's bare `3a`/`3b`
    // continuation spans are prose. The rewrite still replaces that labeled
    // span and unwraps the superseded continuations.
    expect(parseRationaleDeps(body)).toEqual({ dependsOn: ['1'], conflictsWith: [] })
    const out = amendRationaleDeps(body, { dependsOn: ['2', '3'], note: 'Task 3 dropped.', date: DATE })
    expect(parseRationaleDeps(out)).toEqual({ dependsOn: ['2', '3'], conflictsWith: [] })
  })

  it('#388: multi-span with prose between + slug-qualified ids — rewrites to the requested set', () => {
    const body = readBody(388)
    const out = amendRationaleDeps(body, { dependsOn: ['0', '1'], note: 'Simplified.', date: DATE })
    expect(parseRationaleDeps(out)).toEqual({ dependsOn: ['0', '1'], conflictsWith: [] })
  })

  it('#382: preserves slug-qualified ids through a round-trip', () => {
    const body = readBody(382)
    // The recorded body writes its Conflicts-with span after prose, so under
    // the opening-declaration reading it declares no edge.
    expect(parseRationaleDeps(body)).toEqual({
      dependsOn: [`${RECORDED_SLUG} #372`],
      conflictsWith: []
    })
    const out = amendRationaleDeps(body, {
      dependsOn: [`${RECORDED_SLUG} #372`],
      note: 'One edge dropped.',
      date: DATE
    })
    expect(parseRationaleDeps(out)).toEqual({
      dependsOn: [`${RECORDED_SLUG} #372`],
      conflictsWith: []
    })
  })

  it('#382: amends one field and leaves the other untouched', () => {
    const body = readBody(382)
    const out = amendRationaleDeps(body, { conflictsWith: [], note: 'Conflict cleared.', date: DATE })
    // conflicts-with cleared to the empty marker; depends-on spans untouched,
    // so it still reads exactly its own labeled span.
    expect(parseRationaleDeps(out)).toEqual({
      dependsOn: [`${RECORDED_SLUG} #372`],
      conflictsWith: []
    })
  })
})

describe('amendRationaleDeps — empty markers, both directions', () => {
  it('deps → none: clears Depends-on to the `—` marker', () => {
    const body = readBody(429)
    const out = amendRationaleDeps(body, { dependsOn: [], note: 'Now independent.', date: DATE })
    expect(parseRationaleDeps(out)).toEqual({ dependsOn: [], conflictsWith: [] })
    expect(out).toContain('`Depends-on: —`')
  })

  it('none → deps: adds a Conflicts-with field that did not exist before', () => {
    const body = readBody(429) // has Depends-on only, no Conflicts-with span
    const out = amendRationaleDeps(body, { conflictsWith: ['5'], note: 'New conflict.', date: DATE })
    expect(parseRationaleDeps(out)).toEqual({ dependsOn: ['1'], conflictsWith: ['5'] })
  })
})

describe('amendRationaleDeps — invariants', () => {
  it('an old multi-span body amends into one labeled span that round-trips', () => {
    const body = readBody(383)
    // This fixture's second edge lived in a bare continuation span, which is no
    // longer read; amending to the intended pair writes both into the one
    // labeled span, and THAT round-trips — the migration path for any body
    // still written in the old multi-span form.
    expect(parseRationaleDeps(body)).toEqual({ dependsOn: ['1'], conflictsWith: [] })
    const out = amendRationaleDeps(body, { dependsOn: ['1', '2'], note: 'No change.', date: DATE })
    expect(parseRationaleDeps(out)).toEqual({ dependsOn: ['1', '2'], conflictsWith: [] })
    expect(out).toContain('`Depends-on: 1, 2`')
  })

  it('the appended Amendment paragraph never alters what parseRationaleDeps extracts', () => {
    const body = readBody(388)
    const out = amendRationaleDeps(body, { dependsOn: ['7'], conflictsWith: ['8'], note: 'Both changed.', date: DATE })
    // The amendment prose mentions "Depends-on is now `...`" / "Conflicts-with
    // is now `...`" in backtick spans — proving those are OUTSIDE the parsed
    // section, the round-trip must still equal exactly the requested sets.
    expect(out).toContain('**Amendment (2026-07-13, Planner) — dependency edges updated via amend-deps.**')
    expect(out).toContain('Depends-on is now `7`')
    expect(out).toContain('Conflicts-with is now `8`')
    expect(parseRationaleDeps(out)).toEqual({ dependsOn: ['7'], conflictsWith: ['8'] })
  })

  it('defaults the actor to Planner and honors an explicit actor', () => {
    const body = readBody(429)
    expect(amendRationaleDeps(body, { dependsOn: ['2'], note: 'x', date: DATE })).toContain('(2026-07-13, Planner)')
    expect(amendRationaleDeps(body, { dependsOn: ['2'], note: 'x', date: DATE, actor: 'Alice' })).toContain(
      '(2026-07-13, Alice)'
    )
  })

  it('adds the amended-parenthetical beside the rewritten field span', () => {
    const body = readBody(429)
    const out = amendRationaleDeps(body, { dependsOn: ['2'], note: 'x', date: DATE })
    expect(out).toContain('`Depends-on: 2` (amended 2026-07-13 — see Amendment below)')
  })

  it('throws when the body has no Dependency rationale section', () => {
    expect(() =>
      amendRationaleDeps('**Boundary** — no rationale here.', { dependsOn: ['1'], note: 'x', date: DATE })
    ).toThrow(/no "\*\*Dependency rationale\*\*" section/)
  })
})

describe('amendRationaleDeps — writes into the opening declaration', () => {
  it('a field that opens with prose gets its declaration in front, the prose untouched', () => {
    const body = '**Dependency rationale** — No Depends-on; no Conflicts-with of its own.\n\n**Next** — x'
    const out = amendRationaleDeps(body, { dependsOn: ['1'], conflictsWith: ['2'], note: 'Added.', date: DATE })
    expect(parseRationaleDeps(out)).toEqual({ dependsOn: ['1'], conflictsWith: ['2'] })
    expect(out).toContain(
      '— `Depends-on: 1`; `Conflicts-with: 2` (amended 2026-07-13 — see Amendment below). No Depends-on;'
    )
    expect(out).toContain('No Depends-on; no Conflicts-with of its own.')
  })

  it('amending one field keeps the other opening span and adds a missing one beside it', () => {
    const body = '**Dependency rationale** — `Depends-on: 1`. Why: shared file.\n\n**Next** — x'
    const out = amendRationaleDeps(body, { conflictsWith: ['3'], note: 'Added.', date: DATE })
    expect(parseRationaleDeps(out)).toEqual({ dependsOn: ['1'], conflictsWith: ['3'] })
    expect(out).toContain('. Why: shared file.')
  })

  it('a labeled span later in the prose stays prose and never changes the amended edges', () => {
    const body = '**Dependency rationale** — `Depends-on: 1`. The old `Depends-on: 9` is gone.\n\n**Next** — x'
    const out = amendRationaleDeps(body, { dependsOn: ['2'], note: 'x', date: DATE })
    expect(parseRationaleDeps(out)).toEqual({ dependsOn: ['2'], conflictsWith: [] })
  })

  it('an amended body amends again and reads back exactly', () => {
    const body = '**Dependency rationale** — `Depends-on: 1`; `Conflicts-with: —`. Why.\n\n**Next** — x'
    const once = amendRationaleDeps(body, { dependsOn: ['2'], note: 'a', date: DATE })
    const twice = amendRationaleDeps(once, { conflictsWith: ['4'], note: 'b', date: DATE })
    expect(parseRationaleDeps(twice)).toEqual({ dependsOn: ['2'], conflictsWith: ['4'] })
  })
})

describe("amendRationaleDeps — a draft's task numbers", () => {
  it('keeps bare task numbers and #n apart through an amendment', () => {
    const body = '**Dependency rationale** — `Depends-on: 1` `Conflicts-with: —`\n\n**Next** — x'
    const out = amendRationaleDeps(body, { dependsOn: ['1', '2', '#2291'], note: 'Added.', date: DATE })
    expect(parseRationaleDeps(out)).toEqual({ dependsOn: ['1', '2', '#2291'], conflictsWith: [] })
  })
})
