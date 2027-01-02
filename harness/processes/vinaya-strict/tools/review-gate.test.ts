import { describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import {
  checkReviewGate,
  decideApprovalCarry,
  decideVibeReviewScope,
  isChangesetsReleasePr,
  isReviewGateExemptBranch,
  newestVerdictBodies
} from './review-gate'
import { newestScopeRulingOrdinal } from './task-contract/ruling-ordinal'
import { policyDigest, type ReviewInputManifest } from './task-contract/review-input-manifest'
import { DEFAULT_REVIEW_POLICY } from './task-contract/review-policy'
import { objectivesVersion } from './task-contract/objectives'

import type { ReviewGateComment } from './review-gate'

/**
 * The digest `checkReviewGate` resolves whenever a test omits its own
 * `policy` field (it defaults to `DEFAULT_REVIEW_POLICY`) — every shared
 * "clean" comment fixture in this file that isn't itself testing the
 * policy-digest binding renders this line so it satisfies that binding too
 * (a MEDIUM security-review finding: a `Policy digest:`-less comment no
 * longer binds unconditionally).
 */
const DEFAULT_POLICY_DIGEST = policyDigest(DEFAULT_REVIEW_POLICY)

/** The Principal list every evaluation in this file passes, unless a test is about the list itself. */
const PRINCIPALS = ['daniboomerang']

/** Principal-authored comment — the allowlisted author every legitimate verdict flows through. */
const principal = (body: string): ReviewGateComment => ({ body, author: 'daniboomerang' })
/** Forged comment — an arbitrary GitHub account (a security finding). */
const forged = (body: string): ReviewGateComment => ({ body, author: 'drive-by-account' })

/** The PR's current head throughout this file's main test block, unless a test says otherwise. */
const HEAD_SHA = '8365ca57e9f3a1b2c4d5e6f708192a3b4c5d6e7f'

// Judged head: sits on line 3, matching the real render shape
// (`review-post.ts`'s templates put `VERDICT:`/`Judged head:` on lines 1/3,
// never later) — the extractors now read the markers from a comment's
// first five lines only (a ruling, later widened). These fixtures test
// decoration, not marker position, so the decoration moves after the head.
const APPROVE_COMMENT = principal(
  `VERDICT: APPROVE\n\nJudged head: ${HEAD_SHA}\n\nBRIEF CONFORMANCE: clean. Looks good.\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`
)
const PASS_COMMENT = principal(
  `VERDICT: PASS\n\nJudged head: ${HEAD_SHA}\n\nFINDINGS: none.\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`
)
const REQUEST_CHANGES_COMMENT = principal(`VERDICT: REQUEST_CHANGES\n\nJudged head: ${HEAD_SHA}\n\nsee inline notes.`)
const FAIL_COMMENT = principal(`VERDICT: FAIL\n\nJudged head: ${HEAD_SHA}\n\nhardcoded credential found.`)

describe('checkReviewGate', () => {
  it('passes when both verdicts are clean (APPROVE + PASS) and both cover the current head', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [APPROVE_COMMENT, PASS_COMMENT],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('pass')
    expect(result.waived).toBe(false)
  })

  it('fails when no review comments exist at all (the historical-PR case, e.g. PR #435)', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('code-reviewer verdict is not a clean APPROVE')
    expect(result.reason).toContain('security-review verdict is not a clean PASS')
    expect(result.reason).toContain('post the missing/clean verdict comment(s).')
    expect(result.reason).toEndWith('A pull request made by hand gets its two reviews with `vinaya vibe ship`.')
  })

  it('fails when code review is REQUEST_CHANGES even though security is PASS', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [REQUEST_CHANGES_COMMENT, PASS_COMMENT],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('code-reviewer verdict is not a clean APPROVE (found: REQUEST CHANGES)')
  })

  it('fails when security is FAIL even though code review is APPROVE', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [APPROVE_COMMENT, FAIL_COMMENT],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('security-review verdict is not a clean PASS (found: FAIL)')
  })

  it('fails when only one of the two verdicts is present', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [APPROVE_COMMENT],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('security-review verdict is not a clean PASS')
  })

  it('passes when both verdicts are clean, regardless of comment order', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [PASS_COMMENT, APPROVE_COMMENT],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('pass')
  })

  describe('reviewed-commit binding (#73, a duplicate of #71 closes this one)', () => {
    it('fails when a clean APPROVE names a superseded head — the exact attalabs#664 failure mode', () => {
      const staleSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      const result = checkReviewGate({
        principalAllowlist: PRINCIPALS,
        comments: [principal(`VERDICT: APPROVE\n\nJudged head: ${staleSha}`), PASS_COMMENT],
        labels: [],
        waiverLabelActor: null,
        headSha: HEAD_SHA,
        objectivesVersion: null,
        rulingOrdinal: 0
      })
      expect(result.verdict).toBe('fail')
      expect(result.reason).toContain(`the newest code-review verdict covers ${staleSha}, head is ${HEAD_SHA}`)
    })

    it('fails when a clean PASS carries no reviewed-commit binding at all (pre-fix hand-typed prose, no Judged head: line)', () => {
      const result = checkReviewGate({
        principalAllowlist: PRINCIPALS,
        comments: [APPROVE_COMMENT, principal(`VERDICT: PASS\n\nreviewed at head ${HEAD_SHA.slice(0, 8)}.`)],
        labels: [],
        waiverLabelActor: null,
        headSha: HEAD_SHA,
        objectivesVersion: null,
        rulingOrdinal: 0
      })
      expect(result.verdict).toBe('fail')
      expect(result.reason).toContain(
        `the newest security-review verdict covers no recorded commit, head is ${HEAD_SHA}`
      )
    })

    it('passes when both verdicts bind against an abbreviated form of the current head', () => {
      const shortSha = HEAD_SHA.slice(0, 7)
      const result = checkReviewGate({
        principalAllowlist: PRINCIPALS,
        comments: [
          principal(`VERDICT: APPROVE\n\nJudged head: ${shortSha}\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`),
          principal(`VERDICT: PASS\n\nJudged head: ${shortSha}\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`)
        ],
        labels: [],
        waiverLabelActor: null,
        headSha: HEAD_SHA,
        objectivesVersion: null,
        rulingOrdinal: 0
      })
      expect(result.verdict).toBe('pass')
    })

    it('a push that changes the head reopens a previously-clean gate — same comments, new headSha', () => {
      const newHeadAfterPush = 'ffffffffffffffffffffffffffffffffffffff'
      const result = checkReviewGate({
        principalAllowlist: PRINCIPALS,
        comments: [APPROVE_COMMENT, PASS_COMMENT],
        labels: [],
        waiverLabelActor: null,
        headSha: newHeadAfterPush,
        objectivesVersion: null,
        rulingOrdinal: 0
      })
      expect(result.verdict).toBe('fail')
      expect(result.reason).toContain(`the newest code-review verdict covers ${HEAD_SHA}, head is ${newHeadAfterPush}`)
      expect(result.reason).toContain(
        `the newest security-review verdict covers ${HEAD_SHA}, head is ${newHeadAfterPush}`
      )
    })

    it('a re-cast verdict at the new head clears the gate again', () => {
      const newHeadAfterPush = 'ffffffffffffffffffffffffffffffffffffff'
      const result = checkReviewGate({
        principalAllowlist: PRINCIPALS,
        comments: [
          APPROVE_COMMENT,
          PASS_COMMENT,
          principal(
            `VERDICT: APPROVE\n\nJudged head: ${newHeadAfterPush}\n\nsupersedes my prior pass.\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`
          ),
          principal(
            `VERDICT: PASS\n\nJudged head: ${newHeadAfterPush}\n\nsupersedes my prior pass.\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`
          )
        ],
        labels: [],
        waiverLabelActor: null,
        headSha: newHeadAfterPush,
        objectivesVersion: null,
        rulingOrdinal: 0
      })
      expect(result.verdict).toBe('pass')
    })
  })

  describe('vinaya/waiver:review actor verification', () => {
    it('label absent → gate still evaluates verdicts normally (fails on empty comments)', () => {
      const result = checkReviewGate({
        principalAllowlist: PRINCIPALS,
        comments: [],
        labels: ['vinaya/tier:1'],
        waiverLabelActor: 'daniboomerang',
        headSha: HEAD_SHA,
        objectivesVersion: null,
        rulingOrdinal: 0
      })
      expect(result.verdict).toBe('fail')
      expect(result.waived).toBe(false)
    })

    it('label present, actor not in allowlist → ignored, gate still fails on missing verdicts', () => {
      const result = checkReviewGate({
        principalAllowlist: PRINCIPALS,
        comments: [],
        labels: ['vinaya/waiver:review'],
        waiverLabelActor: 'some-agent-bot',
        headSha: HEAD_SHA,
        objectivesVersion: null,
        rulingOrdinal: 0
      })
      expect(result.verdict).toBe('fail')
      expect(result.waived).toBe(false)
    })

    it('label present, actor null (no labeling event found) → ignored, gate fails', () => {
      const result = checkReviewGate({
        principalAllowlist: PRINCIPALS,
        comments: [],
        labels: ['vinaya/waiver:review'],
        waiverLabelActor: null,
        headSha: HEAD_SHA,
        objectivesVersion: null,
        rulingOrdinal: 0
      })
      expect(result.verdict).toBe('fail')
      expect(result.waived).toBe(false)
    })

    it('label present, actor in allowlist → passes without any review comments', () => {
      const result = checkReviewGate({
        principalAllowlist: PRINCIPALS,
        comments: [],
        labels: ['vinaya/waiver:review'],
        waiverLabelActor: 'daniboomerang',
        headSha: HEAD_SHA,
        objectivesVersion: null,
        rulingOrdinal: 0
      })
      expect(result.verdict).toBe('pass')
      expect(result.waived).toBe(true)
    })

    it('a different label (vinaya/waiver:docs) applied by the principal does not waive the review gate', () => {
      const result = checkReviewGate({
        principalAllowlist: PRINCIPALS,
        comments: [],
        labels: ['vinaya/waiver:docs'],
        waiverLabelActor: 'daniboomerang',
        headSha: HEAD_SHA,
        objectivesVersion: null,
        rulingOrdinal: 0
      })
      expect(result.verdict).toBe('fail')
      expect(result.waived).toBe(false)
    })
  })

  // This gate owns reviews and nothing else. A sibling check going red, and
  // an unticked `[principal]` Test Plan item, are merge conditions other
  // checks own — neither is an input here, so neither can change this
  // answer. The PR modelled below carries both.
  it('passes on clean, bound verdicts even though a sibling check is red and a principal Test Plan item is unticked', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [
        APPROVE_COMMENT,
        PASS_COMMENT,
        principal('Vinaya CI is red on this head.'),
        principal('## Test Plan\n\n- [ ] **[principal]** verify in a signed-in browser')
      ],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('pass')
  })
})

