'use client'

import { Button, Text } from '../components'
import { cn } from '../lib/utils'
import { Info } from 'lucide-react'
import type { SettingReading } from '@vinaya/configuration'
import type { Setting, SettingControl } from '@vinaya/configuration'
import { OwnBadge } from './own-badge'
import { SettingValueText } from './setting-value'

/** Where a setting's row stands on the page. */
export const rowId = (id: string) => `setting-${id}`

/** A value of a word or two, which stays beside its name on a phone. */
const isShort = ({ kind }: SettingControl) =>
  kind === 'switch' || kind === 'sides' || kind === 'number' || kind === 'soon'

export function SettingRow({
  setting,
  reading,
  onAbout
}: {
  setting: Setting
  reading: SettingReading | undefined
  onAbout: () => void
}) {
  const { control, more } = setting
  const changed = reading?.team !== undefined
  const short = isShort(control)
  const open = more && reading?.value !== false
  return (
    <li
      id={rowId(setting.id)}
      data-setting={setting.id}
      className={cn(
        'relative flex scroll-mt-20 flex-col gap-2 border-b border-border py-3',
        changed && 'before:absolute before:inset-y-3 before:-left-4 before:w-0.5 before:bg-ring'
      )}
    >
      <div
        className={cn(
          'flex gap-x-6 gap-y-3',
          short ? 'items-center justify-between' : 'flex-col items-start lg:flex-row lg:items-center lg:justify-between'
        )}
      >
        <div className='flex min-w-0 flex-col gap-0.5 sm:max-w-md'>
          <span className='flex flex-wrap items-center'>
            <span className='flex items-center'>
              <Text as='span' size='md' weight='semibold' tone='foreground'>
                {setting.name}
              </Text>
              <Button
                variant='ghost'
                size='icon'
                aria-label={`About: ${setting.name}`}
                onClick={onAbout}
                className='-my-3 shrink-0 text-muted-foreground max-lg:size-11'
              >
                <Info aria-hidden />
              </Button>
            </span>
            {(setting.own || reading?.locked) && (
              <OwnBadge state={changed ? 'yours' : reading?.locked ? 'locked' : (setting.own ?? 'any')} />
            )}
          </span>
          <Text as='span' size='md' tone='muted'>
            {setting.line}
          </Text>
        </div>
        <span
          className={cn(
            'flex flex-col',
            short ? 'shrink-0 items-end text-right' : 'max-w-full lg:max-w-80 lg:items-end'
          )}
        >
          <SettingValueText control={control} value={reading?.value} />
          {changed && (
            <Text as='p' size='sm' tone='accent' className={cn('mt-2 mb-0', short && 'max-sm:max-w-28')}>
              Yours, not the team’s {reading.team}
            </Text>
          )}
        </span>
      </div>
      {open && (
        <ul className='m-0 flex list-none flex-col gap-1 border-l border-border p-0 pl-4'>
          {more.map((each, index) => (
            <li
              key={each.label}
              className={cn(
                'flex gap-x-6 gap-y-2',
                isShort(each.control)
                  ? 'items-center justify-between'
                  : 'flex-col lg:flex-row lg:items-center lg:justify-between'
              )}
            >
              <Text as='span' size='md' tone='muted'>
                {each.label}
              </Text>
              <SettingValueText control={each.control} value={reading?.more?.[index]} />
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}
