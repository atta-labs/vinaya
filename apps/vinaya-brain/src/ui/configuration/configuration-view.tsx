'use client'

import { BAR_HEIGHT, Button, Card, cn, Heading, Sheet, SheetContent, SheetTitle, Text, useBarIsAway } from '@vinaya/ui'
import { ChevronRight, Info, Laptop, Menu } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { ConfigurationAnswer } from '@/lib/configuration/answer'
import type { ConfigurationPart } from '@/lib/configuration/settings'
import { PART_ICONS } from './icons'
import { type About, InfoDialog } from './info-dialog'
import { SettingRow } from './setting-row'
import { PageRail, PartTabs, SectionsNav, SettingsNav } from './settings-nav'
import { useNear } from './use-near'

type Read = Extract<ConfigurationAnswer, { state: 'read' }>

/** Where the values came from, and what this computer changes over them. */
export function noteWords({ source, changedHere }: Read): string {
  const only = 'You can only read it here.'
  if (source === 'folder') {
    return `This is the configuration in this computer’s project folder. GitHub could not be read. ${only}`
  }
  if (changedHere === 0) return `This is the team’s configuration, from the main branch on GitHub. ${only}`
  const limits = `${changedHere} ${changedHere === 1 ? 'limit' : 'limits'}`
  return `This is the team’s configuration, with ${limits} changed only on this computer. ${only}`
}

function jump(id: string) {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const place = document.getElementById(id)
  if (!place) return
  const by = place.getBoundingClientRect().top - Number.parseFloat(getComputedStyle(place).scrollMarginTop)
  // a jump up brings the top bar back, so it leaves room for it; a jump down sends it away
  window.scrollBy({ top: by < 0 ? by - BAR_HEIGHT : by, behavior: still ? 'auto' : 'smooth' })
}

/** The screen's name in the middle of the tabs' line, written from left to right once the top bar that marks it is away. */
function ScreenName() {
  const alone = useBarIsAway()
  return (
    <span aria-hidden className='pointer-events-none absolute inset-0 flex items-center justify-center'>
      <Text
        as='span'
        size='sm'
        weight='medium'
        tone='foreground'
        data-slot='screen-name'
        className={cn(
          'transition-[opacity,translate,clip-path] ease-out motion-reduce:transition-none',
          alone
            ? 'translate-x-0 opacity-100 delay-100 duration-500 [clip-path:inset(0_0_0_0)]'
            : '-translate-x-4 opacity-0 duration-150 [clip-path:inset(0_100%_0_0)]'
        )}
      >
        Configuration
      </Text>
    </span>
  )
}

