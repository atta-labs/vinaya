'use client'

import {
  cn,
  NextLink,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  Tabs,
  TabsList,
  TabsTrigger,
  Text
} from '@vinaya/ui'
import { Laptop } from 'lucide-react'
import { CONFIGURATION_PARTS, type ConfigurationPart, type SettingSection } from '@/lib/configuration/settings'
import { PART_ICONS, SECTION_ICONS } from './icons'
import { rowId } from './setting-row'

/** A setting, or a place with one, that this computer changes: the sign the note at the page's top carries. */
function OnlyHere() {
  return (
    <span role='img' aria-label='Changed only on this computer' title='Changed only on this computer' className='flex'>
      <Laptop aria-hidden className='size-3.5 shrink-0 text-ring' />
    </span>
  )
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
              {part.id !== at && marked && <OnlyHere />}
            </TabsTrigger>
          )
        })}
      </TabsList>
    </Tabs>
  )
}

/** The open part's sections: short enough to stand still beside the page, the one being read marked. */
export function SectionsNav({
  part,
  at,
  onPick,
  marks
}: {
  part: ConfigurationPart
  at: string
  onPick: (setting: string, to: string) => void
  marks: ReadonlySet<string>
}) {
  return (
    <nav aria-label={`${part.name} sections`} className='px-2 py-8'>
      <SidebarMenu className='gap-0.5'>
        {part.sections.map((section) => {
          const Icon = SECTION_ICONS[section.id]!
          const here = section.id === at
          return (
            <SidebarMenuItem key={section.id}>
              <SidebarMenuButton
                variant='wrap'
                isActive={here}
                aria-current={here ? 'location' : undefined}
                onClick={() => onPick(section.settings[0]!.id, section.id)}
                className='justify-start'
              >
                <Icon size='sidebar' still />
                <Text as='span' size='sm' weight='medium' tone={here ? 'accent' : 'foreground'}>
                  {section.title}
                </Text>
                {section.settings.some((setting) => marks.has(setting.id)) && <OnlyHere />}
              </SidebarMenuButton>
            </SidebarMenuItem>
          )
        })}
      </SidebarMenu>
    </nav>
  )
}

/** "On this page": the settings of the section being read, the one in view marked as the page scrolls. */
export function PageRail({
  section,
  near,
  onPick,
  marks
}: {
  section: SettingSection
  near: string
  onPick: (setting: string, to: string) => void
  marks: ReadonlySet<string>
}) {
  return (
    <nav aria-label='On this page' className='flex flex-col gap-3 py-10 pr-6'>
      <Text variant='eyebrow' tone='muted'>
        On this page
      </Text>
      <Text as='span' size='sm' weight='medium' tone='foreground'>
        {section.title}
      </Text>
      <ul className='m-0 flex list-none flex-col border-l border-border p-0'>
        {section.settings.map((setting) => {
          const here = setting.id === near
          return (
            <li key={setting.id}>
              <NextLink
                href={`#${rowId(setting.id)}`}
                variant='unstyled'
                aria-current={here ? 'location' : undefined}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                  event.preventDefault()
                  onPick(setting.id, rowId(setting.id))
                }}
                className={cn(
                  '-ml-px flex items-center gap-2 border-l py-1 pl-3 transition-colors',
                  here ? 'border-ring' : 'border-transparent hover:border-foreground'
                )}
              >
                <Text as='span' size='sm' tone={here ? 'accent' : 'muted'}>
                  {setting.name}
                </Text>
                {marks.has(setting.id) && <OnlyHere />}
              </NextLink>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

/** The phone's menu: every section of the open part with its settings; a click goes to its place on the page. */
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
  return (
    <nav aria-label={`${part.name} settings`} className='flex flex-col gap-3 px-2 py-4'>
      {part.sections.map((section) => {
        const Icon = SECTION_ICONS[section.id]!
        return (
          <div key={section.id}>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  variant='wrap'
                  onClick={() => onPick(section.settings[0]!.id, section.id)}
                  className='justify-start max-md:min-h-10'
                >
                  <Icon size='sidebar' still />
                  <Text as='span' size='sm' weight='medium' tone='foreground'>
                    {section.title}
                  </Text>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
            <SidebarMenu>
              {section.settings.map((setting) => {
                const here = setting.id === near
                return (
                  <SidebarMenuItem key={setting.id}>
                    <SidebarMenuButton
                      variant='wrap'
                      isActive={here}
                      className='max-md:min-h-10'
                      aria-current={here ? 'location' : undefined}
                      // the sheet puts the focus here, so it opens on the setting being read
                      data-autofocus={here ? 'true' : undefined}
                      onClick={() => onPick(setting.id, rowId(setting.id))}
                    >
                      <Text as='span' size='sm' weight={here ? 'medium' : 'normal'} tone={here ? 'accent' : 'muted'}>
                        {setting.name}
                      </Text>
                      {marks.has(setting.id) && <OnlyHere />}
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