describe('checkReviewGate — extended manifest binding', () => {
  const ruling = { rulingId: '1391-1', pauseId: 'pause-1', contentDigest: 'a'.repeat(64) }
  const marker = `${ruling.rulingId}|${ruling.pauseId}|${ruling.contentDigest}`
  const comment = (verdict: 'APPROVE' | 'PASS', version = 2, pause = marker) =>
    principal(
      `VERDICT: ${verdict}\n\nJudged head: ${HEAD_SHA}\n\nRuling ordinal: 0\n\nBrief hash: (none)\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}\n\nJudged base: (none)\n\nManifest version: ${version}\n\nPause-bound ruling: ${pause}`
    )
  const input = {
    labels: [] as string[],
    waiverLabelActor: null,
    headSha: HEAD_SHA,
    principalAllowlist: PRINCIPALS,
    objectivesVersion: null,
    rulingOrdinal: 0,
    manifestVersion: 2 as const,
    pauseBoundRuling: ruling
  }

  it('passes when both verdicts echo every extended slot', () => {
    expect(checkReviewGate({ ...input, comments: [comment('APPROVE'), comment('PASS')] }).verdict).toBe('pass')
  })

  it('refuses an unknown version and a pause binding whose ruling text changed through the real gate', () => {
    expect(checkReviewGate({ ...input, comments: [comment('APPROVE', 99), comment('PASS')] }).verdict).toBe('fail')
    const edited = `${ruling.rulingId}|${ruling.pauseId}|${'b'.repeat(64)}`
    expect(checkReviewGate({ ...input, comments: [comment('APPROVE', 2, edited), comment('PASS')] }).verdict).toBe(
      'fail'
    )
    expect(checkReviewGate({ ...input, comments: [comment('APPROVE'), comment('PASS', 2, edited)] }).verdict).toBe(
      'fail'
    )
  })

  it('keeps an approval a later operational ruling continued past, recording the consumed ruling only for audit', () => {
    // The verdicts echo no pause-bound ruling and the scope ordinal they judged (0); the run was since resumed by a
    // continue ruling, which moves the pause slot but not the scope ordinal.
    expect(
      checkReviewGate({ ...input, comments: [comment('APPROVE', 2, '(none)'), comment('PASS', 2, '(none)')] }).verdict
    ).toBe('pass')
  })

  it('voids that approval once a scope ruling moved the ordinal, whatever the pause slot says', () => {
    expect(
      checkReviewGate({
        ...input,
        rulingOrdinal: 2,
        comments: [comment('APPROVE', 2, '(none)'), comment('PASS', 2, '(none)')]
      }).verdict
    ).toBe('fail')
  })
})

describe('checkReviewGate — a send-back ruling binds the approval ordinal', () => {
  const typed = (k: number, kind: string): ReviewGateComment =>
    principal(`<!-- vinaya:principal:ruling:77-${k} kind=${kind} -->\ntext ${k}`)
  const verdicts = (ordinal: number) => [
    principal(
      `VERDICT: APPROVE\n\nJudged head: ${HEAD_SHA}\n\nRuling ordinal: ${ordinal}\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`
    ),
    principal(
      `VERDICT: PASS\n\nJudged head: ${HEAD_SHA}\n\nRuling ordinal: ${ordinal}\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`
    )
  ]
  const gate = (rulings: ReviewGateComment[], cast: number) =>
    checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: verdicts(cast),
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: newestScopeRulingOrdinal(rulings, PRINCIPALS, 77)
    })

  it('a send-back newer than the approving verdicts fails the gate', () => {
    const result = gate([typed(1, 'continue'), typed(2, 'send-back')], 0)
    expect(result.verdict).toBe('fail')
    expect(JSON.stringify(result)).toContain('ruling 2')
  })

  it('verdicts cast after a send-back satisfy the gate', () => {
    expect(gate([typed(1, 'send-back')], 1).verdict).toBe('pass')
  })

  it('an operational ruling leaves the approval standing', () => {
    expect(gate([typed(1, 'continue'), typed(2, 'answer')], 0).verdict).toBe('pass')
  })
})

describe('checkReviewGate — base identity binding (#555, O1/O3)', () => {
  const BASE_A = 'f'.repeat(40)
  const BASE_B = 'e'.repeat(40)
  const codeReviewAtBase = (base: string): ReviewGateComment =>
    principal(
      `VERDICT: APPROVE\n\nJudged head: ${HEAD_SHA}\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}\n\nJudged base: ${base}`
    )
  const securityAtBase = (base: string): ReviewGateComment =>
    principal(
      `VERDICT: PASS\n\nJudged head: ${HEAD_SHA}\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}\n\nJudged base: ${base}`
    )

  const gate = (comments: ReviewGateComment[], baseSha: string | null) =>
    checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments,
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      baseSha,
      objectivesVersion: null,
      rulingOrdinal: 0
    })

  it('passes when both verdicts echo the current base', () => {
    expect(gate([codeReviewAtBase(BASE_A), securityAtBase(BASE_A)], BASE_A).verdict).toBe('pass')
  })

  it('a base-only change (identical head, moved base) is tolerated (#680, O1)', () => {
    const result = gate([codeReviewAtBase(BASE_A), securityAtBase(BASE_A)], BASE_B)
    expect(result.verdict).toBe('pass')
  })

  it('a base-only change is tolerated even when a real patchIdOf is wired in (#680, O1)', () => {
    // `check-review-gate.ts` always supplies a real `patchIdOf` — never
    // `undefined` — so this is the actual production configuration. Before the
    // fix, calling `patchIdOf` with the SAME sha on both sides (the head is
    // unchanged here) trivially reported "equal," and the base check was
    // bypassed. Now the base move is tolerated directly when both base SHAs are
    // full-length, regardless of patchIdOf.
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [codeReviewAtBase(BASE_A), securityAtBase(BASE_A)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      baseSha: BASE_B,
      objectivesVersion: null,
      rulingOrdinal: 0,
      patchIdOf: (sha: string) => `patch-for-${sha}`
    })
    expect(result.verdict).toBe('pass')
  })

  it('a verdict carrying no Judged base: line refuses against a real current base (missing required input)', () => {
    // The legacy/pre-cutover shape — no base echo — is unbound the moment a
    // real base exists to bind against, the same fail-closed transition every
    // other manifest field takes.
    const result = gate([APPROVE_COMMENT, PASS_COMMENT], BASE_A)
    expect(result.verdict).toBe('fail')
  })

  it('a null current base (none resolvable) skips the base binding — the pre-base gate behavior is unchanged', () => {
    expect(gate([APPROVE_COMMENT, PASS_COMMENT], null).verdict).toBe('pass')
  })
})

