'use client'

import { Badge, cn, FadeSwap, Frame, Switch, Text, stationCentre as centre, Wire, WireLight } from '@vinaya/ui'
import { ChevronDown, User } from 'lucide-react'
import { motion, useInView, useReducedMotion } from 'motion/react'
import { useRef } from 'react'
import { type At, type Station, AgentStation } from '@/app/(site)/_components/hero-canvas/product-showcase/HarnessShot'
import { LineWords, LoopArc, LoopWords } from '@/app/(site)/_components/hero-canvas/product-showcase/line-parts'
import { iconForName, NamedIcon } from '@/app/(site)/_components/icons'
import { previewOf, SWITCH_STATIONS, type StationKey, wordsOf } from './factory-line'
import { useSwitches } from './FactorySwitches'

/* The factory as one line, drawn as the Harness's stages are (ShippingDetail.tsx): five stages in their tiles on one
   wire, and between them three stations where a person acts or Vinaya does. The wire is green up to the first station
   that waits for a person. Across on a wide screen, down on a narrow one, from the same list. */

type Stop = Station | StationKey

const STOPS: readonly Stop[] = [
  { key: 'define', name: 'Define', does: 'turns the document into tasks', icons: [iconForName('Planner')] },
  'plan',
  { key: 'build', name: 'Build', does: 'builds and reviews each task', icons: [iconForName('Developer')] },
  'merge',
  // `pr` is the tile's own drawing of a pull request
  { key: 'pr', name: 'Merge', does: 'lands the reviewed change', icons: [] },
  { key: 'learn', name: 'Learn', does: 'learns from the runs', icons: [iconForName('Vinaya Brain')] },
  { key: 'propose', name: 'Propose', does: 'proposes a better way to work', icons: [iconForName('Proposals')] },
  'proposal'
]

/** Whose stages they are: over which of the line's columns the mark stands, and the stop it stands before on a phone. */
const OWNERS = [
  { name: 'Vinaya Harness', from: 0.3, to: 4.2, before: 0 },
  { name: 'Vinaya Brain', from: 4.8, to: 6.7, before: 5 }
] as const

/** An owner's name behind its product's icon. */
function Owner({ name }: { name: string }) {
  return (
    <span className='flex items-center gap-2 whitespace-nowrap'>
      <NamedIcon name={name} size='sidebar' weight='fine' still />
      <Text as='span' size='sm' tone='muted' leading='none'>
        {name}
      </Text>
    </span>
  )
}

const END = 'h-2 grow border-t border-input'

/** A station on the wire, as one switch with its two sides: a person, Vinaya. A person's decision is the accent's while
 * the line waits for it. */
function StationSwitch({ station, waiting }: { station: (typeof SWITCH_STATIONS)[number]; waiting: boolean }) {
  const { switches, flip } = useSwitches()
  return (
    <Switch
      checked={switches[station.key]}
      onCheckedChange={() => flip(station.key)}
      sides={[
        <User key='person' aria-hidden className='size-4' />,
        <NamedIcon key='vinaya' name='Vinaya mark' size='sidebar' />
      ]}
      tones={[waiting ? 'accent' : 'muted', 'success']}
      variant={station.built ? 'default' : 'placeholder'}
      aria-label={`${station.name}, ${station.built ? 'built' : 'coming'}: Vinaya acts`}
      className='z-1'
    />
  )
}

/** The light that runs along the wire as far as the work gets: once when the line comes on screen, and once more each
 * time a flip changes how far that is. Moved by a layer as wide as the line, so nothing is laid out again on the way. */
function Runner({ to }: { to: number }) {
  const box = useRef<HTMLDivElement>(null)
  const near = useInView(box)
  const reduced = useReducedMotion()
  return (
    <div ref={box} aria-hidden className='absolute inset-x-0 top-8 overflow-x-clip max-lg:hidden motion-reduce:hidden'>
      {near && !reduced && (
        <motion.div
          key={to}
          className='absolute inset-x-0'
          initial={{ x: centre(0, STOPS.length), opacity: 0 }}
          animate={{ x: [centre(0, STOPS.length), centre(to, STOPS.length)], opacity: [0, 1, 1, 0] }}
          transition={{ duration: 0.9 + to * 0.5, ease: 'easeInOut' }}
        >
          <WireLight className='left-0' />
        </motion.div>
      )}
    </div>
  )
}

