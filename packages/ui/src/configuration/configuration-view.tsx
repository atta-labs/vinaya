'use client'

import { BAR_HEIGHT, BAR_SLIDE, BAR_HIDES } from '../brain/bar-away'
import { Badge, Button, Heading, Sheet, SheetContent, SheetTitle, Text, ReadingBar } from '../components'
import { cn } from '../lib/utils'
import { Eye, Info, Menu } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ConfigurationAnswer } from '@vinaya/configuration'
import type { ConfigurationPart, SettingSection } from '@vinaya/configuration'
import { ConfigurationNote } from './configuration-note'
import { type About, InfoDialog } from './info-dialog'
import { OwnBadge } from './own-badge'
import { OwnDialog } from './own-dialog'
import { rowId, SettingRow } from './setting-row'
import { PartsNav } from './settings-nav'

type Read = Extract<ConfigurationAnswer, { state: 'read' }>

function jump(id: string) {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const place = document.getElementById(id)
  if (!place) return
  const by = place.getBoundingClientRect().top - Number.parseFloat(getComputedStyle(place).scrollMarginTop)
  // a jump up brings the top bar back, so it leaves room for it; a jump down sends it away
  window.scrollBy({ top: by < 0 || !BAR_HIDES ? by - BAR_HEIGHT : by, behavior: still ? 'auto' : 'smooth' })
}

/** Says for the whole screen that it only shows: beside the tabs, where it stays in view, and on a phone beside the title. */
function ReadOnlySign() {
  return (
    <Badge variant='label' size='sm' data-slot='read-only' className='gap-1.5'>
      <Eye aria-hidden className='size-3.5' />
      Read only
    </Badge>
  )
}

