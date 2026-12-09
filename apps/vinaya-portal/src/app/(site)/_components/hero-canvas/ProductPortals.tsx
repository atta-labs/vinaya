'use client'

import { PART_WORDS } from './part-words'
import './hero-core.css'
import { Heading, NextLink, Text } from '@vinaya/ui'
import { useRouter } from 'next/navigation'
import { Fragment, useEffect, useRef, useState } from 'react'
import { LetterText } from './LetterText'
import { PortalDoor } from './PortalDoor'

/* The three doors into the product, a section of the landing below the hero: the scene (product-portals.js) builds a
   portal for each as the page scrolls, from the moment the section's top edge comes up on screen — energy growing down
   with the scroll, a portal forming from each strand — and each portal is a link: its name and one line come up under it once it has formed — the name's letters flickering in, as
   the hero's do, the line typed after it — and clicking it (or its words) flies through the portal into the page behind
   it. Each portal has a glass door (PortalDoor.tsx): open while the portal forms, so its tunnel shows first, it slides
   shut once the portal is whole, and opens again while the pointer or the keyboard is on it (on a screen with no
   hover, by itself a moment after it shuts). */

const DOORS = [
  // the same names and lines as the parts' tiles and sections (part-words.ts); the portal sets 'Vinaya' before each name
  { name: PART_WORDS.harness.tag, line: PART_WORDS.harness.short, href: '/harness' },
  { name: PART_WORDS.log.tag, line: PART_WORDS.log.short, href: '/docs/features/log' },
  { name: PART_WORDS.brain.tag, line: PART_WORDS.brain.short, href: '/brain' }
] as const

type Scene = {
  setRunning: (on: boolean) => void
  fly: (i: number, done: () => void) => void
  land: () => void
  dispose: () => void
}
type Frame = { labels: { x: number; y: number; r: number; formed: number; opened: number }[]; flying: boolean }

