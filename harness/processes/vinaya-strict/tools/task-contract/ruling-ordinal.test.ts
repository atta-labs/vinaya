import { describe, expect, it } from 'vitest'
import { COMMENT_MARKER_PREFIX, PRINCIPAL_RULING_MARKER } from '../legacy-markers'
import {
  isApprovalBindingRulingKind,
  dismissedRegionsOf,
  isScopeRulingKind,
  parseDismissedRegions,
  newestPrincipalRulingAuthor,
  newestPrincipalRulingOrdinal,
  newestScopeRulingOrdinal,
  parseRulingMarker,
  principalRulingKindById,
  principalRulingMarker,
  principalRulingTextById,
  RULING_KINDS,
  rulingCommand
} from './ruling-ordinal'

const ALLOWLIST = ['daniboomerang']

/** A ruling posted before the rename — the retired spelling, taken from the legacy module. */
const marker = (pr: number, k: number) => `<!-- ${PRINCIPAL_RULING_MARKER.old}:${pr}-${k} -->`

describe('ruling markers across the rename', () => {
  it('a new ruling is written with the current prefix', () => {
    expect(principalRulingMarker(501, 3)).toBe(`<!-- ${COMMENT_MARKER_PREFIX.current}:principal:ruling:501-3 -->`)
  })

  it('the command that posts a ruling names its kind, for a pull request and for an Issue', () => {
    expect(rulingCommand('pr', 501)).toBe('vinaya pr rule 501 --kind <kind> --file <ruling.md>')
    expect(rulingCommand('issue', 502)).toBe('vinaya task rule 502 --kind <kind> --file <ruling.md>')
  })

  it('old-spelling and new-spelling rulings are counted together, so no ordinal is reused', () => {
    const comments = [
      { body: `${marker(501, 1)}\nfirst, before the rename`, author: 'daniboomerang' },
      { body: `${marker(501, 2)}\nsecond, before the rename`, author: 'daniboomerang' },
      { body: `${principalRulingMarker(501, 3)}\nthird, after it`, author: 'other-principal' }
    ]
    const allowlist = ['daniboomerang', 'other-principal']
    expect(newestPrincipalRulingOrdinal(comments, allowlist)).toBe(3)
    expect(newestPrincipalRulingAuthor(comments, allowlist)).toBe('other-principal')
    expect(newestPrincipalRulingOrdinal(comments.slice(0, 2), allowlist)).toBe(2)
  })

  it('a ruling identity resolves to its text in either spelling', () => {
    const comments = [
      { body: `${marker(501, 1)}\nold text`, author: 'daniboomerang' },
      { body: `${principalRulingMarker(501, 2)}\nnew text`, author: 'daniboomerang' }
    ]
    expect(principalRulingTextById(comments, ALLOWLIST, '501-1')).toBe('old text')
    expect(principalRulingTextById(comments, ALLOWLIST, '501-2')).toBe('new text')
  })

  it('an unrelated prefix is never read as a ruling', () => {
    const comments = [{ body: '<!-- other:principal:ruling:501-9 -->\nnot ours', author: 'daniboomerang' }]
    expect(newestPrincipalRulingOrdinal(comments, ALLOWLIST)).toBe(0)
  })
})