describe('isReviewGateExemptBranch', () => {
  it('does NOT trust a plan prefix — a contributor controls the branch name and may put code on it', () => {
    expect(isReviewGateExemptBranch('plan/vinaya-v1')).toBe(false)
  })

  it('does NOT exempt a fix branch — fix/* carries real code (the gap this closes)', () => {
    expect(isReviewGateExemptBranch('fix/some-bug')).toBe(false)
  })

  it('does NOT exempt a task branch — held to the gate as before', () => {
    expect(isReviewGateExemptBranch('task/vada-production-v1/10')).toBe(false)
  })

  it('does NOT exempt an unrecognized branch — fail closed, not fail open', () => {
    expect(isReviewGateExemptBranch('some-random-branch')).toBe(false)
    expect(isReviewGateExemptBranch('')).toBe(false)
  })
})

describe('checkReviewGate — verdict-author verification (security finding, PR #806)', () => {
  it('ignores a forged APPROVE + PASS pair from a non-allowlisted author (gate stays failed)', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [
        forged(`VERDICT: APPROVE\n\nlooks great!\n\nJudged head: ${HEAD_SHA}`),
        forged(`VERDICT: PASS\n\nno findings.\n\nJudged head: ${HEAD_SHA}`)
      ],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain(
      '2 verdict-shaped comment(s) from authors outside the principal allowlist were ignored'
    )
  })

  it('a forged later APPROVE does not override a real REQUEST_CHANGES', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [
        REQUEST_CHANGES_COMMENT,
        PASS_COMMENT,
        forged(`VERDICT: APPROVE\n\noverriding!\n\nJudged head: ${HEAD_SHA}`)
      ],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('code-reviewer verdict is not a clean APPROVE')
  })

  it('a null-author comment is ignored, not fatal', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [{ body: `VERDICT: APPROVE\n\nJudged head: ${HEAD_SHA}`, author: null }, PASS_COMMENT],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
  })

  it('non-verdict bot chatter is not counted as ignored', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [
        { body: 'Deployment failed for project herald-ai', author: 'vercel[bot]' },
        REQUEST_CHANGES_COMMENT,
        PASS_COMMENT
      ],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).not.toContain('were ignored')
  })

  it('verified verdicts still pass with forged noise present', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [forged(`VERDICT: FAIL\n\nchaos\n\nJudged head: ${HEAD_SHA}`), APPROVE_COMMENT, PASS_COMMENT],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('pass')
  })
})

