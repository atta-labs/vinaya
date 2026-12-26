'use client'

import { PART_WORDS } from './part-words'
import './hero-core.css'
import { cn, Heading, NextLink, Text } from '@vinaya/ui'
import { useRouter } from 'next/navigation'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { FactoryModeIcon } from '../icons'
import { FACTORY_HREF } from '../site-pages'
import { PortalDoor } from './PortalDoor'

const DOORS: readonly { name: string; line: string; href: string; handle?: ReactNode }[] = [
  // the Harness and the Brain keep the names and lines of their tiles and sections (part-words.ts); the Factory, the two
  // working as one line, says what its own page's opening says. The portal sets 'Vinaya' before each name
  { name: PART_WORDS.harness.tag, line: PART_WORDS.harness.short, href: '/harness' },
  {
    name: 'Factory',
    line: 'Takes a document to merged code. You choose where the line stops for a person.',
    href: FACTORY_HREF,
    // its own mark on the door, as heavy as the handles beside it; still, since each half of the door draws it
    handle: <FactoryModeIcon size='fill' weight='bold' still className='text-foreground' />
  },
  { name: PART_WORDS.brain.tag, line: PART_WORDS.brain.short, href: '/brain' }
]

type Scene = {
  setRunning: (on: boolean) => void
  fly: (i: number, done: () => void) => void
  land: () => void
  dispose: () => void
}
export function ProductPortals({ sky = false }: { sky?: boolean }) {
  const trackRef = useRef<HTMLElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const slotRefs = useRef<(HTMLSpanElement | null)[]>([])
  const sceneRef = useRef<Scene | null>(null)
  const router = useRouter()
  const [hovered, setHovered] = useState<number | null>(null)
  const [focused, setFocused] = useState<number | null>(null)
  const [noHover, setNoHover] = useState(false)

  useEffect(() => {
    const query = matchMedia('(hover: none)')
    const sync = () => setNoHover(query.matches)
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])
  useEffect(() => {
    const track = trackRef.current
    const canvas = canvasRef.current
    const slots = slotRefs.current.filter((slot) => slot !== null)
    if (!track || !canvas || slots.length !== DOORS.length) return
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    let disposed = false
    let watch: IntersectionObserver | null = null
    import('./product-portals').then(({ startProductPortals }) => {
      if (disposed) return
      const scene: Scene = startProductPortals(canvas, {
        slots,
        reduced,
        sky,
        onFlight: (flying: boolean) => {
          track.toggleAttribute('data-portal-flight', flying)
        }
      })
      sceneRef.current = scene
      watch = new IntersectionObserver((entries) => scene.setRunning(entries.some((e) => e.isIntersecting)))
      watch.observe(track)
    })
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
    <section
      ref={trackRef}
      aria-label='The product'
      className={cn('group/portals relative isolate overflow-hidden px-6 py-10 md:py-16', !sky && 'bg-background')}
    >
      <canvas ref={canvasRef} aria-hidden className='pointer-events-none absolute inset-0 block size-full' />
      <div className='relative mx-auto grid max-w-4xl gap-12 md:grid-cols-3 md:gap-2 group-data-[portal-flight]/portals:invisible'>
        {DOORS.map((door, i) => (
          <NextLink
            key={door.href}
            href={door.href}
            variant='unstyled'
            className='grid grid-rows-[auto_auto_1fr] justify-items-center gap-4 text-center md:grid-rows-subgrid md:row-span-3'
            onFocus={(event) => {
              if (event.currentTarget.matches(':focus-visible')) setFocused(i)
            }}
            onBlur={() => setFocused((at) => (at === i ? null : at))}
            onClick={(event) => {
              const scene = sceneRef.current
              if (!scene || !matchMedia('(min-width: 48rem) and (prefers-reduced-motion: no-preference)').matches)
                return
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              scene.fly(i, () => router.push(door.href))
            }}
          >
            <Heading
              level={3}
              size='3xl'
              leading='tight'
              weight='medium'
              family='sans'
              tone='foreground'
              className='m-0 lg:text-4xl'
            >
              Vinaya <span className='text-muted-foreground'>{door.name}</span>
            </Heading>
            <span
              aria-hidden='true'
              ref={(el) => {
                slotRefs.current[i] = el
              }}
              // the middle door bigger, the two on the sides smaller, so they read as further back
              className={cn(
                'relative block aspect-square w-full max-w-64 md:max-w-72',
                i !== 1 && 'md:max-w-40 md:self-center'
              )}
            >
              <span className='absolute inset-[3%]'>
                <PortalDoor open={noHover || hovered === i || focused === i} handle={door.handle} />
              </span>
              <span
                className='absolute inset-[3%] [clip-path:polygon(50%_0%,93.3%_25%,93.3%_75%,50%_100%,6.7%_75%,6.7%_25%)]'
                onPointerEnter={() => setHovered(i)}
                onPointerLeave={() => setHovered((at) => (at === i ? null : at))}
              />
            </span>
            {/* balanced and held in from the column's edges, so neighbouring lines never run into each other */}
            <Text size={{ base: 'lg', lg: 'xl' }} tone='muted' className='m-0 max-w-xs text-balance md:mx-2'>
              {door.line}
            </Text>
          </NextLink>
        ))}
      </div>
    </section>
  )
}