describe('newestPrincipalRulingOrdinal', () => {
  it('no comments at all: 0, never null', () => {
    expect(newestPrincipalRulingOrdinal([], ALLOWLIST)).toBe(0)
  })

  it('no ruling-marker comments: 0', () => {
    expect(newestPrincipalRulingOrdinal([{ body: 'just chatting', author: 'daniboomerang' }], ALLOWLIST)).toBe(0)
  })

  it('a single principal-authored ruling: its own ordinal', () => {
    const comments = [{ body: `${marker(501, 1)}\nSome ruling text.`, author: 'daniboomerang' }]
    expect(newestPrincipalRulingOrdinal(comments, ALLOWLIST)).toBe(1)
  })

  it('the highest ordinal wins regardless of array order', () => {
    const comments = [
      { body: `${marker(501, 3)}\nlatest`, author: 'daniboomerang' },
      { body: `${marker(501, 1)}\nfirst`, author: 'daniboomerang' },
      { body: `${marker(501, 2)}\nmiddle`, author: 'daniboomerang' }
    ]
    expect(newestPrincipalRulingOrdinal(comments, ALLOWLIST)).toBe(3)
  })

  it('a non-principal-authored ruling-shaped comment does not count — forged marker, ignored not fatal', () => {
    const comments = [{ body: `${marker(501, 5)}\nforged`, author: 'drive-by-account' }]
    expect(newestPrincipalRulingOrdinal(comments, ALLOWLIST)).toBe(0)
  })

  it('an unresolvable (null) author does not count', () => {
    const comments = [{ body: `${marker(501, 5)}\nforged`, author: null }]
    expect(newestPrincipalRulingOrdinal(comments, ALLOWLIST)).toBe(0)
  })

  it('a real ruling among forged/noise comments still resolves to its own ordinal', () => {
    const comments = [
      { body: `${marker(501, 9)}\nforged`, author: 'drive-by-account' },
      { body: `${marker(501, 2)}\nreal`, author: 'daniboomerang' },
      { body: 'ordinary chat mentioning vinaya:principal:ruling in prose', author: 'daniboomerang' }
    ]
    expect(newestPrincipalRulingOrdinal(comments, ALLOWLIST)).toBe(2)
  })

  it('the marker must be the whole first line — trailing text on the same line does not match', () => {
    const comments = [{ body: `${marker(501, 1)} extra\nbody`, author: 'daniboomerang' }]
    expect(newestPrincipalRulingOrdinal(comments, ALLOWLIST)).toBe(0)
  })
})

describe('typed rulings — kind in the marker, scope as the approval input', () => {
  const typed = (ref: number, k: number, kind: string, author = 'daniboomerang') => ({
    body: `<!-- ${COMMENT_MARKER_PREFIX.current}:principal:ruling:${ref}-${k} kind=${kind} -->\ntext ${k}`,
    author
  })

  it('writes and parses one kind from the closed vocabulary', () => {
    for (const kind of RULING_KINDS) {
      const line = principalRulingMarker(501, 4, kind)
      expect(line).toBe(`<!-- ${COMMENT_MARKER_PREFIX.current}:principal:ruling:501-4 kind=${kind} -->`)
      expect(parseRulingMarker(line)).toEqual({ ref: 501, ordinal: 4, kind })
    }
  })

  it('reads a marker with no kind as untyped and an unknown kind as malformed, both scope', () => {
    expect(parseRulingMarker(marker(501, 1))?.kind).toBe('untyped')
    expect(parseRulingMarker(`<!-- ${COMMENT_MARKER_PREFIX.current}:principal:ruling:501-1 kind=bogus -->`)?.kind).toBe(
      'malformed'
    )
    expect(isScopeRulingKind('untyped')).toBe(true)
    expect(isScopeRulingKind('malformed')).toBe(true)
    expect(parseRulingMarker('<!-- vinaya:principal:ruling:501 -->')).toBeNull()
    for (const suffix of [' kind=a b', ' extra', ' kind=', ' kind=waive extra'])
      expect(parseRulingMarker(`<!-- ${COMMENT_MARKER_PREFIX.current}:principal:ruling:501-1${suffix} -->`)?.kind).toBe(
        'malformed'
      )
  })

  it('only widen-surface, change-objectives and waive are scope kinds', () => {
    expect(RULING_KINDS.filter((kind) => isScopeRulingKind(kind))).toEqual([
      'widen-surface',
      'change-objectives',
      'waive'
    ])
  })

  it('an operational ruling moves the newest ordinal but not the scope ordinal', () => {
    const comments = [typed(501, 1, 'widen-surface'), typed(501, 2, 'continue'), typed(501, 3, 'answer')]
    expect(newestPrincipalRulingOrdinal(comments, ALLOWLIST)).toBe(3)
    expect(newestScopeRulingOrdinal(comments, ALLOWLIST, 501)).toBe(1)
  })

  it('a scope kind, a legacy untyped ruling and an unknown kind each move the scope ordinal', () => {
    const base = [typed(501, 1, 'continue')]
    const legacy = { body: `${marker(501, 2)}\nlegacy`, author: 'daniboomerang' }
    expect(newestScopeRulingOrdinal(base, ALLOWLIST, 501)).toBe(0)
    expect(newestScopeRulingOrdinal([...base, typed(501, 2, 'waive')], ALLOWLIST, 501)).toBe(2)
    expect(newestScopeRulingOrdinal([...base, typed(501, 2, 'change-objectives')], ALLOWLIST, 501)).toBe(2)
    expect(newestScopeRulingOrdinal([...base, legacy], ALLOWLIST, 501)).toBe(2)
    expect(newestScopeRulingOrdinal([...base, typed(501, 2, 'bogus')], ALLOWLIST, 501)).toBe(2)
  })

  it('a send-back moves the approval binding but is not a scope ruling', () => {
    const comments = [typed(501, 1, 'continue'), typed(501, 2, 'send-back')]
    expect(newestScopeRulingOrdinal(comments, ALLOWLIST, 501)).toBe(2)
    expect(isApprovalBindingRulingKind('send-back')).toBe(true)
    expect(isScopeRulingKind('send-back')).toBe(false)
    for (const kind of [
      'continue',
      'fresh-run',
      'answer',
      'rerun',
      'cancel',
      'dismiss-finding',
      'plan-form-fix'
    ] as const)
      expect(isApprovalBindingRulingKind(kind)).toBe(false)
  })

  it('a non-principal typed ruling never counts', () => {
    expect(newestScopeRulingOrdinal([typed(501, 1, 'waive', 'drive-by')], ALLOWLIST, 501)).toBe(0)
  })

  it('reads only the reference asked for, so a pull request and an Issue sharing an ordinal stay apart', () => {
    const comments = [typed(501, 1, 'waive'), typed(777, 4, 'widen-surface')]
    expect(newestScopeRulingOrdinal(comments, ALLOWLIST, 501)).toBe(1)
    expect(newestScopeRulingOrdinal(comments, ALLOWLIST, 777)).toBe(4)
    expect(newestPrincipalRulingOrdinal(comments, ALLOWLIST, 501)).toBe(1)
    expect(newestPrincipalRulingAuthor(comments, ALLOWLIST, 999)).toBeNull()
  })

  it('a ruling identity matches reference and ordinal together, and names its kind', () => {
    const comments = [typed(501, 2, 'continue'), typed(777, 2, 'waive')]
    expect(principalRulingTextById(comments, ALLOWLIST, '501-2')).toBe('text 2')
    expect(principalRulingTextById(comments, ALLOWLIST, '999-2')).toBeNull()
    expect(principalRulingKindById(comments, ALLOWLIST, '501-2')).toBe('continue')
    expect(principalRulingKindById(comments, ALLOWLIST, 'issue-777-2')).toBe('waive')
    expect(principalRulingKindById([typed(501, 2, 'continue'), typed(501, 2, 'waive')], ALLOWLIST, '501-2')).toBeNull()
  })
})

