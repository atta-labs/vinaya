'use client'

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, Text } from '../components'
import { NextLink } from '../lib/next-link'
import { cn } from '../lib/utils'
import { Laptop } from 'lucide-react'
import { type MouseEvent, useEffect, useRef } from 'react'
import { useStillPreference } from '../lib/reduced-motion'
import { CONFIGURATION_PARTS, type ConfigurationPart } from '@vinaya/configuration'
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

/**
 * The three parts, each with its sections under it, all open at once: the part and the section being read are marked.
 * A section of another part opens that part at it.
 */
export function PartsNav({
  at,
  section,
  onPart,
  onSection,
  marks,
  className
}: {
  at: ConfigurationPart['id']
  section: string
  onPart: (part: string) => void
  onSection: (part: string, section: string) => void
  marks: ReadonlySet<string>
  className?: string
}) {
  return (
    <nav aria-label='Parts of Vinaya' className={cn('flex flex-col gap-4 px-2 py-8', className)}>
      {CONFIGURATION_PARTS.map((part) => {
        const PartIcon = PART_ICONS[part.id]
        const open = part.id === at
        return (
          <div key={part.id} data-part={part.id}>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  variant='wrap'
                  aria-current={open ? 'page' : undefined}
                  onClick={() => onPart(part.id)}
                  className='justify-start max-md:min-h-10'
                >
                  <PartIcon size='sidebar' still />
                  <Text as='span' size='md' weight='semibold' tone={open ? 'accent' : 'foreground'}>
                    {part.name}
                  </Text>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
            <SidebarMenu className='mt-1 ml-4 gap-0.5 border-l border-border pl-2'>
              {part.sections.map((each) => {
                const Icon = SECTION_ICONS[each.id]!
                const here = open && each.id === section
                return (
                  <SidebarMenuItem key={each.id}>
                    <SidebarMenuButton
                      variant='wrap'
                      isActive={here}
                      aria-current={here ? 'location' : undefined}
                      // a sheet puts the focus here, so it opens on the section being read
                      data-autofocus={here ? 'true' : undefined}
                      onClick={() => onSection(part.id, each.id)}
                      className='justify-start max-md:min-h-10'
                    >
                      <Icon size='sidebar' still />
                      <Text as='span' size='sm' weight='medium' tone={here ? 'accent' : 'foreground'}>
                        {each.title}
                      </Text>
                      {each.settings.some((setting) => marks.has(setting.id)) && <OnlyHere />}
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

/** How much of the column stays in sight past the marked setting, in pixels. */
const ROOM_LEFT = 64

/**
 * "On this page": every section on the page with its settings, the section being read and the setting in view marked
 * as the page scrolls.
 */
export function PageRail({
  part,
  section,
  near,
  onPick,
  marks
}: {
  part: ConfigurationPart
  section: string
  near: string
  onPick: (setting: string, to: string) => void
  marks: ReadonlySet<string>
}) {
  const list = useRef<HTMLElement>(null)
  const still = useStillPreference()
  // a long page lists more than the window holds: the column glides to keep the marked setting in sight
  useEffect(() => {
    const here = list.current?.querySelector('li a[aria-current]')
    const column = list.current?.parentElement
    if (!here || !column) return
    const at = here.getBoundingClientRect()
    const room = column.getBoundingClientRect()
    if (room.height === 0) return
    const above = at.top - (room.top + ROOM_LEFT)
    const below = at.bottom - (room.bottom - ROOM_LEFT)
    const by = above < 0 ? above : below > 0 ? below : 0
    if (by !== 0) column.scrollBy?.({ top: by, behavior: still ? 'auto' : 'smooth' })
  }, [near, still])
  const go = (event: MouseEvent, setting: string, to: string) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onPick(setting, to)
  }
  return (
    <nav ref={list} aria-label='On this page' className='flex flex-col gap-4 py-10 pr-6'>
      <Text variant='eyebrow' tone='muted'>
        On this page
      </Text>
      {part.sections.map((each) => (
        <div key={each.id} className='flex flex-col gap-1'>
          <NextLink
            href={`#${each.id}`}
            variant='unstyled'
            onClick={(event) => go(event, each.settings[0]!.id, each.id)}
          >
            <Text as='span' size='sm' weight='medium' tone={each.id === section ? 'accent' : 'foreground'}>
              {each.title}
            </Text>
          </NextLink>
          <ul className='m-0 flex list-none flex-col border-l border-border p-0'>
            {each.settings.map((setting) => {
              const here = setting.id === near
              return (
                <li key={setting.id}>
                  <NextLink
                    href={`#${rowId(setting.id)}`}
                    variant='unstyled'
                    aria-current={here ? 'location' : undefined}
                    onClick={(event) => go(event, setting.id, rowId(setting.id))}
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
        </div>
      ))}
    </nav>
  )
}
