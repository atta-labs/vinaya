'use client'

import { cn, colorHex, Text } from '@vinaya/ui'
import { Check, GitMerge, GitPullRequestDraft } from 'lucide-react'
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react'
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import type { LoopKind } from './loop-page/loop-kind'
import { INF, lerp, type Pt, rgb, STRANDS, sampleStrand } from './menu-previews'

/* The two review loops, each drawn on its own: the hero's infinity with what goes in on its left and what comes out
   on its right. A particle of light leaves the input, joins the loop and lights it as it races round, leaves again as a
   particle to the output, and the loop goes dark again; after a rest (CYCLE, below) it plays again. The Harness menu's
   preview shows one beside each loop's row. */

// Room either side of the infinity, and a little above and below for the glow. A loop page's mark keeps a wide margin
// round its loop; a drawn loop's margin is only the line in from its input and the line out to its output, short so the
// input and the output sit close to the loop.
const MARK_SIDE = 84
const DIAGRAM_SIDE = 44
const PAD = 16
const MARK_W = INF.w + 2 * MARK_SIDE // 614
const DIAGRAM_W = INF.w + 2 * DIAGRAM_SIDE // 534
const H = INF.h + 2 * PAD // 208
/** The drawing's margin either side, and its whole width: a mark's when it plays alone, a drawn loop's otherwise. */
const sideOf = (solo: boolean) => (solo ? MARK_SIDE : DIAGRAM_SIDE)
const widthOf = (solo: boolean) => (solo ? MARK_W : DIAGRAM_W)

// The hero's three strands, spread further apart: at menu size the hero's own spread would merge them into one line.
const SPREAD = [
  [1, 1],
  [0.965, 0.9],
  [1.035, 1.1]
] as const
const CARD_STRANDS = STRANDS.map((cfg, i) => ({ ...cfg, a: SPREAD[i]?.[0] ?? cfg.a, ys: SPREAD[i]?.[1] ?? cfg.ys }))

/* One loop's run: the line in, the rounds, the line out. The packet joins at the hero's pace (`startSpeed`, turns a
   second), speeds up to `topSpeed` over its first round, holds it, and over its last round slows to `endSpeed`, its
   speed changing by the same factor every stretch of strand, so it spends longest where it is slowest. At the hero's
   pace the packet has its bright tail (`tail`) and behind it a longer, fainter mark (`soft`); both stretch a little
   with its speed and draw back as it slows. It goes round twice, never much faster than it came in: soft, like the
   loop pages' own marks. */
const FLOW = {
  enter: 0.5,
  rounds: 2,
  startSpeed: 1,
  topSpeed: 1.4,
  endSpeed: 0.35,
  exit: 0.5,
  tail: 0.12,
  soft: 0.34,
  packets: 1
}
// a loop played alone runs at this fraction of the menu's pace, once
const SOLO_PACE = 0.32
/** a loop played alone: its rounds, and its top speed (turns a second, before SOLO_PACE) */
const SOLO = { rounds: 2, topSpeed: 2.5 } as const
// a mark shown running for good goes at this fraction of the solo pace: slow, like the hero's
const FOREVER_PACE = 0.55
// seconds a built loop with a life takes to dissipate once its life is over
const DISSIPATE = 2
/* How it dissipates: its line breaks into a speck at every `every`th point of each strand, `size` screen pixels across
   and at most `bright`; the line itself is gone by `line` of the way through. Each speck drifts up to `drift` drawing
   units outward from the loop's centre, a little upward (`rise`), slowing as it goes. */
const DUST = { every: 3, size: 0.9, bright: 0.9, line: 0.3, drift: 70, rise: 18 } as const
type Side = 'left' | 'right'
// above this speed (turns a second) the lobes blur into one, and both names stay lit
const BLUR_SPEED = 3

// one round whose speed goes from `from` to `to` by a constant factor per turn: how long it takes
const rampTime = (from: number, to: number) => (from === to ? 1 / from : (1 / from - 1 / to) / Math.log(to / from))
// how far into that round (turns) the packet is `t` seconds in, and its speed there
function rampAt(t: number, from: number, to: number) {
  if (from === to) return { run: from * t, speed: from }
  const L = Math.log(to / from)
  const run = -Math.log(1 - t * from * L) / L
  return { run, speed: from * Math.exp(L * run) }
}

/** The loop's timings: the speed-up round, the cruise, the slow-down round, and the whole. */
function timings(span: number, vt: number = FLOW.topSpeed) {
  const { startSpeed: v1, endSpeed: ve } = FLOW
  const up = rampTime(v1, vt)
  const cruise = (span - 2) / vt
  const down = rampTime(vt, ve)
  return { up, cruise, down, loop: up + cruise + down, vt }
}

/** How far the packet has run (turns) `tau` seconds after joining the loop, and how fast it is going then. */
function motionAt(tau: number, span: number, t: ReturnType<typeof timings>) {
  const { startSpeed: v1, endSpeed: ve } = FLOW
  const vt = t.vt
  if (tau <= 0) return { run: 0, speed: v1 }
  if (tau < t.up) return rampAt(tau, v1, vt)
  if (tau < t.up + t.cruise) return { run: 1 + vt * (tau - t.up), speed: vt }
  if (tau < t.loop) {
    const m = rampAt(tau - t.up - t.cruise, vt, ve)
    return { run: span - 1 + m.run, speed: m.speed }
  }
  return { run: span + ve * (tau - t.loop), speed: ve }
}

/* One turn of a loop: its input lit, the run, its output lit, and again.
   `lead` is how long the input is lit before its line leaves, `rest` how long the output stays lit before the next
   turn. */
const CYCLE = { lead: 0.6, rest: 1.6 }

const fract = (x: number) => x - Math.floor(x)

