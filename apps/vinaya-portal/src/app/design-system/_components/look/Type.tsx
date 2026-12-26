'use client'

import {
  Card,
  Heading,
  type HeadingVariant,
  ShowcaseHeading,
  Text,
  type TextSize,
  type TextVariant,
  type TypeFamily
} from '@vinaya/ui'
import type { ReactNode } from 'react'
import { HEADING_ROLES, HEADING_SIZES, TEXT_ROLES, TEXT_SIZES } from '../../_data/look'
import { useSchemes } from '../../_lib/theme-schemes'
import { Fact, Line, Rows } from '../page-parts'

const FACES: readonly { family: TypeFamily; name: string; words: string }[] = [
  { family: 'sans', name: 'font-sans', words: 'Words: headlines, sentences, controls' },
  { family: 'mono', name: 'font-mono', words: 'Facts: commands, names, counters, times' }
]

/** The first face a font value names, without its quotes. */
const faceOf = (value: string | undefined) => value?.split(',')[0]?.replace(/["']/g, '').trim()

function Faces() {
  const schemes = useSchemes()
  return (
    <div className='grid gap-3 md:grid-cols-2'>
      {FACES.map(({ family, name, words }) => (
        <Card key={name} variant='flat' className='flex flex-col gap-8 p-6'>
          <Text as='span' variant='figure' family={family} weight={family === 'sans' ? 'semibold' : 'normal'}>
            Aa Gg 09
          </Text>
          <span className='flex flex-col gap-1'>
            <Text as='span' weight='semibold' tone='foreground'>
              {faceOf(schemes?.light[name]) || `var(--${name})`}
            </Text>
            <Text as='span' size='sm' tone='muted'>
              {words}
            </Text>
          </span>
        </Card>
      ))}
    </div>
  )
}

/** One step of a scale: its name, a sample set in it, and its numbers. */
function Step({ name, facts, children }: { name: string; facts: string[]; children: ReactNode }) {
  return (
    <li className='grid gap-x-6 gap-y-3 py-6 md:grid-cols-[--spacing(32)_minmax(0,1fr)_auto] md:items-baseline'>
      <Fact tone='foreground'>{name}</Fact>
      <span className='min-w-0 overflow-hidden wrap-anywhere'>{children}</span>
      <span className='flex flex-col md:text-right'>
        {facts.map((fact) => (
          <Fact key={fact}>{fact}</Fact>
        ))}
      </span>
    </li>
  )
}

function Scale({ title, line, children }: { title: string; line?: string; children: ReactNode }) {
  return (
    <div className='flex flex-col gap-4'>
      <Heading level={3} variant='subtitle' weight='semibold' tone='foreground'>
        {title}
      </Heading>
      {line && <Line className='max-w-160'>{line}</Line>}
      <Rows>{children}</Rows>
    </div>
  )
}

/** Type: two faces, and the roles and sizes `Heading` and `Text` can be set in, each drawn by the component itself. */
export function Type() {
  return (
    <ShowcaseHeading
      id='type-title'
      title='Sans for words, mono for facts'
      line='A title names its role, and the role sets the size.'
      className='gap-16'
    >
      <Faces />
      <Scale title='Heading by role'>
        {(Object.keys(HEADING_ROLES) as HeadingVariant[]).map((variant) => {
          const { sample, facts } = HEADING_ROLES[variant]
          return (
            <Step key={variant} name={variant} facts={[...facts]}>
              <Heading plain variant={variant} weight='semibold' tone='foreground'>
                {sample}
              </Heading>
            </Step>
          )
        })}
      </Scale>
      <Scale title='Text by role'>
        {(Object.keys(TEXT_ROLES) as TextVariant[]).map((variant) => {
          const { sample, facts } = TEXT_ROLES[variant]
          return (
            <Step key={variant} name={variant} facts={[...facts]}>
              <Text variant={variant} tone={variant === 'eyebrow' ? 'accent' : 'foreground'}>
                {sample}
              </Text>
            </Step>
          )
        })}
      </Scale>
      <Scale
        title='Text by size'
        line={`What you write wins: a \`size\` on \`Text\` or \`Heading\` beats the size of its role. \`Heading\` takes ${Object.keys(HEADING_SIZES).length} of them, \`xs\` to \`4xl\`.`}
      >
        {(Object.keys(TEXT_SIZES) as TextSize[]).map((size) => (
          <Step key={size} name={size} facts={[TEXT_SIZES[size]]}>
            <Text size={size} tone='foreground'>
              From plan to merge.
            </Text>
          </Step>
        ))}
      </Scale>
    </ShowcaseHeading>
  )
}