export function ConfigurationView({
  answer,
  part,
  onPart
}: {
  answer: Read
  part: ConfigurationPart
  onPart: (id: string) => void
}) {
  const [about, setAbout] = useState<About | null>(null)
  const [menu, setMenu] = useState(false)
  const ids = useMemo(() => part.sections.flatMap((section) => section.settings.map((setting) => setting.id)), [part])
  const [near, hold] = useNear(ids)
  const marks = new Set(Object.entries(answer.readings).flatMap(([id, reading]) => (reading.team ? [id] : [])))
  const section =
    part.sections.find((each) => each.settings.some((setting) => setting.id === near)) ?? part.sections[0]!
  const pick = (setting: string, to: string) => {
    hold(setting)
    jump(to)
  }
  const Icon = PART_ICONS[part.id]
  const NoteIcon = answer.changedHere > 0 ? Laptop : Info
  return (
    <div data-slot='configuration' data-state='read' data-unlit='' className='flex w-full flex-1 flex-col'>
      <div className='sticky top-(--brain-bar,0px) z-20 bg-background transition-[top] duration-200 ease-out motion-reduce:transition-none max-md:hidden'>
        <PartTabs at={part.id} onPart={onPart} marks={marks} className='px-6' />
        <ScreenName />
      </div>
      <div className='flex w-full flex-1'>
        <div className='sticky top-[calc(var(--brain-bar,0px)+3rem)] hidden max-h-[calc(100dvh-3rem-var(--brain-bar,0px))] transition-[top] duration-200 ease-out motion-reduce:transition-none shrink-0 self-start overflow-y-auto md:block md:w-56 lg:w-64'>
          <SectionsNav part={part} at={section.id} onPick={pick} marks={marks} />
        </div>
        <div className='flex min-w-0 flex-1 flex-col'>
          <div className='sticky top-(--brain-bar,0px) z-20 border-b border-border bg-background px-4 transition-[top] duration-200 ease-out motion-reduce:transition-none md:hidden'>
            <Button
              variant='ghost'
              className='h-13 w-full justify-start gap-3 px-0 has-[>svg]:px-0'
              aria-label='All settings'
              onClick={() => setMenu(true)}
            >
              <Menu aria-hidden />
              <Text as='span' size='sm' tone='muted'>
                {part.name}
              </Text>
              <ChevronRight aria-hidden className='text-muted-foreground' />
              {section.title}
            </Button>
            <Sheet open={menu} onOpenChange={setMenu}>
              <SheetContent side='left' data-unlit='' className='gap-0 p-0'>
                <SheetTitle className='sr-only'>Configuration</SheetTitle>
                <PartTabs at={part.id} onPart={onPart} marks={marks} className='mt-10 px-6' />
                <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain'>
                  <SettingsNav
                    part={part}
                    near={near}
                    marks={marks}
                    onPick={(setting, to) => {
                      setMenu(false)
                      // the page scrolls only once the sheet has let go of it
                      setTimeout(() => pick(setting, to), 350)
                    }}
                  />
                </div>
              </SheetContent>
            </Sheet>
          </div>
          <div className='mx-auto flex w-full max-w-224 flex-1 flex-col px-4 pt-8 pb-10 sm:px-8 md:pt-10'>
            <Heading level={1} variant='docTitle' tone='foreground' className='m-0'>
              <span className='inline-flex items-center gap-3'>
                <Icon size='heading' still />
                {part.name}
              </span>
            </Heading>
            <Text as='p' variant='lead' tone='muted' className='mt-4 mb-0'>
              {part.does}
            </Text>
            <Card variant='inset' data-slot='configuration-note' className='mt-8 flex items-start gap-3 px-4 py-3'>
              <NoteIcon aria-hidden className='mt-0.5 size-4 shrink-0' />
              <Text as='span' size='sm' tone='foreground'>
                {noteWords(answer)}
              </Text>
            </Card>
            {part.sections.map((each) => (
              <section key={each.id} id={each.id} aria-labelledby={`${each.id}-title`} className='scroll-mt-4 pt-14'>
                <Heading level={2} variant='docSection' tone='foreground' id={`${each.id}-title`} className='m-0'>
                  {each.title}
                </Heading>
                <Text as='p' size='md' tone='muted' className='mt-1 mb-0'>
                  {each.line}
                </Text>
                <ul className='mt-3 mb-0 list-none p-0'>
                  {each.settings.map((setting) => {
                    const reading = answer.readings[setting.id]
                    return (
                      <SettingRow
                        key={setting.id}
                        setting={setting}
                        reading={reading}
                        onAbout={() => setAbout({ setting, section: each.id, reading })}
                      />
                    )
                  })}
                </ul>
              </section>
            ))}
          </div>
        </div>
        <div className='sticky top-[calc(var(--brain-bar,0px)+3rem)] hidden max-h-[calc(100dvh-3rem-var(--brain-bar,0px))] transition-[top] duration-200 ease-out motion-reduce:transition-none w-64 shrink-0 self-start overflow-y-auto xl:block'>
          <PageRail section={section} near={near} onPick={pick} marks={marks} />
        </div>
      </div>
      <InfoDialog about={about} onClose={() => setAbout(null)} />
    </div>
  )
}
