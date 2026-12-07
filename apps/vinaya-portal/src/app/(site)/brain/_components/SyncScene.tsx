'use client'

import { cn } from '@vinaya/ui'
import { useEffect, useRef, useState } from 'react'
import css from './where-it-runs.module.css'

/* Where the Brain runs, drawn: a laptop whose local Log fills with the developer's runs, and a server in the cloud
   whose Log holds the whole team's. Each run the laptop records travels up the sync line to the server, which adds
   it beside the runs of CI and teammates; once it lands, the laptop's line is ticked as synced. The sync runs one way,
   laptop to server. One clock drives it all; under reduced motion it holds one full frame. It is a picture only:
   screen readers get the captions beside it. */

/* one event every PERIOD seconds; a packet takes TRAVEL to reach the server */
const PERIOD = 2.2
const TRAVEL = 1.1
/* other writers reach the server this long into each period, on every other one */
const OTHER_AT = 1.7
const SHOWN = 6
/* the clock starts this many periods in, so both Logs are already full */
const WARM = 7

const LOCAL = [
  'run 128 · developer started',
  'review · round 1 · 3 findings',
  'tests · 412 passed',
  'review · round 2 · approved',
  'merged to main',
  'run 129 · developer started',
  'review · round 1 · ready'
] as const
const OTHERS = [
  ['ci', 'build main · green'],
  ['sam', 'run 77 · paused, waits'],
  ['ci', 'nightly evals · 96%'],
  ['ana', 'run 41 · merged']
] as const

type Line = { key: string; text: string; age: number; who?: string; synced?: boolean }

/** The laptop's lines and the server's lines at time t, newest first. */
function logsAt(t: number) {
  const local: Line[] = []
  const server: Line[] = []
  const last = Math.floor(t / PERIOD)
  for (let k = last; k >= 0 && (local.length < SHOWN || server.length < SHOWN); k--) {
    const at = k * PERIOD
    const text = LOCAL[k % LOCAL.length] ?? ''
    if (local.length < SHOWN) local.push({ key: `l${k}`, text, age: t - at, synced: t >= at + TRAVEL })
    if (k % 2 === 1 && t >= at + OTHER_AT) {
      const [who, other] = OTHERS[((k - 1) / 2) % OTHERS.length] ?? OTHERS[0]
      server.push({ key: `o${k}`, who, text: other, age: t - at - OTHER_AT })
    }
    if (t >= at + TRAVEL) server.push({ key: `s${k}`, who: 'you', text, age: t - at - TRAVEL })
  }
  return { local, server: server.slice(0, SHOWN), last }
}

type Point = readonly [number, number]
type Curve = readonly [Point, Point, Point, Point]

function onCurve([a, b, c, d]: Curve, u: number): Point {
  const v = 1 - u
  const [w0, w1, w2, w3] = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u] as const
  return [w0 * a[0] + w1 * b[0] + w2 * c[0] + w3 * d[0], w0 * a[1] + w1 * b[1] + w2 * c[1] + w3 * d[1]]
}

const ease = (u: number) => u * u * (3 - 2 * u)

/* the two ways the scene is laid out: side by side, and stacked for narrow screens */
const LAYOUTS = {
  wide: {
    box: '0 6 1010 290',
    type: 'text-[11px]',
    laptop: 'translate(10 40)',
    /* the cloud sits so the team Log's top and bottom line up with the laptop's screen */
    cloud: 'translate(545 -12)',
    titles: [],
    sync: [
      [392, 156],
      [470, 156],
      [510, 156],
      [588, 156]
    ] as Curve
  },
  tall: {
    box: '0 0 400 720',
    type: 'text-[13px]',
    laptop: 'translate(0 48)',
    cloud: 'translate(13 470) scale(0.86)',
    sync: [
      [200, 304],
      [200, 380],
      [182, 420],
      [182, 498]
    ] as Curve,
    /* on a narrow screen the captions sit far below the drawing, so each part's name sits above it */
    titles: [
      [8, 28, 'Local Brain'],
      [8, 452, 'Team Brain']
    ]
  }
} as const

/* the cloud's outline, around the server and its Log */
const CLOUD =
  'M60 280H390C430 280 450 250 440 215C435 185 410 170 385 172C390 120 355 80 310 85C290 40 240 20 195 35C155 5 90 15 75 65C35 65 10 95 15 130C-10 145-15 185 0 215C10 260 35 280 60 280Z'

function LogLines({
  lines,
  x,
  y,
  step,
  width,
  type
}: {
  lines: Line[]
  x: number
  y: number
  step: number
  width: number
  type: string
}) {
  return (
    <g className='font-mono'>
      {lines.map((line, i) => {
        const fresh = Math.min(1, line.age / 0.35)
        return (
          <g
            key={line.key}
            transform={`translate(${x} ${y + i * step - (1 - fresh) * 8})`}
            opacity={(i === 0 ? fresh : 1) * (1 - i * 0.12)}
          >
            {i === 0 && <rect x={-6} y={-13} width={width} height={step - 2} rx={3} className='fill-ring/10' />}
            {line.who && (
              <text className={cn(type, line.who === 'you' ? 'fill-ring' : 'fill-muted-foreground')}>{line.who}</text>
            )}
            <text x={line.who ? 34 : 0} className={cn('fill-foreground', type)}>
              {line.text}
            </text>
            {line.synced !== undefined && (
              <text x={width - 18} className={cn(type, line.synced ? 'fill-ring' : 'fill-muted-foreground')}>
                {line.synced ? '✓' : '·'}
              </text>
            )}
          </g>
        )
      })}
    </g>
  )
}