/** A line between two points, leaving and arriving level, sampled with its length run normalised to `u`. */
function bezier(a: { x: number; y: number }, b: { x: number; y: number }, n = 80): Pt[] {
  const k = (b.x - a.x) * 0.55
  const pts: (Pt & { len: number })[] = []
  let len = 0
  for (let i = 0; i <= n; i++) {
    const s = i / n
    const m = 1 - s
    const x = m ** 3 * a.x + 3 * m * m * s * (a.x + k) + 3 * m * s * s * (b.x - k) + s ** 3 * b.x
    const y = m ** 3 * a.y + 3 * m * m * s * a.y + 3 * m * s * s * b.y + s ** 3 * b.y
    const prev = pts[i - 1]
    if (prev) len += Math.hypot(x - prev.x, y - prev.y)
    pts.push({ x, y, len, u: 0 })
  }
  for (const p of pts) p.u = p.len / len
  return pts
}

/** A curve from `a` to `b` leaving along `ta` and arriving along `tb`, sampled with its length run normalised to `u`. */
function hermite(a: Pt, ta: { x: number; y: number }, b: Pt, tb: { x: number; y: number }, n = 80): Pt[] {
  const pts: (Pt & { len: number })[] = []
  let len = 0
  for (let i = 0; i <= n; i++) {
    const s = i / n
    const h00 = 2 * s ** 3 - 3 * s * s + 1
    const h10 = s ** 3 - 2 * s * s + s
    const h01 = -2 * s ** 3 + 3 * s * s
    const h11 = s ** 3 - s * s
    const x = h00 * a.x + h10 * ta.x + h01 * b.x + h11 * tb.x
    const y = h00 * a.y + h10 * ta.y + h01 * b.y + h11 * tb.y
    const prev = pts[i - 1]
    if (prev) len += Math.hypot(x - prev.x, y - prev.y)
    pts.push({ x, y, len, u: 0 })
  }
  for (const p of pts) p.u = p.len / len
  return pts
}

const pathLength = (pts: Pt[]) =>
  pts.reduce((sum, p, i) => {
    const prev = pts[i - 1]
    return prev ? sum + Math.hypot(p.x - prev.x, p.y - prev.y) : sum
  }, 0)

function geometry(solo = false, arrive: Side | false = false) {
  const SIDE = sideOf(solo)
  const W = widthOf(solo)
  // In the menu the light runs the loop the other way round from the mark's, so the particle bringing the work can
  // come down onto the left lobe from its top, already running the loop's way, and leave the right lobe from its foot
  // the same goes for a mark that an arriving particle builds: it comes down from the top left onto its left lobe's crown
  const turn = (pts: Pt[]) => (solo && !arrive ? pts : pts.map((p) => ({ ...p, u: 1 - p.u })).reverse())
  const strands = CARD_STRANDS.map((cfg) => turn(sampleStrand(cfg).map((p) => ({ ...p, x: p.x + SIDE, y: p.y + PAD }))))
  const main = strands[0] ?? []
  const mid = SIDE + INF.w / 2
  // Alone, the work joins the left lobe at its foot and leaves the right lobe from its crown; in the menu it joins
  // the left lobe at its crown and leaves the right lobe from its foot. Either way both run the loop's way there.
  const foot = main.reduce((best, p) => (p.x < mid && p.y > best.y ? p : best), { x: 0, y: -1, u: 0 })
  const crown = main.reduce((best, p) => (p.x > mid && p.y < best.y ? p : best), { x: 0, y: H + 1, u: 0 })
  const leftCrown = main.reduce((best, p, i) => (p.x < mid && p.y < (main[best]?.y ?? H + 1) ? i : best), -1)
  // in the menu the particle comes down onto the left lobe from above: it joins it just past its crown, where the
  // loop runs down towards the crossing, about 35° below level, and joins it running that way
  const join = main.findIndex((p, i) => {
    const q = main[i + 1]
    return i > leftCrown && q !== undefined && Math.atan2(q.y - p.y, q.x - p.x) >= 0.6
  })
  const joinAt = main[join] ?? (main[0] as Pt)
  const joinNext = main[join + 1] ?? joinAt
  const rightFoot = main.reduce((best, p) => (p.x > mid && p.y > best.y ? p : best), { x: 0, y: -1, u: 0 })
  // a mark that an arriving particle builds is joined on its left lobe's crown, where the particle comes down onto it
  // from above, running its way there (leftward)
  const crownLeft = main[leftCrown] ?? foot
  // a mark built by a particle from the right is joined on its right lobe's crown instead, from above on that side
  const entry = solo ? (arrive === 'left' ? crownLeft : arrive === 'right' ? crown : foot) : joinAt
  const exit = solo ? crown : rightFoot
  // in the menu it rises from the input, arcs over and comes down onto the loop, arriving along the loop's own way
  const from = { x: 0, y: H / 2, u: 0 }
  const reach = Math.hypot(entry.x - from.x, entry.y - from.y)
  const along = Math.hypot(joinNext.x - joinAt.x, joinNext.y - joinAt.y) || 1
  const into = solo
    ? bezier(from, entry)
    : hermite(from, { x: reach * 0.7, y: -reach * 1.1 }, entry, {
        x: ((joinNext.x - joinAt.x) / along) * reach * 1.2,
        y: ((joinNext.y - joinAt.y) / along) * reach * 1.2
      })
  const out = bezier(exit, { x: W, y: H / 2 })
  // the particle meets the loop at the packet's own speed and leaves it at the packet's own speed, so the two are one
  // light: in, it speeds up evenly from the input to the loop's starting pace; out, it slows evenly from the loop's
  // last pace to a stop at the output. How long each takes follows from the lengths.
  const loopLength = pathLength(main)
  const inLength = pathLength(into)
  const outLength = pathLength(out)
  const enter = solo ? FLOW.enter : (2 * inLength) / (loopLength * FLOW.startSpeed)
  const leave = solo ? FLOW.exit : (2 * outLength) / (loopLength * FLOW.endSpeed)
  // alone, the packet does not leave: it runs its rounds and comes to rest on the crossing, the loop's very centre
  // (the strand crosses itself at u = 0 and u = 0.5), at the first one ahead of where it would have left
  const toCrossing = (0.5 - (fract(exit.u) % 0.5)) % 0.5
  // alone, it goes round only a couple of times and never races: a mark, not the menu's show
  const span = (solo ? SOLO.rounds : FLOW.rounds) + fract(exit.u - entry.u) + (solo ? toCrossing : 0)
  const pace = timings(span, solo ? SOLO.topSpeed : FLOW.topSpeed)
  const loop = pace.loop
  const run = enter + loop + leave
  const period = CYCLE.lead + run + CYCLE.rest
  // how far the packet runs from the left lobe's foot to the crossing, where it first changes lobe; it changes
  // again every half round after that (the strand crosses itself at u = 0 and u = 0.5)
  const firstCross = (1 - entry.u) % 0.5
  return {
    strands,
    into,
    out,
    uIn: entry.u,
    span,
    loop,
    pace,
    run,
    period,
    firstCross,
    // which lobe the light starts in: 0 the maker's (left), 1 the judge's (right)
    startLobe: entry.x > mid ? 1 : 0,
    enter,
    leave,
    loopLength,
    inLength,
    outLength
  }
}

