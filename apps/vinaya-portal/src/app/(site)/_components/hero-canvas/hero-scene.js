import * as THREE from 'three'
import { clamp01, easeInOutCubic, lerp, smoothstep } from '@vinaya/ui'
import { buildFloaters } from '../canvas/floaters'
import { buildBrain, buildFeed } from './brain-model'
import { buildBlackHole, buildEnergyFlow, buildShield } from './cosmos'
import { buildIntelligence } from './intelligence'
import { LOOP_GLYPH } from './loop-glyph'
import { boltCharge, dressHarness } from './harness-metal'
import { buildField } from './field-3d'
import { buildHarness, heroColor, heroFabricAlpha, readToken } from './harness-model'
import { buildInfinityFlow } from './infinity-flow'
import { skyLink } from './sky-link'
import { buildPortal } from './portal-dive'
import { buildBeam } from './underworld-beam'

/**
 * Mount factory for the hero scene. The three canvas builders live alongside this file —
 * this file is the orchestration layer, a `.js` factory behind a dynamic `import()` so
 * `three` stays out of the SSR module graph (the `/life-cycle` precedent,
 * `.claude/skills/vinaya-architecture/SKILL.md`).
 *
 * DO NOT retune the timeline below: its relative rhythm is the design. The scene opens on
 * main and the bolts already in place, framed extremely close on main; one fast zoom out
 * (ZOOM_HOLD, ZOOM_DUR) lands on the resting frame, and the columns close OPEN_GAP after it.
 * With the outer ring switched off (RING) its two beats are skipped and everything after
 * them moves up.
 * Every `document`/`window`/`getComputedStyle` read lives inside `mountHeroScene`.
 */

/* The outer ring — its four bands deploying out of the bolts, and the electric arcs that strike
   across its gaps. Off, the harness is bolts, columns and main: the ring's parts are still built
   (harness-model.js `ring`), never shown, and the timeline skips their beats. */
const RING = false

/* ── the timeline. Build beats are seconds; everything else is scroll progress 0–1 ── */
const RING_BEATS = ['deploy', 'spark']
const RING_SPAN = 3.85 - 2.05 // from the ring's first beat to `clamp`, the beat after its last
const afterRing = (s) => (RING || s < 2.05 ? s : s - RING_SPAN)
/* the cold open: held extremely close on main for ZOOM_HOLD, then one fast zoom out over ZOOM_DUR to the
   resting distance. The start is as close as the frame allows while main stays whole and clear: its drawn
   circle keeps ZOOM_CLEAR px from the lockup, the top bar and the viewport's edges. */
const ZOOM_HOLD = 0.45
const ZOOM_DUR = 0.6
const ZOOM_CLEAR = 24
const OPEN_GAP = 0.25 // from the end of the zoom to the columns starting to close
/* the beats below are written against the old entrance (main opening, then the bolts rising), with the first
   beat after it at 2.05 s; OPEN_SHIFT moves them all up so that beat starts OPEN_GAP after the zoom lands */
const OPEN_SHIFT = 2.05 - (ZOOM_HOLD + ZOOM_DUR + OPEN_GAP)
const BUILD = [
  ['deploy', 2.05, 0.7],
  ['spark', 3.05, 0.45],
  ['clamp', 3.85, 0.4],
  ['grip', 4.3, 0.25],
  ['mainPulse', 4.52, 0.62],
  ['merge', 4.55, 0.12]
]
  .filter(([key]) => RING || !RING_BEATS.includes(key))
  .map(([key, start, dur]) => [key, afterRing(start) - OPEN_SHIFT, dur])
/* the legs land and the gripper bars grow out of them; then the current strikes across the gaps at
   once (`merge` ramps in 0.12 s, so it reads as a strike, not a fade) and the shock wave fires as
   soon as the current is visible */
const WAVE_T = afterRing(4.65) - OPEN_SHIFT
const FLOW_T = WAVE_T + 0.35 // the infinity leaves main just behind the shock wave's front
const FLASH_T = afterRing(5.27) - OPEN_SHIFT // the build flash trails the latch
/* the scene clock (and the field's step) runs INTRO_SPEED times the rate the beats above are written at
   until INTRO_END, the end of the build flash, then at real time, with no jump. Without the ring the
   intro plays at the speed it is written at; with it, 1.5 times faster, as it always has */
const INTRO_SPEED = RING ? 1.5 : 1
const INTRO_END = FLASH_T + 2.2
const TIP_FROM = 0.02
const TIP_TO = 0.72
const H1_FROM = 0.28
const H1_SPAN = 0.18 // line 1 completes…
const H1B_FROM = 0.47 // …before line 2 starts
const SUB_FROM = 0.68
const SUB_SPAN = 0.16
/* The end of the scene. Over the last stretch of the scroll the harness rises (a view offset, END_LIFT of the
   viewport height) as it finishes turning, so the buttons have room under it; the buttons fade in only once that
   rise is done, at the scene's final state. Never at the start, never mid-way. */
const LIFT_FROM = 0.55 // overlaps the end of the tip (TIP_TO), so the turn and the rise read as one move
const LIFT_TO = 0.9
const END_LIFT = 0.12
/* the brain stays between the subtitle and the buttons: once the subtitle starts coming in, the frame zooms out if
   the band between them is too small for the brain, then eases down as far as it takes to keep the brain's top this
   far under the subtitle's last line, on any screen */
const SUB_CLEAR_REM = 1
/* the portal (a test of a longer scroll, the `portal` option): the hero plays out over the first PORTAL_SPLIT of the
   track, then the rest of the scroll flies the camera into the brain, to one neuron, and through a ring of light round
   it (portal-dive.js), the copy fading as the dive begins and the whole scene fading out once through */
const PORTAL_SPLIT = 0.45
const ACTIONS_CLEAR_REM = 1
const ACTIONS_FROM = 0.92
const ACTIONS_SPAN = 0.05
const DISH = 0.62
/* Vinaya Brain over main: its size against main's radius (main sits inside it and the brain reaches most of the way
   out along the columns), how far its centre rises above main's (in brain units), and the feed: how long the pulse takes to run
   in along the columns before the brain starts to grow */
const BRAIN_PER_MAIN = 1 / 0.26
const BRAIN_LIFT = 0.15
const FEED_DUR = 0.5
const RELEASE_MS = 500 // the ease from the gated start into the live scroll position, once the intro ends
/* the portal test's fabric: the same sheet a little weaker (EXPERIMENT: 0.7, up from half), so the cosmos reads through it */
const PORTAL_FABRIC = 0.7
/* the portal test's loop: its packets run at this share of their speed */
const PORTAL_LOOP_PACE = 0.85
/* the portal test's shield (cosmos.js buildShield): its radius against main's */
const SHIELD_PER_MAIN = 1.6
/* the portal test's bolts are there, dark, from the first frame; the line across each one's head lights up once in the energy's colour,
   all four at once (harness-metal.js boltCharge), from CHARGE_AT over CHARGE_DUR (s); the beats start once it is CHARGE_HANDOFF of
   the way through */
const CHARGE_AT = 0.7
const CHARGE_DUR = 2
const CHARGE_HANDOFF = 0.44
/* the portal test's harness: real lit metal (harness-metal.js), in this look */
const PORTAL_METAL = 'obsidian'
/* its plates' edges: no bevel (width 0), so no strip of light or shade runs along any edge; flat faces only */
const PORTAL_BEVEL = { size: 0, segments: 1, crease: Math.PI / 4 }
/* the portal test's dive: one move, straight from the end pose along its own line of sight, from above on the
   diagonal, in through the shield; it ends DIVE_PAST shield radii inside the shield's wall */
const DIVE_PAST = 0.7
/* how much of the way in the camera holds back on the dive while the lens zooms instead (see the dive's frame) */
const LONG_LENS = 0.65
/* Vinaya's intelligence above the harness (intelligence.js): on the dive, energy rises from main to a ring of light
   floating MIND_GAP shield radii above where the shield's top would be, MIND_RING shield radii in radius; the camera
   rises with the energy, turns up to the ring, leaving the harness below the frame, and flies through it: the ring
   is the portal. With it, main has no shield round it. Off, the dive goes into the shield as before. */
const MIND = true
const MIND_GAP = 1.6
const MIND_RING = 1.3
/* how far from the ring, in ring radii, the dive stops rising and turns to fly through it */
const RING_FAR = 8
/* how long the dive takes to reach the ring once Discover is pressed, seconds (the crossing then plays on its own) */
const DISCOVER_S = 1.6
/* as the ring is painted, the scroll turns it into Vinaya's mark (intelligence.js), particle by particle, and back as
   it goes up; with LOGO on there is no portal inside it: no tunnel,
   nothing to fly through */
const LOGO = true
/* how far above the ring the view aims at the ring, in ring radii */
const LOGO_LIFT = 0.7
/* the point of the dive (eased) at which the camera has reached the ring and the crossing plays on its own; how long
   it takes, seconds; how far past the ring it ends, in ring radii (the tunnel's end) */
const TRANSIT_AT = 0.6
const TRANSIT_S = 1.3
const TRANSIT_END = 6.5
/* how far the opening grows, against the shield's outline on screen: it stops short of it, ragged, a ring of the
   shield's cells still standing round it as the camera goes through */
const PORTAL_OPEN_END = 0.8
/* the dive's progress at which the camera, brought up by the scroll, faces the ring and holds: just short of the
   crossing (TRANSIT_AT, on the eased dive), so the scroll never starts it; and the share of the track by which it is
   there, the rest holding it */
