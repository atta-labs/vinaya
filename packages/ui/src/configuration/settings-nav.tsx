'use client'

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, Text } from '../components'
import { cn } from '../lib/utils'
import { Laptop } from 'lucide-react'
import { CONFIGURATION_PARTS, type ConfigurationPart } from '@vinaya/configuration'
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
  at,
  section,
  onPart,
  onSection,
  marks,
  className
}: {
  at: ConfigurationPart['id'] | null
  section: string
  onPart: (part: string) => void
  onSection: (part: string, section: string) => void
  marks: ReadonlySet<string>
  className?: string
}) {
  return (
    <nav aria-label='Parts of Vinaya' className={cn('flex flex-col gap-2 px-2 pt-4 pb-6', className)}>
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
                  className='min-h-7 justify-start py-1 max-md:min-h-10'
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
                      variant='wrap'
                      isActive={here}
                      aria-current={here ? 'location' : undefined}
                      // a sheet puts the focus here, so it opens on the section being read
                      data-autofocus={here ? 'true' : undefined}
                      onClick={() => onSection(part.id, each.id)}
                      className='min-h-7 justify-start py-1 max-md:min-h-10'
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