/** The way back down a narrow screen, in the wide one's stroke. */
const BACK = 'absolute border-dashed border-muted-foreground lg:hidden'

/** What closes the wire into one track round the stations on a narrow screen: out under the last of them, up the right
 * side and over the top to Define. The wire is the track's left side, so only its two corners are drawn there; the
 * first and the last station carry them on to their tiles. */
function TrackBack() {
  return (
    <div aria-hidden className='lg:hidden'>
      <span className={cn(BACK, 'top-0 right-1/2 left-11 h-16 rounded-tl-2xl border-t border-l')} />
      <span className={cn(BACK, 'inset-y-0 right-0 left-1/2 rounded-r-2xl border-y border-r')} />
      <span className={cn(BACK, 'right-1/2 bottom-0 left-11 h-5 rounded-bl-2xl border-b border-l')} />
      <span className='absolute top-0 right-0 left-11 flex -translate-y-1/2 justify-center'>
        {/* over the top, where the track runs back as their arrow does, on the band's own fill, so it stops on both sides */}
        <LoopWords className='bg-secondary px-2'>the next plan</LoopWords>
      </span>
    </div>
  )
}

export function FactoryLine() {
  const { switches } = useSwitches()
  const words = wordsOf(switches)
  const preview = previewOf(switches)
  const stopsAt = STOPS.findIndex((stop) => typeof stop === 'string' && !switches[stop])
  const last = stopsAt === -1 ? STOPS.length - 1 : stopsAt
  const at = (i: number): At => (stopsAt === -1 || i < stopsAt ? 'done' : i === stopsAt ? 'working' : 'idle')
  const lit = (i: number) => at(i) === 'done'
  return (
    <Frame className='w-full'>
      <div className='relative flex flex-col items-center px-4 pt-4 pb-5 lg:px-6 lg:pt-6'>
        <div className='relative w-full max-w-md lg:mt-44 lg:max-w-none'>
          {STOPS.slice(1).map((stop, i) => (
            <Wire
              key={typeof stop === 'string' ? stop : stop.key}
              at={i}
              of={STOPS.length}
              done={lit(i)}
              className='max-lg:hidden'
            />
          ))}
          <Runner to={last} />
          <LoopArc
            from={STOPS.length - 1}
            to={0}
            of={STOPS.length}
            words='the next plan'
            rise='top'
            className='max-lg:hidden'
          />
          {OWNERS.map(({ name, from, to }) => (
            <div
              key={name}
              className='absolute -top-24 flex items-start gap-3 max-lg:hidden'
              style={{ left: centre(from, STOPS.length), width: `${((to - from) / STOPS.length) * 100}%` }}
            >
              <span aria-hidden className={cn(END, 'border-l')} />
              <span className='-translate-y-1/2'>
                <Owner name={name} />
              </span>
              <span aria-hidden className={cn(END, 'border-r')} />
            </div>
          ))}
          <TrackBack />
          <ol
            aria-label='The factory line'
            className='relative m-0 grid list-none p-0 max-lg:pt-6 max-lg:pb-5 lg:grid-cols-8'
          >
            {STOPS.map((stop, i) => {
              const station = typeof stop === 'string' ? SWITCH_STATIONS.find(({ key }) => key === stop) : undefined
              const owner = OWNERS.find(({ before }) => before === i)
              const waiting = i === stopsAt
              const down = 'absolute left-11 w-px transition-colors duration-700 lg:hidden'
              const tone = (done: boolean) => (done ? 'bg-success' : 'bg-border')
              return (
                <li
                  key={typeof stop === 'string' ? stop : stop.key}
                  aria-current={waiting ? 'step' : undefined}
                  className='min-w-0'
                >
                  {owner && (
                    <div className='relative flex h-10 items-center pl-26 lg:hidden'>
                      {i > 0 && <span aria-hidden className={cn(down, 'inset-y-0', tone(lit(i - 1)))} />}
                      <Owner name={owner.name} />
                    </div>
                  )}
                  <div className='relative flex min-h-22 items-center gap-4 lg:min-h-0 lg:flex-col lg:gap-1'>
                    {i > 0 ? (
                      <span aria-hidden className={cn(down, 'top-0 bottom-1/2', tone(lit(i - 1)))} />
                    ) : (
                      // the way back comes in from above, its arrowhead on the tile's top edge
                      <span aria-hidden className={cn(BACK, 'top-0 bottom-1/2 left-11 mb-7 border-l')}>
                        <ChevronDown
                          className='absolute bottom-0 left-0 size-3.5 -translate-x-1/2 translate-y-1/2 text-muted-foreground'
                          strokeWidth={2.25}
                        />
                      </span>
                    )}
                    {i < STOPS.length - 1 ? (
                      <span aria-hidden className={cn(down, 'top-1/2 bottom-0', tone(lit(i)))} />
                    ) : (
                      <span aria-hidden className={cn(BACK, 'top-1/2 bottom-0 left-11 border-l')} />
                    )}
                    <span className='flex h-16 w-22 shrink-0 items-center justify-center'>
                      {station ? (
                        <StationSwitch station={station} waiting={waiting} />
                      ) : (
                        <span className='flex scale-80'>
                          <AgentStation station={stop as Station} at={at(i)} size='lg' />
                        </span>
                      )}
                    </span>
                    <span className='flex min-w-0 flex-col gap-1 max-lg:pr-7 lg:items-center lg:text-center'>
                      <Text
                        as='span'
                        size='sm'
                        weight='semibold'
                        tone='foreground'
                        leading='tight'
                        className={cn(
                          'whitespace-nowrap',
                          // over its switch, out of the way of the stages' names on both sides
                          // and on the band's own fill, so the way back never runs through it
                          station &&
                            'lg:absolute lg:bottom-full lg:left-1/2 lg:-translate-x-1/2 lg:bg-secondary lg:px-1.5'
                        )}
                      >
                        {station?.name ?? (stop as Station).name}
                      </Text>
                      {station ? (
                        <span className='flex flex-wrap items-center gap-x-2 gap-y-1 lg:flex-col'>
                          <Text
                            as='span'
                            size='sm'
                            tone={waiting ? 'foreground' : 'muted'}
                            leading='snug'
                            className='whitespace-nowrap'
                          >
                            {station.acts[switches[station.key] ? 1 : 0]}
                          </Text>
                          {station.built ? (
                            <Badge variant='status' size='sm' tone='success'>
                              Built
                            </Badge>
                          ) : (
                            <Badge variant='status' size='sm' className='border-dashed border-muted-foreground/60'>
                              Coming
                            </Badge>
                          )}
                        </span>
                      ) : (
                        <Text as='span' size='sm' tone='muted' leading='snug' className='text-balance'>
                          {(stop as Station).does}
                        </Text>
                      )}
                    </span>
                  </div>
                </li>
              )
            })}
          </ol>
        </div>
        {/* said once and whole; the words shown fade over the ones before them, which would be read with them */}
        <p aria-live='polite' className='sr-only'>
          {[`${words.note}.`, words.title, words.line, preview].filter(Boolean).join(' ')}
        </p>
        {/* as tall as its longest words, so flipping a switch never moves the page */}
        <div aria-hidden className='mt-8 w-full max-w-2xl lg:mt-12'>
          <FadeSwap swapKey={JSON.stringify(switches)} className='min-h-54 sm:min-h-36'>
            <div className='flex flex-col items-center gap-1.5 text-center text-balance'>
              <LineWords
                note={words.note}
                status={words.waiting ? 'warning' : 'success'}
                title={words.title}
                line={words.line}
              />
              {preview && (
                <Text as='span' size='sm' tone='muted' className='mt-1'>
                  {preview}
                </Text>
              )}
            </div>
          </FadeSwap>
        </div>
      </div>
    </Frame>
  )
}