const RING_HOLD = (Math.acos(1 - 2 * TRANSIT_AT) / Math.PI) * 0.99
const RING_REACHED = 0.8
/* with LOGO, the last of the rise shoots the mark's particles into place: from the dive's MARK_FROM, the ring just
   painted, to the hold */
const MARK_FROM = 0.42
/* the title over the mark comes in while the mark's last particles are still landing, from this share of the mark's
   forming, so its letters have played in by the time the hexagon closes (HeroPortalCopy.tsx, `data-hero-title`) */
const TITLE_AT = 0.7
/* a timeline may let the rise to the mark play on its own clock (hero-timeline.ts `riseSeconds`): it starts once the
   scroll is this far into the rise's stretch of the track, and plays back when the scroll goes back above it */
const RISE_TRIGGER = 0.1
/* on a timeline whose energy ends (`energyEnds`): once the mark is whole the energy is drawn up into it over
   DRAIN_S, and only then the mark's own light, its pulse and its sparks, comes up over LIT_S (seconds) */
const DRAIN_S = 1.3
const LIT_S = 0.8
/* the landing's own timeline, used when none is given (hero-timeline.ts LANDING_TIMELINE) */
const TIMELINE = {
  split: PORTAL_SPLIT,
  ringReached: RING_REACHED,
  riseSeconds: 0,
  autoSeconds: 0,
  riseAt: 0,
  instantBuild: false,
  holdSeconds: 0,
  loopRush: 1,
  energyEnds: false,
  markScatters: false,
  skyUnder: false,
  endLift: END_LIFT,
  logoLift: LOGO_LIFT
}

/* split into per-character <i> so each letter can be driven independently. Class strings
   come from `labelClass` (authored in the .tsx, per the WebGL-surface rule: Tailwind's
   @source globs are .ts/.tsx only, so a class string literal in this .js file compiles to
   nothing). */
function splitLetters(el, labelClass) {
  const words = (el.dataset.text ?? el.textContent ?? '').trim().split(' ')
  const letter = (c) => `<i class="${labelClass.letter}">${c === '&' ? '&amp;' : c}</i>`
  el.innerHTML = words
    .map((w) => {
      /* "loop": its two o's are the hero's infinity, drawn small and flowing (LOOP_GLYPH) */
      const m = /^loop([^a-z]*)$/i.exec(w)
      const inner = m
        ? `${letter(w[0])}<i class="${labelClass.letter}">${LOOP_GLYPH}</i>${[...`p${m[1]}`].map(letter).join('')}`
        : [...w].map(letter).join('')
      return `<span class="${labelClass.word}">${inner}</span>`
    })
    .join(' ')
  return [...el.querySelectorAll('i')]
}

/* Every design token the scene and its builders read, as one all-or-nothing snapshot, or
   null while any of them can't be read. The root tokens are the ones harness-model.js's
   retheme() re-reads (TOKENS there), plus --background and --foreground (the fabric ink's
   source); the hero's derived ramp and fabric colours come from heroColor, resolved off the
   hero element. */
const ROOT_TOKENS = [
  '--background',
  '--foreground',
  '--primary',
  '--hero-secondary',
  '--hero-card',
  '--success',
  '--warning',
  '--destructive'
]
function readPalette(hero) {
  const hex = {}
  for (const name of ROOT_TOKENS) {
    const v = readToken(name)
    if (v == null) return null
    hex[name] = v
  }
  try {
    heroColor(hero, 'coreShade')
    heroColor(hero, 'coreDeep')
    return {
      bg: hex['--background'],
      ink: hex['--primary'],
      sand: hex['--hero-secondary'],
      card: hex['--hero-card'],
      flow: { warning: hex['--warning'], destructive: hex['--destructive'], success: hex['--success'] },
      fabricInk: heroColor(hero, 'fabricInk'),
      fabricAlpha: heroFabricAlpha()
    }
  } catch {
    return null
  }
}

/* The hero never throws on a theme it can't read yet. Inside the admin preview frame
   (/?preview=true) the theme arrives by postMessage and is painted onto <html>'s inline
   style after this mounts (@atta/ui's PreviewThemeListener), so the scene waits for a
   readable palette, re-checking whenever <html>'s style/class/data-theme or <head>'s
   stylesheets change, and only then starts. There is no literal-colour fallback: until
   the tokens read, the canvas stays unpainted over the section's own background. */
export function mountHeroScene(opts) {
  const hero = (opts.root ?? document).querySelector('[data-hero-viewport]')
  let scene = null
  let waiter = null
  const tryStart = () => {
    if (scene) return true
    const palette = readPalette(hero)
    if (!palette) return false
    waiter?.disconnect()
    waiter = null
    scene = startHeroScene(opts, palette)
    return true
  }
  if (!tryStart()) {
    waiter = new MutationObserver(tryStart)
    waiter.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] })
    waiter.observe(document.head, { childList: true, subtree: true, characterData: true })
  }
  return {
    applyTheme() {
      scene?.applyTheme()
    },
    dispose() {
      waiter?.disconnect()
      waiter = null
      scene?.dispose()
      scene = null
    }
  }
}

/* The drifting squares share the fabric's ink and its per-scheme strength (heroFabricAlpha), a touch
   stronger because they are filled where the fabric is a hairline: so they sit in the same quiet
   register as the fabric in light and in dark. */
const FLOATER_ALPHA = 1

/* One candidate position for a drifting square, in world space so they parallax as the camera
   tips from top-down to the horizon. Two populations share the sky: one hangs over the fabric
   around the harness (what the top-down opening frame sees, and what swings past as the camera
   tips), the other spreads from just in front of the tipped camera out to the far horizon and up
   the frame. A few land in the central column, never many. */
function heroFloaterPlace(rnd) {
  const spread = (half) => {
    const u = rnd() * 2 - 1
    return (Math.abs(u) < 0.3 && rnd() < 0.8 ? Math.sign(u || 1) * (0.3 + rnd() * 0.7) : u) * half
  }
  if (rnd() < 0.45) return [spread(9), 0.2 + rnd() * 7, (rnd() * 2 - 1) * 6]
  const z = 8 - 38 * rnd() ** 1.4
  const distance = Math.max(2.5, 10 - z)
  return [spread(distance * 0.55), -0.3 + rnd() * 5, z]
}

