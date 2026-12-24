/* The portal hero's timeline: how its scroll track is shared between the hero's own turn, the energy's rise to the
   mark and the hold at the end, and which words ride it. The landing plays SELF_PLAYING_TIMELINE; LANDING_TIMELINE is
   the scroll-driven default the hero's components fall back to. Class strings live here, in a .ts file, so Tailwind's
   scan generates them. */
export type HeroTimeline = {
  /** the figure the floating energy draws: the landing's loose streams, or the harness's halo of circles */
  particles?: 'streams' | 'halo'
  /* the track's height (the hero is sticky inside it) */
  trackClass: string
  /* where the line of what Vinaya does sits on the track */
  lineClass: string
  /* the share of the track over which the hero's own turn plays */
  split: number
  /* the share of the track by which the scroll has brought the camera to the ring */
  ringReached: number
  /* seconds the rise to the mark takes once the scroll starts it; 0 means the scroll itself drives the rise */
  riseSeconds: number
  /* seconds the whole timeline takes when it plays on its own clock, from the end of the build, the scroll moving
     nothing; 0 means the scroll drives it */
  autoSeconds: number
  /* the share of the hero's own turn at which the rise to the mark starts on its clock (`riseSeconds`), so the turn
     runs into the rise with no stop between them; 0 means the rise waits for the turn to end */
  riseAt: number
  /* the harness stands built from the first frame, seen from above, and comes in with one fade (the stars round it
     are there from the start), in place of the build's beats: the arms closing, main's pulse, the flash */
  instantBuild: boolean
  /* seconds a timeline on its own clock (`autoSeconds`) holds the view from above before the turn starts, the loop
     drawing itself in full view */
  holdSeconds: number
  /* how many times faster than its own pace the current first runs out round the loop */
  loopRush: number
  /* once the mark is whole the energy that fed it is drawn up into it, its lower end rising, and is gone; only then
     the mark's own light comes up, its pulse and its sparks. The mark is left standing alone, nothing tying it to the
     harness below */
  energyEnds: boolean
  /* a sky is pinned behind the hero (SkyPage.tsx) and draws the same points from the hero's own camera: the hero
     paints no background of its own, and where its track is taller than the screen its scene fades out in place,
     onto that sky, so the page scrolls on with no line where the hero ends */
  skyUnder: boolean
  /* how far the frame lifts the harness at the end of its turn, as a share of the screen's height. The rise to the
     mark eases it back out, so with a lift the harness goes up, comes down, and the view goes up again */
  endLift: number
  /* how far down the scene sits in the hero, in rem: the landing's sits a little low, under its wordmark; 0 is the
     middle of the screen, and less than 0 above it */
  frameShiftRem: number
  /* how far above the mark the view aims, in the mark's radii: the higher, the lower the mark sits on screen */
  logoLift: number
  /* the plain line of what Vinaya is, under the name on the first screen */
  nameSub: boolean
  /* everything on one screen: what Vinaya is, at the bottom left, there from the first moment and staying (in place
     of the line that rides the track), the install command joining it as the mark closes; and Vinaya's name over
     the mark, in the title's place */
  firstScreen: boolean
  /* the title above the finished mark */
  title: boolean
  /* the timeline stops at the end of the hero's own turn: the harness stays on the fabric, its loop running if it has one, and the
     energy never rises to the mark */
  holds: boolean
  /* the loop, the infinity of currents round the harness on the fabric; without it the harness stands alone */
  loop: boolean
  /* the scene stands at the end of the hero's own turn from the first frame: built, turned and still, with no build
     and no turn to watch */
  still: boolean
  /* The words and buttons stand at full strength from the first frame (not lettered in),
     the scene fades in fast, and the page is never held while the intro plays */
  openingAtOnce?: boolean
  /* The retract opening only (RETRACT_TIMELINE, `/?opening=retract`): the harness stands as the original shows it at
     the end of its arms' deployment for `undeployHold` seconds; then over `undeploySeconds` its four arms contract
     into the centre, corner hexagons and all, and the shock wave fires the instant they are in */
  undeployHold?: number
  undeploySeconds?: number
  /* the homepage's default opening only (FACTORY_TIMELINE): the hero plays the factory opening
     (FactoryOpening.tsx) in place of the harness scene, on these beats */
  factory?: FactoryBeats
  /* CAPTURE ONLY (`&at=<seconds>` next to `?opening=`): the scene stops its clock this many seconds after its first
     frame, and the page's CSS animations pause with it, so a screenshot shows that moment however slow the screen */
  captureAt?: number
}

/* When each part of the factory opening plays, in seconds from its first frame, each as
   [start, end]. One thing moves at a time; the last of it is the homepage's own ending, joined partway */
