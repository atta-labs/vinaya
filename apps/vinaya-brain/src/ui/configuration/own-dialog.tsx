'use client'

import { Button, Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle, Text } from '@vinaya/ui'
import { Laptop } from 'lucide-react'
import type { SettingReading } from '@/lib/configuration/answer'
import { OWN_FILE, type Setting, type SettingSection } from '@/lib/configuration/settings'
import { valueWords } from './words'

/** What the computer sign on a section means, and each of its settings that carries it. */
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
  const mine: Setting[] = section?.settings.filter((setting) => readings[setting.id]?.team !== undefined) ?? []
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
              <Text size='md' tone='foreground' className='m-0'>
                <Laptop aria-hidden className='mr-2 inline size-4 align-[-0.15em] text-ring' />
                This sign means: here you use your own value, not the team’s. Nobody else gets it.
              </Text>
              {mine.map((setting) => (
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
                      ['Yours', valueWords(setting.control, readings[setting.id]?.value)] as const,
                      ['The team’s', readings[setting.id]?.team] as const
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
                  Where it comes from
                </Text>
                <Text as='span' size='md' tone='foreground'>
                  The file {OWN_FILE} in the project folder. Take a value out of that file and you use the team’s again.
                </Text>
              </div>
            </div>
          </DialogBody>
        </DialogContent>
      )}
    </Dialog>
  )
}