export function ConfigurationView({
  answer,
  part,
  visitor,
  open,
  onOpen
}: {
  answer: Read
  part: ConfigurationPart
  /** The reader is not of the team whose settings these are. */
  visitor: boolean
  /** The section named in the address; the part's first when none is. */
  open: string | null
  onOpen: (part: string, section?: string) => void
}) {
  const [about, setAbout] = useState<About | null>(null)
  const [menu, setMenu] = useState(false)
  const [own, setOwn] = useState<SettingSection | null>(null)
  // one section is one page
  const section = part.sections.find((each) => each.id === open) ?? part.sections[0]!
  const ids = useMemo(() => section.settings.map((setting) => setting.id), [section.id])
  const marks = new Set(Object.entries(answer.readings).flatMap(([id, reading]) => (reading.team ? [id] : [])))
  // once the page's title has gone under the top bar, the reading bar names it
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const look = () => setScrolled(window.scrollY > 80)
    look()
    window.addEventListener('scroll', look, { passive: true })
    return () => window.removeEventListener('scroll', look)
  }, [section.id])
  // a setting of another page is reached once that page is open
  const waiting = useRef<string | null>(null)
  const pick = (setting: string, to: string) => {
    if (!ids.includes(setting)) {
      const holds = part.sections.find((each) => each.settings.some((one) => one.id === setting))
      if (!holds) return
      waiting.current = setting
      return onOpen(part.id, holds.id)
    }
    jump(to)
  }
  useEffect(() => {
    const setting = waiting.current
    if (setting === null || !ids.includes(setting)) return
    waiting.current = null
    pick(setting, rowId(setting))
  }, [section.id])
  const parts = (close?: () => void) => {
    // in the phone's sheet the page scrolls only once the sheet has let go of it
    const after = (go: () => void) => {
      if (!close) return go()
      close()
      setTimeout(go, 350)
    }
    return (
      <PartsNav
        at={part.id}
        section={section.id}
        marks={marks}
        onPart={(id) => after(() => onOpen(id))}
        onSection={(id, to) => after(() => onOpen(id, to))}
      />
    )
  }
  return (
    <div data-slot='configuration' data-state='read' data-unlit='' className='flex w-full flex-1 flex-col'>
      <div className='flex w-full flex-1'>
        <div
          className={cn(
            'sticky top-(--brain-bar,0px) hidden max-h-[calc(100dvh-var(--brain-bar,0px))] shrink-0 self-start overflow-y-auto md:block md:w-56 lg:w-64',
            BAR_SLIDE
          )}
        >
          {parts()}
        </div>
        <div className='flex min-w-0 flex-1 flex-col'>
          <ReadingBar
            shown={scrolled}
            title={part.name}
            section={section.title}
            className='top-(--brain-bar,0px)'
            boxClassName='max-w-224 px-4 sm:px-8'
          />
          <div className='mx-auto flex w-full max-w-224 flex-1 flex-col px-4 pt-8 pb-10 sm:px-8'>
            {/* the list at the left names the part; where it is folded away, this line does */}
            <div className='flex items-center gap-3 md:hidden'>
              <Button
                variant='ghost'
                size='icon'
                className='-ml-2 size-11'
                aria-label='All settings'
                onClick={() => setMenu(true)}
              >
                <Menu aria-hidden />
              </Button>
              <Text variant='eyebrow' tone='muted'>
                {part.name}
              </Text>
              <span className='ml-auto'>
                <ReadOnlySign />
              </span>
            </div>
            <ConfigurationNote answer={answer} part={part} onPick={(setting) => pick(setting, rowId(setting))} />
            {[section].map((each) => {
              const can = each.settings.filter((setting) => setting.own)
              const mine = each.settings.filter((setting) => marks.has(setting.id)).length
              return (
                <section
                  key={each.id}
                  id={each.id}
                  aria-labelledby={`${each.id}-title`}
                  className='scroll-mt-4 pt-4 md:pt-0'
                >
                  <div className='flex flex-wrap items-center gap-x-3 md:-mt-1.5 md:h-10'>
                    <Heading level={1} variant='docTitle' tone='foreground' id={`${each.id}-title`} className='m-0'>
                      {each.title}
                    </Heading>
                    {can.length > 0 && (
                      <span className='flex items-center'>
                        <OwnBadge
                          state={mine > 0 ? 'yours' : can.every(({ own }) => own === 'careful') ? 'careful' : 'any'}
                          count={mine || can.length}
                        />
                        <Button
                          variant='ghost'
                          size='icon'
                          aria-label={`About your own values in ${each.title}`}
                          onClick={() => setOwn(each)}
                          className='-my-3 shrink-0 text-muted-foreground max-lg:size-11'
                        >
                          <Info aria-hidden />
                        </Button>
                      </span>
                    )}
                    <span className='ml-auto hidden md:flex'>
                      <ReadOnlySign />
                    </span>
                  </div>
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
              )
            })}
            <Text as='p' size='sm' tone='muted' className='mt-10 mb-0'>
              {visitor ? 'These are the settings Vinaya’s own team uses' : 'These are the team’s settings'}
              {answer.source === 'github' && ', read from the main branch on GitHub'}. You can only read them here
              {visitor
                ? '. Your own project has its own, in vinaya.config.json.'
                : ': most are in vinaya.config.json in the project, and the info icon beside each one says where.'}
            </Text>
          </div>
        </div>
      </div>
      <Sheet open={menu} onOpenChange={setMenu}>
        <SheetContent side='left' data-unlit='' className='gap-0 p-0'>
          <SheetTitle className='border-b border-border px-6 py-4'>Settings</SheetTitle>
          <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain'>{parts(() => setMenu(false))}</div>
        </SheetContent>
      </Sheet>
      <InfoDialog about={about} visitor={visitor} onClose={() => setAbout(null)} />
      <OwnDialog
        section={own}
        readings={answer.readings}
        onClose={() => setOwn(null)}
        onPick={(setting) => {
          setOwn(null)
          // the page scrolls only once the window has let go of it
          setTimeout(() => pick(setting, rowId(setting)), 350)
        }}
      />
    </div>
  )
}
