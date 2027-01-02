'use client'

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, Text } from '../components'
import { cn } from '../lib/utils'
import { Braces, Laptop } from 'lucide-react'
import type { ConfigurationPart } from '@vinaya/configuration'
import { PART_ICONS, SECTION_ICONS } from './icons'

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
  parts,
  at,
  section,
  onPart,
  onSection,
  marks,
  file,
  className
}: {
  parts: readonly ConfigurationPart[]
  at: ConfigurationPart['id'] | null
  section: string
  onPart: (part: string) => void
  onSection: (part: string, section: string) => void
  marks: ReadonlySet<string>
  /** The whole file, the list's first line. */
  file: { open: boolean; onOpen: () => void }
  className?: string
}) {
  return (
    <nav aria-label='Parts of Vinaya' className={cn('flex flex-col gap-2 px-2 pt-2 pb-6 md:pt-0', className)}>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            variant='compact'
            isActive={file.open}
            aria-current={file.open ? 'page' : undefined}
            aria-label='The whole vinaya.config.json'
            onClick={file.onOpen}
          >
            <Braces aria-hidden />
            <Text as='span' size='sm' family='mono' tone={file.open ? 'accent' : 'muted'}>
              vinaya.config.json
            </Text>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
      {parts.map((part) => {
        const PartIcon = PART_ICONS[part.id]
        const open = part.id === at
        return (
          <div key={part.id} data-part={part.id}>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  variant='compact'
                  aria-current={open ? 'page' : undefined}
                  onClick={() => onPart(part.id)}
                >
                  <PartIcon size='sidebar' still />
                  <Text as='span' size='md' weight='semibold' tone={open ? 'accent' : 'foreground'}>
                    {part.name}
                  </Text>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
            <SidebarMenu className='ml-4 gap-0 border-l border-border pl-2'>
              {part.sections.map((each) => {
                const Icon = SECTION_ICONS[each.id]!
                const here = open && each.id === section
                return (
                  <SidebarMenuItem key={each.id}>
                    <SidebarMenuButton
                      variant='compact'
                      isActive={here}
                      aria-current={here ? 'location' : undefined}
                      // a sheet puts the focus here, so it opens on the section being read
                      data-autofocus={here ? 'true' : undefined}
                      onClick={() => onSection(part.id, each.id)}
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
