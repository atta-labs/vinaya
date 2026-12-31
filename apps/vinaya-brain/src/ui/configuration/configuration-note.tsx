'use client'

import { Button, Card, Text } from '@vinaya/ui'
import { Info, Laptop, TriangleAlert } from 'lucide-react'
import type { ConfigurationAnswer } from '@/lib/configuration/answer'
import { OWN_FILE, OWN_SETTINGS } from '@/lib/configuration/settings'
import { OwnBadge } from './own-badge'
import { valueWords } from './words'

type Read = Extract<ConfigurationAnswer, { state: 'read' }>

function sourceWords(source: Read['source']): string {
  return source === 'folder'
    ? 'This is the configuration in this computer’s project folder. GitHub could not be read.'
    : 'This is the team’s configuration, from the main branch on GitHub.'
}

/** Where the values came from, and each one this computer changes, beside what the team has. */
export function ConfigurationNote({ answer, onPick }: { answer: Read; onPick: (setting: string) => void }) {
  const { source, readings, ownFile } = answer
  const mine = OWN_SETTINGS.filter((setting) => readings[setting.id]?.team !== undefined)
  return (
    <Card variant='inset' data-slot='configuration-note' className='mt-8 flex flex-col gap-3 px-4 py-3'>
      <div className='flex items-start gap-3'>
        <Info aria-hidden className='mt-0.5 size-4 shrink-0' />
        <Text as='span' size='sm' tone='foreground'>
          {sourceWords(source)} You can only read it here.
        </Text>
      </div>
      {ownFile?.refused ? (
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
              On this computer you use {mine.length === 1 ? '1 value' : `${mine.length} values`} of your own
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
          </div>
        </div>
      ) : (
        <div className='flex items-start gap-3'>
          <Laptop aria-hidden className='mt-0.5 size-4 shrink-0' />
          <Text as='span' size='sm' tone='foreground'>
            A developer can change {OWN_SETTINGS.length} limits for their own computer. Look for{' '}
            <OwnBadge mine={false} />
          </Text>
        </div>
      )}
      {ownFile !== undefined && ownFile.ignored > 0 && (
        <div className='flex items-start gap-3'>
          <TriangleAlert aria-hidden className='mt-0.5 size-4 shrink-0 text-warning' />
          <Text as='span' size='sm' tone='foreground'>
            Vinaya ignores {ownFile.ignored === 1 ? '1 other setting' : `${ownFile.ignored} other settings`} in your own
            file, {OWN_FILE}. Only {OWN_SETTINGS.length} limits can be yours.
          </Text>
        </div>
      )}
    </Card>
  )
}