function Scene({ layout, t }: { layout: keyof typeof LAYOUTS; t: number }) {
  const shape = LAYOUTS[layout]
  const { local, server, last } = logsAt(t)
  const at = last * PERIOD
  const out = t - at < TRAVEL ? ease((t - at) / TRAVEL) : null
  const [a, , , d] = shape.sync
  const [b, c] = [shape.sync[1], shape.sync[2]]
  return (
    <svg viewBox={shape.box} className='block h-auto w-full' role='presentation'>
      {shape.titles.map(([x, y, name]) => (
        <text key={name} x={x} y={y} className='fill-foreground font-sans text-[26px]'>
          {name}
        </text>
      ))}
      {/* the sync line between the two Logs */}
      <path
        d={`M${a[0]} ${a[1]}C${b[0]} ${b[1]} ${c[0]} ${c[1]} ${d[0]} ${d[1]}`}
        className={cn('fill-none stroke-border', css.wire)}
        strokeWidth={1.5}
      />
      {out !== null &&
        (() => {
          const [x, y] = onCurve(shape.sync, out)
          return (
            <g>
              <circle cx={x} cy={y} r={9} className='fill-ring/20' />
              <circle cx={x} cy={y} r={4} className='fill-ring' />
            </g>
          )
        })()}

      {/* the laptop and its local Log */}
      <g transform={shape.laptop}>
        <rect x={20} y={0} width={360} height={232} rx={14} className='fill-card stroke-border' strokeWidth={1.5} />
        <rect x={34} y={14} width={332} height={204} rx={6} className='fill-background stroke-border/60' />
        <circle cx={48} cy={30} r={3} className='fill-muted-foreground/40' />
        <circle cx={58} cy={30} r={3} className='fill-muted-foreground/40' />
        <circle cx={68} cy={30} r={3} className='fill-muted-foreground/40' />
        {/* the address bar: the Local Brain answers on this machine only */}
        <rect x={80} y={21} width={276} height={18} rx={9} className='fill-muted' />
        <text x={92} y={34} className='fill-foreground font-mono text-[11px]'>
          localhost:3008
        </text>
        <text x={344} y={34} textAnchor='end' className='fill-muted-foreground font-mono text-[11px]'>
          local Log
        </text>
        <line x1={34} x2={366} y1={44} y2={44} className='stroke-border/60' />
        <LogLines lines={local} x={50} y={70} step={24} width={306} type={shape.type} />
        <path d='M0 232H400L384 252H16Z' className='fill-muted stroke-border' strokeWidth={1.5} />
        <rect x={170} y={232} width={60} height={6} rx={3} className='fill-border' />
      </g>

      {/* the server in the cloud and the team's Log */}
      <g transform={shape.cloud}>
        <path d={CLOUD} className='fill-muted/60 stroke-border' strokeWidth={1.5} />
        <text x={195} y={52} textAnchor='middle' className='fill-muted-foreground font-mono text-[11px]'>
          your team's server
        </text>
        {[0, 1, 2].map((u) => (
          <g key={u} transform={`translate(45 ${105 + u * 44})`}>
            <rect width={80} height={38} rx={5} className='fill-card stroke-border' strokeWidth={1.2} />
            <line x1={12} x2={52} y1={13} y2={13} className='stroke-border' strokeWidth={2} />
            <line x1={12} x2={44} y1={23} y2={23} className='stroke-border' strokeWidth={2} />
            <circle cx={66} cy={18} r={3} className={cn('fill-ring', css.led, css[`led${u}`])} />
          </g>
        ))}
        <rect
          x={140}
          y={66}
          width={272}
          height={204}
          rx={8}
          className='fill-background stroke-border'
          strokeWidth={1.2}
        />
        {/* the address bar: the Team Brain answers at the team's own address, behind its login */}
        <rect x={150} y={73} width={252} height={18} rx={9} className='fill-muted' />
        <text x={162} y={86} className='fill-foreground font-mono text-[11px]'>
          brain.yourteam.com
        </text>
        <text x={390} y={86} textAnchor='end' className='fill-muted-foreground font-mono text-[11px]'>
          team Log
        </text>
        <line x1={140} x2={412} y1={96} y2={96} className='stroke-border/60' />
        <LogLines lines={server} x={154} y={122} step={24} width={248} type={shape.type} />
      </g>
    </svg>
  )
}

/** The laptop and the team's server, their two Logs kept in sync. */
export function SyncScene() {
  const [t, setT] = useState(WARM * PERIOD + TRAVEL)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let frame = 0
    let seen = true
    let clock = WARM * PERIOD
    let before = performance.now()
    const tick = (now: number) => {
      if (seen) clock += Math.min(0.1, (now - before) / 1000)
      before = now
      setT(clock)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    const watch = new IntersectionObserver((entries) => {
      seen = entries.some((e) => e.isIntersecting)
    })
    if (ref.current) watch.observe(ref.current)
    return () => {
      cancelAnimationFrame(frame)
      watch.disconnect()
    }
  }, [])

  return (
    <div ref={ref} aria-hidden>
      <div className='hidden md:block'>
        <Scene layout='wide' t={t} />
      </div>
      <div className='mx-auto max-w-md md:hidden'>
        <Scene layout='tall' t={t} />
      </div>
    </div>
  )
}