export type Beat = readonly [number, number]
export type FactoryBeats = {
  /* one hexagon of metal fades in, off */
  appear: Beat
  /* it comes on: the current in its groove */
  power: Beat
  /* the display opens in its plain face */
  opens: Beat
  /* define, build, merge, learn, propose: one thing on its display at a time, its name joining the others in the row
     over it; the last is the first again with a new page on it */
  steps: readonly [Beat, Beat, Beat, Beat, Beat]
  /* the five names come apart into points, which gather as one name, "Iterate", larger, over the row's middle, before the
     view turns; it stays */
  iterate: Beat
  /* the display closes: the face is plain metal again */
  shuts: Beat
  /* the second the first of its parts comes up out of the face, soon after the display has closed: the whole factory stands running
     for a moment, seen from above, before the view leaves it */
  rises: number
  /* the view turns from the hexagon, its factory running, until the mark stands alone and nothing of the hexagon is left
     to draw */
  over: Beat
  /* the mark is whole: the ways on come in under it */
  settles: Beat
  /* the one name, in the current's colour since it gathered, cools to the muted ink of the line under the name; only a
     small glint of the current goes on running through it */
  cools: Beat
  /* the second of the homepage's own opening (RETRACT_TIMELINE) that `over` starts at: its shock wave has run out and its
     view starts to turn. The view, the drifting points and the mark are that opening's from there on */
  joins: number
  /* how fast that opening is played here, all along: a little slower than alone */
  pace: number
  /* the view looks up from the hexagon, which goes down the screen and out of it: that gathers speed until the second of
     these, keeps one speed until the third, and has come to rest by the fourth. Over the same seconds it comes down from
     straight above to beside the stacks */
  tilts: readonly [number, number, number, number]
  /* the second the energy starts up out of the stacks, as they come to their height: from then on what is seen of it grows
     longer at one speed, through the join of the three, until it is at the mark's first point */
  leaves: number
  /* the energy makes the mark, all of it at once: it is there as the view comes to rest */
  forms: Beat
}

export const LANDING_TIMELINE: HeroTimeline = {
  trackClass: 'relative h-[560vh] w-full',
  lineClass: 'absolute top-[305vh] max-w-1/2 pl-[clamp(1rem,5vw,5rem)]',
  split: 0.45,
  ringReached: 0.8,
  riseSeconds: 0,
  autoSeconds: 0,
  riseAt: 0,
  instantBuild: false,
  holdSeconds: 0,
  loopRush: 1,
  energyEnds: false,
  skyUnder: false,
  endLift: 0.12,
  frameShiftRem: 3,
  logoLift: 0.7,
  nameSub: false,
  firstScreen: false,
  title: true,
  holds: false,
  loop: true,
  still: false
}

/* The hero is one screen and nothing waits on the scroll or on the scene: what Vinaya is is readable from the first
   moment and stays; behind it the loop turns, the energy rises and the mark forms on their own clock, in a few
   seconds and in one move; Vinaya's name and the install command come with the mark, and one scroll leaves the hero
   for the page. */
export const SELF_PLAYING_TIMELINE: HeroTimeline = {
  /* one screen tall: the hero is not pinned, it scrolls away with the page once its intro is up at the mark */
  trackClass: 'relative h-[100dvh] w-full',
  lineClass: 'hidden',
  split: 0.85,
  ringReached: 0.95,
  riseSeconds: 3.2,
  autoSeconds: 10,
  riseAt: 0.35,
  instantBuild: false,
  holdSeconds: 0.3,
  loopRush: 2.5,
  energyEnds: true,
  skyUnder: true,
  endLift: 0,
  frameShiftRem: -2,
  logoLift: 0.15,
  nameSub: false,
  firstScreen: true,
  title: true,
  holds: false,
  loop: true,
  still: false
}

/* A product page's hero (the Harness page): the landing's scene as it stands at the end of its turn, from the first
   frame and with nothing to watch play, the harness alone on the fabric, with no loop round it, under the page's own
   words. It paints its own background and scrolls away with the page. */
export const HARNESS_TIMELINE: HeroTimeline = {
  ...SELF_PLAYING_TIMELINE,
  particles: 'halo',
  riseSeconds: 0,
  riseAt: 0,
  autoSeconds: 6,
  energyEnds: false,
  skyUnder: false,
  frameShiftRem: 0,
  firstScreen: false,
  title: false,
  holds: true,
  loop: false,
  still: true
}

