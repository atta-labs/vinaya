'use client'

import { Button, Input, Select, SelectTrigger, SelectValue, Switch, Text } from '@vinaya/ui'
import { Minus, Plus } from 'lucide-react'
import type { SettingValue } from '@/lib/configuration/answer'
import { isNumberText, numberUnit, type SettingControl } from '@/lib/configuration/settings'
import { NOT_KNOWN, valueWords } from './words'

/**
 * One value in the look of the control that would change it. Nothing here can be changed: each control is read only or
 * disabled, out of the keyboard's order, and still says its value to assistive technology.
 */
export function ReadOnlyControl({
  label,
  control,
  value
}: {
  label: string
  control: SettingControl
  value: SettingValue | undefined
}) {
  if (control.kind === 'soon') return <Switch aria-label={label} variant='placeholder' disabled checked={false} />
  if (value === undefined || control.kind === 'plain' || (control.kind === 'sides' && typeof value === 'string')) {
    return (
      <Text as='span' size='md' weight='medium' tone='foreground' className='lg:text-right'>
        {value === undefined ? NOT_KNOWN : String(value)}
      </Text>
    )
  }
  if (control.kind === 'switch') {
    return (
      <span className='flex items-center gap-3'>
        <Text as='span' size='sm' tone='muted' aria-hidden>
          {value ? 'On' : 'Off'}
        </Text>
        <Switch aria-label={label} checked={value === true} readOnly />
      </span>
    )
  }
  if (control.kind === 'sides') {
    return (
      <Switch
        aria-label={`${label}: ${valueWords(control, value)}`}
        sides={control.options}
        tones={['primary', 'primary']}
        checked={value === true}
        readOnly
      />
    )
  }
  if (control.kind === 'select') {
    return (
      <Select value={String(value)}>
        <SelectTrigger aria-label={`${label}: ${String(value)}`} className='max-lg:h-11' readOnly>
          <SelectValue />
        </SelectTrigger>
      </Select>
    )
  }
  // a limit that is off answers in words, which a number's box cannot hold
  if (control.kind === 'number' && isNumberText(String(value))) {
    const unit = numberUnit(String(value), control.unit)
    return (
      <span className='flex items-center gap-3'>
        <span className='flex items-center rounded-md border border-muted-foreground/70 dark:bg-input/30'>
          <Button variant='ghost' size='icon' aria-label={`Less: ${label}`} disabled className='max-lg:size-11'>
            <Minus aria-hidden />
          </Button>
          <Input
            aria-label={`${label}, ${unit}`}
            value={String(value)}
            readOnly
            tabIndex={-1}
            className='w-11 border-0 px-0 text-center font-semibold dark:bg-transparent'
          />
          <Button variant='ghost' size='icon' aria-label={`More: ${label}`} disabled className='max-lg:size-11'>
            <Plus aria-hidden />
          </Button>
        </span>
        <Text as='span' size='md' tone='muted' className='w-16'>
          {unit}
        </Text>
      </span>
    )
  }
  return (
    <Input
      aria-label={label}
      value={String(value)}
      placeholder='Empty'
      spellCheck={false}
      readOnly
      tabIndex={-1}
      className='font-mono max-lg:h-11 lg:w-72'
    />
  )
}