function readRamp(names: readonly [string, string]) {
  const css = getComputedStyle(document.documentElement)
  return names.map((name) => rgb(colorHex(css.getPropertyValue(name).trim())))
}

function LoopFlow({
  ramp: names,
  ins,
  outs,
  roles,
  onOut,
  solo = false,
  delay = 0,
  from = 'left',
  forever = false,
  life,
  onGone
}: {
  ramp: readonly [string, string]
  /** built by an arriving particle: seconds it runs once built before it dissipates; without it, it runs for good */
  life?: number
  /** told when a loop with a `life` has dissipated */
  onGone?: () => void
  /** plays by itself, once, at a gentler pace and with no lines in or out: a loop shown on its own */
  solo?: boolean
  /** alone: seconds it waits, drawn but still, before its run starts */
  delay?: number
  /** alone, built by an arriving particle: the side it comes from, which picks the lobe it lands on */
  from?: Side
  /** alone: runs on for good, slowly, like the hero's infinity, already running when it is first shown */
  forever?: boolean
  /** what lights while the input holds the work, and while the output does */
  ins: RefObject<HTMLSpanElement | null>[]
  outs: RefObject<HTMLSpanElement | null>[]
  /** the maker's name under the left lobe and the judge's under the right: both half lit while the loop races,
   * then each fully lit while the slowing packet runs its lobe */
  roles: readonly [RefObject<HTMLSpanElement | null>, RefObject<HTMLSpanElement | null>]
  /** told when the output lights or goes out, for the parts of it that animate */
  onOut: (lit: boolean) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const isPresent = useIsPresent()
  const reduced = useReducedMotion()
  useEffect(() => {
    if (!isPresent) return
    const el = canvas.current
    const ctx = el?.getContext('2d')
    if (!el || !ctx) return
    const W = widthOf(solo)
    const dpr = window.devicePixelRatio || 1
    // drawn at the size it is shown, so line widths are screen pixels and stay crisp however small the card is
    let scale = 1
    const fit = () => {
      scale = Math.max(1, el.clientWidth) / W
      el.width = Math.round(W * scale * dpr)
      el.height = Math.round(H * scale * dpr)
    }
    fit()
    // a resize clears the canvas: a still drawing is drawn again, a running one on its next frame
    const resize = new ResizeObserver(() => {
      fit()
      if (reduced) draw(0)
    })
    resize.observe(el)
    // a loop that an arriving particle builds (LoopArrival): drawn only where its packet has run
    const build = solo && delay > 0
    const g = geometry(solo, build ? from : false)
    // a loop that never lets its light go: one an arriving particle built, or one shown running for good
    const runs = build || (solo && forever)
    let ramp = readRamp(names)
    // the scheme toggle rewrites the theme: read the ramp again
    const observer = new MutationObserver(() => {
      ramp = readRamp(names)
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] })
    // left to right, the first colour into the second
    const color = (x: number, alpha: number) => {
      const [a = [0, 0, 0], b = [0, 0, 0]] = ramp
      const v = lerp(a, b, Math.min(1, Math.max(0, x / W)))
      return `rgb(${v.map(Math.round).join(' ')} / ${alpha.toFixed(3)})`
    }
    const segment = (p: Pt, q: Pt, I: number, width: number, alpha: number) => {
      const a = Math.min(1, I * alpha)
      if (a <= 0.003) return
      ctx.beginPath()
      ctx.moveTo(p.x, p.y)
      ctx.lineTo(q.x, q.y)
      if (I > 0.4) {
        ctx.lineWidth = (width * 0.6 + 1.6) / scale
        ctx.strokeStyle = color(p.x, a * 0.14)
        ctx.stroke()
      }
      ctx.lineWidth = (width * 0.6) / scale
      ctx.strokeStyle = color(p.x, a)
      ctx.stroke()
    }
    // the particle on a path no line is drawn for: its head at `head` (0–1 along the path, `length` long), and behind
    // it the loop packet's own trail, a bright tail and a softer mark, the same length in pixels, so the light looks
    // the same off the loop as on it
    const particle = (pts: Pt[], length: number, head: number, fade: number) => {
      if (fade <= 0) return
      const tail = FLOW.tail * g.loopLength
      const soft = FLOW.soft * g.loopLength
      for (let i = 0; i < pts.length - 1; i++) {
        const p = pts[i] as Pt
        const q = pts[i + 1] as Pt
        const behind = (head - p.u) * length
        if (behind < 0 || behind > soft) continue
        const m = 1 - behind / soft
        const r = behind < tail ? 1 - behind / tail : 0
        segment(p, q, (m * m * 0.22 + r * r * r * 1.1) * 1.6 * fade, STRANDS[0]?.width ?? 1.4, 1)
      }
    }
    let lit: [boolean, boolean] | null = null
    const light = (inLit: boolean, outLit: boolean) => {
      if (lit?.[0] === inLit && lit[1] === outLit) return
      lit = [inLit, outLit]
      for (const r of ins) if (r.current) r.current.dataset.lit = String(inLit)
      for (const r of outs) if (r.current) r.current.dataset.lit = String(outLit)
      onOut(outLit)
    }
    let marked = ''
    const mark = (maker: number, judge: number) => {
      const key = `${maker}${judge}`
      if (key === marked) return
      marked = key
      if (roles[0].current) roles[0].current.dataset.round = String(maker)
      if (roles[1].current) roles[1].current.dataset.round = String(judge)
    }
    // the output keeps the work until the next turn's input lights
    const holdEnd = g.run + CYCLE.rest
    const draw = (c: number) => {
      ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0)
      ctx.clearRect(0, 0, W, H)
      ctx.lineCap = 'round'
      const tau = c - g.enter // time since the particle reached the loop
      // built by an arriving particle, the loop never lets its light go: it runs on like the hero's infinity
      const outT = runs ? -1 : tau - g.loop // time since the loop let it go
      // the loop's own glow: up as the line arrives, down as it leaves
      const glow = reduced ? 0.5 : tau < 0 ? 0 : outT < 0 ? Math.min(1, tau / 0.25) : Math.max(0, 1 - outT / 0.45)
      // alone, the loop stays drawn before and after its run, as the mark it is
      const energy = glow
      // in: a particle leaves the input and speeds up into the loop; past it, its trail runs on into the loop at the
      // loop's pace, where the packet takes it over
      const inHead = c < 0 ? -1 : c < g.enter ? (c / g.enter) ** 2 : 1 + (tau * 2) / g.enter
      // alone, the loop has no input or output on either side for a particle to come from or go to
      if (!solo) particle(g.into, g.inLength, inHead, reduced || c < 0 ? 0 : 1)
      // out: the packet runs off the loop as the particle, which slows down into the output and fades there
      const x = outT / g.leave
      const outHead = x < 0 ? -1 : x < 1 ? 1 - (1 - x) ** 2 : 1
      if (!solo)
        particle(
          g.out,
          g.outLength,
          outHead,
          reduced || x < 0 ? 0 : x < 1 ? 1 : Math.max(0, 1 - (outT - g.leave) / 0.4)
        )
      // the rounds: one packet runs the loop, a bright tail and a softer mark left behind it on the strand
      // alone, the packet stops where its run ends, on the crossing, and its light dies there over a second and a half
      const { run, speed } = runs
        ? { run: Math.max(0, tau) * FLOW.startSpeed, speed: FLOW.startSpeed }
        : motionAt(solo ? Math.min(tau, g.loop) : tau, g.span, g.pace)
      const settle = solo && outT > 0 ? Math.max(0, 1 - outT / 1.5) : 1
      // in the menu, the packet's trail drains off the loop after it at the loop's last pace before the race stops
      const racing = !reduced && tau >= 0 && (solo ? settle > 0 : outT < FLOW.soft / FLOW.endSpeed)
      // the trail stretches with the speed: at full speed it wraps the whole loop
      const stretch = Math.max(1, speed / FLOW.startSpeed)
      const soft = Math.min(0.98, FLOW.soft * stretch)
      const tail = Math.min(0.5, FLOW.tail * stretch)
      // the loop is one line when the light arrives, and its other two strands split off it as the light races its
      // second round; in the menu they close back into one as the light leaves. The mark on its own is always three
      const ease = (t: number) => {
        const k = Math.min(1, Math.max(0, t))
        return k * k * (3 - 2 * k)
      }
      const spread = solo && !build ? 1 : tau < 0 ? 0 : outT < 0 || solo ? ease((run - 1) / 0.8) : glow
      const main = g.strands[0] ?? []
      CARD_STRANDS.forEach((cfg, si) => {
        const own = g.strands[si] ?? []
        const split = si === 0 ? 1 : spread
        if (split <= 0) return
        const pts =
          split >= 1
            ? own
            : own.map((p, i) => {
                const m = main[i] ?? p
                return { x: m.x + (p.x - m.x) * split, y: m.y + (p.y - m.y) * split, u: p.u }
              })
        const phase = cfg.phase * split
        for (let i = 0; i < pts.length - 1; i++) {
          const p = pts[i] as Pt
          const q = pts[i + 1] as Pt
          // alone, the loop rests lit: not bright, never off. Built by an arriving particle, it is lit only where the
          // packet has already run, so its first round draws the loop
          const reached = tau >= 0 && (run >= 1 || fract(g.uIn + run - phase - p.u) <= run) ? 1 : 0
          const drawn = !build || reached ? 1 : 0
          // in the menu the loop rests faint, and the arriving light lights it as it goes: on its first round only
          // where it has already run
          let I = solo ? 0.3 * drawn : 0.05 + 0.1 * energy * reached
          if (build) {
            // the line the light draws fades a little the further behind it, down to the loop's dim rest, and its
            // first stretch comes in softly rather than starting on a hard end
            const behind = fract(g.uIn + run - phase - p.u)
            const start = Math.min(1, Math.max(0, (run - behind) / 0.15))
            I = reached * start * (0.12 + 0.18 * Math.exp(-behind / 0.5))
          }
          if (racing) {
            // running on, the loop carries the hero's three packets a third of a round apart: the two after the first
            // light up once the first has drawn the whole loop
            const packets = runs ? 3 : FLOW.packets
            for (let k = 0; k < packets; k++) {
              const travelled = run - k / packets
              if (travelled <= 0) continue
              const behind = fract(g.uIn + travelled - phase - p.u)
              if (behind > soft || behind > travelled) continue
              // the first packet leaves by the line out; the part of its trail already gone is gone
              if (k === 0 && !runs && behind < run - g.span) continue
              const weight = k === 0 ? 1 : build ? ease(run - 1) : runs ? 1 : energy
              const m = 1 - behind / soft
              I += m * m * 0.22 * weight * settle
              if (behind > tail) continue
              const r = 1 - behind / tail
              I += r * r * r * 1.1 * weight * settle
            }
          }
          segment(p, q, I, cfg.width, cfg.alpha * split)
        }
      })
      if (reduced) light(true, true)
      else light(c >= -CYCLE.lead && c < g.enter + 0.15, x >= 0.95 && c < holdEnd)
      // whose turn it is: while the loop races, both at once; as it slows, the packet's lobe, starting in the
      // maker's and changing at each crossing
      if (reduced || tau < 0 || outT >= 0) mark(0, 0)
      else if (speed > BLUR_SPEED) mark(1, 1)
      else {
        const lobe = (run < g.firstCross ? 0 : Math.floor((run - g.firstCross) / 0.5) + 1) + g.startLobe
        mark(lobe % 2 === 0 ? 2 : 0, lobe % 2 === 1 ? 2 : 0)
      }
    }
    // a built loop's dust: specks along its strands, each sent off outward from the loop's centre, a little at random
    const centre = { x: sideOf(solo) + INF.w / 2, y: H / 2 }
    const dust =
      build && life !== undefined
        ? g.strands.flatMap((pts) =>
            pts
              .filter((_, i) => i % DUST.every === 0)
              .map((p) => {
                const dx = p.x - centre.x
                const dy = p.y - centre.y
                const len = Math.hypot(dx, dy) || 1
                const push = DUST.drift * (0.4 + Math.random() * 0.6)
                const turn = (Math.random() - 0.5) * 1.2
                const ux = dx / len
                const uy = dy / len
                return {
                  p,
                  vx: (ux * Math.cos(turn) - uy * Math.sin(turn)) * push,
                  vy: (ux * Math.sin(turn) + uy * Math.cos(turn)) * push - DUST.rise * Math.random(),
                  shine: 0.5 + Math.random() * 0.5
                }
              })
          )
        : []
    // `k` (0–1) through the dissipation: the specks leave the line, slowing as they go, and go out
    const scatter = (k: number) => {
      const out = 1 - (1 - k) ** 2
      const fade = (1 - k) ** 1.4
      for (const d of dust) {
        const x = d.p.x + d.vx * out
        const y = d.p.y + d.vy * out
        ctx.beginPath()
        ctx.arc(x, y, (DUST.size * (1 - k * 0.5)) / scale, 0, Math.PI * 2)
        ctx.fillStyle = color(x, DUST.bright * d.shine * fade)
        ctx.fill()
      }
    }
    // its first turn starts after its input's lead
    const start = CYCLE.lead
    if (reduced) {
      draw(0)
      return () => {
        observer.disconnect()
        resize.disconnect()
      }
    }
    const t0 = performance.now() / 1000
    let raf = 0
    // alone, it plays once at a gentler pace and then rests, the loop left faintly drawn
    const end = CYCLE.lead + g.run + CYCLE.rest
    const tick = () => {
      if (solo) {
        const since = performance.now() / 1000 - t0 - delay
        // built by an arriving particle, the packet joins the loop the moment the particle reaches it
        const c = build
          ? since < 0
            ? FLOW.enter - 0.001
            : since * SOLO_PACE + FLOW.enter
          : forever
            ? // already a round in when it is first shown, so all three packets are on the loop
              Math.max(0, since) * SOLO_PACE * FOREVER_PACE + FLOW.enter + 1 / FLOW.startSpeed
            : // alone there is no input particle to wait for: it starts where the packet reaches the loop
              Math.max(0, since) * SOLO_PACE + FLOW.enter
        // a built loop with a life dissipates when it is over: its line breaks into dust, which drifts off and goes out
        const gone = build && life !== undefined ? Math.max(0, (since - life) / DISSIPATE) : 0
        ctx.globalAlpha = Math.max(0, 1 - gone / DUST.line)
        draw(c)
        ctx.globalAlpha = 1
        if (gone > 0) scatter(Math.min(1, gone))
        if (gone >= 1) {
          onGone?.()
          return
        }
        if (runs || c < end) raf = requestAnimationFrame(tick)
        return
      }
      const t = performance.now() / 1000 - t0
      // this loop's own clock, from its input's lead (−lead) round to the next one; before its first turn it is idle
      draw(
        t < start - CYCLE.lead
          ? Number.NEGATIVE_INFINITY
          : fract((t - start + CYCLE.lead) / g.period) * g.period - CYCLE.lead
      )
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      resize.disconnect()
    }
  }, [isPresent, reduced, names, ins, outs, roles, onOut, solo, delay, from, forever, life, onGone])
  // the canvas keeps the drawing's own shape: a mark's MARK_W × H, a drawn loop's DIAGRAM_W × H
  return <canvas ref={canvas} className={cn('block h-auto w-full', solo ? 'aspect-[614/208]' : 'aspect-[534/208]')} />
}