export function ProductPortals({
  sky = false
}: {
  /* a sky is pinned behind the page already (SkyPage.tsx): the section draws no background and no stars of its own */
  sky?: boolean
}) {
  const trackRef = useRef<HTMLElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const doorRefs = useRef<(HTMLDivElement | null)[]>([])
  /* each portal's glass door: a layer of its own over the portal, so it is there (open) while the portal forms,
     before the link and its words come */
  const glassRefs = useRef<(HTMLDivElement | null)[]>([])
  const sceneRef = useRef<Scene | null>(null)
  const router = useRouter()
  /* the door the pointer or the keyboard is on; and, for a screen with no hover, which portals have formed */
  const [active, setActive] = useState<number | null>(null)
  const [formed, setFormed] = useState<boolean[]>(() => DOORS.map(() => false))
  const formedRef = useRef<boolean[]>(DOORS.map(() => false))
  const [noHover, setNoHover] = useState(false)

  useEffect(() => {
    const query = matchMedia('(hover: none)')
    const sync = () => setNoHover(query.matches)
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])

  /* on a screen with no hover the door has no pointer to open it: once it has shut over its formed portal it opens
     again by itself a moment later, so the tunnel stays in view */
  const [reopened, setReopened] = useState<boolean[]>(() => DOORS.map(() => false))
  useEffect(() => {
    if (!noHover) return
    const timers = formed.map((on, i) =>
      on ? window.setTimeout(() => setReopened((was) => was.map((open, k) => (k === i ? true : open))), 1500) : 0
    )
    setReopened((was) => was.map((open, i) => (formed[i] ? open : false)))
    return () => {
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [formed, noHover])

  /* a door stands open while its portal forms, so the tunnel and the land behind it show first, and slides shut once
     the portal is whole; then it opens under the pointer or the keyboard, or by itself on a screen with no hover */
  const doorOpen = (i: number) => formed[i] !== true || active === i || (noHover && reopened[i] === true)

  useEffect(() => {
    const track = trackRef.current
    const canvas = canvasRef.current
    if (!track || !canvas) return
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    let disposed = false
    let watch: IntersectionObserver | null = null
    const onFrame = ({ labels, flying }: Frame) => {
      for (const [i, door] of doorRefs.current.entries()) {
        const at = labels[i]
        if (!door || !at) continue
        door.style.transform = `translate(${(at.x - at.r).toFixed(1)}px, ${(at.y - at.r).toFixed(1)}px)`
        door.style.width = `${(at.r * 2).toFixed(1)}px`
        door.style.height = `${(at.r * 2).toFixed(1)}px`
        const glass = glassRefs.current[i]
        if (glass) {
          glass.style.transform = door.style.transform
          glass.style.width = door.style.width
          glass.style.height = door.style.height
        }
        // once the portal's inside has built (product-portals.js OPEN_S, from the sheet to the land), the glass door
        // slides shut over it and the words come
        const on = at.opened >= 1 && !flying
        if (on) door.dataset.play = ''
        door.dataset.on = on ? 'on' : 'off'
        if (formedRef.current[i] !== on) {
          formedRef.current = formedRef.current.map((was, k) => (k === i ? on : was))
          setFormed(formedRef.current)
        }
      }
    }
    import('./product-portals').then(({ startProductPortals }) => {
      if (disposed) return
      // how far the page has scrolled since the section's top edge came up on screen, in screens: the energy grows
      // down with it from that first moment, and the portals form
      const entered = () => Math.max(0, (window.innerHeight - track.getBoundingClientRect().top) / window.innerHeight)
      const scene: Scene = startProductPortals(canvas, { entered, onFrame, reduced, sky })
      sceneRef.current = scene
      watch = new IntersectionObserver((entries) => scene.setRunning(entries.some((e) => e.isIntersecting)))
      watch.observe(track)
    })
    /* back from the page behind a door: the portal is whole again */
    const back = () => sceneRef.current?.land()
    window.addEventListener('pageshow', back)
    return () => {
      disposed = true
      watch?.disconnect()
      window.removeEventListener('pageshow', back)
      sceneRef.current?.dispose()
      sceneRef.current = null
    }
  }, [sky])

  return (
    <section ref={trackRef} aria-label='The product' className='relative h-[160vh] w-full'>
      <div
        className={
          sky ? 'sticky top-0 h-dvh w-full overflow-hidden' : 'sticky top-0 h-dvh w-full overflow-hidden bg-background'
        }
      >
        <canvas ref={canvasRef} className='absolute inset-0 block size-full' />
        <div className='pointer-events-none absolute inset-0'>
          {DOORS.map((door, i) => (
            <Fragment key={door.href}>
              <div
                aria-hidden='true'
                ref={(el) => {
                  glassRefs.current[i] = el
                }}
                className='absolute top-0 left-0'
              >
                <PortalDoor open={doorOpen(i)} />
              </div>
              <div
                ref={(el) => {
                  doorRefs.current[i] = el
                }}
                data-on='off'
                className='invisible absolute top-0 left-0 opacity-0 data-[on=on]:pointer-events-auto data-[on=on]:visible data-[on=on]:opacity-100'
              >
                <NextLink
                  href={door.href}
                  variant='unstyled'
                  className='relative block size-full rounded-full focus-visible:outline-2 focus-visible:outline-ring'
                  onPointerEnter={() => setActive(i)}
                  onPointerLeave={() => setActive((at) => (at === i ? null : at))}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive((at) => (at === i ? null : at))}
                  onClick={(event) => {
                    const scene = sceneRef.current
                    if (!scene || matchMedia('(prefers-reduced-motion: reduce)').matches) return
                    event.preventDefault()
                    scene.fly(i, () => router.push(door.href))
                  }}
                >
                  <span className='absolute top-[calc(100%+1.25rem)] left-1/2 flex w-max max-w-[min(18rem,30vw)] -translate-x-1/2 flex-col items-center gap-2 text-center'>
                    <Heading
                      caps
                      level={3}
                      variant='subtitle'
                      weight='medium'
                      family='sans'
                      tone='foreground'
                      leading='none'
                      className='m-0 whitespace-nowrap'
                    >
                      <LetterText text='Vinaya' mode='flicker' spread={0.5} />{' '}
                      <span className='text-muted-foreground'>
                        <LetterText text={door.name} mode='flicker' delay={0.15} spread={0.5} />
                      </span>
                    </Heading>
                    <Text size='sm' tone='muted' className='m-0'>
                      <LetterText text={door.line} mode='type' delay={0.6} />
                    </Text>
                  </span>
                </NextLink>
              </div>
            </Fragment>
          ))}
        </div>
      </div>
    </section>
  )
}
