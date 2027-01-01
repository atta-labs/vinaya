'use client'

import { Button, Card, Text } from '../components'
import { Laptop, TriangleAlert } from 'lucide-react'
import { type ConfigurationAnswer, type ConfigurationPart, OWN_FILE, valueWords } from '@vinaya/configuration'
import { OwnBadge } from './own-badge'

type Read = Extract<ConfigurationAnswer, { state: 'read' }>

/**
 * What a reader of the open part would otherwise miss: each value this computer changes, beside what the team has, and
 * any trouble with the files the values come from. With none of these there is no note.
 */
export function ConfigurationNote({
  answer,
  part,
  onPick
}: {
  answer: Read
  part: ConfigurationPart
  onPick: (setting: string) => void
}) {
  const { source, readings, ownFile } = answer
  const own = part.sections.flatMap((section) => section.settings.filter((setting) => setting.own))
  const mine = own.filter((setting) => readings[setting.id]?.team !== undefined)
  const left = own.filter((setting) => readings[setting.id]?.team === undefined)
  const trouble = own.length > 0 && ownFile !== undefined && (ownFile.refused || ownFile.strict || ownFile.ignored > 0)
  if (source === 'github' && mine.length === 0 && !trouble) return null
  return (
    <Card variant='inset' data-slot='configuration-note' className='mt-8 flex flex-col gap-3 px-4 py-3'>
      {source === 'folder' && (
        <div className='flex items-start gap-3'>
          <TriangleAlert aria-hidden className='mt-0.5 size-4 shrink-0 text-warning' />
          <Text as='span' size='sm' tone='foreground'>
            These settings come from this computer’s project folder, not from GitHub.
          </Text>
        </div>
      )}
      {own.length > 0 && (ownFile?.refused || ownFile?.strict) && (
        <div className='flex items-start gap-3'>
          <TriangleAlert aria-hidden className='mt-0.5 size-4 shrink-0 text-warning' />
          <Text as='span' size='sm' tone='foreground'>
            Your own file, {OWN_FILE}, has a mistake.
            {ownFile.refused && ' Until you correct it, Vinaya may not start work here.'}
            {ownFile.strict &&
              ' Where a setting can only be stricter and yours is not clear, the strictest value is used.'}
          </Text>
        </div>
      )}
      {mine.length > 0 && (
        <div className='flex items-start gap-3'>
          <Laptop aria-hidden className='mt-0.5 size-4 shrink-0 text-ring' />
          <div className='flex min-w-0 flex-1 flex-col'>
            <Text as='span' size='sm' weight='semibold' tone='foreground'>
              On this computer, {mine.length === 1 ? '1 is' : `${mine.length} are`} yours
            </Text>
            <ul className='m-0 list-none p-0'>
              {mine.map((setting) => (
                <li key={setting.id} className='flex flex-wrap items-center gap-x-2'>
                  <Button
                    variant='link'
                    size='sm'
                    className='h-auto px-0 py-1 underline underline-offset-4 max-lg:min-h-11'
                    onClick={() => onPick(setting.id)}
                  >
                    {setting.name}
                  </Button>
                  <Text as='span' size='sm' tone='foreground'>
                    {valueWords(setting.control, readings[setting.id]?.value, setting.standard)}, not the team’s{' '}
                    {readings[setting.id]?.team}
                  </Text>
                </li>
              ))}
            </ul>
            {left.length > 0 && (
              <Text as='span' size='sm' tone='muted' className='flex flex-wrap items-center gap-1 pt-1'>
                You can change {left.length} more. Look for
                {(['any', 'careful'] as const)
                  .filter((kind) => left.some((setting) => setting.own === kind))
                  .map((kind) => (
                    <OwnBadge key={kind} state={kind} />
                  ))}
              </Text>
            )}
          </div>
        </div>
      )}
      {own.length > 0 && ownFile !== undefined && ownFile.ignored > 0 && (
        <div className='flex items-start gap-3'>
          <TriangleAlert aria-hidden className='mt-0.5 size-4 shrink-0 text-warning' />
          <Text as='span' size='sm' tone='foreground'>
            Vinaya ignores {ownFile.ignored === 1 ? '1 other setting' : `${ownFile.ignored} other settings`} in your own
            file, {OWN_FILE}.
          </Text>
        </div>
      )}
    </Card>
  )
}