/* What goes in and what comes out, drawn as small pictures of the thing itself, each in its own colour. Each sits
   in a `group` whose `data-lit` the loop sets: unlit it keeps its colour, more transparent; lit it brightens and takes
   a soft halo. */

type Accent = 'ring' | 'success' | 'chart'

// written out whole so Tailwind sees each class
const TONE: Record<Accent, string> = {
  ring: 'border-ring/40 group-data-[lit=true]:border-ring group-data-[lit=true]:bg-ring/10 group-data-[lit=true]:ring-2 group-data-[lit=true]:ring-ring/25',
  success:
    'border-success/40 group-data-[lit=true]:border-success group-data-[lit=true]:bg-success/10 group-data-[lit=true]:ring-2 group-data-[lit=true]:ring-success/25',
  chart:
    'border-border group-data-[lit=true]:border-chart-5 group-data-[lit=true]:bg-chart-5/10 group-data-[lit=true]:ring-2 group-data-[lit=true]:ring-chart-5/25'
}
const LABEL: Record<Accent, string> = {
  ring: 'text-ring-ink opacity-55 data-[lit=true]:opacity-100',
  success: 'text-success/55 data-[lit=true]:text-success',
  // the PR is a grey draft until it merges
  chart: 'text-muted-foreground data-[lit=true]:text-chart-5'
}
const FADE =
  'transition-[opacity,color,border-color,background-color,box-shadow] duration-500 motion-reduce:transition-none'
