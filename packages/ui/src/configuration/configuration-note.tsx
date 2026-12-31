'use client'

import { Button, Card, Text } from '../components'
import { Info, Laptop, TriangleAlert } from 'lucide-react'
import type { ConfigurationAnswer } from '@vinaya/configuration'
import { type ConfigurationPart, OWN_FILE } from '@vinaya/configuration'
import { OwnBadge } from './own-badge'
import { valueWords } from './words'

type Read = Extract<ConfigurationAnswer, { state: 'read' }>

/** Whose values the open part shows, and each one of them this computer changes, beside what the team has. */
export function ConfigurationNote({
  answer,
  part,
  visitor,
  onPick
}: {
  answer: Read
  part: ConfigurationPart
  visitor: boolean
  onPick: (setting: string) => void
}) {
  const { source, readings, ownFile } = answer
  const own = part.sections.flatMap((section) => section.settings.filter((setting) => setting.own))
  const mine = own.filter((setting) => readings[setting.id]?.team !== undefined)
  const left = own.length - mine.length
  return (
    <Card variant='inset' data-slot='configuration-note' className='mt-8 flex flex-col gap-3 px-4 py-3'>
      <div className='flex items-start gap-3'>
        <Info aria-hidden className='mt-0.5 size-4 shrink-0' />
        <Text as='span' size='sm' tone='foreground'>
          {visitor ? 'These are the settings Vinaya’s own team uses.' : 'These are the team’s settings.'} You can only
          read them here.
        </Text>
      </div>
      {source === 'folder' && (
        <div className='flex items-start gap-3'>
          <TriangleAlert aria-hidden className='mt-0.5 size-4 shrink-0 text-warning' />
          <Text as='span' size='sm' tone='foreground'>
            These come from this computer’s project folder, not from GitHub.
          </Text>
        </div>
      )}
      {own.length === 0 ? null : ownFile?.refused ? (
        <div className='flex items-start gap-3'>
          <TriangleAlert aria-hidden className='mt-0.5 size-4 shrink-0 text-warning' />
          <Text as='span' size='sm' tone='foreground'>
            Your own file, {OWN_FILE}, has a mistake, so Vinaya refuses it. The values here are the team’s.
          </Text>
        </div>
      ) : mine.length > 0 ? (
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
                    {valueWords(setting.control, readings[setting.id]?.value)}, not the team’s{' '}
                    {readings[setting.id]?.team}
                  </Text>
                </li>
              ))}
            </ul>
            {left > 0 && (
              <Text as='span' size='sm' tone='muted'>
                {left} more can be yours. Look for <OwnBadge mine={false} />
              </Text>
            )}
          </div>
        </div>
      ) : (
        <div className='flex items-start gap-3'>
          <Laptop aria-hidden className='mt-0.5 size-4 shrink-0' />
          <Text as='span' size='sm' tone='foreground'>
            {own.length} can be yours, only on your computer. Look for <OwnBadge mine={false} />
          </Text>
        </div>
      )}
      {own.length > 0 && ownFile !== undefined && ownFile.ignored > 0 && (
        <div className='flex items-start gap-3'>
          <TriangleAlert aria-hidden className='mt-0.5 size-4 shrink-0 text-warning' />
          <Text as='span' size='sm' tone='foreground'>
            Vinaya ignores {ownFile.ignored === 1 ? '1 other setting' : `${ownFile.ignored} other settings`} in your own
            file, {OWN_FILE}. Only {own.length} can be yours.
          </Text>
        </div>
      )}
    </Card>
  )
}