describe('checkReviewGate — configurable principalAllowlist (adopter-repo fix)', () => {
  const adopterApprove = (author: string) => ({
    body: `VERDICT: APPROVE\n\nJudged head: ${HEAD_SHA}\n\nclean.\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`,
    author
  })
  const adopterPass = (author: string) => ({
    body: `VERDICT: PASS\n\nJudged head: ${HEAD_SHA}\n\nno findings.\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`,
    author
  })

  it('a verdict from an author outside the passed list counts for nobody — the gate has no built-in Principal to fall back on', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [adopterApprove('someone-else'), adopterPass('someone-else')],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail') // 'someone-else' isn't on the list the caller passed
  })

  it('a caller that supplies no list does not compile, and gets no default at run time', () => {
    const input = {
      comments: [adopterApprove('daniboomerang'), adopterPass('daniboomerang')],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    }
    // @ts-expect-error principalAllowlist is a required input
    expect(() => checkReviewGate(input)).toThrow()
  })

  it('an overridden principalAllowlist counts a verdict from an adopter-trusted author', () => {
    const result = checkReviewGate({
      comments: [adopterApprove('someone-else'), adopterPass('someone-else')],
      labels: [],
      waiverLabelActor: null,
      principalAllowlist: ['someone-else'],
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('pass')
  })

  it('matches logins case-insensitively, as GitHub itself does — a config that wrote "Alice" still counts alice’s verdicts', () => {
    const result = checkReviewGate({
      comments: [adopterApprove('alice'), adopterPass('ALICE')],
      labels: [],
      waiverLabelActor: null,
      principalAllowlist: ['Alice'],
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('pass')
  })

  it('case-insensitivity does not widen trust — a genuinely different login is still ignored', () => {
    const result = checkReviewGate({
      comments: [adopterApprove('alice-bot'), adopterPass('alice-bot')],
      labels: [],
      waiverLabelActor: null,
      principalAllowlist: ['Alice'],
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
  })

  it('an overridden principalAllowlist is a true REPLACEMENT, not additive — the hardcoded default author no longer counts once overridden', () => {
    const result = checkReviewGate({
      comments: [adopterApprove('daniboomerang'), adopterPass('daniboomerang')],
      labels: [],
      waiverLabelActor: null,
      principalAllowlist: ['someone-else'], // daniboomerang deliberately excluded
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain(
      '2 verdict-shaped comment(s) from authors outside the principal allowlist were ignored'
    )
  })

  it('an EMPTY principalAllowlist trusts nobody — every verdict is ignored and the gate fails closed', () => {
    // The shape an adopter hits when `principals` resolves to an empty list.
    // Fail-closed is the only safe reading: an empty trust anchor must not be
    // read as "trust anyone", and `isPrincipal` never matches against it.
    const result = checkReviewGate({
      comments: [adopterApprove('daniboomerang'), adopterPass('daniboomerang')],
      labels: [],
      waiverLabelActor: null,
      principalAllowlist: [],
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.waived).toBe(false)
  })

  it('an EMPTY principalAllowlist also refuses the waiver label, whoever applied it', () => {
    const result = checkReviewGate({
      comments: [],
      labels: ['vinaya/waiver:review'],
      waiverLabelActor: 'daniboomerang',
      principalAllowlist: [],
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.waived).toBe(false)
  })
})

/**
 * FIXED, NOT CHARACTERIZED — a real regression (a duplicate Issue was
 * filed first for the same root cause).
 *
 * This block used to pin the OPEN defect: `checkReviewGate` resolved verdicts
 * by recency only, with nothing in `ReviewGateInput` carrying the PR's head
 * sha, so a verdict cast against a tree that no longer existed was
 * indistinguishable from one cast against the current tree. The three cases
 * below are the same fixtures — a real live instance, whose security `PASS` named head
 * `ab0f47c0` while the PR head was `d48236d2` — now asserting the CORRECT
 * behavior: `ReviewGateInput.headSha` is required, `verdict-extraction.ts`
 * parses a same-comment `Judged head: <sha>` line, and `checkReviewGate`
 * fails a verdict that does not cover it.
 */
describe('checkReviewGate — verdicts are bound to the head they judged (#73, fixed)', () => {
  const PR_HEAD = 'd48236d2'
  const SUPERSEDED_HEAD = 'ab0f47c0'

  it('rejects a security PASS that names a superseded head (attalabs#953, corrected)', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [
        principal(`VERDICT: APPROVE\n\nJudged head: ${PR_HEAD}`),
        principal(
          `VERDICT: PASS\n\nJudged head: ${SUPERSEDED_HEAD}\n\nReviewed at head \`${SUPERSEDED_HEAD}\`.\n\nSECRETS: none found.`
        )
      ],
      labels: [],
      waiverLabelActor: null,
      headSha: PR_HEAD,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    // The verdict names a tree that is no longer the PR's head — the gate now
    // sees exactly that and refuses, naming both values.
    expect(SUPERSEDED_HEAD).not.toBe(PR_HEAD)
    expect(result.verdict).toBe('fail')
    expect(result.waived).toBe(false)
    expect(result.reason).toContain(`the newest security-review verdict covers ${SUPERSEDED_HEAD}, head is ${PR_HEAD}`)
  })

  it('rejects an APPROVE + PASS pair with no machine-readable binding, after a force-push changed the head', () => {
    // A real reproduction, reduced: the reviewer approved head `52107b3` in
    // prose only (pre-fix convention, no `Judged head:` line); a rebase
    // replaced it with an unrelated `945b3af`; no new verdict was cast. The
    // comment stream is byte-identical to a genuinely-reviewed PR's — the fix
    // is that an unbound verdict no longer counts as covering anything.
    const newHead = '945b3af0000000000000000000000000000000'
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [
        principal('VERDICT: APPROVE\n\nreviewed at 52107b3'),
        principal('VERDICT: PASS\n\nreviewed at 52107b3')
      ],
      labels: [],
      waiverLabelActor: null,
      headSha: newHead,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain(`the newest code-review verdict covers no recorded commit, head is ${newHead}`)
    expect(result.reason).toContain(`the newest security-review verdict covers no recorded commit, head is ${newHead}`)
  })

  it('an explicitly RETRACTED verdict still loses to recency (unchanged — orthogonal to binding)', () => {
    // The one thing that already worked before this fix, and still does:
    // casting a newer verdict. That live instance was caught only because
    // the reviewer re-checked the sha itself and posted a superseding FAIL —
    // discipline substituting for a mechanism, which the binding above now
    // makes structural instead of optional.
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [
        principal(`VERDICT: APPROVE\n\nJudged head: ${PR_HEAD}`),
        principal(`VERDICT: PASS\n\nReviewed at head \`${SUPERSEDED_HEAD}\`.\n\nJudged head: ${SUPERSEDED_HEAD}`),
        principal(
          `VERDICT: FAIL\n\nprevious PASS was against ${SUPERSEDED_HEAD}, head is now ${PR_HEAD}.\n\nJudged head: ${PR_HEAD}`
        )
      ],
      labels: [],
      waiverLabelActor: null,
      headSha: PR_HEAD,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('security-review verdict is not a clean PASS (found: FAIL)')
  })
})

describe('checkReviewGate — objectives-version binding (dev-review-loop-v1 task 2, #412, O3)', () => {
  const VERSION_A = 'a'.repeat(64)
  const VERSION_B = 'b'.repeat(64)

  const boundComment = (verdict: string, version: string) =>
    principal(
      `VERDICT: ${verdict}\n\nJudged head: ${HEAD_SHA}\n\nObjectives version: ${version}\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`
    )

  it('passes when both verdicts carry the current objectives version', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [boundComment('APPROVE', VERSION_A), boundComment('PASS', VERSION_A)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: VERSION_A,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('pass')
  })

  it('fails, naming both versions, when a clean code-review verdict was cast against a superseded objectives version', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [boundComment('APPROVE', VERSION_A), boundComment('PASS', VERSION_B)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: VERSION_B,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain(
      `the newest code-review verdict was cast against objectives version ${VERSION_A}, the Issue's list is now ${VERSION_B}`
    )
  })

  it('fails, naming "none", when a clean verdict carries no Objectives version: line at all', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [APPROVE_COMMENT, boundComment('PASS', VERSION_A)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: VERSION_A,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain(
      `the newest code-review verdict was cast against objectives version none, the Issue's list is now ${VERSION_A}`
    )
  })

  it('a null current objectives version skips the binding entirely — pre-cutover PR stock keeps passing', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [APPROVE_COMMENT, PASS_COMMENT],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('pass')
  })

  it('an objectives edit alone (head unchanged) still voids a verdict cast against the old version', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [boundComment('APPROVE', VERSION_A), boundComment('PASS', VERSION_A)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: VERSION_B,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('code-review verdict was cast against objectives version')
    expect(result.reason).toContain('security-review verdict was cast against objectives version')
  })
})

describe('checkReviewGate — ruling-freshness binding (review-validity-v1 task 3, #477, O2)', () => {
  const boundComment = (verdict: string, ordinal: number) =>
    principal(
      `VERDICT: ${verdict}\n\nJudged head: ${HEAD_SHA}\n\nRuling ordinal: ${ordinal}\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`
    )

  it('passes when both verdicts carry the current newest ruling ordinal', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [boundComment('APPROVE', 1), boundComment('PASS', 1)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 1
    })
    expect(result.verdict).toBe('pass')
  })

  it('fails, naming the newer ruling, when a clean verdict was cast against an older ruling ordinal — a ruling posted after approval turns the gate red', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [boundComment('APPROVE', 1), boundComment('PASS', 1)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 2
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain(
      'the newest code-review verdict was cast against ruling ordinal 1, a newer ruling (ruling 2) is now posted on this PR'
    )
    expect(result.reason).toContain(
      'the newest security-review verdict was cast against ruling ordinal 1, a newer ruling (ruling 2) is now posted on this PR'
    )
  })

  it('fails, naming "none", when a clean verdict carries no Ruling ordinal: line at all but the PR now has a ruling', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [APPROVE_COMMENT, PASS_COMMENT],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 1
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain(
      'the newest code-review verdict was cast against ruling ordinal none, a newer ruling (ruling 1) is now posted on this PR'
    )
  })

  it('a verdict with no Ruling ordinal: line still binds when the PR has never had a ruling (pre-cutover stock, current ordinal 0)', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [APPROVE_COMMENT, PASS_COMMENT],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('pass')
  })

  it('an explicit Ruling ordinal: 0 verdict still binds against a PR with no rulings', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [boundComment('APPROVE', 0), boundComment('PASS', 0)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('pass')
  })
})

describe('isChangesetsReleasePr', () => {
  it('exempts only when BOTH the branch and author match the CALLER-SUPPLIED expected author', () => {
    expect(isChangesetsReleasePr('changeset-release/main', 'github-actions[bot]', 'github-actions[bot]')).toBe(true)
  })

  it('the expected author is caller-resolved, not hardcoded — a repo whose real release PRs are opened by a custom token owner exempts on THAT login, not the stock default', () => {
    expect(isChangesetsReleasePr('changeset-release/main', 'daniboomerang', 'daniboomerang')).toBe(true)
    expect(isChangesetsReleasePr('changeset-release/main', 'github-actions[bot]', 'daniboomerang')).toBe(false)
  })

  it('does NOT exempt on branch name alone — the exact hole found live (security review, PR #165)', () => {
    expect(isChangesetsReleasePr('changeset-release/main', 'some-attacker', 'github-actions[bot]')).toBe(false)
    expect(isChangesetsReleasePr('changeset-release/main', null, 'github-actions[bot]')).toBe(false)
  })

  it('does NOT exempt on author alone — a real bot action on a differently-named branch is not this PR', () => {
    expect(isChangesetsReleasePr('some-other-branch', 'github-actions[bot]', 'github-actions[bot]')).toBe(false)
  })

  it('fails closed on empty/null input', () => {
    expect(isChangesetsReleasePr('', null, 'github-actions[bot]')).toBe(false)
    expect(isChangesetsReleasePr('changeset-release/main', '', 'github-actions[bot]')).toBe(false)
  })
})

describe('checkReviewGate — patch-identity binding', () => {
  const JUDGED = `aaaaaaa${'1'.repeat(33)}`
  const CURRENT = `bbbbbbb${'2'.repeat(33)}`

  function comments(head: string) {
    return [
      {
        body: `VERDICT: APPROVE\n\nJudged head: ${head}\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`,
        author: 'daniboomerang'
      },
      {
        body: `VERDICT: PASS\n\nJudged head: ${head}\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`,
        author: 'daniboomerang'
      }
    ]
  }

  const BASE = {
    labels: [] as string[],
    waiverLabelActor: null,
    principalAllowlist: ['daniboomerang'],
    objectivesVersion: null as string | null,
    rulingOrdinal: 0
  }

  it('counts a verdict bound to a superseded sha whose patch identity is unchanged', () => {
    const result = checkReviewGate({
      ...BASE,
      comments: comments(JUDGED),
      headSha: CURRENT,
      patchIdOf: () => 'samepatchid'
    })
    expect(result.verdict).toBe('pass')
  })

  it('does NOT count it when the patch identity differs', () => {
    const result = checkReviewGate({
      ...BASE,
      comments: comments(JUDGED),
      headSha: CURRENT,
      patchIdOf: (sha) => (sha === JUDGED ? 'oldpatchid' : 'newpatchid')
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain(JUDGED)
  })

  it('falls back to sha binding alone when patchIdOf returns null for the judged head', () => {
    const result = checkReviewGate({
      ...BASE,
      comments: comments(JUDGED),
      headSha: CURRENT,
      patchIdOf: (sha) => (sha === JUDGED ? null : 'newpatchid')
    })
    expect(result.verdict).toBe('fail')
  })

  it('falls back to sha binding alone when patchIdOf returns null for the current head', () => {
    const result = checkReviewGate({
      ...BASE,
      comments: comments(JUDGED),
      headSha: CURRENT,
      patchIdOf: (sha) => (sha === CURRENT ? null : 'oldpatchid')
    })
    expect(result.verdict).toBe('fail')
  })

  it('still passes on plain sha binding when patchIdOf is omitted entirely', () => {
    const result = checkReviewGate({ ...BASE, comments: comments(CURRENT), headSha: CURRENT })
    expect(result.verdict).toBe('pass')
  })

  it('never lets an equal patch identity rescue a verdict that is not clean', () => {
    const result = checkReviewGate({
      ...BASE,
      comments: [
        { body: `VERDICT: REQUEST CHANGES\n\nJudged head: ${JUDGED}`, author: 'daniboomerang' },
        { body: `VERDICT: PASS\n\nJudged head: ${JUDGED}`, author: 'daniboomerang' }
      ],
      headSha: CURRENT,
      patchIdOf: () => 'samepatchid'
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('not a clean APPROVE')
  })
})

// ---- Brief-hash binding ------------

describe('checkReviewGate — brief-hash binding', () => {
  const HASH_A = 'a'.repeat(64)
  const HASH_B = 'b'.repeat(64)

  const boundComment = (verdict: string, hash: string) =>
    principal(
      `VERDICT: ${verdict}\n\nJudged head: ${HEAD_SHA}\n\nRuling ordinal: 0\n\nBrief hash: ${hash}\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`
    )

  it('passes when both verdicts carry the current brief hash', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [boundComment('APPROVE', HASH_A), boundComment('PASS', HASH_A)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: HASH_A
    })
    expect(result.verdict).toBe('pass')
  })

  it('fails, naming both hashes, when a clean verdict was cast against a superseded frozen brief', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [boundComment('APPROVE', HASH_A), boundComment('PASS', HASH_A)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: HASH_B
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain(
      `the newest code-review verdict was cast against brief hash ${HASH_A}, the frozen brief's current hash is ${HASH_B}`
    )
    expect(result.reason).toContain(
      `the newest security-review verdict was cast against brief hash ${HASH_A}, the frozen brief's current hash is ${HASH_B}`
    )
  })

  it('omitting briefHash entirely (every caller predating this field) skips the binding — the two new fixtures above are the only behavior change', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [boundComment('APPROVE', HASH_A), boundComment('PASS', HASH_A)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('pass')
  })

  it('a null current briefHash (no frozen brief resolvable) skips the binding, even against a stale echoed hash', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [boundComment('APPROVE', HASH_A), boundComment('PASS', HASH_A)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: null
    })
    expect(result.verdict).toBe('pass')
  })

  it('fails, naming "none", when a clean verdict carries no Brief hash: line at all but a brief is now resolvable', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [APPROVE_COMMENT, PASS_COMMENT],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0,
      briefHash: HASH_A
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain(
      `the newest code-review verdict was cast against brief hash none, the frozen brief's current hash is ${HASH_A}`
    )
  })
})

// ---- Policy-digest binding ---------

describe('checkReviewGate — policy-digest binding', () => {
  const boundComment = (verdict: string, digest: string) =>
    principal(
      `VERDICT: ${verdict}\n\nJudged head: ${HEAD_SHA}\n\nRuling ordinal: 0\n\nBrief hash: (none)\n\nPolicy digest: ${digest}`
    )

  it('passes when both verdicts carry a digest matching the current (default) policy', () => {
    // The real digest value is an implementation detail of `policyDigest` —
    // this fixture reads it back from the gate's own failure message on a
    // deliberate mismatch (below) rather than importing the hash function,
    // so the test does not silently drift if the digest algorithm changes.
    const mismatch = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [boundComment('APPROVE', '1'.repeat(64)), boundComment('PASS', '1'.repeat(64))],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    const m = /current policy digest is ([0-9a-f]{64})/.exec(mismatch.reason)
    const currentDigest = m?.[1] as string
    expect(currentDigest).toMatch(/^[0-9a-f]{64}$/)

    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [boundComment('APPROVE', currentDigest), boundComment('PASS', currentDigest)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('pass')
  })

  it('fails when a clean verdict was cast against a policy digest that no longer matches the current one', () => {
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [boundComment('APPROVE', '1'.repeat(64)), boundComment('PASS', '1'.repeat(64))],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('was cast against review policy digest')
  })

  it('a legacy comment with no Policy digest: line at all does NOT bind — unlike every other field, a policy is always resolvable so a missing line is never grandfathered (#478 round 4, security MEDIUM)', () => {
    const legacyApprove = principal(
      `VERDICT: APPROVE\n\nJudged head: ${HEAD_SHA}\n\nBRIEF CONFORMANCE: clean. Looks good.`
    )
    const legacyPass = principal(`VERDICT: PASS\n\nJudged head: ${HEAD_SHA}\n\nFINDINGS: none.`)
    const result = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [legacyApprove, legacyPass],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD_SHA,
      objectivesVersion: null,
      rulingOrdinal: 0
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('was cast against review policy digest')
  })
})

// ---- Which severities block is repository policy — a reviewer's own APPROVE/PASS never overrides the
// evaluator: a comment's FINDINGS block is re-evaluated against `policy`
// regardless of what its VERDICT: line claims.

describe('checkReviewGate — policy evaluation (O2/O3)', () => {
  const findings = (lines: string[]) => (lines.length > 0 ? lines.join('\n') : 'None.')
  const MAJOR_HIGH_POLICY = {
    codeReviewThreshold: 'MAJOR',
    securityThreshold: 'HIGH',
    maxRounds: 3,
    maxTaskMinutes: 180
  } as const
  const MAJOR_HIGH_POLICY_DIGEST = policyDigest(MAJOR_HIGH_POLICY)

  const codeReviewComment = (verdictLine: string, findingLines: string[] = [], digest = DEFAULT_POLICY_DIGEST) =>
    principal(
      `VERDICT: ${verdictLine}\n\nJudged head: ${HEAD_SHA}\n\nFINDINGS (ordered by severity):\n${findings(findingLines)}\n\nPolicy digest: ${digest}`
    )
  const securityComment = (verdictLine: string, findingLines: string[] = [], digest = DEFAULT_POLICY_DIGEST) =>
    principal(
      `VERDICT: ${verdictLine}\n\nJudged head: ${HEAD_SHA}\n\nFINDINGS (ordered by severity):\n${findings(findingLines)}\n\nPolicy digest: ${digest}`
    )

  const BASE_INPUT = {
    labels: [],
    waiverLabelActor: null,
    headSha: HEAD_SHA,
    principalAllowlist: PRINCIPALS,
    objectivesVersion: null,
    rulingOrdinal: 0
  }

  it("an APPROVE beside a MAJOR finding reads as not clean under this repo's MAJOR/HIGH policy — a reviewer's own APPROVE never overrides the evaluator (O3)", () => {
    const result = checkReviewGate({
      ...BASE_INPUT,
      comments: [codeReviewComment('APPROVE', ['1. [MAJOR] a.ts:1 — off-by-one']), securityComment('PASS')],
      policy: { codeReviewThreshold: 'MAJOR', securityThreshold: 'HIGH', maxRounds: 3, maxTaskMinutes: 180 }
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('never overrides policy')
    expect(result.reason).toContain('MAJOR')
  })

  it('the identical MAJOR finding reads as clean under the DEFAULT (BLOCKER) policy — only a MAJOR-or-above threshold blocks it', () => {
    const result = checkReviewGate({
      ...BASE_INPUT,
      comments: [codeReviewComment('APPROVE', ['1. [MAJOR] a.ts:1 — off-by-one']), securityComment('PASS')]
      // policy omitted — defaults to BLOCKER/HIGH.
    })
    expect(result.verdict).toBe('pass')
  })

  it('a MEDIUM security finding does not block at the HIGH threshold', () => {
    const result = checkReviewGate({
      ...BASE_INPUT,
      comments: [
        codeReviewComment('APPROVE', [], MAJOR_HIGH_POLICY_DIGEST),
        securityComment('PASS', ['1. [MEDIUM] a.ts:1 — informational'], MAJOR_HIGH_POLICY_DIGEST)
      ],
      policy: MAJOR_HIGH_POLICY
    })
    expect(result.verdict).toBe('pass')
  })

  it('a PASS beside a HIGH finding reads as not clean under an HIGH-or-above security policy', () => {
    const result = checkReviewGate({
      ...BASE_INPUT,
      comments: [codeReviewComment('APPROVE'), securityComment('PASS', ['1. [HIGH] a.ts:1 — leaked pattern'])],
      policy: { codeReviewThreshold: 'MAJOR', securityThreshold: 'HIGH', maxRounds: 3, maxTaskMinutes: 180 }
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('security-review verdict says PASS but carries a finding')
  })

  it('a clean REQUEST CHANGES/FAIL text is refused on the text check first — the policy problem message never fires for an already-not-clean text value', () => {
    const result = checkReviewGate({
      ...BASE_INPUT,
      comments: [codeReviewComment('REQUEST_CHANGES', ['1. [BLOCKER] a.ts:1 — real bug']), securityComment('PASS')],
      policy: { codeReviewThreshold: 'MAJOR', securityThreshold: 'HIGH', maxRounds: 3, maxTaskMinutes: 180 }
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('not a clean APPROVE')
    expect(result.reason).not.toContain('never overrides policy')
  })

  it('a severity token off the code-review scale in a hand-typed comment fails closed with a named reason, never an uncaught throw (#526 round 2 MINOR)', () => {
    // "CRITICAL" is a security-scale token; findingSeverities is a bare
    // regex extraction over free-typed comment text, so nothing stops it
    // reaching a code-review comment's own FINDINGS block by typo.
    expect(() =>
      checkReviewGate({
        ...BASE_INPUT,
        comments: [
          codeReviewComment('APPROVE', ['1. [CRITICAL] a.ts:1 — off-scale severity']),
          securityComment('PASS')
        ],
        policy: { codeReviewThreshold: 'MAJOR', securityThreshold: 'HIGH', maxRounds: 3, maxTaskMinutes: 180 }
      })
    ).not.toThrow()

    const result = checkReviewGate({
      ...BASE_INPUT,
      comments: [codeReviewComment('APPROVE', ['1. [CRITICAL] a.ts:1 — off-scale severity']), securityComment('PASS')],
      policy: { codeReviewThreshold: 'MAJOR', securityThreshold: 'HIGH', maxRounds: 3, maxTaskMinutes: 180 }
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('does not recognize')
  })
})

// ---- O1/O2: a finding the reviewer marks `resolved` no longer blocks the
// gate — the SAME `consequentialFindings` filter verdict derivation applies —
// while a finding at or above the threshold in ANY other state still blocks.
// Reproduces the adopter incident: an APPROVE listing F1 [BLOCKER] and F5
// [MAJOR], both `resolved`, whose gate used to fail on the resolved findings.

describe('checkReviewGate — resolved findings never block (O1/O2)', () => {
  const findings = (lines: string[]) => (lines.length > 0 ? lines.join('\n') : 'None.')
  const MAJOR_HIGH_POLICY = {
    codeReviewThreshold: 'MAJOR',
    securityThreshold: 'HIGH',
    maxRounds: 3,
    maxTaskMinutes: 180
  } as const
  const MAJOR_HIGH_POLICY_DIGEST = policyDigest(MAJOR_HIGH_POLICY)

  const codeReviewComment = (verdictLine: string, findingLines: string[] = [], digest = DEFAULT_POLICY_DIGEST) =>
    principal(
      `VERDICT: ${verdictLine}\n\nJudged head: ${HEAD_SHA}\n\nFINDINGS (ordered by severity):\n${findings(findingLines)}\n\nPolicy digest: ${digest}`
    )
  const securityComment = (verdictLine: string, findingLines: string[] = [], digest = DEFAULT_POLICY_DIGEST) =>
    principal(
      `VERDICT: ${verdictLine}\n\nJudged head: ${HEAD_SHA}\n\nFINDINGS (ordered by severity):\n${findings(findingLines)}\n\nPolicy digest: ${digest}`
    )

  const BASE_INPUT = {
    labels: [],
    waiverLabelActor: null,
    headSha: HEAD_SHA,
    principalAllowlist: PRINCIPALS,
    objectivesVersion: null,
    rulingOrdinal: 0
  }

  // A shape an adopter really posted: a [BLOCKER] and a [MAJOR] finding, both
  // `resolved`, beside an APPROVE, under this repo's own MAJOR/HIGH policy.
  const ADOPTER_RESOLVED_FINDINGS = [
    '1. [BLOCKER] src/foo.ts:12 — F1 correctness resolved: the off-by-one, now fixed',
    '2. [MAJOR] src/bar.ts:5 — F5 correctness resolved: the missing null check, now guarded'
  ]

  it("the adopter's APPROVE whose only at-or-above findings are `resolved` passes the gate (O1)", () => {
    const result = checkReviewGate({
      ...BASE_INPUT,
      comments: [
        codeReviewComment('APPROVE', ADOPTER_RESOLVED_FINDINGS, MAJOR_HIGH_POLICY_DIGEST),
        securityComment('PASS', [], MAJOR_HIGH_POLICY_DIGEST)
      ],
      policy: MAJOR_HIGH_POLICY
    })
    expect(result.verdict).toBe('pass')
  })

  it('a resolved BLOCKER passes even under the DEFAULT (BLOCKER) policy — resolved clears the most severe rung too', () => {
    const result = checkReviewGate({
      ...BASE_INPUT,
      comments: [
        codeReviewComment('APPROVE', ['1. [BLOCKER] src/foo.ts:12 — F1 correctness resolved: fixed']),
        securityComment('PASS')
      ]
      // policy omitted — defaults to BLOCKER/HIGH.
    })
    expect(result.verdict).toBe('pass')
  })

  it('a resolved CRITICAL security finding passes under the default HIGH policy', () => {
    const result = checkReviewGate({
      ...BASE_INPUT,
      comments: [
        codeReviewComment('APPROVE'),
        securityComment('PASS', ['1. [CRITICAL] src/foo.ts:12 — F2 secret resolved: rotated and removed'])
      ]
    })
    expect(result.verdict).toBe('pass')
  })

  for (const state of ['open', 'fix-claimed', 'reproduced'] as const) {
    it(`the same BLOCKER marked \`${state}\` (not resolved) still blocks the gate (O2)`, () => {
      const result = checkReviewGate({
        ...BASE_INPUT,
        comments: [
          codeReviewComment('APPROVE', [
            `1. [BLOCKER] src/foo.ts:12 — F1 correctness ${state}: the off-by-one`,
            '2. [MAJOR] src/bar.ts:5 — F5 correctness resolved: the missing null check, now guarded'
          ]),
          securityComment('PASS')
        ]
      })
      expect(result.verdict).toBe('fail')
      expect(result.reason).toContain('never overrides policy')
      expect(result.reason).toContain('BLOCKER')
    })
  }

  it('a BLOCKER carrying NO state token at all still blocks — only an explicit `resolved` clears a finding (O2, fail-closed)', () => {
    const result = checkReviewGate({
      ...BASE_INPUT,
      comments: [
        codeReviewComment('APPROVE', ['1. [BLOCKER] src/foo.ts:12 — F1 correctness: the off-by-one']),
        securityComment('PASS')
      ]
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('never overrides policy')
    expect(result.reason).toContain('BLOCKER')
  })

  it('a resolved MAJOR beside a still-open BLOCKER blocks on the BLOCKER alone — only the non-resolved finding is named', () => {
    const result = checkReviewGate({
      ...BASE_INPUT,
      comments: [
        codeReviewComment(
          'APPROVE',
          [
            '1. [BLOCKER] src/foo.ts:12 — F1 correctness open: still broken',
            '2. [MAJOR] src/bar.ts:5 — F5 correctness resolved: now guarded'
          ],
          MAJOR_HIGH_POLICY_DIGEST
        ),
        securityComment('PASS', [], MAJOR_HIGH_POLICY_DIGEST)
      ],
      policy: MAJOR_HIGH_POLICY
    })
    expect(result.verdict).toBe('fail')
    expect(result.reason).toContain('BLOCKER')
    expect(result.reason).not.toContain('BLOCKER, MAJOR')
  })
})

describe('checkReviewGate — deferral context (O2/O3/O4)', () => {
  // An APPROVE whose FINDINGS block carries a BLOCKER outside the Surface —
  // without context this fails (APPROVE beside a blocking finding), with an
  // out-of-Surface context the finding is deferred and the gate passes.
  const APPROVE_WITH_OUT_OF_SURFACE_BLOCKER = principal(
    `VERDICT: APPROVE\n\nJudged head: ${HEAD_SHA}\n\nFINDINGS (ordered by severity):\n1. [BLOCKER] apps/log-server/x.ts:9 — perf on a file this task does not own\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}`
  )
  const base = {
    labels: [] as string[],
    waiverLabelActor: null,
    headSha: HEAD_SHA,
    principalAllowlist: PRINCIPALS,
    objectivesVersion: null,
    rulingOrdinal: 0
  }

  it('with no context, an APPROVE beside a blocking finding still fails (the pre-task, fallback behaviour)', () => {
    const result = checkReviewGate({ ...base, comments: [APPROVE_WITH_OUT_OF_SURFACE_BLOCKER, PASS_COMMENT] })
    expect(result.verdict).toBe('fail')
  })

  it('O3/O4: a blocker on an unchanged out-of-Surface file is deferred — the gate passes and names it in its output', () => {
    const result = checkReviewGate({
      ...base,
      comments: [APPROVE_WITH_OUT_OF_SURFACE_BLOCKER, PASS_COMMENT],
      deferralContext: { inSurface: (loc) => !loc.startsWith('apps/log-server/'), changedFile: () => false }
    })
    expect(result.verdict).toBe('pass')
    expect(result.reason).toContain('deferred, not blocking this round')
    expect(result.reason).toContain('BLOCKER apps/log-server/x.ts:9 (outside the Surface)')
  })

  it('a blocker on a changed file beyond the Surface is reviewed like any change — the gate fails', () => {
    const result = checkReviewGate({
      ...base,
      comments: [APPROVE_WITH_OUT_OF_SURFACE_BLOCKER, PASS_COMMENT],
      deferralContext: {
        inSurface: (loc) => !loc.startsWith('apps/log-server/'),
        changedFile: (loc) => loc.startsWith('apps/log-server/x.ts')
      }
    })
    expect(result.verdict).toBe('fail')
  })
})

/**
 * Approvals across a merge of the default branch: the judged head and the repaired head carry the same own patch
 * (`patchIdOf` stands for the git read the callers make), or a changed one.
 */
describe('approvals carried to a repaired head', () => {
  const JUDGED = '1'.repeat(40)
  const REPAIRED = '2'.repeat(40)
  const verdict = (
    value: 'APPROVE' | 'PASS' | 'REQUEST_CHANGES' | 'FAIL',
    fields: { head?: string; ruling?: number } = {}
  ) =>
    `VERDICT: ${value}\n\nJudged head: ${fields.head ?? JUDGED}\n\nRuling ordinal: ${fields.ruling ?? 0}\n\nBrief hash: (none)\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}\n\nJudged base: (none)\n\nManifest version: 2\n\nPause-bound ruling: (none)`
  const current: ReviewInputManifest = {
    manifestVersion: 2,
    headSha: REPAIRED,
    baseSha: null,
    briefHash: null,
    objectivesVersion: null,
    rulingOrdinal: 0,
    pauseBoundRuling: null,
    policyDigest: DEFAULT_POLICY_DIGEST
  }
  const samePatch = (sha: string) => (sha === JUDGED || sha === REPAIRED ? 'own' : null)
  const changedPatch = (sha: string) => (sha === JUDGED ? 'own' : sha === REPAIRED ? 'changed' : null)
  const decide = (
    verdicts: { reviewer: string | null; security: string | null },
    patchIdOf: (sha: string) => string | null = samePatch,
    overrides: Partial<typeof current> = {}
  ) =>
    decideApprovalCarry({ verdicts, current: { ...current, ...overrides }, policy: DEFAULT_REVIEW_POLICY, patchIdOf })
  const approvals = { reviewer: verdict('APPROVE'), security: verdict('PASS') }

  it('carries both approvals when the own patch is unchanged', () => {
    expect(decide(approvals)).toEqual({ kind: 'carry', judgedHead: JUDGED })
  })

  it('carries approvals that judged the very head only while every review input still binds', () => {
    const same = {
      ...approvals,
      reviewer: verdict('APPROVE', { head: REPAIRED }),
      security: verdict('PASS', { head: REPAIRED })
    }
    expect(decide(same)).toEqual({ kind: 'carry', judgedHead: REPAIRED })
    // A matching sha alone proves nothing: a moved ruling, policy or brief is no approval of the same head.
    expect(decide(same, samePatch, { rulingOrdinal: 1 }).kind).toBe('none')
    expect(decide(same, samePatch, { policyDigest: 'other' }).kind).toBe('none')
    expect(decide(same, samePatch, { briefHash: 'f'.repeat(64) }).kind).toBe('none')
    // A scope-ruling binding the approvals never saw is a moved input too.
    const pause = { rulingId: 'pr#1', pauseId: 'p1', contentDigest: 'd'.repeat(64) }
    expect(decide(same, samePatch, { pauseBoundRuling: pause }).kind).toBe('none')
    // Mixed or superseded: one seat judged another head, or a newer blocking verdict stands behind the clean one.
    expect(decide({ reviewer: same.reviewer, security: verdict('PASS', { head: JUDGED }) }).kind).toBe('none')
    expect(decide({ reviewer: verdict('REQUEST_CHANGES', { head: REPAIRED }), security: same.security }).kind).toBe(
      'none'
    )
  })

  it('asks for an interdiff review when the own patch changed, and refuses when git could not compare', () => {
    expect(decide(approvals, changedPatch)).toEqual({ kind: 'interdiff', judgedHead: JUDGED })
    expect(decide(approvals, () => null).kind).toBe('none')
  })

  it('refuses a missing, negative or split pair, and a moved review input', () => {
    expect(decide({ reviewer: approvals.reviewer, security: null }).kind).toBe('none')
    expect(decide({ reviewer: verdict('REQUEST_CHANGES'), security: approvals.security }).kind).toBe('none')
    expect(decide({ reviewer: approvals.reviewer, security: verdict('FAIL') }).kind).toBe('none')
    expect(decide({ reviewer: approvals.reviewer, security: verdict('PASS', { head: '3'.repeat(40) }) }).kind).toBe(
      'none'
    )
    const moved = decide(approvals, samePatch, { rulingOrdinal: 1 })
    expect(moved).toMatchObject({ kind: 'none' })
    expect(moved.kind === 'none' && moved.reason).toContain('rulingOrdinal')
    expect(decide(approvals, samePatch, { policyDigest: 'other' }).kind).toBe('none')
    expect(decide(approvals, samePatch, { briefHash: 'f'.repeat(64) }).kind).toBe('none')
  })

  it('reads the newest verdict of each role, so a later negative verdict supersedes an approval', () => {
    const comments = [
      principal(approvals.reviewer),
      principal(approvals.security),
      principal(verdict('REQUEST_CHANGES')),
      forged(verdict('APPROVE'))
    ]
    const newest = newestVerdictBodies(comments, PRINCIPALS)
    expect(newest.reviewer).toContain('REQUEST_CHANGES')
    expect(newest.security).toBe(approvals.security)
    expect(decide(newest).kind).toBe('none')
  })

  it('the gate binds carried approvals only by the own patch it recomputes; no carry claim in a comment counts', () => {
    const gate = (patchIdOf: (sha: string) => string | null, extra: ReviewGateComment[] = []) =>
      checkReviewGate({
        principalAllowlist: PRINCIPALS,
        comments: [principal(approvals.reviewer), principal(approvals.security), ...extra],
        labels: [],
        waiverLabelActor: null,
        headSha: REPAIRED,
        objectivesVersion: null,
        rulingOrdinal: 0,
        manifestVersion: 2,
        pauseBoundRuling: null,
        patchIdOf
      })
    expect(gate(samePatch).verdict).toBe('pass')
    const claims = [
      principal(`Approvals carried to ${REPAIRED}: carry=true, patch-id ${'a'.repeat(40)} matches.`),
      principal(`Judged head: ${REPAIRED}\n\nThe driver asserts both approvals cover this head.`)
    ]
    const refused = gate(changedPatch, claims)
    expect(refused.verdict).toBe('fail')
    expect(refused.reason).toContain(`covers ${JUDGED}`)
    expect(gate(() => null, claims).verdict).toBe('fail')
  })
})

describe('a vibe review judges only the change since an approval pair', () => {
  const JUDGED = '1'.repeat(40)
  const HEAD = '2'.repeat(40)
  const OLD_BRIEF = 'a'.repeat(64)
  const NEW_BRIEF = 'b'.repeat(64)
  const O1 = { id: 'O1', text: 'Ship the change.' }
  const O2 = { id: 'O2', text: 'Name the starting commit.' }
  const today = [O1, O2]
  const pause = { rulingId: 'pr#1', pauseId: 'p1', contentDigest: 'd'.repeat(64) }
  const verdict = (
    value: 'APPROVE' | 'PASS' | 'REQUEST_CHANGES' | 'FAIL',
    fields: { head?: string; brief?: string; objectives?: string; findings?: string } = {}
  ) =>
    `VERDICT: ${value}\n\nJudged head: ${fields.head ?? JUDGED}\n\nObjectives version: ${fields.objectives ?? objectivesVersion([O1])}\n\nRuling ordinal: 0\n\nBrief hash: ${fields.brief ?? OLD_BRIEF}\n\nPolicy digest: ${DEFAULT_POLICY_DIGEST}\n\nJudged base: (none)\n\nManifest version: 2\n\nPause-bound ruling: (none)${fields.findings ?? ''}`
  const approvals = { reviewer: verdict('APPROVE'), security: verdict('PASS') }
  const current: ReviewInputManifest = {
    manifestVersion: 2,
    headSha: HEAD,
    baseSha: '9'.repeat(40),
    briefHash: NEW_BRIEF,
    objectivesVersion: objectivesVersion(today),
    rulingOrdinal: 0,
    pauseBoundRuling: null,
    policyDigest: DEFAULT_POLICY_DIGEST
  }
  type Input = Parameters<typeof decideVibeReviewScope>[0]
  const base: Input = {
    full: false,
    verdicts: approvals,
    current,
    policy: DEFAULT_REVIEW_POLICY,
    objectives: today,
    frozenBriefHashes: [OLD_BRIEF, NEW_BRIEF],
    isAncestor: (ancestor, head) => ancestor === JUDGED && head === HEAD,
    patchIdOf: (sha) => (sha === JUDGED ? 'judged' : sha === HEAD ? 'head' : null),
    interdiff: () => '+the new line'
  }
  const decide = (overrides: Partial<Input> = {}) => decideVibeReviewScope({ ...base, ...overrides })
  const changedO1 = [{ id: 'O1', text: 'Ship another change.' }, O2]

  it('gives the change, the commit it starts from and the outcomes added since, in the one allowed case', () => {
    expect(decide()).toEqual({
      kind: 'change',
      judgedHead: JUDGED,
      interdiff: '+the new line',
      judgedObjectives: 1,
      newObjectiveIds: ['O2']
    })
    // Unchanged code under a moved brief is still a review of the change: no lines, and the outcome that is new.
    expect(decide({ interdiff: () => null })).toMatchObject({
      kind: 'change',
      interdiff: null,
      newObjectiveIds: ['O2']
    })
  })

  const rows: [string, Partial<Input>, string][] = [
    ['--full', { full: true }, '--full'],
    ['no pair', { verdicts: { reviewer: approvals.reviewer, security: null } }, 'no code-review'],
    [
      'a negative code review',
      { verdicts: { reviewer: verdict('REQUEST_CHANGES'), security: approvals.security } },
      'not APPROVE and PASS'
    ],
    [
      'a failing security review',
      { verdicts: { reviewer: approvals.reviewer, security: verdict('FAIL') } },
      'not APPROVE and PASS'
    ],
    [
      'an approval not clean under policy',
      {
        verdicts: {
          reviewer: verdict('APPROVE', { findings: '\n\nFINDINGS:\n1. [BLOCKER] src/a.ts:1 — open: drops a result.' }),
          security: approvals.security
        }
      },
      'policy threshold'
    ],
    [
      'two judged commits',
      { verdicts: { reviewer: approvals.reviewer, security: verdict('PASS', { head: '3'.repeat(40) }) } },
      'one full commit'
    ],
    [
      'an abbreviated commit',
      {
        verdicts: { reviewer: verdict('APPROVE', { head: '1234567' }), security: verdict('PASS', { head: '1234567' }) }
      },
      'one full commit'
    ],
    [
      'approvals of the current head',
      { verdicts: { reviewer: verdict('APPROVE', { head: HEAD }), security: verdict('PASS', { head: HEAD }) } },
      'already name'
    ],
    ['a head that does not descend', { isAncestor: () => false }, 'does not descend'],
    ['an unreadable ancestry', { isAncestor: () => null }, 'could not be read'],
    ['a newer scope ruling', { current: { ...current, rulingOrdinal: 1 } }, 'rulingOrdinal'],
    ['a new pause binding', { current: { ...current, pauseBoundRuling: pause } }, 'pauseBoundRuling'],
    ['a moved policy', { current: { ...current, policyDigest: 'e'.repeat(64) } }, 'policyDigest'],
    ['an unreadable Issue', { frozenBriefHashes: null }, 'frozen briefs could not be read'],
    ['a brief no Principal froze', { frozenBriefHashes: [NEW_BRIEF] }, 'no configured Principal froze'],
    [
      'two briefs',
      { verdicts: { reviewer: approvals.reviewer, security: verdict('PASS', { brief: NEW_BRIEF }) } },
      'one brief'
    ],
    [
      'two outcome versions',
      {
        verdicts: { reviewer: approvals.reviewer, security: verdict('PASS', { objectives: objectivesVersion(today) }) }
      },
      'one outcomes version'
    ],
    ['outcomes that do not match the manifest', { objectives: changedO1 }, "today's outcomes do not match"],
    [
      'a changed judged outcome',
      { objectives: changedO1, current: { ...current, objectivesVersion: objectivesVersion(changedO1) } },
      'word for word'
    ],
    [
      'reordered outcomes',
      { objectives: [O2, O1], current: { ...current, objectivesVersion: objectivesVersion([O2, O1]) } },
      'word for word'
    ],
    [
      'an unreadable patch',
      { patchIdOf: (sha: string) => (sha === JUDGED ? 'judged' : null) },
      'could not both be read'
    ]
  ]
  it.each(rows)('reads the whole pull request and names why: %s', (_name, overrides, reason) => {
    const scope = decide(overrides)
    expect(scope.kind).toBe('whole')
    expect(scope.kind === 'whole' && scope.reason).toContain(reason)
  })

  it('leaves the loop’s carry decision and the gate as they were: new work is never judged by its change', () => {
    // The carry decision still refuses a moved brief or moved outcomes; a changed own patch is a repair's interdiff only.
    const carry = (manifest: ReviewInputManifest) =>
      decideApprovalCarry({
        verdicts: approvals,
        current: manifest,
        policy: DEFAULT_REVIEW_POLICY,
        patchIdOf: base.patchIdOf
      })
    expect(carry({ ...current, briefHash: OLD_BRIEF, objectivesVersion: objectivesVersion([O1]) })).toEqual({
      kind: 'interdiff',
      judgedHead: JUDGED
    })
    expect(carry({ ...current, objectivesVersion: objectivesVersion([O1]) }).kind).toBe('none')
    expect(carry({ ...current, briefHash: OLD_BRIEF }).kind).toBe('none')
    // The gate never passes approvals of an earlier commit for a head whose own patch differs.
    const gate = checkReviewGate({
      principalAllowlist: PRINCIPALS,
      comments: [principal(approvals.reviewer), principal(approvals.security)],
      labels: [],
      waiverLabelActor: null,
      headSha: HEAD,
      objectivesVersion: objectivesVersion([O1]),
      rulingOrdinal: 0,
      manifestVersion: 2,
      pauseBoundRuling: null,
      briefHash: OLD_BRIEF,
      patchIdOf: base.patchIdOf
    })
    expect(gate.verdict).toBe('fail')
    expect(gate.reason).toContain(`covers ${JUDGED}`)
  })

  it('is read by the vibe review alone, never by the review loop or a gate', () => {
    const root = join(import.meta.dir, '..')
    const readers = execFileSync('git', ['grep', '-l', 'decideVibeReviewScope', '--', '*.ts'], {
      cwd: root,
      encoding: 'utf8'
    })
      .split('\n')
      .filter((path) => path !== '' && !path.endsWith('.test.ts'))
      .sort()
    expect(readers).toEqual(['loops/dev-review/run-control/vibe-review.ts', 'tools/review-gate.ts'])
  })
})
