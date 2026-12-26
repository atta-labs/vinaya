'use client'

import { Frame, FrameSurface, Heading, ShowcaseHeading, Text } from '@vinaya/ui'
import { RADIUS_STEPS, SPACE_STEPS } from '../../_data/look'
import { useSchemes } from '../../_lib/theme-schemes'
import { Fact, Line, Rows } from '../page-parts'
import { pixels } from './lengths'

const inPixels = (value: number | null) => (value === null ? '–' : `${value}px`)

function Corners({ radius }: { radius: number | null }) {
  return (
    <ul className='grid grid-cols-2 gap-x-3 gap-y-8 md:grid-cols-4'>
      {RADIUS_STEPS.map(({ name, className, off, worn }) => (
        <li key={name} className='flex flex-col gap-1'>
          <span aria-hidden className={`mb-2 h-24 border border-border bg-secondary ${className}`} />
          <span className='flex justify-between'>
            <Fact tone='foreground'>{name}</Fact>
            <Fact>{inPixels(radius === null ? null : radius + off)}</Fact>
          </span>
          <Fact>--radius{off === 0 ? '' : off > 0 ? ` + ${off}px` : ` - ${-off}px`}</Fact>
          <Text as='span' size='xs' tone='muted'>
            {worn}
          </Text>
        </li>
      ))}
    </ul>
  )
}

function Gaps({ step }: { step: number | null }) {
  return (
    <Rows>
      {SPACE_STEPS.map(({ name, code, steps }) => (
        <li key={name} className='flex items-center gap-4 py-4'>
          <Text as='span' size='sm' tone='foreground' className='w-32 shrink-0 md:w-52'>
            {name}
          </Text>
          <Fact className='w-14 shrink-0 md:w-24'>{code}</Fact>
          <span className='min-w-0 flex-1 overflow-hidden'>
            {step !== null && (
              <span
                aria-hidden
                className='block h-3 border-x border-ring bg-ring/12'
                style={{ width: `${steps * step}px` }}
              />
            )}
          </span>
          <Fact>{inPixels(step === null ? null : steps * step)}</Fact>
        </li>
      ))}
    </Rows>
  )
}

/** Space and radius: both counted from one theme value each, read live. */
export function SpaceAndRadius() {
  const schemes = useSchemes()
  const [radius, spacing] = [schemes?.light.radius, schemes?.light.spacing].map(pixels)
  return (
    <ShowcaseHeading
      id='space-and-radius-title'
      title='One step, one corner'
      line='The theme gives one spacing value and one radius. Every gap and every corner is counted from them.'
      className='gap-16'
    >
      <div className='flex flex-col gap-6'>
        <Heading level={3} variant='subtitle' weight='semibold' tone='foreground'>
          Radius
        </Heading>
        <Corners radius={radius ?? null} />
      </div>
      <div className='grid items-center gap-8 md:grid-cols-2'>
        <Frame>
          <FrameSurface className='h-44'>{null}</FrameSurface>
        </Frame>
        <div className='flex flex-col gap-3'>
          <Heading level={3} variant='subtitle' weight='semibold' tone='foreground'>
            A nested corner runs parallel
          </Heading>
          <Line size='md'>
            The tile’s corner is the panel’s corner less the band, so the band keeps one thickness all the way round.
          </Line>
          {radius != null && spacing != null && (
            <Fact>
              {radius + 12}px panel - {spacing * 2}px band = {radius + 12 - spacing * 2}px tile
            </Fact>
          )}
        </div>
      </div>
      <div className='flex flex-col gap-6'>
        <Heading level={3} variant='subtitle' weight='semibold' tone='foreground'>
          The gaps that repeat
        </Heading>
        <Gaps step={spacing ?? null} />
      </div>
    </ShowcaseHeading>
  )
}