describe('dismissed regions named by a dismiss-finding ruling', () => {
  const dismissal = (
    body: string,
    kind: 'dismiss-finding' | 'continue' = 'dismiss-finding',
    author = 'daniboomerang'
  ) => ({
    body: `${principalRulingMarker(501, 4, kind)}\n${body}`,
    author
  })

  it('reads a file and a folder region with their concerns, one per line', () => {
    const text = [
      'Dismissing the rest of this review.',
      'Dismissed: `apps/cli/src/a.ts` — naming of the helper',
      'Dismissed: `harness/kernel/` — import order',
      '  Dismissed: `./docs` - wording'
    ].join('\n')
    expect(parseDismissedRegions(text)).toEqual([
      { path: 'apps/cli/src/a.ts', concern: 'naming of the helper' },
      { path: 'harness/kernel', concern: 'import order' },
      { path: 'docs', concern: 'wording' }
    ])
  })

  it('a line of another shape names no region', () => {
    expect(parseDismissedRegions('Dismissed: apps/cli — no backticks\nDismissed: `x`\nnothing here')).toEqual([])
  })

  it('reads regions only from a principal dismiss-finding ruling, with the ruling identity', () => {
    const line = 'Dismissed: `apps/cli` — style'
    const comments = [
      dismissal(line),
      dismissal(line, 'continue'),
      dismissal(line, 'dismiss-finding', 'someone-else'),
      { body: `${principalRulingMarker(501, 5)}\n${line}`, author: 'daniboomerang' }
    ]
    expect(dismissedRegionsOf(comments, ALLOWLIST)).toEqual([{ path: 'apps/cli', concern: 'style', ruling: '501-4' }])
  })

  it('a dismissal with no region line names none', () => {
    expect(dismissedRegionsOf([dismissal('This finding is wrong.')], ALLOWLIST)).toEqual([])
  })
})