function startHeroScene(
  {
    canvas,
    root,
    labelClass,
    frameShiftRem = 0,
    portal = false,
    timeline = TIMELINE,
    onReady = () => {},
    onFirstFrame = () => {}
  },
  palette
) {
  const {
    split,
    ringReached,
    riseSeconds,
    autoSeconds,
    riseAt,
    instantBuild,
    holdSeconds,
    loopRush,
    energyEnds,
    markScatters,
    skyUnder,
    endLift,
    logoLift
  } = timeline
  const scope = root ?? document
  const track = scope.querySelector('[data-hero-track]')
  const hero = scope.querySelector('[data-hero-viewport]')
  const h1a = scope.querySelector('[data-hero-h1a]')
  const h1b = scope.querySelector('[data-hero-h1b]')
  const subEl = scope.querySelector('[data-hero-sub]')
  const descendEl = scope.querySelector('[data-hero-descend]')
  const actionsEl = scope.querySelector('[data-hero-actions]')
  const copyEl = scope.querySelector('[data-hero-copy]')

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  /* the harness stands built from the first frame: no beats, no flash, the loop leaving main at once */
  const built = reduced || instantBuild

  const L_H1A = splitLetters(h1a, labelClass)
  const L_H1B = splitLetters(h1b, labelClass)
  const L_SUB = subEl ? splitLetters(subEl, labelClass) : [] // the portal test shows no subtitle
  for (const l of [...L_H1A, ...L_H1B, ...L_SUB]) l.style.transition = 'none'

  /* every colour comes from the theme, read once by mountHeroScene's readPalette(). The
     fabric's ink and strength come from heroColor and heroFabricAlpha, per scheme */
  let { bg, ink, sand, card, flow, fabricInk, fabricAlpha } = palette

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, stencil: true })
  renderer.setPixelRatio(devicePixelRatio || 1) // the screen's full density, so every line and point stays sharp
  renderer.localClippingEnabled = true
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(bg)
  const camera = new THREE.PerspectiveCamera(36, 1, 0.05, 400)
  const streamAt = new THREE.Vector2()

  let disposed = false
  let raf = 0
  let cleanupBuild = () => {}
  let readyFired = false

  /* `frameShiftRem` moves the rendered image down inside the canvas without moving the
     canvas: a view offset that extends the frustum upward by that much, so the same
     framing lands lower and the rows above it are rendered fabric, not a gap. The canvas
     itself always covers the hero box edge to edge, from y = 0 — a CSS translate on it
     instead left an unpainted strip under the transparent top bar. The raycaster reads
     the same projection, so the pointer's hit on the fabric stays under the cursor. */
  let shiftPx = 0
  let subBottom = 0 // the subtitle's bottom edge, in hero pixels from the top
  let actionsTop = 0 // the buttons' top edge, likewise
  const resize = () => {
    const w = hero.clientWidth
    const h = hero.clientHeight
    renderer.setSize(w, h, false)
    live?.infinity.setResolution(w, h, renderer.getPixelRatio())
    live?.harness.setResolution(w, h)
    live?.brain.setResolution(w, h, renderer.getPixelRatio())
    live?.feed?.setPixelRatio(renderer.getPixelRatio())
    live?.cosmos?.setPixelRatio(renderer.getPixelRatio())
    camera.aspect = w / h
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
    const shift = frameShiftRem * rem
    shiftPx = shift
    const heroTop = hero.getBoundingClientRect().top
    /* the copy's last line: the subtitle, or the title's second line where there is no subtitle */
    const lastLine = subEl ?? h1b
    if (lastLine) subBottom = lastLine.getBoundingClientRect().bottom - heroTop + SUB_CLEAR_REM * rem
    if (actionsEl) actionsTop = actionsEl.getBoundingClientRect().top - heroTop - ACTIONS_CLEAR_REM * rem
    if (shift > 0 && h > 0) camera.setViewOffset(w, h, 0, -shift, w, h)
    else camera.clearViewOffset()
    camera.updateProjectionMatrix()
  }
  /* THE ACTUAL FLICKER FIX. A live window drag fires the ResizeObserver far faster than
     once per rendered frame — every size the browser lays out during the drag, not once
     per vsync. `renderer.setSize()` reallocates the WebGL drawing buffer (and, at this
     canvas's antialias+devicePixelRatio, its multisample renderbuffers), which is not
     free; calling it synchronously from the observer callback let a burst of resize
     notifications run several of these reallocations back to back with no `render()` call
     landing in between. A freshly resized canvas is spec-cleared to transparent until the
     next draw, so a burst like that held the canvas on that cleared frame for the whole
     burst — visibly the harness and fabric vanishing, then snapping back once the drag
     paused and a render finally landed. Deferring the actual resize into a flag consumed
     once at the top of `frame()` guarantees at most one `setSize()` per rendered frame,
     and that it is always immediately followed by a `render()` in the same tick — no
     cleared-but-unpainted frame can ever reach the screen. (A damped scroll-progress value
     was tried first, in an earlier commit on this same still-unmerged PR; it does not touch
     this — the canvas went blank at scroll position zero, where the camera never moves.) */
  let resizePending = false
  const resizeObserver = new ResizeObserver(() => {
    resizePending = true
  })
  resizeObserver.observe(hero)

  const target = new THREE.Vector3()
  const place = (elevDeg, dist, targetY, azDeg) => {
    const e = (elevDeg * Math.PI) / 180
    const a = (azDeg * Math.PI) / 180
    target.set(0, targetY, 0)
    camera.position.set(
      Math.cos(e) * Math.sin(a) * dist,
      targetY + Math.sin(e) * dist,
      Math.cos(e) * Math.cos(a) * dist
    )
    camera.lookAt(target)
  }

  /* the wordmark itself is the topbar's lockup (see hero-lockup-context.tsx) — VinayaHeroEmblem
     drives it separately via lockup-flip.js. This scene owns only the title/sub/cta/descend
     copy. */
  function setCopy(p, buildDone) {
    const cue = buildDone ? 1 - smoothstep(0.005, 0.06, p) : 0
    descendEl.style.opacity = cue.toFixed(3)
    revealLetters(L_H1A, p, H1_FROM, H1_SPAN)
    revealLetters(L_H1B, p, H1B_FROM, H1_SPAN)
    revealLetters(L_SUB, p, SUB_FROM, SUB_SPAN)
    if (actionsEl) {
      const a = smoothstep(ACTIONS_FROM, ACTIONS_FROM + ACTIONS_SPAN, p)
      actionsEl.style.opacity = a.toFixed(3)
      actionsEl.style.transform = `translateY(${((1 - a) * 8).toFixed(2)}px)`
      actionsEl.style.pointerEvents = a > 0.5 ? 'auto' : 'none'
      actionsEl.inert = a <= 0.5
    }
  }
  /* letters are driven per frame, which is what lets them scrub smoothly */
  function revealLetters(letters, p, from, span) {
    const per = span / Math.max(1, letters.length)
    letters.forEach((l, i) => {
      const t = clamp01((p - (from + i * per * 0.65)) / Math.max(0.001, per * 2.2))
      l.style.opacity = t.toFixed(3)
      l.style.transform = `translateY(${((1 - t) * 4).toFixed(2)}px)`
    })
  }

  function progress() {
    const r = track.getBoundingClientRect()
    const travel = r.height - hero.clientHeight
    return travel <= 20 ? 0 : clamp01(-r.top / travel)
  }

  const scrollHost = hero.closest('.overflow-y-auto')

  /* the live trio once built — what applyTheme() repaints. null while nothing is mounted. */
  let live = null

  function build() {
    /* `locked` holds the page at the top while the intro (the build) plays, so no scroll can pile up behind the intro
       and jump the scene when it ends. Scroll input is refused rather than the overflow hidden: hiding it would drop
       the scrollbar, and its return at release narrows the canvas and nudges the harness. Released when the build is
       done (or torn down, or fails). Progress still eases in over RELEASE_MS after release as a guard. */
    /* a timeline on its own clock (`autoSeconds`) never holds the page: the scroll moves nothing in the scene */
    let locked = !reduced && !(autoSeconds > 0)
    let autoFrom = -1 // when the build finished, from which such a timeline plays
    let releasedAt = -1
    const holdKeys = new Set([' ', 'PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End'])
    const refuse = (e) => {
      if (
        e.type === 'keydown' &&
        (!holdKeys.has(e.key) || e.target.closest?.('input, textarea, select, [contenteditable]'))
      )
        return
      e.preventDefault()
    }
    const pin = () => {
      if (scrollHost && scrollHost.scrollTop !== 0) scrollHost.scrollTop = 0
    }
    const release = () => {
      if (!scrollHost) return
      scrollHost.removeEventListener('wheel', refuse)
      scrollHost.removeEventListener('touchmove', refuse)
      window.removeEventListener('keydown', refuse)
      scrollHost.removeEventListener('scroll', pin)
    }
    if (locked && scrollHost) {
      scrollHost.scrollTop = 0
      scrollHost.addEventListener('wheel', refuse, { passive: false })
      scrollHost.addEventListener('touchmove', refuse, { passive: false })
      window.addEventListener('keydown', refuse)
      scrollHost.addEventListener('scroll', pin)
    }

    let cancelled = false
    // main-core options — the 1c fix for the core reading as an egg in light mode: wire net
    // at 0.07 alpha, per-fragment cel terminator, collar contact, centre lifted 0.13R → 0.22R.
    // See harness-model.js's main block for what each does. Defaults there are inert.
    const harnessOpts = {
      tokenRoot: hero,
      ring: RING,
      core: { wire: 0.07, ramp: 'deep', contact: true, lift: 0.22 },
      /* the portal test's harness is real metal: rounded edges, never a drawn line (harness-model.js plate) */
      ...(portal ? { bevel: PORTAL_BEVEL } : {})
    }
    const building = buildHarness(THREE, harnessOpts).then((harness) => {
      if (cancelled || disposed) return
      const field = buildField(THREE, {
        ink: fabricInk,
        radius: 34,
        divisions: 272,
        dishDepth: DISH,
        dishR: 2.15,
        coreR: 0,
        opacity: fabricAlpha * (portal ? PORTAL_FABRIC : 1),
        horizonFade: portal ? 1 : 0,
        surface: bg,
        flashHex: card,
        activeRadius: 13
      })
      /* Seat the RING, not the core. The harness must always sit above the fabric, including
         the shock wave's crest. Seating so the core's bottom kisses the dish floor ties the
         ring's height to the core's lift — and raising that lift (the cel-shaded core sits
         0.22R above the collar, up from 0.13R) pushed the ring down into the dish until the
         wave passed over its arms. The seat is pinned to the lift the dish was tuned against;
         the core's lift above the collar is a core-vs-collar decision and never moves the ring. */
      const SEAT_LIFT = 0.13
      const seatY = -DISH - (harness.dims.coreRadius * SEAT_LIFT - harness.dims.coreRadius)
      harness.group.position.y = seatY
      scene.add(harness.group, field.mesh)
      const beam = buildBeam(THREE, { ink, sand, card, topY: seatY + harness.dims.coreLift, depth: 34, rimRadius: 9 })
      scene.add(beam.group)
      /* the portal test: the pit under the sheet is the page's own background, in either scheme, so where the sheet
         dips round main nothing shows through it (it is drawn in the ink, light on a dark page, for the old hero) */
      const voidMeshes = []
      if (portal)
        beam.group.traverse((o) => {
          if (o.name !== 'void' && o.name !== 'void-floor') return
          o.material.userData.tint = undefined
          o.material.color.setHex(bg)
          voidMeshes.push(o)
        })
      const infinity = buildInfinityFlow(THREE, {
        dims: harness.dims,
        seatY,
        dishDepth: DISH,
        dishR: 2.15,
        colors: flow,
        fabric: field, // the strands lie on the sheet and ride its waves
        pace: portal ? PORTAL_LOOP_PACE : 1
      })
      scene.add(infinity.group)
      /* the bolts' slots become channels of the same current (infinity-flow.js electrify); not on the portal test,
         where the bolts deploy with no energy on them */
      if (!portal) {
        const slots = []
        harness.group.traverse((o) => {
          if (/^screw-slot-/.test(o.name)) slots.push(o)
        })
        infinity.electrify(slots)
      }
      /* the drifting squares: floating above the fabric all round the harness, from the first frame */
      const floaters = buildFloaters(THREE, {
        count: 208,
        color: fabricInk,
        opacity: fabricAlpha * FLOATER_ALPHA,
        size: 0.2,
        maxSize: 9,
        place: heroFloaterPlace,
        // the fabric bows up around the dish and would hide every square behind it once the camera tips
        depthTest: false,
        center: [0, 0, 0],
        extent: [0, 0, 0],
        seed: 20261006
      })
      floaters.points.renderOrder = 10 // after the fabric sheet, which would otherwise paint over them
      scene.add(floaters.points)
      /* the portal test has no floating squares: they belong to the old hero */
      floaters.points.visible = !portal
      /* Vinaya Brain (brain-model.js): a network of neurons over main, a child of main's group so it rides main's
         lift and latch. It waits until the build is done; then a pulse runs in along the columns from the bolts
         (startBrain, below) and the brain grows from there, inside out. Its front points screen-up in the plan
         view, the way the icon is drawn. */
      const brainScale = harness.dims.coreRadius * BRAIN_PER_MAIN
      /* the brain stands on the fabric: its floor is the fabric's well (field-3d.js, −DISH·e^(−1.35(d/dishR)²)) under
         each point, in brain-local units from where the brain sits once main has settled, a hair above the sheet */
      const brainY = seatY + harness.dims.coreLift + BRAIN_LIFT * brainScale
      const floor = (x, z) => {
        const d = Math.hypot(x, z) * brainScale
        return (-DISH * Math.exp(-1.35 * (d / 2.15) ** 2) - brainY) / brainScale + 0.01
      }
      const brain = buildBrain(THREE, { motion: !reduced, floor })
      brain.group.scale.setScalar(brainScale)
      brain.group.position.y = BRAIN_LIFT * brainScale
      brain.group.rotation.y = Math.PI
      harness.group.getObjectByName('main').add(brain.group)
      live = { harness, field, beam, floaters, infinity, brain, feed: null, voidMeshes }
      applyTheme() // a theme flip during the async build lands on the tokens read now, not at kickoff
      resize()
      place(88, 13.5, seatY, 0)

      const rayc = new THREE.Raycaster()
      let viewY = 0 // the frame's vertical view offset this frame, before the dive eases it out
      /* the dive (portal option only): from the hero's end pose to a point on the brain's own wall facing the camera,
         where a hexagon opens (portal-dive.js), and through it into the world inside the brain */
      const portalDive = portal ? makeDive() : null
      live.portal = portalDive
      function makeDive() {
        const gate = buildPortal(THREE, { renderer, background: bg, shield: () => cosmos?.shield ?? null })
        const T = new THREE.Vector3() // the opening's centre, on the brain's wall
        const dir = new THREE.Vector3() // the way through it
        const C0 = new THREE.Vector3()
        const look = new THREE.Vector3()
        const at = new THREE.Vector3()
        const side = new THREE.Vector3()
        const edge = new THREE.Vector3()
        const ndc = new THREE.Vector3()
        let fixed = false
        let inside = 0
        let clock = 0
        let gateR = 0.42 // the opening's radius
        /* the opening when it is the shield itself: its centre and radius (world); radius 0 while it is not */
        const sphereC = new THREE.Vector3()
        let sphereR = 0
        let reach0 = 0 // the end pose's distance from the shield's centre (shield only)
        const fov0 = camera.fov // the hero's lens, back whenever the dive is not on
        let seen = 0 // the camera's distance from the shield's centre on a plain fly-in (shield only; see frame)
        let ringSet = false // the way through the ring is fixed for this dive
        let transit = 0 // the tunnel crossing, 0..1, played on its own once the scroll reaches the ring
        const ringHz = new THREE.Vector3() // level, from the ring toward where the dive starts (intelligence only)
        let turn = 0 // the turn from the end pose's bearing round the shield to the bearing between two arms (shield only)
        /* the opening: on one hemisphere's wall, on the line from the end pose's camera to a point inside that
           hemisphere, at the brain point nearest that line on the camera's side */
        function fix() {
          if (cosmos) {
            /* straight in from the end pose, along the line from its camera to the shield's centre: from above, on the
               diagonal the hero already looks from, no turn and no drop on the way. The shell of hexagons, as it
               appears on screen, is the portal it goes through */
            const sg = cosmos.shield.group
            sg.updateWorldMatrix(true, false)
            const centre = new THREE.Vector3().setFromMatrixPosition(sg.matrixWorld)
            const shieldR = cosmos.shield.extent[0].length() * sg.getWorldScale(new THREE.Vector3()).x
            sphereC.copy(centre)
            sphereR = shieldR
            reach0 = C0.distanceTo(centre)
            /* in between two arms: the end pose's bearing round the shield turns, over the first part of the dive, to the
               nearest bearing halfway between two neighbouring bolts, at the same height and distance, so the two arms
               nearest the camera frame the shield evenly on either side and slide out past it together */
            const off = C0.clone().sub(centre)
            const el0 = Math.asin(clamp01(off.y / reach0))
            const az0 = Math.atan2(off.z, off.x)
            const angles = bolts
              .map((b) => {
                const p = b.getWorldPosition(new THREE.Vector3()).sub(centre)
                return Math.atan2(p.z, p.x)
              })
              .sort((a, b) => a - b)
            const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))
            turn = 0
            let bestGap = Number.POSITIVE_INFINITY
            for (const [i, a] of angles.entries()) {
              const next = i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI
              const d = wrap((a + next) / 2 - az0)
              if (Math.abs(d) < bestGap) {
                bestGap = Math.abs(d)
                turn = d
              }
            }
            dir.set(-Math.cos(el0) * Math.cos(az0 + turn), -Math.sin(el0), -Math.cos(el0) * Math.sin(az0 + turn))
            T.copy(centre).addScaledVector(dir, -shieldR)
            gateR = shieldR
            fixed = true
            return
          }
          brain.group.updateWorldMatrix(true, false)
          const aim = new THREE.Vector3(0.22, 0.12, 0).applyMatrix4(brain.group.matrixWorld)
          dir.subVectors(aim, C0).normalize()
          const w = new THREE.Vector3()
          let best = Number.POSITIVE_INFINITY
          for (const v of brain.extent) {
            w.copy(v).applyMatrix4(brain.group.matrixWorld)
            const along = w.clone().sub(C0).dot(dir)
            const off = w.clone().sub(C0).addScaledVector(dir, -along).length()
            const score = off + 0.08 * along
            if (along > 0 && score < best) {
              best = score
              T.copy(C0).addScaledVector(dir, along)
            }
          }
          fixed = true
        }
        return {
          gate,
          active: false,
          frame(q, w, h, viewY, dt) {
            /* with the intelligence the ring's own tunnel is the portal: no composite */
            this.active = q > 0 && !(MIND && cosmos)
            if (copyEl) copyEl.style.opacity = (1 - smoothstep(0, 0.12, q)).toFixed(3)
            if (!cosmos) brain.setApproach(0.5 * smoothstep(0.1, 0.8, q))
            /* the neurons go quiet before the shield's cells start to turn into the portal */
            if (cosmos) cosmos.shield.quietNeurons(smoothstep(0.03, 0.12, q))
            if (cosmos) {
              /* the energy rises first, then the brain forms from it */
              /* the shield's top cell opens, the energy rises out of it, then the ring forms from it */
              cosmos.mindDrive.cell = MIND ? smoothstep(0, 0.07, q) : 0
              cosmos.mindDrive.grow = MIND ? smoothstep(0.05, 0.3, q) : 0
              cosmos.mindDrive.form = MIND ? smoothstep(0.2, 0.45, q) : 0
            }
            if (q <= 0) {
              transit = 0
              ringSet = false
              if (hero.dataset.heroArrive) hero.dataset.heroArrive = '0'
              if (camera.fov !== fov0) {
                camera.fov = fov0
                camera.updateProjectionMatrix()
              }
              fixed = false
              return
            }
            C0.copy(camera.position)
            if (!fixed) fix()
            clock += dt
            /* to just short of the wall, through the opening, then on into the brain inside */
            const R = gateR
            const before = T.clone().addScaledVector(dir, -R * 1.4)
            const through = T.clone().addScaledVector(dir, 0.25)
            const deep = T.clone().addScaledVector(dir, 3.4)
            if (MIND && cosmos) {
              /* up to the intelligence: one move from the end pose to level with the ring, back far enough to see it
                 whole, the view turning up from the harness to the ring on the way (the harness leaves the frame
                 below), then on through the ring */
              const m = cosmos.placeMind()
              const e = 0.5 - 0.5 * Math.cos(Math.PI * q)
              /* the way through the ring is set once, as the dive starts: the end pose drifts with the pointer, and
                 following it would swing the ring and the tunnel, and what waits beyond it, off the line of sight */
              if (!ringSet) {
                ringHz.copy(C0).sub(m.B)
                ringHz.y = 0
                ringHz.normalize()
                ringSet = true
              }
              cosmos.mindDrive.face.copy(ringHz)
              const far = m.B.clone().addScaledVector(ringHz, m.ring * RING_FAR)
              const end = m.B.clone().addScaledVector(ringHz, -m.ring * TRANSIT_END)
              /* the scroll brings the camera to the ring; once it is there (TRANSIT_AT), the crossing plays on its own,
                 fast, through the ring and down the tunnel to its end, and plays back the same way if the scroll goes
                 back above that point. Under reduced motion it simply jumps */
              const goal = e >= TRANSIT_AT ? 1 : 0
              transit = dt > 0 ? clamp01(transit + Math.sign(goal - transit) * (dt / TRANSIT_S)) : goal
              const k = easeInOutCubic(transit)
              /* the other side is part of the same crossing: the cards there (HeroArrival.tsx) come closer as it plays */
              hero.dataset.heroArrive = transit.toFixed(4)
              /* a rise that starts inside the turn (`riseAt`) moves and turns the view on one plain ease of its own
                 progress, from its first moment, so the view never rests on the harness before it lifts to the ring */
              const even = riseAt > 0 ? clamp01(q / RING_HOLD) : -1
              at.lerpVectors(C0, far, even < 0 ? easeInOutCubic(clamp01(e / TRANSIT_AT)) : smoothstep(0, 1, even)).lerp(
                end,
                k
              )
              /* with LOGO the view aims a little above the ring, so the mark sits low in the frame, its title above it
                 and the energy rising into it below */
              const aim = LOGO ? m.B.clone().add(new THREE.Vector3(0, m.ring * logoLift, 0)) : m.B
              look.lerpVectors(
                target,
                aim,
                even < 0 ? easeInOutCubic(smoothstep(0, 0.55, e)) : smoothstep(0, 0.85, even)
              )
              if (k > 0) look.copy(m.B).addScaledVector(ringHz, -m.ring * (TRANSIT_END + 6))
              /* the tunnel opens inside the ring as the camera comes to it */
              cosmos.mindDrive.open = LOGO ? 0 : smoothstep(0.45, TRANSIT_AT, e) * (1 - smoothstep(0.7, 1, transit))
            } else if (sphereR > 0) {
              /* one continuous move from the end pose to DIVE_PAST inside the shield, eased in at the start and out at
                 the very end only: no stop on the way */
              const e = 0.5 - 0.5 * Math.cos(Math.PI * q)
              /* from wherever the end pose is this frame (it drifts with the pointer), so the dive leaves it with no jump */
              const off = side.copy(C0).sub(sphereC)
              const r0 = off.length()
              const el = Math.asin(clamp01(off.y / r0))
              /* where the camera would be on a plain fly-in: the shield's size on screen, the portal's opening and
                 everything else in the dive follow this */
              const r = lerp(r0, sphereR * (1 - DIVE_PAST), e)
              seen = r
              /* a long lens: the camera stays back (LONG_LENS of the way it would have come) and the lens narrows so
                 the shield is as big on screen as on the fly-in. The harness keeps its proportions instead of its near
                 arms swelling across the frame; over the last stretch the camera catches up and the lens opens back,
                 through the portal */
              const hold = LONG_LENS * (1 - smoothstep(0.72, 1, e))
              const back = r + (r0 - r) * hold
              const angle = (d) => Math.tan(Math.asin(Math.min(1, sphereR / Math.max(d, sphereR * 1.0001))))
              camera.fov = THREE.MathUtils.radToDeg(
                2 * Math.atan((Math.tan(THREE.MathUtils.degToRad(fov0) / 2) * angle(back)) / angle(r))
              )
              const az = Math.atan2(off.z, off.x) + turn * smoothstep(0, 0.5, e)
              at.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az))
                .multiplyScalar(back)
                .add(sphereC)
              look.lerpVectors(target, sphereC, smoothstep(0, 0.25, q))
            } else {
              if (q < 0.72) at.lerpVectors(C0, before, easeInOutCubic(q / 0.72))
              else if (q < 0.84) at.lerpVectors(before, through, smoothstep(0.72, 0.84, q))
              else at.lerpVectors(through, deep, easeInOutCubic((q - 0.84) / 0.16))
              look.lerpVectors(target, deep, smoothstep(0, 0.4, q))
            }
            camera.position.copy(at)
            camera.lookAt(look)
            /* the hero's framing (view offset, fit zoom) eases out so the opening sits dead centre */
            const ease = smoothstep(0, 0.3, q)
            camera.zoom += (1 - camera.zoom) * ease
            camera.setViewOffset(w, h, 0, viewY * (1 - ease), w, h)
            camera.updateProjectionMatrix()
            camera.updateMatrixWorld()
            inside =
              sphereR > 0
                ? at.distanceTo(sphereC) < sphereR * 0.98
                  ? 1
                  : 0
                : at.clone().sub(T).dot(dir) > 0.05
                  ? 1
                  : 0
            /* the opening on screen: its centre, and its circumradius from a point on its rim */
            const size = new THREE.Vector2()
            renderer.getDrawingBufferSize(size)
            ndc.copy(T).project(camera)
            const cx = (ndc.x * 0.5 + 0.5) * size.x
            const cy = (ndc.y * 0.5 + 0.5) * size.y
            side.setFromMatrixColumn(camera.matrixWorld, 0)
            const open = smoothstep(0.3, 0.62, q)
            edge
              .copy(T)
              .addScaledVector(side, R * open)
              .project(camera)
            let radius = Math.abs((edge.x * 0.5 + 0.5) * size.x - cx)
            let centreX = cx
            let centreY = cy
            let cellPx = 0
            if (sphereR > 0) {
              /* the shield's outline on screen: a circle round its centre, as wide as the shell looks from here */
              ndc.copy(sphereC).project(camera)
              centreX = (ndc.x * 0.5 + 0.5) * size.x
              centreY = (ndc.y * 0.5 + 0.5) * size.y
              const d = Math.max(at.distanceTo(sphereC), sphereR * 1.0001)
              const half = Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2)
              radius = (Math.tan(Math.asin(sphereR / d)) / half) * (size.y / 2)
              /* a cell near the middle, nearer the camera than the centre: never smaller than this on screen */
              const cellR = cosmos.shield.cellRadius * cosmos.shield.group.getWorldScale(side.clone()).x
              cellPx = ((cellR * 1.8) / d / half) * (size.y / 2)
            }
            /* how far the camera has come from the end pose to the shield's wall (0..1), and once through, how far on
               toward the end of the dive (0..1): the opening and the glow inside follow these, not the scroll */
            const dC = sphereR > 0 ? seen : 0
            const approach = sphereR > 0 ? clamp01((reach0 - dC) / Math.max(1e-6, reach0 - sphereR)) : 0
            const deepIn = sphereR > 0 ? clamp01((sphereR - dC) / (sphereR * DIVE_PAST)) : 0
            /* what is seen through the shield ripples as the camera comes in, and settles once it is through */
            const warp = sphereR > 0 ? smoothstep(0.08, 0.6, q) * (1 - smoothstep(0.86, 1, q)) : 0
            this.view = {
              centre: { x: centreX, y: centreY },
              radius,
              circle: sphereR > 0,
              inside,
              /* the portal opens from its middle, cell by cell, to PORTAL_OPEN_END of the shield's outline */
              open: sphereR > 0 ? PORTAL_OPEN_END * easeInOutCubic(smoothstep(0.1, 0.75, approach)) : open,
              warp,
              /* the glow inside comes up over the last stretch, once the camera is through */
              /* the glow inside comes up once the camera is through */
              glowOn: sphereR > 0 ? (inside ? smoothstep(0, 0.5, deepIn) : 0) : smoothstep(0.82, 1, q),
              cellPx,
              /* the camera nearly at the shield: the opening's middle turns solid as it goes through */
              close: sphereR > 0 ? 1 - smoothstep(sphereR * 1.05, sphereR * 1.4, seen) : 0
            }
            if (MIND && cosmos) {
              /* the portal is the inside of the ring: a round opening as wide as the ring's inner edge looks from
                 here, opening as the camera comes to it, until the camera is through */
              const m = cosmos.placeMind()
              ndc.copy(m.B).project(camera)
              const rcx = (ndc.x * 0.5 + 0.5) * size.x
              const rcy = (ndc.y * 0.5 + 0.5) * size.y
              side.setFromMatrixColumn(camera.matrixWorld, 0)
              edge
                .copy(m.B)
                .addScaledVector(side, m.ring * 0.9)
                .project(camera)
              const ahead = at.clone().sub(m.B).dot(ringHz)
              const toGo = clamp01(1 - ahead / (m.ring * RING_FAR))
              this.view = {
                centre: { x: rcx, y: rcy },
                radius: Math.hypot((edge.x * 0.5 + 0.5) * size.x - rcx, (edge.y * 0.5 + 0.5) * size.y - rcy),
                circle: true,
                disc: true,
                inside: ahead < 0 ? 1 : 0,
                open: easeInOutCubic(smoothstep(0.35, 0.85, toGo)),
                warp: 0.6 * smoothstep(0.3, 0.9, toGo),
                glowOn: 0,
                cellPx: 0,
                close: 0
              }
            }
          },
          render() {
            const v = this.view
            gate.render({
              outer: scene,
              camera,
              centre: v.centre,
              radius: v.radius,
              circle: v.circle,
              disc: v.disc,
              open: v.open,
              warp: v.warp,
              inside: v.inside,
              glowOn: v.glowOn,
              cellPx: v.cellPx,
              close: v.close,
              rim: ink,
              rimAlpha: v.circle ? 0 : 0.22 * v.open,
              time: clock
            })
          }
        }
      }
      const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
      const probe = new THREE.Vector3()
      const hit = new THREE.Vector3()
      const ndc = new THREE.Vector2()
      let pointerIn = false
      let mx = 0
      let my = 0
      let px = 0
      let py = 0
      const onMove = (e) => {
        const r = hero.getBoundingClientRect()
        ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)
        mx = (e.clientX - r.left) / r.width - 0.5
        my = (e.clientY - r.top) / r.height - 0.5
        pointerIn = true
      }
      const onLeave = () => {
        pointerIn = false
        field.setCursor(null)
      }
      hero.addEventListener('pointermove', onMove)
      hero.addEventListener('pointerleave', onLeave)

      const t0 = performance.now()
      let last = t0
      let firedWave = false
      let waveAt = 0 // the scene time the shock wave fired at: the infinity leaves main FLOW_T - WAVE_T after it
      /* progress() reads the track's live rect: `travel = trackHeight - hero.clientHeight`,
         both of which move with the viewport's height (the track is `320vh`, the hero
         `h-dvh`). Resizing the window changes `travel` on every layout pass while the
         actual scrolled distance in pixels does not rescale with it, so at any nonzero
         scroll offset `progress()` returns a different number the instant the window's
         height changes, snapping the camera a step every such layout pass. `pSmooth`
         chases the raw signal instead of tracking it exactly, so that step becomes a few
         frames of motion instead of a jump — real, but only when scrolled partway into the
         hero; at scroll position zero (`progress()` pinned at `0` either side of the
         resize) this has nothing to smooth. It is NOT the flicker reported live: that
         reproduced at scroll zero too. See `resizePending` below, which is. Bypassed
         (snapped straight to the target) during the scroll-locked build and under
         reduced-motion, where the value must already be exact. */
      let pSmooth = 0
      let discover = 0 // the dive asked for by the Discover button, 0..1 (intelligence only)
      let rise = 0 // the rise to the mark on its own clock, 0..1 (a timeline with `riseSeconds`)
      let after = 0 // seconds since the mark became whole (a timeline with `energyEnds`)
      /* the cold open's starting distance: the closest camera at which main's circle and the four
         bolts' circles all keep ZOOM_CLEAR px from the lockup and the top bar, with main whole inside
         the viewport. The zoom out only shrinks everything toward main, so a start that clears
         stays clear all the way down. Found by bisection on the real projection; re-read every
         frame of the zoom, since the lockup's box is wherever lockup-flip.js has put it. */
      const restDist = 13.5
      const lockupEl = document.querySelector('[data-hero-lockup]')
      const barEl = document.querySelector('[data-bare]')
      const mainR = harness.dims.coreRadius * 1.02
      const boltR = harness.dims.k * 22
      const mainObj = harness.group.getObjectByName('main-sphere')
      const bolts = []
      harness.group.traverse((o) => {
        if (/^screw--?[\d.]+$/.test(o.name)) bolts.push(o)
      })
      /* the portal test's cosmos (cosmos.js): main is a black hole instead of a sphere inside a shield of
         hexagons, the bolts stand dark from the start until a charge runs through them, and energy flows through the
         universe round it all */
      const cosmos = portal ? makeCosmos() : null
      live.cosmos = cosmos
      function makeCosmos() {
        const mainGroup = harness.group.getObjectByName('main')
        /* no sphere, no net, no label: only the hole. The brain is not grown here; the shield takes its place */
        for (const name of ['main-sphere', 'main-wire', 'main-spinner'])
          harness.group.getObjectByName(name).visible = false
        brain.group.visible = false
        /* the hole's disk orbits partly below the sheet's rim: the sheet still paints the page round it, but writes no
           depth, so the disk's ring stays whole under the hole as the view tips */
        field.mesh.getObjectByName('fabric-surface').material.depthWrite = false
        const metal = dressHarness(harness, { renderer, scene, look: PORTAL_METAL })
        /* the socket lights' drawn rims are lines of the old drawing too: off, like the harness's own */
        infinity.group.traverse((o) => {
          if (o.material?.name === 'socket-rim') o.material.visible = false
        })
        const hole = buildBlackHole(THREE, { radius: harness.dims.coreRadius })
        const shield = buildShield(THREE, { radius: harness.dims.coreRadius * SHIELD_PER_MAIN })
        mainGroup.add(hole.group, shield.group)
        harness.group.updateMatrixWorld(true)
        /* each bolt's slot lights once */
        const charges = bolts.map((b) => boltCharge(b))
        const flow = buildEnergyFlow(THREE)
        scene.add(flow.points)
        const mind = buildIntelligence(THREE)
        scene.add(mind.ring, mind.energy)
        /* with the intelligence the shield is only its glowing outlines, see-through, and its topmost cell opens to let
           the energy out */
        if (MIND) shield.setShell(false)
        let topCell = -1
        const parts = [hole, flow, shield, metal, mind, ...charges]
        /* where the intelligence sits this frame, from the shield as it is in the world: the ring's centre and
           radius, the top of the shield (where the energy leaves main) and the shield's radius */
        const mindPlace = {
          B: new THREE.Vector3(),
          top: new THREE.Vector3(),
          ring: 0,
          R: 0
        }
        const placeMind = () => {
          shield.group.updateWorldMatrix(true, false)
          const c = new THREE.Vector3().setFromMatrixPosition(shield.group.matrixWorld)
          const R = shield.extent[0].length() * shield.group.getWorldScale(new THREE.Vector3()).x
          mindPlace.R = R
          mindPlace.ring = MIND_RING * R
          /* the energy leaves through the shield's topmost cell */
          if (topCell < 0) {
            let best = Number.NEGATIVE_INFINITY
            const w = new THREE.Vector3()
            for (const [i, cell] of shield.cells.entries()) {
              const y = w.copy(cell).applyMatrix4(shield.group.matrixWorld).y
              if (y > best) {
                best = y
                topCell = i
              }
            }
          }
          mindPlace.top.copy(shield.cells[topCell]).applyMatrix4(shield.group.matrixWorld)
          mindPlace.B.set(c.x, c.y + R + MIND_GAP * R + mindPlace.ring, c.z)
          return mindPlace
        }
        /* how far the energy has risen, the brain formed and its hemispheres parted: set by the dive */
        const mindDrive = {
          cell: 0,
          grow: 0,
          form: 0,
          open: 0,
          mark: 0,
          drain: 0,
          lit: 1,
          scatter: 0,
          follow: 0,
          stream: null,
          rise: 0,
          face: new THREE.Vector3(0, 0, 1)
        }
        return {
          charges,
          shield,
          mindDrive,
          placeMind,
          /* the camera as it is about to be drawn */
          face(cam) {
            hole.face(cam)
          },
          update(t) {
            hole.update(t, camera)
            flow.update(t)
            shield.setViewHeight(renderer.domElement.height)
            shield.update(t, camera)
            if (MIND) {
              if (topCell < 0 && mindDrive.cell > 0) placeMind()
              shield.openCell(topCell, mindDrive.cell)
            }
            if (mindDrive.grow > 0 || mindDrive.form > 0) {
              const m = placeMind()
              mind.ring.position.copy(m.B)
              /* EXPERIMENT: as the page leaves the hero the mark scrolls away with it, whole, at the page's own pace
                 (`rise`, in screens: one screen is the height the camera sees at the mark's distance) */
              const riseBy =
                mindDrive.rise > 0
                  ? mindDrive.rise *
                    2 *
                    camera.position.distanceTo(m.B) *
                    Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
                  : 0
              mind.ring.position.y += riseBy
              mind.ring.scale.setScalar(m.ring)
              /* the ring faces where the dive comes from, round the upright, swaying a little */
              /* the ring faces the way through it; only its own points sway a little, never the tunnel */
              mind.ring.rotation.y = Math.atan2(mindDrive.face.x, mindDrive.face.z)
              mind.sway(0.05 * Math.sin(t * 0.2))
              mind.energy.position.copy(m.top)
              mind.energy.position.y += riseBy
              mind.energy.scale.set(m.R * 0.5, m.B.y - m.ring - m.top.y, m.R * 0.5)
            }
            mind.update({ t, ...mindDrive, px: mindPlace.ring * RING_FAR, cam: camera })
          },
          setPixelRatio(dpr) {
            for (const x of parts) x.setPixelRatio?.(dpr)
          },
          retheme() {
            for (const x of parts) x.retheme?.()
          },
          dispose() {
            mainGroup.remove(hole.group, shield.group)
            scene.remove(flow.points, mind.ring, mind.energy)
            for (const x of parts) x.dispose()
          }
        }
      }
      cosmos?.setPixelRatio(renderer.getPixelRatio())
      const clampStart = BUILD.find(([key]) => key === 'clamp')[1]
      const beatShift = cosmos ? Math.max(0, CHARGE_AT + CHARGE_HANDOFF * CHARGE_DUR - clampStart) : 0
      /* the brain's start, once the build is done: the feed runs in along each column from its bolt to where it meets
         main, then the brain grows from those four points. Under reduced motion the brain is simply there. */
      const startBrain = () => {
        if (reduced) {
          if (cosmos) cosmos.shield.revealAll()
          else brain.revealAll()
          return
        }
        harness.group.updateMatrixWorld(true)
        const paths = bolts.map((b) => {
          const from = b.getWorldPosition(new THREE.Vector3())
          const len = Math.hypot(from.x, from.z) || 1
          const to = new THREE.Vector3((from.x / len) * harness.dims.gripR, from.y, (from.z / len) * harness.dims.gripR)
          return [from, to]
        })
        /* the portal test sends no pulse in along the columns: the shield simply grows from where they meet main */
        if (cosmos) {
          cosmos.shield.grow({
            entries: paths.map(([, to]) => cosmos.shield.group.worldToLocal(to.clone())),
            delay: FEED_DUR - 0.05
          })
          return
        }
        const feed = buildFeed(THREE, { paths, dur: FEED_DUR })
        scene.add(feed.points)
        live.feed = feed
        feed.setPixelRatio(renderer.getPixelRatio())
        feed.start()
        const entries = paths.map(([, to]) => {
          const v = brain.group.worldToLocal(to.clone())
          return [v.x, v.y, v.z]
        })
        brain.grow({ entries, delay: FEED_DUR - 0.05 })
      }
      const wp = new THREE.Vector3()
      const sp = new THREE.Vector3()
      const circleOf = (obj, radius, w, h, focal) => {
        obj.getWorldPosition(wp)
        const d = wp.distanceTo(camera.position)
        sp.copy(wp).project(camera)
        return {
          x: ((sp.x + 1) / 2) * w,
          y: ((1 - sp.y) / 2) * h,
          r: (focal * radius) / Math.sqrt(Math.max(1e-6, d * d - radius * radius))
        }
      }
      /* how big the bolts are drawn at a point of the zoom: they are not in the first frame and
         grow on screen from nothing to their resting size as the camera pulls back; the pivot's
         scale cancels the zoom's magnification (~ the distance ratio) */
      const boltShown = (zoom, startDist) => Math.min(1, zoom * (startDist / restDist) ** (1 - zoom))
      const zoomedDist = (zoom, startDist) => restDist * (startDist / restDist) ** (1 - zoom)
      const touches = (c, rects) =>
        rects.some((b) => {
          const dx = Math.max(b.left - c.x, 0, c.x - b.right)
          const dy = Math.max(b.top - c.y, 0, c.y - b.bottom)
          return Math.hypot(dx, dy) < c.r + ZOOM_CLEAR
        })
      /* does a zoom starting at startDist keep main (biggest in the first frame) and the bolts (at
         their drawn size, sampled along the whole pull back) clear of the lockup and the top bar? */
      const clearFrom = (startDist, rects, w, h) => {
        const focal = h / 2 / Math.tan(((camera.fov / 2) * Math.PI) / 180)
        place(88, startDist, seatY, 0)
        camera.updateMatrixWorld()
        const main = circleOf(mainObj, mainR, w, h, focal)
        if (main.x - main.r < ZOOM_CLEAR || main.x + main.r > w - ZOOM_CLEAR || main.y + main.r > h - ZOOM_CLEAR)
          return false
        if (touches(main, rects)) return false
        for (let i = 1; i <= 20; i++) {
          const zoom = i / 20
          place(88, zoomedDist(zoom, startDist), seatY, 0)
          camera.updateMatrixWorld()
          const r = boltR * boltShown(zoom, startDist)
          for (const b of bolts) if (touches(circleOf(b, r, w, h, focal), rects)) return false
        }
        return true
      }
      /* the lockup's own box is narrower than its letters (its bare spans are zero width and
         overflow), so the box that matters is the one around everything it draws */
      const range = document.createRange()
      const boxOf = (el) => {
        range.selectNodeContents(el)
        return range.getBoundingClientRect()
      }
      /* worked out once per viewport size: the lockup holds still at the top of the scroll */
      let startKey = ''
      let startDist = restDist
      const clearDist = () => {
        const w = hero.clientWidth
        const h = hero.clientHeight
        if (w <= 0 || h <= 0) return restDist
        const box = hero.getBoundingClientRect()
        const rects = []
        /* the bar holds the lockup, so its own element box is the bar; the lockup is measured by what it draws */
        for (const b of [lockupEl && boxOf(lockupEl), barEl?.getBoundingClientRect()]) {
          if (b && b.width > 0)
            rects.push({
              left: b.left - box.left,
              right: b.right - box.left,
              top: b.top - box.top,
              bottom: b.bottom - box.top
            })
        }
        let lo = harness.dims.coreLift + mainR * 1.5
        let hi = restDist
        if (!clearFrom(hi, rects, w, h)) return restDist
        for (let i = 0; i < 18; i++) {
          const mid = (lo + hi) / 2
          if (clearFrom(mid, rects, w, h)) hi = mid
          else lo = mid
        }
        return hi
      }

      const frame = (now) => {
        raf = requestAnimationFrame(frame)
        /* Consumed here, not in the observer callback — see resizePending's declaration
           comment. This must run before render() below, and nothing between here and that
           render() call may `return`/`continue` past it, or a resized-but-unpainted frame
           can reach the screen again. */
        if (resizePending) {
          resizePending = false
          resize()
        }
        const real = (now - t0) / 1000
        const introReal = INTRO_END / INTRO_SPEED
        const rate = real < introReal ? INTRO_SPEED : 1
        const dt = Math.min(0.05, (now - last) / 1000) * rate
        last = now
        const t = real < introReal ? real * INTRO_SPEED : INTRO_END + (real - introReal)
        const pTarget = reduced
          ? portal
            ? split
            : 1
          : locked
            ? 0
            : autoSeconds > 0
              ? autoFrom < 0
                ? 0
                : clamp01(((now - autoFrom) / 1000 - holdSeconds) / autoSeconds)
              : progress()
        if (reduced || locked) {
          pSmooth = pTarget // no added motion under reduced-motion; exact 0 through the build lock
        } else if (releasedAt >= 0 && now - releasedAt < RELEASE_MS) {
          // the intro just ended: ease from the gated 0 to the live scroll position, whatever it is
          pSmooth = pTarget * easeInOutCubic(clamp01((now - releasedAt) / RELEASE_MS))
        } else {
          pSmooth += (pTarget - pSmooth) * 0.2
        }
        /* with the portal, the hero's own progress runs over the first PORTAL_SPLIT of the track and q, the dive, over
           the rest; without it p is the whole track and q stays 0 */
        /* with the portal, the hero's own progress runs over the first PORTAL_SPLIT of the track and q, the dive, over
           the rest. With the intelligence the scroll only brings the camera up to the ring (RING_HOLD of the dive, short
           of the crossing) and holds it there; the crossing plays when asked — the Discover button over the ring
           (HeroPortalCopy.tsx) marks the viewport `data-hero-discover` — over DISCOVER_S, and plays back when the
           presentation closes. The viewport is marked `data-hero-at-ring` while the camera faces the ring, for the
           button */
        const p = portal ? clamp01(pSmooth / split) : pSmooth
        const scrolled = portal ? clamp01((pSmooth - split) / (ringReached - split)) : 0
        let q = portal && !MIND ? clamp01((pSmooth - split) / (1 - split)) : 0
        if (portal && MIND) {
          /* how far up the rise is: where the scroll is, or, on a timeline with its own clock, where that clock is */
          let lift = scrolled
          if (riseSeconds > 0 && !reduced) {
            /* it starts once the scroll is into the rise's stretch, or, on a timeline that says so (`riseAt`), while
               the hero's own turn is still ending */
            const started = riseAt > 0 ? p >= riseAt : scrolled > RISE_TRIGGER
            rise = clamp01(rise + (started ? 1 : -1) * (dt / riseSeconds))
            lift = rise
          }
          /* a rise that starts inside the turn (`riseAt`) runs at an even pace: the dive eases it already, and a second
             ease on top holds the view on the harness and then swings it up all at once */
          const up = RING_HOLD * (riseAt > 0 && !reduced ? lift : easeInOutCubic(lift))
          const asked = hero.dataset.heroDiscover === 'on'
          if (asked) discover = Math.max(discover, up)
          discover = reduced ? (asked ? 1 : 0) : clamp01(discover + (asked ? 1 : -1) * (dt / DISCOVER_S))
          q = Math.max(up, discover)
          const mark = LOGO ? clamp01((up - MARK_FROM) / (RING_HOLD * 0.985 - MARK_FROM)) : 1
          /* the ways on come up once the ring is reached and, with LOGO, the mark is whole */
          const atRing = !asked && lift > 0.98 && mark > 0.995 ? 'on' : 'off'
          if (hero.dataset.heroAtRing !== atRing) hero.dataset.heroAtRing = atRing
          const titled = !asked && mark >= TITLE_AT ? 'on' : 'off'
          if (hero.dataset.heroTitle !== titled) hero.dataset.heroTitle = titled
          if (LOGO && cosmos) cosmos.mindDrive.mark = mark
          /* as the page leaves the hero the mark dissolves into the sky, point by point, and forms again on the way back */
          if (cosmos && markScatters) {
            const box = track.getBoundingClientRect()
            /* in screens: the hero's track may be taller than the screen, the scene staying pinned while the page moves on */
            const left = clamp01(-box.top / Math.max(1, hero.clientHeight))
            cosmos.mindDrive.scatter = reduced ? 0 : smoothstep(0.03, 0.7, left)
            cosmos.mindDrive.follow = reduced ? 0 : left
            /* EXPERIMENT: where the scattering points stream to, the first section's window as it comes up the page
               (`data-stream-target`): its top edge, where the points land, held at the screen's bottom edge while it is
               still below */
            const target = cosmos.mindDrive.scatter > 0 ? document.querySelector('[data-stream-target]') : null
            if (target) {
              /* the window itself, inside its column */
              const r = (target.firstElementChild ?? target).getBoundingClientRect()
              const c = canvas.getBoundingClientRect()
              const x = (r.left + r.width / 2 - c.left) / Math.max(1, c.width)
              const y = Math.min(1.02, (r.top + 6 - c.top) / Math.max(1, c.height))
              streamAt.set(x * 2 - 1, 1 - y * 2)
              cosmos.mindDrive.stream = streamAt
            } else cosmos.mindDrive.stream = null
          }
          if (cosmos && energyEnds) {
            after = reduced
              ? DRAIN_S + LIT_S
              : Math.min(DRAIN_S + LIT_S, Math.max(0, after + (mark > 0.995 ? dt : -3 * dt)))
            cosmos.mindDrive.drain = 1.06 * easeInOutCubic(clamp01(after / DRAIN_S))
            cosmos.mindDrive.lit = clamp01((after - DRAIN_S) / LIT_S)
          }
          /* where the scroll is: on the hero, rising to the ring, or at it (the top bar follows this, HeroPortalCopy.tsx) */
          const stage = lift <= 0 ? 'hero' : atRing === 'on' ? 'ring' : 'rise'
          if (hero.dataset.heroStage !== stage) hero.dataset.heroStage = stage
        }
        // The lockup flip (lockup-flip.js) follows this same gated progress, not the raw scroll.
        hero.dataset.heroP = p.toFixed(4)
        const tip = easeInOutCubic(clamp01((p - TIP_FROM) / (TIP_TO - TIP_FROM)))

        /* on the portal test the beats wait for the charge to run through the bolts */
        const tb = t - beatShift
        const state = {}
        for (const [key, start, dur] of BUILD) state[key] = built ? 1 : clamp01((tb - start) / dur)
        const buildDone = state.merge >= 1
        if (buildDone && autoFrom < 0) autoFrom = now
        if (buildDone && locked) {
          locked = false
          releasedAt = now
          release()
        }
        if (buildDone && !readyFired) {
          readyFired = true
          startBrain()
          onReady?.()
        }

        state.spin = Math.PI * 2 * easeInOutCubic(clamp01(p / (TIP_TO * 0.95)))
        state.green = smoothstep(0.42, 0.9, p)
        state.time = t
        state.cursor = pointerIn ? hit : null
        state.waveAxis = tip
        state.tip = tip
        state.buildFlash = built ? 0 : clamp01(1 - (tb - FLASH_T) / 2.2)
        /* the shock wave fires on its beat; a harness that stands built from the first frame (instantBuild) still waits
           for its moment, the charge's handoff on the portal test, so it is seen; only reduced motion fires it at once */
        const waveDue = reduced || (built ? t >= (cosmos ? CHARGE_AT + CHARGE_HANDOFF * CHARGE_DUR : 0) : tb >= WAVE_T)
        if (!firedWave && waveDue) {
          firedWave = true
          waveAt = t
          field.pulse()
          hero.dataset.heroWave = 'on' // the portal test's name comes in from here (HeroPortalCopy.tsx)
        }

        /* the zoom out is eased on a log scale, so the pull back reads as one even rush rather than
           crawling at the far end; it is done before the scroll lock lifts, so tip is still 0 */
        const zoom = reduced || portal ? 1 : easeInOutCubic(clamp01((t - ZOOM_HOLD) / ZOOM_DUR))
        if (zoom < 1 && startKey !== `${hero.clientWidth}x${hero.clientHeight}`) {
          startKey = `${hero.clientWidth}x${hero.clientHeight}`
          startDist = clearDist()
        }
        const zoomDist = zoom < 1 ? startDist : restDist
        /* the electricity across the arms once they have deployed (merge current, travellers, micro-arcs), as on the
           landing */
        harness.update(state)
        /* the bolts come in with the zoom (boltShown); after harness.update, which sets them to 1 */
        if (cosmos) {
          /* the bolts are there from the start instead of growing with the zoom; the charge runs through them */
          cosmos.update(reduced ? 0 : t)
          for (const [i, b] of bolts.entries()) {
            b.visible = true
            b.scale.setScalar(1)
            cosmos.charges[i].set(built ? 1 : (t - CHARGE_AT) / CHARGE_DUR)
          }
        } else if (zoom < 1) {
          const shown = boltShown(zoom, zoomDist)
          for (const b of bolts) {
            b.visible = shown > 0.001
            b.scale.setScalar(Math.max(0.001, shown))
          }
        }
        field.update(dt, {
          mass: 1, // main is there from the first frame, its well already deep
          time: t,
          lift: 1 - tip, // ridge height fades as the camera tips (see field-3d.js)
          // the sheet never rises above the ring's underside inside the harness footprint
          underHarness: { r: harness.dims.rOut * 1.06, y: seatY - harness.dims.k * 4.5 }
        })
        if (pointerIn) {
          rayc.setFromCamera(ndc, camera)
          if (rayc.ray.intersectPlane(groundPlane, hit)) field.setCursor(hit)
          brain.touch(rayc.ray)
        }
        beam.update(t, camera)
        infinity.update(
          t,
          /* never before the shock wave: the infinity leaves main just behind its front, as on main's own build */
          reduced ? 0 : firedWave ? waveAt + (FLOW_T - WAVE_T) : null,
          reduced,
          loopRush
        )
        brain.update(reduced ? 0 : dt)
        live?.feed?.update(dt)
        floaters.update(reduced ? 0 : t)
        setCopy(p, buildDone)

        px += (mx - px) * 0.05
        py += (my - py) * 0.05
        const dist = lerp(restDist, 10.4, tip) * (zoomedDist(zoom, zoomDist) / restDist)
        place(lerp(88, 17, tip) + py * 2.5 * tip, dist, lerp(seatY, seatY + 1, tip), px * 3.5 * tip)
        /* the end pose rises over the last stretch: the frame shift (down) eased back and past into a lift (up) */
        {
          const w = hero.clientWidth
          const h = hero.clientHeight
          if (w > 0 && h > 0) {
            const oy = -shiftPx + endLift * h * smoothstep(LIFT_FROM, LIFT_TO, p)
            viewY = oy
            camera.zoom = 1
            camera.setViewOffset(w, h, 0, oy, w, h)
            camera.updateProjectionMatrix()
            /* keep the brain between the subtitle and the buttons: zoom out if the band is too small, then ease the
               frame down by however much the brain's top still reaches into the subtitle */
            const sub = smoothstep(SUB_FROM - 0.12, SUB_FROM, p)
            if (sub > 0 && subBottom > 0) {
              camera.updateMatrixWorld()
              const framed = cosmos ? cosmos.shield : brain
              framed.group.updateWorldMatrix(true, false)
              const span = () => {
                let top = h
                let bottom = 0
                for (const v of framed.extent) {
                  probe.copy(v).applyMatrix4(framed.group.matrixWorld).project(camera)
                  const y = ((1 - probe.y) / 2) * h
                  top = Math.min(top, y)
                  bottom = Math.max(bottom, y)
                }
                return [top, bottom]
              }
              let [top, bottom] = span()
              const band = actionsTop > subBottom ? actionsTop - subBottom : h
              if (bottom - top > band) {
                camera.zoom = 1 + (band / (bottom - top) - 1) * sub
                camera.updateProjectionMatrix()
                ;[top, bottom] = span()
              }
              const over = subBottom - top
              if (over > 0) {
                viewY = oy - over * sub
                camera.setViewOffset(w, h, 0, viewY, w, h)
                camera.updateProjectionMatrix()
              }
            }
            if (portalDive) portalDive.frame(q, w, h, viewY, reduced ? 0 : dt)
          }
        }
        /* EXPERIMENT: once the camera is up at the mark, the loop and the harness below it are not drawn at all, so not
           a pixel of them shows at the frame's bottom edge; they come back as soon as the camera goes down again */
        if (skyUnder) {
          const below = rise < 0.999
          harness.group.visible = below
          beam.group.visible = below
          infinity.group.visible = below
        }
        field.setFade(dist * 0.8, dist * 2.7)
        live.cosmos?.face(camera)
        if (portalDive?.active) portalDive.render()
        else renderer.render(scene, camera)
        if (skyUnder) {
          skyLink.pinned = Math.max(0, track.clientHeight / Math.max(1, hero.clientHeight) - 1)
          skyLink.camera = camera
          skyLink.time = t
        }
        if (!firstShown) {
          firstShown = true
          onFirstFrame() // main and the fabric are on screen: the lockup may show now, in the same frame
        }
      }
      let firstShown = false
      raf = requestAnimationFrame(frame)

      cleanupBuild = () => {
        cancelled = true
        cancelAnimationFrame(raf)
        hero.removeEventListener('pointermove', onMove)
        hero.removeEventListener('pointerleave', onLeave)
        release()
        brain.dispose()
        if (live?.feed) {
          scene.remove(live.feed.points)
          live.feed.dispose()
        }
        portalDive?.gate.dispose()
        live?.cosmos?.dispose()
        live = null
        scene.remove(harness.group, field.mesh, beam.group, floaters.points, infinity.group)
        scene.traverse((o) => {
          o.geometry?.dispose?.()
          if (o.material) {
            const mats = Array.isArray(o.material) ? o.material : [o.material]
            for (const m of mats) {
              m.map?.dispose?.()
              m.alphaMap?.dispose?.()
              m.dispose?.()
            }
          }
        })
      }
    })
    /* a build that throws must never surface as an unhandled rejection, nor leave the
       page scroll-locked behind a hero that will never finish building */
    building.catch(() => {
      release()
    })
    cleanupBuild = () => {
      cancelled = true
      release()
    }
  }

  /* theme change repaints IN PLACE. Materials capture token values at build time, so
     flipping data-theme alone leaves the 3D on the old palette — but rebuilding the scene
     replays the whole build animation and re-locks the scroll for a palette change, which
     is wrong. Each module owns a retheme() that re-reads the tokens and repaints its own
     colours, uniforms and label textures; geometry and animation state are untouched. */
  function applyTheme() {
    /* a half-applied theme (a preview frame mid-swap) keeps the current palette; the
       observer fires again once the rest of the tokens land */
    const next = readPalette(hero)
    if (!next) return
    ;({ bg, ink, sand, card, flow, fabricInk, fabricAlpha } = next)
    scene.background = new THREE.Color(bg)
    renderer.setClearColor(bg, 1)
    if (!live) return
    live.harness.retheme()
    live.field.retheme({ ink: fabricInk, surface: bg, opacity: fabricAlpha * (portal ? PORTAL_FABRIC : 1) })
    live.beam.retheme({ ink, sand, card })
    for (const v of live.voidMeshes ?? []) v.material.color.setHex(bg)
    live.portal?.gate.retheme(bg)
    live.floaters.retheme(fabricInk, fabricAlpha * FLOATER_ALPHA)
    live.infinity.retheme(flow)
    live.brain.retheme()
    live.cosmos?.retheme()
    live.feed?.retheme()
  }
  const themeObserver = new MutationObserver(applyTheme)
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })

  build()

  return {
    applyTheme,
    dispose() {
      disposed = true
      if (skyLink.camera === camera) skyLink.camera = null
      cleanupBuild()
      resizeObserver.disconnect()
      themeObserver.disconnect()
      renderer.dispose()
    }
  }
}
