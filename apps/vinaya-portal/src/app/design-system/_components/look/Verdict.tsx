'use client'

import { type ColorScheme, Text } from '@vinaya/ui'
import { Check, X } from 'lucide-react'
import { contrastOf, type Limit, passes } from '../../_lib/contrast'
import type { ColourTest } from '../../_data/colour-roles'
import { useSchemes } from '../../_lib/theme-schemes'
import { wear } from './scheme-ground'

const LIMIT_WORDS: Record<Limit, string> = { text: 'AA', shape: '3:1' }

/** What a pair measures in one scheme, and for each limit it has to keep, whether it does: a sign, a word and a colour. */
export function Verdict({ scheme, tests }: { scheme: ColorScheme; tests: readonly ColourTest[] }) {
  const schemes = useSchemes()
  const values = schemes?.[scheme]
  const first = tests[0]
  if (!first) return null
  const ratio = values ? contrastOf(values[first.ink], values[first.on]) : null
  return (
    <span className='flex shrink-0 flex-col items-end gap-1 text-right'>
      <Text as='span' size='sm' family='mono' leading='none'>
        {ratio === null ? '–' : ratio.toFixed(2)}
      </Text>
      {ratio !== null &&
        tests.map(({ limit }) => {
          const ok = passes(ratio, limit)
          const Sign = ok ? Check : X
          return (
            <Text
              key={limit}
              as='span'
              size='2xs'
              family='mono'
              leading='tight'
              className='flex items-center gap-1 whitespace-nowrap'
              style={wear(schemes, scheme, { color: ok ? 'success' : 'destructive' })}
            >
              <Sign aria-hidden className='size-3' />
              {LIMIT_WORDS[limit]} {ok ? 'pass' : 'fail'}
            </Text>
          )
        })}
    </span>
  )
}
