'use client'

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, Tabs, TabsList, TabsTrigger, Text } from '@vinaya/ui'
import { useEffect, useRef } from 'react'
import { CONFIGURATION_PARTS, type ConfigurationPart } from '@/lib/configuration/settings'
import { PART_ICONS, SECTION_ICONS } from './icons'
import { rowId } from './setting-row'

function Dot() {
  return <span role='img' aria-label='Different here' className='size-1.5 shrink-0 rounded-full bg-ring' />
}

/** The line of tabs under the top menu: one for each part. */
export function PartTabs({
  at,
  onPart,
  marks,
  className
}: {
  at: ConfigurationPart['id']
  onPart: (id: string) => void
  marks: ReadonlySet<string>
  className?: string
}) {
  return (
    <Tabs value={at} onValueChange={onPart}>
      <TabsList variant='parts' aria-label='Parts of Vinaya' className={className}>
        {CONFIGURATION_PARTS.map((part) => {
          const Icon = PART_ICONS[part.id]
          const marked = part.sections.some((section) => section.settings.some((setting) => marks.has(setting.id)))
          return (
            <TabsTrigger key={part.id} value={part.id}>
              <Icon size='sidebar' still />
              {part.name}
              {part.id !== at && marked && <Dot />}
            </TabsTrigger>
          )
        })}
      </TabsList>
    </Tabs>
  )
}

/** Every section of the open part with its settings; a click goes to its place on the page. */
export function SettingsNav({
  part,
  near,
  onPick,
  marks
}: {
  part: ConfigurationPart
  near: string
  onPick: (setting: string, to: string) => void
  marks: ReadonlySet<string>
}) {
  const nav = useRef<HTMLElement>(null)
  // the row in view stays in view in the menu's own scroll box
  useEffect(() => {
    const row = nav.current?.querySelector(`[data-menu-setting="${near}"]`)
    const box = nav.current?.parentElement
    if (!row || !box) return
    const a = row.getBoundingClientRect()
    const b = box.getBoundingClientRect()
    if (a.top < b.top + 40 || a.bottom > b.bottom - 40) box.scrollTop += a.top - b.top - b.height / 2
  }, [near])
  return (
    <nav ref={nav} aria-label={`${part.name} settings`} className='flex flex-col gap-7 px-2 py-8'>
      {part.sections.map((section) => {
        const Icon = SECTION_ICONS[section.id]!
        return (
          <div key={section.id}>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  variant='wrap'
                  onClick={() => onPick(section.settings[0]!.id, section.id)}
                  className='min-h-0 justify-start pt-0 pb-2'
                >
                  <Icon size='sidebar' still />
                  <Text as='span' size='sm' weight='medium' tone='foreground'>
                    {section.title}
                  </Text>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
            <SidebarMenu className='gap-0.5'>
              {section.settings.map((setting) => {
                const here = setting.id === near
                return (
                  <SidebarMenuItem key={setting.id}>
                    <SidebarMenuButton
                      variant='wrap'
                      isActive={here}
                      aria-current={here ? 'location' : undefined}
                      data-menu-setting={setting.id}
                      onClick={() => onPick(setting.id, rowId(setting.id))}
                    >
                      <Text as='span' size='sm' weight={here ? 'medium' : 'normal'} tone={here ? 'accent' : 'muted'}>
                        {setting.name}
                      </Text>
                      {marks.has(setting.id) && <Dot />}
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </div>
        )
      })}
    </nav>
  )
}