// a role's name: quiet; half lit while the loop races; fully lit while the slowing packet runs its lobe
const ROLE =
  'text-muted-foreground data-[round=1]:text-foreground/75 data-[round=2]:text-foreground transition-colors duration-200 motion-reduce:transition-none'
const SHEET = `relative flex w-12 flex-col rounded-sm border bg-background opacity-55 group-data-[lit=true]:opacity-100 ${FADE}`
const BAR = 'h-0.5 rounded-full bg-muted-foreground/50'

function DocArt() {
  return (
    <span className={`${SHEET} ${TONE.ring} h-15 gap-1.5 p-2`}>
      <span className='h-0.5 w-3/5 rounded-full bg-foreground' />
      <span className={`${BAR} w-full`} />
      <span className={`${BAR} w-5/6`} />
      <span className={`${BAR} w-full`} />
      <span className={`${BAR} w-2/3`} />
    </span>
  )
}

// a check that springs onto the output's top right corner when the work arrives there
function Tick({ lit, tone }: { lit: boolean; tone: 'success' | 'chart' }) {
  const reduced = useReducedMotion()
  return (
    <AnimatePresence>
      {lit && (
        <motion.span
          initial={reduced ? false : { scale: 0, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={reduced ? { opacity: 0 } : { scale: 0, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 520, damping: 22, delay: reduced ? 0 : 0.15 }}
          className={`absolute -top-1.5 -right-1.5 grid size-3.5 place-items-center rounded-full text-background ${tone === 'success' ? 'bg-success' : 'bg-chart-5'}`}
        >
          <Check className='size-2.5' strokeWidth={3.5} />
        </motion.span>
      )}
    </AnimatePresence>
  )
}

function TasksArt({ lit }: { lit: boolean }) {
  return (
    <span className={`${SHEET} ${TONE.success} h-15 justify-around divide-y divide-border px-1.5`}>
      {['w-full', 'w-4/5', 'w-11/12', 'w-3/5'].map((w) => (
        <span key={w} className='flex flex-1 items-center gap-0.5'>
          <span className='size-1 shrink-0 rounded-full bg-success' />
          <span className={`${BAR} ${w}`} />
        </span>
      ))}
      <Tick lit={lit} tone='success' />
    </span>
  )
}

function TaskArt() {
  return (
    <span className={`${SHEET} ${TONE.ring} h-15 gap-1.5 p-2`}>
      <span className='flex items-center gap-1'>
        <span className='size-1.5 shrink-0 rounded-full border border-ring' />
        <span className='h-0.5 w-full rounded-full bg-foreground' />
      </span>
      <span className={`${BAR} w-full`} />
      <span className={`${BAR} w-5/6`} />
      <span className={`${BAR} w-2/3`} />
    </span>
  )
}

// the PR: a grey draft while the loop works, purple and merged when the work arrives
function PrArt({ lit }: { lit: boolean }) {
  const reduced = useReducedMotion()
  return (
    <span
      className={`${SHEET} ${TONE.chart} h-15 items-center justify-center text-muted-foreground group-data-[lit=true]:text-chart-5`}
    >
      <AnimatePresence mode='popLayout' initial={false}>
        <motion.span
          key={lit ? 'merged' : 'draft'}
          initial={reduced ? false : { scale: 0.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={reduced ? { opacity: 0 } : { scale: 0.6, opacity: 0 }}
          transition={{ duration: reduced ? 0 : 0.3, ease: 'easeOut' }}
        >
          {lit ? <GitMerge className='size-5' /> : <GitPullRequestDraft className='size-5' />}
        </motion.span>
      </AnimatePresence>
      <Tick lit={lit} tone='chart' />
    </span>
  )
}

type LoopProps = {
  ramp: readonly [string, string]
  input: ReactNode
  inputLabel: string
  inputAccent: Accent
  output: (lit: boolean) => ReactNode
  outputLabel: string
  outputAccent: Accent
  makes: string
  judges: string
}

/** A loop drawn: what goes in, the infinity, what comes out, and under them who stands at each lobe. */
function LoopDiagram({
  ramp,
  input,
  inputLabel,
  inputAccent,
  output,
  outputLabel,
  outputAccent,
  makes,
  judges
}: LoopProps) {
  const inArt = useRef<HTMLSpanElement>(null)
  const inName = useRef<HTMLSpanElement>(null)
  const outArt = useRef<HTMLSpanElement>(null)
  const outName = useRef<HTMLSpanElement>(null)
  // stable lists, so the loop's effect does not restart on a render
  const ins = useRef([inArt, inName]).current
  const outs = useRef([outArt, outName]).current
  const [outLit, setOutLit] = useState(false)
  const maker = useRef<HTMLSpanElement>(null)
  const judge = useRef<HTMLSpanElement>(null)
  const roles = useRef([maker, judge] as const).current
  const art = 'group flex items-center justify-center'
  return (
    <span aria-hidden='true' className='grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1 gap-y-1'>
      <span ref={inArt} className={art}>
        {input}
      </span>
      <LoopFlow ramp={ramp} ins={ins} outs={outs} roles={roles} onOut={setOutLit} />
      <span ref={outArt} className={art}>
        {output(outLit)}
      </span>
      <span ref={inName} className={`flex h-5 items-center justify-center ${LABEL[inputAccent]} ${FADE}`}>
        <Text as='span' size='xs' weight='medium' leading='none'>
          {inputLabel}
        </Text>
      </span>
      <span className='grid h-5 grid-cols-2 items-center whitespace-nowrap text-center'>
        <span ref={maker} className={cn(ROLE, 'flex justify-center')}>
          <Text as='span' size='xs' leading='none'>
            {makes}
          </Text>
        </span>
        <span ref={judge} className={cn(ROLE, 'flex justify-center')}>
          <Text as='span' size='xs' leading='none'>
            {judges}
          </Text>
        </span>
      </span>
      <span ref={outName} className={`flex h-5 items-center justify-center ${LABEL[outputAccent]} ${FADE}`}>
        <Text as='span' size='xs' weight='medium' leading='none'>
          {outputLabel}
        </Text>
      </span>
    </span>
  )
}

const PLAN_RAMP = ['--success', '--warning'] as const
const DEV_RAMP = ['--ring', '--destructive'] as const

/** The two review loops: what goes in, who makes and who judges, what comes out, and their colours. The menu's previews
 * and the loop pages draw the same two. */
const LOOPS = {
  plan: {
    ramp: PLAN_RAMP,
    input: <DocArt />,
    inputLabel: 'Doc',
    inputAccent: 'ring',
    output: (lit: boolean) => <TasksArt lit={lit} />,
    outputLabel: 'Tasks',
    outputAccent: 'success',
    makes: 'Planner',
    judges: 'Reviewer'
  },
  dev: {
    ramp: DEV_RAMP,
    input: <TaskArt />,
    inputLabel: 'Task',
    inputAccent: 'ring',
    output: (lit: boolean) => <PrArt lit={lit} />,
    outputLabel: 'PR',
    outputAccent: 'chart',
    makes: 'Developer',
    judges: 'Reviewer'
  }
} as const satisfies Record<
  string,
  {
    ramp: readonly [string, string]
    input: ReactNode
    inputLabel: string
    inputAccent: Accent
    output: (lit: boolean) => ReactNode
    outputLabel: string
    outputAccent: Accent
    makes: string
    judges: string
  }
>

export type { LoopKind }

/** One loop drawn by itself, with no card around it: what goes in, the infinity, what comes out, who makes and who
 * judges. The Harness menu's preview panel shows it beside the loop's row. */
export function LoopPreview({ kind }: { kind: LoopKind }) {
  return <LoopDiagram {...LOOPS[kind]} />
}

const NO_OUT = () => {}

/* The loop's arrival: one particle of light comes onto the top of a lobe, a bright head with a tail that fades behind
   it. The moment it reaches the loop it becomes the loop's own packet, whose first round draws the loop. On a loop
   page it comes from a top corner of the screen, drawn on a canvas over the whole screen for that flight; out of the
   Engine it comes from the Engine's core, drawn on a canvas over the Engine's scene. Then it is gone.
   Each loop's particle comes its own way. The plan's, the idea still forming, comes from the left, wavering, and
   lands on the maker's lobe. The dev's, a task already decided, comes from the right in one straight, quicker
   dive and lands on the judge's lobe. `flight` is seconds to the loop, `wobble` how far it wavers, `trail` its tail. */
const ARRIVALS = {
  plan: { side: 'left', flight: 2.2, wobble: 1, trail: 0.16 },
  dev: { side: 'right', flight: 1.4, wobble: 0, trail: 0.24 }
} as const satisfies Record<LoopKind, { side: Side; flight: number; wobble: number; trail: number }>

function LoopArrival({
  kind,
  mark,
  source,
  ramp: names,
  onDone
}: {
  kind: LoopKind
  mark: RefObject<HTMLSpanElement | null>
  /** where the particle comes from: the centre of this element, its canvas covering the nearest positioned box round
   * them both. Without it, the particle comes from a top corner of the screen, its canvas covering the screen. */
  source?: RefObject<HTMLElement | null>
  ramp: readonly [string, string]
  onDone: () => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d')
    const box = mark.current
    if (!el || !ctx || !box) return
    const dpr = window.devicePixelRatio || 1
    // the canvas's own box is the frame the flight is drawn in; a scaled container shows it smaller on screen than its
    // own size, so screen positions are divided by `zoom` into the canvas's units
    const fw = el.clientWidth
    const fh = el.clientHeight
    el.width = Math.round(fw * dpr)
    el.height = Math.round(fh * dpr)
    const frame0 = el.getBoundingClientRect()
    const zoom = frame0.width / Math.max(1, fw)
    const local = (x: number, y: number) => ({ x: (x - frame0.left) / zoom, y: (y - frame0.top) / zoom })
    const [c0 = [0, 0, 0]] = readRamp(names)
    const ink = (a: number) => `rgb(${c0.map(Math.round).join(' ')} / ${a.toFixed(3)})`
    const ARRIVAL = ARRIVALS[kind]
    const right = ARRIVAL.side === 'right'
    // where it lands: the crown of the lobe on its side, in the canvas's units
    const rect = box.getBoundingClientRect()
    const scale = rect.width / MARK_W / zoom
    const foot = geometry(true, ARRIVAL.side).into.at(-1) ?? { x: MARK_SIDE, y: H / 2 }
    const to = { x: local(rect.left, rect.top).x + foot.x * scale, y: local(rect.left, rect.top).y + foot.y * scale }
    // it wavers as it goes: a wobble across its path that dies away as it nears the loop, so it lands true.
    // From a top corner it falls and levels out onto the lobe's crown: it never drops below it, so it stays clear of
    // the words under the loop. From an element it leaves that element's centre
    const origin = source?.current?.getBoundingClientRect()
    const from = origin
      ? local(origin.left + origin.width / 2, origin.top + origin.height / 2)
      : { x: right ? fw + 24 : -24, y: -24 }
    const c1 = { x: from.x + (to.x - from.x) * 0.35, y: from.y + (to.y - from.y) * 0.9 }
    // it lands level, running the loop's way at that crown: rightward on the left lobe, leftward on the right one
    const c2 = { x: to.x + (right ? 1 : -1) * fw * 0.12, y: to.y }
    const curve = (k: number) => {
      const m = 1 - k
      const a = m * m * m
      const b = 3 * m * m * k
      const c = 3 * m * k * k
      const d = k * k * k
      return { x: a * from.x + b * c1.x + c * c2.x + d * to.x, y: a * from.y + b * c1.y + c * c2.y + d * to.y }
    }
    const WOBBLE = { size: Math.min(46, fh * 0.05) * ARRIVAL.wobble, turns: 2.6 }
    const at = (k: number) => {
      const p = curve(k)
      const q = curve(Math.min(1, k + 0.002))
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1
      const sway = WOBBLE.size * Math.sin(k * Math.PI * 2 * WOBBLE.turns) * (1 - k) ** 1.6
      return { x: p.x - ((q.y - p.y) / len) * sway, y: p.y + ((q.x - p.x) / len) * sway }
    }
    // fast out of the edge, easing as it nears the loop, where it meets the packet's own pace on screen: so it does not
    // stop and restart, it carries on as the packet
    const g = geometry(true, ARRIVAL.side)
    const packet = FLOW.startSpeed * SOLO_PACE * pathLength(g.strands[0] ?? []) * scale
    let flown = 0
    for (let i = 1, prev = at(0); i <= 200; i++) {
      const next = at(i / 200)
      flown += Math.hypot(next.x - prev.x, next.y - prev.y)
      prev = next
    }
    const land = Math.min(2, Math.max(0, (packet * ARRIVAL.flight) / flown))
    // its last stretch of trail drains into the loop at that pace after it lands, as the packet carries on
    const drain = Math.min(0.6, ARRIVAL.trail / Math.max(land, 0.05))
    const ease = (x: number) => (x <= 1 ? (2 - land) * x + (land - 1) * x * x : 1 + land * (x - 1))
    const t0 = performance.now() / 1000
    let raf = 0
    const tick = () => {
      const x = Math.min(1 + drain, (performance.now() / 1000 - t0) / ARRIVAL.flight)
      // the path is on the loop, not the frame: it moves with the loop when the page scrolls under a canvas fixed to
      // the screen, so the particle always lands where the loop is drawn
      const now = box.getBoundingClientRect()
      const frame = el.getBoundingClientRect()
      const dx = (now.left - frame.left - (rect.left - frame0.left)) / zoom
      const dy = (now.top - frame.top - (rect.top - frame0.top)) / zoom
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, fw, fh)
      ctx.setTransform(dpr, 0, 0, dpr, dpr * dx, dpr * dy)
      ctx.lineCap = 'round'
      const head = ease(x)
      const steps = 28
      for (let i = 0; i < steps; i++) {
        const a = Math.max(0, head - (ARRIVAL.trail * (i + 1)) / steps)
        const b = Math.min(1, Math.max(0, head - (ARRIVAL.trail * i) / steps))
        // past the landing the trail is on the loop, which draws it from there
        if (a >= 1) continue
        const p = at(a)
        const q = at(b)
        const fade = (1 - i / steps) ** 2
        ctx.beginPath()
        ctx.moveTo(p.x, p.y)
        ctx.lineTo(q.x, q.y)
        // as thin as the loop's own line, so the two read as one
        ctx.lineWidth = 1.2 * fade + 0.5
        ctx.strokeStyle = ink(0.85 * fade)
        ctx.stroke()
      }
      // its bright head fades as it nears the loop, whose packet has none
      const shine = 1 - Math.min(1, Math.max(0, (x - 0.8) / 0.2))
      if (shine > 0) {
        const h = at(Math.min(1, head))
        ctx.beginPath()
        ctx.arc(h.x, h.y, 2 * shine, 0, Math.PI * 2)
        ctx.fillStyle = ink(shine)
        ctx.shadowColor = ink(0.9 * shine)
        ctx.shadowBlur = 10 * shine
        ctx.fill()
        ctx.shadowBlur = 0
      }
      if (x < 1 + drain) raf = requestAnimationFrame(tick)
      else onDone()
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [kind, mark, source, names, onDone])
  return (
    <canvas ref={canvas} className={cn('pointer-events-none inset-0 z-10 size-full', source ? 'absolute' : 'fixed')} />
  )
}

/** The box a mark is drawn in: a loop page's, over its name, or the full width of the box it is put in. */
const MARK_BOX = { page: 'block w-72 sm:w-96', fill: 'block w-full' } as const

/** The menu's loop by itself, with no lines in or out: a loop page's mark over its name, or one of the Engine's loops.
 * With `arrive`, one particle of light comes first (ARRIVALS), from a top corner of the screen or, with `source`, out of
 * that element, and reaching the loop draws it; the loop then runs on, for good or, with `life`, for that many seconds
 * before it dissipates and `onGone` is told. With `running`, it is shown already running, slowly, for good. */
export function LoopMark({
  kind,
  arrive = false,
  running = false,
  source,
  life,
  onGone,
  size = 'page'
}: {
  kind: LoopKind
  arrive?: boolean
  /** runs on for good, slowly, already running when shown */
  running?: boolean
  /** the element the arriving particle leaves; its canvas covers the nearest positioned box round it and the loop */
  source?: RefObject<HTMLElement | null>
  /** seconds the built loop runs before it dissipates */
  life?: number
  onGone?: () => void
  size?: keyof typeof MARK_BOX
}) {
  const maker = useRef<HTMLSpanElement>(null)
  const judge = useRef<HTMLSpanElement>(null)
  const none = useRef<RefObject<HTMLSpanElement | null>[]>([]).current
  const roles = useRef([maker, judge] as const).current
  const box = useRef<HTMLSpanElement>(null)
  const reduced = useReducedMotion()
  const coming = arrive && !reduced
  const [flying, setFlying] = useState(coming)
  const done = useRef(() => setFlying(false)).current
  const { ramp } = LOOPS[kind]
  return (
    <>
      <span ref={box} aria-hidden='true' className={MARK_BOX[size]}>
        <LoopFlow
          ramp={ramp}
          ins={none}
          outs={none}
          roles={roles}
          onOut={NO_OUT}
          solo
          delay={coming ? ARRIVALS[kind].flight : 0}
          from={ARRIVALS[kind].side}
          forever={running}
          life={life}
          onGone={onGone}
        />
      </span>
      {/* the particle flies outside the loop's own box: over the whole screen, or over the box round its source */}
      {flying && <LoopArrival kind={kind} mark={box} source={source} ramp={ramp} onDone={done} />}
    </>
  )
}
