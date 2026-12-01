'use client'

import { usePathname } from 'next/navigation'
import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  NextLink,
  Text,
  cn
} from '@vinaya/ui'
import { iconForName } from '../../_components/icons'
import { DOCS_NAV, type DocsPage, groupForPath } from '../_lib/portal-docs'

/** One sidebar entry; a page's children show while you are in that section. */
function PageItem({ page, pathname }: { page: DocsPage; pathname: string }) {
  const isActive = pathname === page.href
  const inSection = isActive || (page.children ?? []).some((c) => c.href === pathname)
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        size='sm'
        isActive={isActive}
        render={<NextLink variant='unstyled' href={page.href} />}
        className={cn(
          'h-auto min-h-8 rounded-md px-2.5 py-1.5 font-sans text-sm font-normal',
          isActive
            ? 'bg-ring/10 font-medium text-ring data-[active]:bg-ring/10 data-[active]:text-ring'
            : 'text-sidebar-foreground/65 hover:text-sidebar-foreground'
        )}
      >
        {/* Only the section headings carry icons; a page link never does, so what can be clicked reads apart from
            what cannot. */}
        {page.title}
      </SidebarMenuButton>
      {inSection && page.children && (
        <SidebarMenu className='mt-0.5 ml-2.5 gap-0.5 border-l border-sidebar-border pl-2'>
          {page.children.map((child) => {
            const childActive = pathname === child.href
            return (
              <SidebarMenuItem key={child.href}>
                <SidebarMenuButton
                  size='sm'
                  isActive={childActive}
                  render={<NextLink variant='unstyled' href={child.href} />}
                  className={cn(
                    'h-auto min-h-7 rounded-md py-1 pr-1 pl-2.5 font-sans text-xs font-normal',
                    childActive
                      ? 'bg-ring/10 font-medium text-ring data-[active]:bg-ring/10 data-[active]:text-ring'
                      : 'text-sidebar-foreground/60 hover:text-sidebar-foreground'
                  )}
                >
                  {child.title}
                </SidebarMenuButton>
              </SidebarMenuItem>
            )
          })}
        </SidebarMenu>
      )}
    </SidebarMenuItem>
  )
}

export function PortalDocsSidebar() {
  const pathname = usePathname() ?? ''
  const active = groupForPath(pathname)
  return (
    <SidebarContent role='navigation' aria-label='Docs' className='gap-0 overflow-y-auto py-4 pr-2 pl-5'>
      {active && (
        <NextLink
          variant='unstyled'
          href={active.href}
          className='mx-2 mb-3 flex items-center gap-3 rounded-lg border border-sidebar-border bg-sidebar-accent/40 p-2.5 transition-colors hover:bg-sidebar-accent'
        >
          <span className='flex size-6 shrink-0 items-center justify-center rounded-md border border-sidebar-border bg-background text-sidebar-foreground'>
            {(() => {
              const Icon = iconForName(active.title)
              return Icon ? <Icon size='sidebar' still /> : null
            })()}
          </span>
          <span className='flex min-w-0 flex-col'>
            <Text
              tracking='tight'
              as='span'
              size='sm'
              weight='medium'
              family='sans'
              className='text-sidebar-foreground'
            >
              {active.title}
            </Text>
            <Text as='span' size='xs' family='sans' className='truncate text-sidebar-foreground/60'>
              {active.line}
            </Text>
          </span>
        </NextLink>
      )}
      {active?.sections.map((section) => (
        <SidebarGroup key={section.title} className='py-3'>
          <SidebarGroupLabel className='h-auto gap-2 px-2.5 pb-2 text-sidebar-foreground'>
            {/* Every section uses the same custom family as its subject page. */}
            {(() => {
              const Icon = iconForName(section.title)
              return Icon ? <Icon size='sidebar' still /> : null
            })()}
            <Text as='span' size='sm' weight='medium' family='sans'>
              {section.title}
            </Text>
          </SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu className='gap-1'>
              {section.pages.map((page) => (
                <PageItem key={page.href} page={page} pathname={pathname} />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ))}
      {/* The sidebar's last section: every docs set, as the Docs menu names them, the one being read marked. It sits
          at the foot when the set above is short, and after it, in the same scroll, when the set is long. */}
      <SidebarGroup className='mt-auto border-t border-sidebar-border pt-4 pb-1'>
        <SidebarGroupLabel className='h-auto gap-2 px-2.5 pb-2 text-sidebar-foreground'>
          {(() => {
            const Icon = iconForName('Docs')
            return Icon ? <Icon size='sidebar' still /> : null
          })()}
          <Text as='span' size='sm' weight='medium' family='sans'>
            Docs
          </Text>
        </SidebarGroupLabel>
        <SidebarGroupContent>
          <SidebarMenu className='gap-0.5'>
            {DOCS_NAV.map((group) => {
              const name = group.id === 'start' ? 'Get started' : group.title
              const Icon = iconForName(name)
              const current = group === active
              return (
                <SidebarMenuItem key={group.id}>
                  <SidebarMenuButton
                    size='sm'
                    isActive={current}
                    render={<NextLink variant='unstyled' href={group.href} />}
                    className={cn(
                      'h-auto min-h-8 gap-2 rounded-md px-2.5 py-1.5',
                      current
                        ? 'text-sidebar-foreground data-[active]:bg-sidebar-accent/60'
                        : 'text-sidebar-foreground/65 hover:text-sidebar-foreground'
                    )}
                  >
                    {Icon ? <Icon size='sidebar' still /> : null}
                    <Text as='span' size='sm' family='sans' weight={current ? 'medium' : 'normal'}>
                      {name}
                    </Text>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )
            })}
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
    </SidebarContent>
  )
}
