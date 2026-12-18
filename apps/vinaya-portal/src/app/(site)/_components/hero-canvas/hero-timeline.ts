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
