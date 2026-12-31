'use client'

import { Button, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle, Text } from '../components'
import { VINAYA_SITE_URL } from '../footer/vinaya-footer'
import { NextLink } from '../lib/next-link'
import { cn } from '../lib/utils'
import { ExternalLink } from 'lucide-react'
import type { SettingReading } from '@vinaya/configuration'
import { OWN_FILE, OWN_SETTINGS, type Setting, type SettingSection } from '@vinaya/configuration'
import { valueWords } from './words'

export type About = { setting: Setting; section: SettingSection['id']; reading: SettingReading | undefined }

/** Settings set elsewhere, and keys that are not configuration keys: an environment variable, a command, or none. */
function inConfigFile({ setting, section }: About): boolean {
  return section !== 'set-in-another-place' && !/^(env |brain |No key yet)/.test(setting.key)
}

function whoWords({ setting, reading }: About): string {
  // asked of the list, because a visitor's page takes the mark off the setting itself
  if (!OWN_SETTINGS.some((own) => own.id === setting.id))
    return 'The team, for everyone. You cannot change it only for yourself.'
  if (reading?.team === undefined) {
    return `The team, for everyone. And each developer, only for their own computer, in the file ${OWN_FILE} in the project folder.`
  }
  return `You did, only for this computer, in the file ${OWN_FILE} in the project folder. Take it out of that file and you use the team’s value again.`
}

export function InfoDialog({
  about,
  visitor,
  onClose
}: {
  about: About | null
  visitor: boolean
  onClose: () => void
}) {
  return (
    <Dialog
      open={about !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      {about && (
        <DialogContent data-unlit=''>
          <DialogHeader>
            <DialogTitle variant='long'>{about.setting.name}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div className='flex flex-col gap-5'>
              <Text size='md' tone='foreground' className='m-0'>
                {about.setting.line}
              </Text>
              <div className='flex flex-col gap-0.5'>
                <Text as='span' size='sm' tone='muted'>
                  What you get
                </Text>
                <Text as='span' size='md' tone='foreground'>
                  {about.setting.gives}
                </Text>
              </div>
              <dl
                className={cn(
                  'm-0 grid divide-x divide-border rounded-md border border-border',
                  about.reading?.team === undefined ? 'grid-cols-2' : 'grid-cols-3'
                )}
              >
                {[
                  [
                    visitor ? 'Vinaya’s team uses' : 'You use now',
                    valueWords(about.setting.control, about.reading?.value, about.setting.standard)
                  ] as const,
                  ...(about.reading?.team === undefined ? [] : [['The team’s', about.reading.team] as const]),
                  ['Default', about.setting.standard] as const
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
              {inConfigFile(about) && (
                <div className='flex flex-col gap-0.5'>
                  <Text as='span' size='sm' tone='muted'>
                    {about.reading?.team === undefined ? 'Who can change it' : 'Who changed it'}
                  </Text>
                  <Text as='span' size='md' tone='foreground'>
                    {whoWords(about)}
                  </Text>
                </div>
              )}
              <div className='flex flex-col gap-0.5'>
                <Text as='span' size='sm' tone='muted'>
                  {inConfigFile(about) ? 'Name in the config file' : 'Not in the config file. You set it with'}
                </Text>
                <code className='font-mono text-sm break-words text-foreground'>{about.setting.key}</code>
              </div>
            </div>
          </DialogBody>
          <DialogFooter className='sm:items-center sm:justify-between'>
            {about.setting.undocumented ? (
              <Text as='span' size='sm' tone='muted'>
                The docs do not explain this one yet. This is the nearest page.
              </Text>
            ) : (
              <span />
            )}
            <Button asChild variant='outline' className='max-lg:h-11'>
              <NextLink
                variant='unstyled'
                href={`${VINAYA_SITE_URL}/docs/${about.setting.doc}`}
                target='_blank'
                rel='noreferrer'
              >
                Read the docs
                <ExternalLink aria-hidden />
              </NextLink>
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}
