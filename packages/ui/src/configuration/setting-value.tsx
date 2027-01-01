'use client'

import { Badge, Text } from '../components'
import { Check, Minus } from 'lucide-react'
import { type SettingControl, type SettingValue, valueWords } from '@vinaya/configuration'

/** One value in words. The screen changes nothing, so no value looks like something to press or to fill in. */
export function SettingValueText({ control, value }: { control: SettingControl; value: SettingValue | undefined }) {
  if (control.kind === 'soon') {
    return (
      <Badge variant='label' size='sm'>
        Soon
      </Badge>
    )
  }
  const Sign = control.kind === 'switch' && typeof value === 'boolean' ? (value ? Check : Minus) : null
  const quiet = value === undefined || value === '' || value === false
  return (
    <Text
      as='span'
      size='md'
      weight='medium'
      tone={quiet && control.kind !== 'sides' ? 'muted' : 'foreground'}
      family={control.kind === 'text' && value ? 'mono' : undefined}
      data-slot='setting-value'
      className='flex min-w-0 items-center gap-2 break-words lg:text-right'
    >
      {Sign && <Sign aria-hidden className='size-4 shrink-0' />}
      {valueWords(control, value)}
    </Text>
  )
}
