'use client'

import { Button, Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle, Text } from '../components'
import { cn } from '../lib/utils'
import { Laptop, ShieldCheck } from 'lucide-react'
import { type SettingReading, valueWords } from '@vinaya/configuration'
import { OWN_FILE, type Setting, type SettingSection } from '@vinaya/configuration'

/** What the computer sign on a section means, and each of its settings that can carry it. */
export function OwnDialog({
  section,
  readings,
  onClose,
  onPick
}: {
  section: SettingSection | null
  readings: Readonly<Record<string, SettingReading>>
  onClose: () => void
  onPick: (setting: string) => void
}) {
  const own: Setting[] = section?.settings.filter((setting) => setting.own) ?? []
  const changed = own.some((setting) => readings[setting.id]?.team !== undefined)
  return (
    <Dialog
      open={section !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      {section && (
        <DialogContent data-unlit=''>
          <DialogHeader>
            <DialogTitle variant='long'>Only on this computer</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div className='flex flex-col gap-5'>
              {(changed || own.some((setting) => setting.own === 'any')) && (
                <Text size='md' tone='foreground' className='m-0'>
                  <Laptop aria-hidden className={cn('mr-2 inline size-4 align-[-0.15em]', changed && 'text-ring')} />
                  This sign means: you may use your own value here, not the team’s. Only this computer uses it.
                </Text>
              )}
              {own.some((setting) => setting.own === 'careful') && (
                <Text size='md' tone='foreground' className='m-0'>
                  <ShieldCheck aria-hidden className='mr-2 inline size-4 align-[-0.15em]' />
                  This sign means: your own value can only be stricter than the team’s. Only this computer uses it.
                </Text>
              )}
              {own.map((setting) => (
                <div key={setting.id} className='flex flex-col gap-2'>
                  <Button
                    variant='link'
                    className='h-auto self-start px-0 py-1 underline underline-offset-4 max-lg:min-h-11'
                    onClick={() => onPick(setting.id)}
                  >
                    {setting.name}
                  </Button>
                  <dl className='m-0 grid grid-cols-2 divide-x divide-border rounded-md border border-border'>
                    {[
                      [
                        'Yours',
                        readings[setting.id]?.team === undefined
                          ? 'Not changed'
                          : valueWords(setting.control, readings[setting.id]?.value, setting.standard)
                      ] as const,
                      [
                        'The team’s',
                        readings[setting.id]?.team ??
                          valueWords(setting.control, readings[setting.id]?.value, setting.standard)
                      ] as const
                    ].map(([term, words]) => (
                      <div key={term} className='flex flex-col gap-0.5 p-3'>
                        <Text as='dt' size='sm' tone='muted'>
                          {term}
                        </Text>
                        <Text as='dd' size='md' weight='semibold' tone='foreground' className='m-0'>
                          {words}
                        </Text>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
              <div className='flex flex-col gap-0.5'>
                <Text as='span' size='sm' tone='muted'>
                  {changed ? 'Where yours comes from' : 'Where you write yours'}
                </Text>
                <Text as='span' size='md' tone='foreground'>
                  The file {OWN_FILE} in the project folder.
                  {changed && ' Take a value out of that file and you use the team’s again.'}
                </Text>
              </div>
            </div>
          </DialogBody>
        </DialogContent>
      )}
    </Dialog>
  )
}