/* The homepage's opening before the factory one, played by name: the retract opening. Its first frame is the original's harness at the end of its arms'
   deployment (2.28 s into the build: columns home on main, gripper bars spread, corner bolts lit), held for
   UNDEPLOY_HOLD_S. Then in one move over UNDEPLOY_S the four arms contract into the centre: each column shortens
   from its outer end, its corner hexagon riding that end in along the arm's axis and in under its gripper,
   gathering speed and arriving hard (hero-scene.js). Main and the grippers round it stay exactly as they are. The
   shock wave fires on the frame the hexagons are in; from there the self-playing timeline plays as it does now,
   shifted earlier, with no arms. */
export const UNDEPLOY_HOLD_S = 0.9
export const UNDEPLOY_S = 0.85
export const RETRACT_TIMELINE: HeroTimeline = {
  ...SELF_PLAYING_TIMELINE,
  undeployHold: UNDEPLOY_HOLD_S,
  undeploySeconds: UNDEPLOY_S,
  openingAtOnce: true
}

/* The homepage's default: the factory opening. One hexagon of metal is seen from straight above, and on its display a product
   is defined, built, merged, learned from and proposed again, five names that become one, "Iterate"; then the view turns,
   three chimneys rise out of it, and their energy makes the mark, which is the homepage's own (RETRACT_TIMELINE), seen in
   the room this opening's words leave it */
export const FACTORY_TIMELINE: HeroTimeline = {
  ...RETRACT_TIMELINE,
  factory: {
    appear: [0.05, 0.4],
    power: [0.35, 0.7],
    opens: [0.4, 0.8],
    steps: [
      [0.5, 1.7],
      [1.7, 2.7],
      [2.7, 3.75],
      [3.75, 4.7],
      [4.7, 5.65]
    ],
    iterate: [5.3, 6.6],
    shuts: [5.65, 6.05],
    rises: 6.42,
    over: [7.15, 14.55],
    settles: [10.55, 11.05],
    cools: [11.05, 12.55],
    joins: 4.08,
    pace: 0.85,
    tilts: [6.25, 8.85, 8.94, 9.3],
    leaves: 7.04,
    forms: [9.3, 10.4]
  }
}

/* The one place the homepage's opening is chosen. The homepage opens with the factory opening (FACTORY_TIMELINE); each
   of the others plays by name, `/?opening=<name>`: `retract`, the default before it; `original`, the build-first
   opening before that. Any other value plays the default. `&at=<seconds>`, with or without `?opening=`, freezes the scene at that time for a screenshot. Only the homepage's own timeline is
   ever switched; every other page's timeline passes through. It is matched by its values, not its identity: the page
   hands it from the server, so the client holds a copy. */
const isSelfPlaying = (timeline: HeroTimeline) =>
  (Object.keys(SELF_PLAYING_TIMELINE) as (keyof HeroTimeline)[]).every((k) => timeline[k] === SELF_PLAYING_TIMELINE[k])
/* whether the page's own render, before any script and with no address to read, may assume the words and buttons are
   there at once and the page is never held: true for the homepage, whose default opening is the factory one */
export const opensAtOnce = (timeline: HeroTimeline) => isSelfPlaying(timeline)
const OTHER_OPENINGS = new Map<string | null, HeroTimeline>([
  ['retract', RETRACT_TIMELINE],
  ['original', SELF_PLAYING_TIMELINE]
])
/* the openings that play only by name: the hero's older words go with them, the page's own render has the default's */
export const NAMED_OPENINGS = [...OTHER_OPENINGS.keys()]
export function heroOpening(timeline: HeroTimeline): HeroTimeline {
  if (typeof window === 'undefined' || !isSelfPlaying(timeline)) return timeline
  const query = new URLSearchParams(window.location.search)
  const chosen = OTHER_OPENINGS.get(query.get('opening')) ?? FACTORY_TIMELINE
  const at = Number(query.get('at'))
  return query.has('at') && Number.isFinite(at) && at >= 0 ? { ...chosen, captureAt: at } : chosen
}

/* Where an opening's scene clock starts, in scene seconds, given the second the build-first opening fires its shock
   wave on (hero-scene.js): 0 for the build-first opening; for the retract one, its
   hold plus its arms' undeploy. Every beat from the wave on keeps its scene second. */
export function openingStart(timeline: HeroTimeline, waveAt: number): number {
  const lead = (timeline.undeployHold ?? 0) + (timeline.undeploySeconds ?? 0)
  return lead > 0 ? Math.max(0, waveAt - lead) : 0
}

/* when a scene second at or after the opening's wave is on screen, seconds after the first frame */
export const openingRealAt = (timeline: HeroTimeline, sceneSecond: number, waveAt: number) =>
  sceneSecond - openingStart(timeline, waveAt)
