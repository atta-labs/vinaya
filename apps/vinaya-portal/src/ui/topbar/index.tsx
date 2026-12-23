'use client'

import { ArrowRight, Menu, X } from 'lucide-react'
import { usePathname } from 'next/navigation'
import type { ReactNode, RefObject } from 'react'
import { useEffect, useRef, useState } from 'react'
import {
  FRAME_BAND,
  Frame,
  FrameSurface,
  type FrameSize,
  Button,
  ChromeFrame,
  Sheet,
  SheetClose,
  SheetContent,
  SheetTrigger,
  closeNavigationMenus,
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuLink,
  NavigationMenuTrigger,
  NavigationMenuViewport,
  useAnyNavigationMenuOpen,
  useNavigationMenuSurfaceOpen,
  ColorSchemeToggle,
  NextLink,
  cn,
  Logo,
  SHOWCASE_TILE_LIT,
  Text
} from '@vinaya/ui'
import {
  MENU_INSET,
  MENU_LINK,
  menuIcon,
  PreviewMenu,
  PreviewMenuItem,
  PreviewMenuList,
  PreviewMenuPanel
} from './preview-menu'

/** The menus' band (`Frame`'s size): their panels, the gaps between their tiles and the surface's joins all take it, so
 * changing it here (or the size itself in `Frame`) changes every menu at once. */
const MENU_SIZE: FrameSize = 'md'
const MENU_BAND = FRAME_BAND[MENU_SIZE]

export interface TopBarLink {
  /**
   * A plain string renders as `{label}` inside the `NextLink`. Passing a
   * `ReactNode` instead renders that node in the same slot — e.g. a decorated
   * label with its own animation.
   */
  label: ReactNode
  href: string
  /** Match exact path for active state. Defaults to the page and every page under it. */
  exact?: boolean
  external?: boolean
  /** Rendered before the label, both in the desktop row and the mobile sheet row. */
  icon?: ReactNode
}

export interface TopBarGroupItem extends TopBarLink {
  /** Muted one-line description shown under the label inside a group's dropdown panel. */
  description?: ReactNode
  /**
   * Every page this row stands for, when their addresses do not all sit under its own `href`: the row is the current
   * one on exactly these.
   */
  pages?: readonly string[]
  /** In a `cards` section, the card spans the whole row. */
  wide?: boolean
  /** In a `preview` section, what the right-hand panel shows while this item is pointed at or focused. */
  preview?: { title: ReactNode; line?: ReactNode; art?: ReactNode }
  /** In a `tiles`, `cards` or `preview` section, a small word above the label (a step's verb, say). */
  eyebrow?: ReactNode
  /** In a `preview` section, a tag after the label, such as "New". */
  badge?: ReactNode
}

/** A titled block of a sectioned group's panel: its items render as a grid of tiles. */
export interface TopBarGroupSection {
  title: ReactNode
  /** Muted line beside the title. */
  description?: ReactNode
  /**
   * `tiles` (default): small icon tiles, four to a row. `cards`: large cards with drawn icons, two to a row.
   * `preview`: a list on the left and, on the right, the pointed-at item's `preview`.
   * `list`: one column of rows, each an icon, a label and its line.
   */
  layout?: 'tiles' | 'cards' | 'preview' | 'list'
  /** For `tiles` and `cards`: how many sit in a row. Defaults to four tiles or two cards. */
  perRow?: 2 | 3 | 4
  /**
   * The page the whole section introduces. Set, the section's heading becomes a full-width link to it across the top
   * of the panel (its `icon`, the section's title, larger, and the item's `description`), and the phone sheet lists it
   * first.
   */
  overview?: TopBarGroupItem
  items: TopBarGroupItem[]
}

export interface TopBarLinkGroup {
  label: ReactNode
  /** The name a screen reader gives the menu, when the label is a short form of it. It must contain the label's words. */
  accessibleName?: string
  icon?: ReactNode
  /** Items shown in the dropdown panel (desktop) / nested rows (mobile sheet). */
  items: TopBarGroupItem[]
  /**
   * When set, the desktop panel is a wide, centred grid: one titled block per
   * section, its items as icon tiles, four to a row. `items` must still list
   * every item (active state and keys read it); the mobile sheet shows the
   * section titles as headers.
   */
  sections?: TopBarGroupSection[]
  /**
   * How the desktop panel places its sections: one under the other with a rule between them (`stack`, the default),
   * or side by side, one column each (`columns`).
   */
  sectionsLayout?: 'stack' | 'columns' | 'beside'
  /** For a `columns` panel, how many columns a row holds before the next sections wrap below. Defaults to all, up to four. */
  columns?: 1 | 2 | 3 | 4
  /** For a `columns` panel: its `list` rows show the icon and the label only, without their lines. */
  dense?: boolean
  /** A block of its own: beside the columns of a `columns` panel, on its right; under the sections of a `stack` one. */
  aside?: ReactNode
  /** Classes for this group's desktop panel. */
  panelClassName?: string
  /** A muted line along the panel's foot. */
  note?: ReactNode
}

/** Whether a link leads to the page being read. */
type IsActive = (link: Pick<TopBarGroupItem, 'href' | 'exact' | 'pages'>) => boolean

/** A group is discriminated by carrying `items` — flat links never do. */
export type TopBarNavItem = TopBarLink | TopBarLinkGroup

function isTopBarGroup(item: TopBarNavItem): item is TopBarLinkGroup {
  return 'items' in item
}

/** Stable React key for a nav item — groups have no `href` to key on. */
function navItemKey(item: TopBarNavItem): string {
  return isTopBarGroup(item) ? (item.items[0]?.href ?? String(item.label)) : item.href
}

/** A flat link row's content — icon + label when an icon is present, bare label otherwise (no empty wrapper). */
function linkRowContent(icon: ReactNode, label: ReactNode) {
  if (!icon) return label
  return (
    <span className='flex items-center gap-1.5'>
      <span className='size-4'>{icon}</span>
      {label}
    </span>
  )
}

export interface TopBarProps {
  /** Pre-built logo node rendered as-is (no link wrapper added). Takes precedence over logoText/logoUrl. */
  logo?: ReactNode
  /**
   * Extra className merged onto the `topbar`-variant `ChromeFrame`, after its own default
   * classes — a consumer can override e.g. the background opacity for its own effect
   * without touching the shared component. Unset by every existing caller, so this is a
   * no-op everywhere it isn't explicitly passed.
   */
  chromeClassName?: string
  logoText?: string
  logoHref?: string
  logoUrl?: string | null
  /** Two-line tagline rendered next to the logo. First element is the top line, second is the bottom. */
  logoTagline?: [string, string]
  /** Links shown to all users. */
  links?: TopBarNavItem[]
  /** Links shown only to signed-in users. Ignored when withAuth={false}. */
  signedInLinks?: TopBarNavItem[]
  /**
   * Extra actions rendered in the right section, next to `ColorSchemeToggle`.
   * When `withAuth`, shown only when signed in. When `withAuth={false}`,
   * always shown (there is no signed-in state to gate on).
   */
  extraActions?: ReactNode
  /** Actions rendered right after the logo, on the left. Desktop only, like `extraActions`. */
  leadingActions?: ReactNode
  /** Where the desktop `ColorSchemeToggle` sits in the right section: before the extra actions (default) or after them, at the very right. */
  colorSchemeToggle?: 'start' | 'end'
  /** Where the desktop links sit: centred in the bar (default) or on the left, right after the logo. */
  navAlign?: 'center' | 'start'
  /**
   * Positions the desktop links absolutely with the caller's own classes instead
   * (e.g. to line them up with a page's content column). A group's dropdown panel
   * then opens from the links' left edge.
   */
  navClassName?: string
  /** Extra classes for a sectioned group's panel, e.g. to cap its width to the room beside `navClassName`. */
  navPanelClassName?: string
  /**
   * Replaces the default bare <UserButton /> when signed in.
   * Ignored when withAuth={false}.
   */
  accountMenu?: ReactNode
  /**
   * Server-provided signed-in state. Avoids the client-side flash from useUser().
   * Ignored when withAuth={false}.
   */
  isSignedIn?: boolean
  /**
   * When false, skips all Clerk hooks and renders a static nav with no auth UI.
   * Default: true.
   */
  withAuth?: boolean
}

/** Dispatches to TopBarWithAuth or TopBarNoAuth based on withAuth prop. */
export function TopBar({ withAuth = true, ...rest }: TopBarProps) {
  return <TopBarNoAuth {...rest} />
}

// ─── Shared helpers ────────────────────────────────────────────────────────────

type InnerProps = Omit<TopBarProps, 'withAuth'>

function buildDefaultLogo(logoUrl: string | null | undefined, logoText: string, logoTagline?: [string, string]) {
  if (logoUrl) {
    return logoTagline ? (
      <Logo dark={logoUrl} alt={logoText} size='h-10' text={logoTagline} />
    ) : (
      <div className='flex items-center gap-2'>
        <Logo dark={logoUrl} alt={logoText} size='h-6' />
        {logoText && (
          <Text tracking='tight' as='span' size='lg' family='sans'>
            {logoText}
          </Text>
        )}
      </div>
    )
  }
  return (
    <Text tracking='tight' as='span' size='lg' family='sans'>
      {logoText}
    </Text>
  )
}

/**
 * While a top-bar menu is open, the page under the bar is softly blurred (its colours unchanged), so the open panel reads on its own. The
 * layer starts at the foot of the bar's band (the bar, its band and the panel, portalled above it, stay sharp), fades over
 * 180ms (none under reduced motion), and a click on it closes the menu. It never takes the pointer while closed.
 */
function MenuBackdrop({ bar }: { bar: RefObject<HTMLElement | null> }) {
  const open = useAnyNavigationMenuOpen()
  const [top, setTop] = useState(0)
  useEffect(() => {
    if (!open) return
    // The layer starts under the bar's band too (the band the caller's chrome draws along the bar's foot while a menu
    // is open, as its `::after`), so the blur never softens the band's edge.
    const measure = () => {
      const nav = bar.current
      const chrome = nav?.querySelector('[data-slot=chrome-frame]')
      const band = chrome ? getComputedStyle(chrome, '::after') : null
      const below = band ? (Number.parseFloat(band.height) || 0) + (Number.parseFloat(band.marginTop) || 0) : 0
      setTop(Math.max(0, (chrome ?? nav)?.getBoundingClientRect().bottom ?? 0) + below)
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [open, bar])
  return (
    <div
      aria-hidden='true'
      onClick={closeNavigationMenus}
      style={{ top }}
      className={cn(
        'fixed inset-x-0 bottom-0 z-40 backdrop-blur-[3px] transition-opacity duration-[90ms] ease-out motion-reduce:transition-none',
        open ? 'opacity-100' : 'pointer-events-none opacity-0'
      )}
    />
  )
}

/**
 * The mobile hamburger sheet's `lg:hidden` trigger button only hides the
 * BUTTON below `lg` — it says nothing about an ALREADY-OPEN sheet. The
 * sheet's open state is plain React state, not CSS, so opening the
 * sheet at a narrow width and then widening the browser back past `lg` would
 * leave it stuck open, full-screen, on top of the desktop nav. Holding the
 * sheet in controlled state and watching `(min-width: 1024px)` closes it the instant the
 * viewport crosses back into desktop range, matching `lg`'s own breakpoint
 * value (Tailwind's default, unchanged here) so the two can never disagree.
 */
function useAutoCloseMobileSheet() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const mql = window.matchMedia('(min-width: 1024px)')
    const closeIfDesktop = (e: MediaQueryList | MediaQueryListEvent) => {
      if (e.matches) setOpen(false)
    }
    closeIfDesktop(mql)
    mql.addEventListener('change', closeIfDesktop)
    return () => mql.removeEventListener('change', closeIfDesktop)
  }, [])
  return [open, setOpen] as const
}

/**
 * Trigger styled to sit alongside a plain `NextLink variant='nav'`: same size and colour, its name on the row's own
 * spacing. While pointed at or open it stands on a faint pill, which overhangs that spacing; the current page's menu
 * takes the colour and the filled mark but no pill, so the two states never read as one.
 */
function groupTriggerClassName(active: boolean) {
  return cn(
    '-mx-3 h-8 shrink-0 gap-1.5 whitespace-nowrap rounded-full px-3 text-sm font-normal leading-none text-muted-foreground',
    // The pill, the name's colour and the label's own mark (`site-nav.tsx`) fade together: in at once, as fast as the
    // menu itself shows, and out a little slower, so moving along the names flows from one to the next. The pill and the
    // mark fade by opacity alone, which the browser keeps smooth while the opening menu is being built.
    'transition-colors duration-200 ease-out hover:duration-100 data-[state=open]:duration-100 motion-reduce:transition-none',
    'hover:text-primary data-[state=open]:text-primary',
    'relative isolate before:absolute before:inset-0 before:-z-10 before:rounded-full before:bg-muted before:opacity-0',
    'before:transition-opacity before:duration-200 before:ease-out motion-reduce:before:transition-none',
    'hover:before:opacity-100 hover:before:duration-100 data-[state=open]:before:opacity-100 data-[state=open]:before:duration-100',
    // keyboard focus shows as the accent on the name itself, never as a box around it
    'focus-visible:ring-0 focus-visible:text-ring',
    active && 'text-primary font-medium'
  )
}

function itemLinkProps(groupItem: TopBarGroupItem) {
  return (
    <NextLink
      variant='unstyled'
      href={groupItem.href}
      {...(groupItem.external ? { target: '_blank', rel: 'noreferrer' } : {})}
    />
  )
}

function SectionHeading({
  section,
  isActive,
  pointed = false,
  onPoint
}: {
  section: TopBarGroupSection
  isActive?: IsActive
  /** In a `preview` section, whether the overview's own preview is the one shown. */
  pointed?: boolean
  /** In a `preview` section, show the overview's own preview. */
  onPoint?: () => void
}) {
  const overview = section.overview
  if (overview) {
    return (
      <NavigationMenuLink
        active={isActive?.(overview)}
        render={itemLinkProps(overview)}
        onMouseEnter={onPoint}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) onPoint?.()
        }}
        className={cn(
          // a tile on the menu's band, as the blocks below are; its icon lines up with the rows' below
          'group/overview flex items-center gap-3 rounded-xl py-3.5 text-foreground',
          MENU_INSET,
          MENU_LINK,
          pointed && SHOWCASE_TILE_LIT
        )}
      >
        {overview.icon && <span className='flex shrink-0'>{menuIcon(overview.icon, 'card')}</span>}
        <span className='flex min-w-0 flex-1 flex-col gap-1'>
          <Text as='span' size='lg' weight='medium' tone='foreground' leading='tight'>
            {section.title}
          </Text>
          {overview.description && (
            <Text as='span' size='sm' tone='muted' leading='snug'>
              {overview.description}
            </Text>
          )}
        </span>
        <Button asChild variant='outline' size='sm'>
          <span>
            {overview.label}
            <ArrowRight aria-hidden />
          </span>
        </Button>
      </NavigationMenuLink>
    )
  }
  return (
    <Text size='sm' className='flex items-baseline gap-2 px-1'>
      <Text as='span' size='sm' weight='medium' tone='foreground'>
        {section.title}
      </Text>
      {section.description && (
        <Text as='span' size='xs' tone='muted'>
          {section.description}
        </Text>
      )}
    </Text>
  )
}

/** One titled block of a sectioned panel, in its layout. */
function SectionPanel({
  section,
  isActive,
  rows,
  dense = false,
  hideHeading = false
}: {
  section: TopBarGroupSection
  isActive: IsActive
  /** A `list` section's rows show the icon and the label only. */
  dense?: boolean
  /** For a `list` section among columns: the rows of the longest column, so every column spans the same grid rows. */
  rows?: number
  hideHeading?: boolean
}) {
  // The row pointed at or focused, once one has been: a row is lit for that or for being the page you are on, never
  // for the menu having opened. In a `preview` section, -1 is the overview.
  const [pointed, setPointed] = useState<number | null>(null)
  // The preview opens on the page you are on, when it is one of these, else on the overview's (the first item's when
  // the overview has none).
  const current = section.items.findIndex((groupItem) => isActive(groupItem))
  const previewed = pointed ?? (current === -1 && !section.overview?.preview ? 0 : current)
  const heading = hideHeading ? null : <SectionHeading section={section} isActive={isActive} />

  if (section.layout === 'preview') {
    const shown = (previewed === -1 ? section.overview : section.items[previewed]) ?? section.items[0]
    return (
      <div className={cn('flex flex-col', MENU_BAND.gap)}>
        {!hideHeading && (
          <SectionHeading
            section={section}
            isActive={isActive}
            pointed={pointed === -1}
            onPoint={section.overview?.preview ? () => setPointed(-1) : undefined}
          />
        )}
        <PreviewMenu
          gap={MENU_BAND.gap}
          list={
            <PreviewMenuList>
              {section.items.map((groupItem, index) => (
                <PreviewMenuItem
                  key={groupItem.href}
                  entry={groupItem}
                  active={isActive(groupItem)}
                  pointed={index === pointed}
                  onPoint={() => setPointed(index)}
                />
              ))}
            </PreviewMenuList>
          }
          panel={shown && <PreviewMenuPanel entry={shown} />}
        />
      </div>
    )
  }

  if (section.layout === 'list') {
    // The heading and each row are rows of the panel's own grid (`grid-rows-subgrid`; the list itself takes no box),
    // so the nth row of every column starts on the same line and is as tall as the tallest of them.
    return (
      <div className={cn('grid min-w-0 grid-rows-subgrid', LIST_ROW_SPAN[Math.min(rows ?? section.items.length, 8)])}>
        <Text size='sm' className={cn('flex flex-col gap-0.5 px-2.5', dense ? 'pb-1.5' : 'pb-3')}>
          <Text as='span' size='sm' weight='medium' tone='foreground'>
            {section.title}
          </Text>
          {section.description && (
            <Text as='span' size='xs' tone='muted'>
              {section.description}
            </Text>
          )}
        </Text>
        <ul className='contents'>
          {section.items.map((groupItem) => (
            <li key={groupItem.href} className='min-w-0'>
              <NavigationMenuLink
                active={isActive(groupItem)}
                render={itemLinkProps(groupItem)}
                className={cn(
                  'flex h-full gap-3 rounded-lg text-foreground',
                  dense ? 'items-center px-2.5 py-2' : 'items-start p-2.5',
                  MENU_LINK
                )}
              >
                {/* A box of the row size (a drawn icon brings its own); it overhangs the title's 24px line equally, so they share a centre line. */}
                <span className='-my-0.5 flex size-7 shrink-0 items-center justify-center'>{groupItem.icon}</span>
                <span className='flex min-w-0 flex-col'>
                  <Text leading='relaxed' as='span' size='sm' weight='medium'>
                    {groupItem.label}
                  </Text>
                  {groupItem.description && !dense && (
                    <Text as='span' size='xs' tone='muted' leading='snug'>
                      {groupItem.description}
                    </Text>
                  )}
                </span>
              </NavigationMenuLink>
            </li>
          ))}
        </ul>
      </div>
    )
  }

  const cards = section.layout === 'cards'
  return (
    <div className={cn('flex flex-col', MENU_BAND.gap, hideHeading && 'h-full')}>
      {heading}
      <ul
        className={cn(
          // every block is a tile on the menu's band, as far apart as the band is thick
          'grid',
          MENU_BAND.gap,
          hideHeading && 'flex-1 auto-rows-fr',
          PER_ROW[section.perRow ?? (cards ? 2 : 4)]
        )}
      >
        {section.items.map((groupItem) => (
          <li key={groupItem.href} className={cn(groupItem.wide && 'col-span-full')}>
            <NavigationMenuLink
              active={isActive(groupItem)}
              render={itemLinkProps(groupItem)}
              className={cn(
                'flex h-full rounded-xl text-foreground',
                MENU_LINK,
                cards
                  ? 'min-h-16 items-center gap-2.5 rounded-xl p-2.5'
                  : 'grid grid-cols-[auto_minmax(0,1fr)] content-start items-center gap-x-3 gap-y-1 p-3'
              )}
            >
              {cards ? (
                <>
                  {/* at the rows' size, so the overview's larger icon above leads the panel, as in the other menus */}
                  <span className='flex shrink-0'>{menuIcon(groupItem.icon, 'row')}</span>
                  <span className='flex min-w-0 flex-col gap-0.5'>
                    {groupItem.eyebrow && (
                      <Text as='span' family='mono' size='xs' tracking='widest' tone='accent' caps>
                        {groupItem.eyebrow}
                      </Text>
                    )}
                    <Text as='span' size='sm' weight='medium' leading='tight' className='whitespace-nowrap'>
                      {groupItem.label}
                    </Text>
                    {groupItem.description && (
                      <Text as='span' size='xs' tone='muted' leading='snug'>
                        {groupItem.description}
                      </Text>
                    )}
                  </span>
                </>
              ) : (
                <>
                  {/* A tile's icon, in a box of the row size, centred on the eyebrow and title beside it; the line
                      runs under both, from the icon's edge. */}
                  {groupItem.icon && (
                    <span
                      className={cn(
                        'flex size-7 shrink-0 items-center justify-center',
                        groupItem.eyebrow && 'row-span-2'
                      )}
                    >
                      {groupItem.icon}
                    </span>
                  )}
                  {groupItem.eyebrow && (
                    <Text
                      tracking='widest'
                      caps
                      as='span'
                      size='xs'
                      family='mono'
                      tone='accent'
                      leading='none'
                      className='col-start-2'
                    >
                      {groupItem.eyebrow}
                    </Text>
                  )}
                  <Text as='span' size='sm' weight='medium' leading='tight' className='col-start-2'>
                    {groupItem.label}
                  </Text>
                  {groupItem.description && (
                    <Text as='span' size='xs' tone='muted' leading='snug' className='col-span-full'>
                      {groupItem.description}
                    </Text>
                  )}
                </>
              )}
            </NavigationMenuLink>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** A `list` column's span on the panel's grid: its heading, then as many rows as the longest column. Whole class strings. */
const LIST_ROW_SPAN: Record<number, string> = {
  1: 'row-span-2',
  2: 'row-span-3',
  3: 'row-span-4',
  4: 'row-span-5',
  5: 'row-span-6',
  6: 'row-span-7',
  7: 'row-span-8',
  8: 'row-span-9'
}

/** A `dense` `columns` panel: its rows carry no lines, so its columns are narrower. Whole class strings, for Tailwind. */
const DENSE_COLUMNS_PANEL: Record<number, string> = {
  1: 'w-[min(15rem,calc(100vw-2rem))] grid-cols-1',
  2: 'w-[min(30rem,calc(100vw-2rem))] grid-cols-2 [&>*:nth-child(n+3)]:mt-4',
  3: 'w-[min(45rem,calc(100vw-2rem))] grid-cols-3',
  4: 'w-[min(60rem,calc(100vw-2rem))] grid-cols-4'
}

/** A `tiles` or `cards` section's row width. Whole class strings, for Tailwind. */
const PER_ROW: Record<number, string> = {
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4'
}

/** A `columns` panel: one column per section, the panel as wide as its columns need. Whole class strings, for Tailwind. */
const COLUMNS_PANEL: Record<number, string> = {
  1: 'w-[min(20rem,calc(100vw-2rem))] grid-cols-1',
  2: 'w-[min(40rem,calc(100vw-2rem))] grid-cols-2',
  3: 'w-[min(60rem,calc(100vw-2rem))] grid-cols-3',
  4: 'w-[min(76rem,calc(100vw-2rem))] grid-cols-4'
}

/**
 * A dropdown's anchor, stretched down to the bar's bottom edge: with no gutter, the panel opens flush under the bar
 * instead of a few pixels under the link text.
 */
function toBarBottom(el: Element | null | undefined) {
  if (!el) return null
  const rect = el.getBoundingClientRect()
  const bottom = el.closest('nav')?.getBoundingClientRect().bottom ?? rect.bottom
  return { x: rect.x, y: rect.y, width: rect.width, height: Math.max(rect.height, bottom - rect.y) }
}

/** A group's desktop dropdown, sitting inline among the flat NextLinks. */
function DesktopNavGroup({
  item,
  isActive,
  rowRef,
  align = 'center',
  panelClassName
}: {
  item: TopBarLinkGroup
  isActive: IsActive
  /** The desktop link row: a sectioned panel opens under it rather than under its own trigger. */
  rowRef: RefObject<HTMLDivElement | null>
  align?: 'center' | 'start'
  panelClassName?: string
}) {
  // A menu lights on any page its rows lead to: its overview, and a row that opens a section of a page, included.
  const overviews = (item.sections ?? []).flatMap((section) => section.overview ?? [])
  const groupActive = [...overviews, ...item.items].some((groupItem) =>
    isActive({ ...groupItem, href: groupItem.href.split('#')[0] ?? groupItem.href })
  )
  const trigger = (
    <NavigationMenuTrigger
      active={groupActive}
      aria-label={item.accessibleName}
      className={groupTriggerClassName(groupActive)}
    >
      {item.icon && <span className='size-4'>{item.icon}</span>}
      {item.label}
    </NavigationMenuTrigger>
  )

  if (item.sections) {
    // Every column of a `columns` panel spans the rows of the longest one in its own row of columns, so their rows
    // share lines.
    const sections = item.sections
    const perRow = item.columns ?? Math.min(sections.length, 4)
    const listRows = (index: number) => {
      const start = index - (index % perRow)
      return Math.max(...sections.slice(start, start + perRow).map((section) => section.items.length))
    }
    const sectionPanels = sections.map((section, index) => (
      <SectionPanel
        key={section.items[0]?.href ?? String(section.title)}
        section={section}
        isActive={isActive}
        rows={listRows(index)}
        dense={item.dense}
        hideHeading={item.sectionsLayout === 'beside' && index === 0}
      />
    ))
    const note = item.note && (
      <Text size='xs' tone='muted' className='px-2.5 pt-3'>
        {item.note}
      </Text>
    )
    // The wide panel sits in the middle of the link row (centred links), or opens
    // from the row's left edge (left-aligned links), instead of hanging off its trigger.
    return (
      <NavigationMenu>
        {trigger}
        <NavigationMenuContent
          variant='attached'
          placement={align === 'center' ? 'bottom' : 'bottom-start'}
          gutter={0}
          getAnchorRect={() => toBarBottom(rowRef.current)}
        >
          {item.sectionsLayout === 'beside' ? (
            <Frame
              size={MENU_SIZE}
              className={cn('flex w-[min(46.5rem,calc(100vw-2rem))] flex-col', panelClassName, item.panelClassName)}
            >
              <FrameSurface className={cn('flex flex-col', MENU_BAND.gap)}>
                {sections[0] && <SectionHeading section={sections[0]} />}
                <div className={cn('grid grid-cols-[minmax(0,1fr)_min(30%,11rem)]', MENU_BAND.gap)}>
                  <div className={cn('flex min-w-0 flex-col', MENU_BAND.gap)}>{sectionPanels}</div>
                  {item.aside}
                </div>
              </FrameSurface>
            </Frame>
          ) : item.sectionsLayout === 'columns' ? (
            // Columns side by side, the panel's own block (`aside`) beside them, the note along the foot.
            <Frame size={MENU_SIZE} className={cn('flex flex-col', panelClassName, item.panelClassName)}>
              <FrameSurface className={cn('flex flex-col', MENU_BAND.gap)}>
                <div className={cn('flex', MENU_BAND.gap)}>
                  <div
                    className={cn('grid gap-x-4 gap-y-0.5', (item.dense ? DENSE_COLUMNS_PANEL : COLUMNS_PANEL)[perRow])}
                  >
                    {sectionPanels}
                  </div>
                  {item.aside}
                </div>
                {note}
              </FrameSurface>
            </Frame>
          ) : (
            <Frame
              size={MENU_SIZE}
              className={cn(
                'flex flex-col',
                // A row of three cards or more is the widest panel; cards and the preview list are narrower than tiles.
                item.sections.some((section) => section.layout === 'cards' && (section.perRow ?? 2) > 2)
                  ? 'w-[min(56rem,calc(100vw-2rem))]'
                  : item.sections.some((section) => section.layout === 'cards')
                    ? 'w-[min(34rem,calc(100vw-2rem))]'
                    : item.sections.some((section) => section.layout === 'preview')
                      ? 'w-[min(49.25rem,calc(100vw-2rem))]'
                      : 'w-[min(62rem,calc(100vw-2rem))]',
                panelClassName,
                item.panelClassName
              )}
            >
              <FrameSurface className={cn('flex flex-col', MENU_BAND.gap)}>
                {sectionPanels}
                {item.aside && <div>{item.aside}</div>}
                {note}
              </FrameSurface>
            </Frame>
          )}
        </NavigationMenuContent>
      </NavigationMenu>
    )
  }

  return (
    <NavigationMenu>
      {trigger}
      <NavigationMenuContent
        variant='attached'
        placement='bottom-start'
        gutter={0}
        getAnchorRect={(anchor) => toBarBottom(anchor)}
      >
        <ul className='grid w-64 gap-1 p-2'>
          {item.items.map((groupItem) => (
            <li key={groupItem.href}>
              <NavigationMenuLink
                active={isActive(groupItem)}
                render={
                  <NextLink
                    variant='unstyled'
                    href={groupItem.href}
                    {...(groupItem.external ? { target: '_blank', rel: 'noreferrer' } : {})}
                  />
                }
                className={cn('flex items-start gap-2 rounded-sm p-2 text-sm text-foreground', MENU_LINK)}
              >
                {groupItem.icon && (
                  <span className='flex size-7 shrink-0 items-center justify-center text-muted-foreground'>
                    {groupItem.icon}
                  </span>
                )}
                <span className='flex flex-col gap-0.5'>
                  <span>{groupItem.label}</span>
                  {groupItem.description && (
                    <Text as='span' size='xs' tone='muted'>
                      {groupItem.description}
                    </Text>
                  )}
                </span>
              </NavigationMenuLink>
            </li>
          ))}
        </ul>
      </NavigationMenuContent>
    </NavigationMenu>
  )
}

/** A group's mobile sheet rows — a non-navigating header row, then its items indented below. No dropdown inside the sheet. */
function SheetNavGroup({ item, isActive }: { item: TopBarLinkGroup; isActive: IsActive }) {
  return (
    <>
      {/* the menu's name as the sheet's heading: every row shows, so no mark to open it */}
      <div className='flex shrink-0 items-center gap-1.5 pt-6 pb-2 text-base font-medium text-foreground [&_.lucide-hexagon]:hidden'>
        {item.icon && <span className='size-4'>{item.icon}</span>}
        {item.label}
      </div>
      {(item.sections ?? [{ title: null, items: item.items }]).flatMap((section, _, sections) => [
        // a menu's only section is named by the menu's heading already
        section.title && sections.length > 1 ? (
          <div
            key={`${String(section.items[0]?.href)}-title`}
            className='flex h-10 shrink-0 items-center border-b border-border/30 pl-4 text-xs text-muted-foreground'
          >
            {section.title}
          </div>
        ) : null,
        ...(section.overview ? [section.overview] : []).concat(section.items).map((groupItem) => (
          <SheetClose
            key={groupItem.href}
            render={
              <NextLink
                variant='nav'
                active={isActive(groupItem)}
                href={groupItem.href}
                {...(groupItem.external ? { target: '_blank', rel: 'noreferrer' } : {})}
                className='flex h-12 shrink-0 items-center gap-1.5 border-b border-border/30 pl-4 text-sm'
              />
            }
          >
            {groupItem.icon && (
              <span className='flex size-7 shrink-0 items-center justify-center [&>svg]:size-7'>
                {rowIcon(groupItem.icon)}
              </span>
            )}
            {groupItem.label}
          </SheetClose>
        ))
      ])}
      {item.aside && <div className='py-3'>{item.aside}</div>}
    </>
  )
}

/** A menu icon drawn at the row size, the size of the phone sheet's icon slot, whatever size the menu's cards draw it at. */
function rowIcon(icon: ReactNode): ReactNode {
  return menuIcon(icon, 'row')
}

// ─── Without Clerk auth ────────────────────────────────────────────────────────

function TopBarNoAuth({
  logo,
  logoText = '',
  logoHref = '/',
  logoUrl,
  logoTagline,
  chromeClassName,
  links = [],
  extraActions,
  leadingActions,
  colorSchemeToggle = 'start',
  navAlign = 'center',
  navClassName,
  navPanelClassName
}: InnerProps) {
  const pathname = usePathname()
  const [mobileMenuOpen, setMobileMenuOpen] = useAutoCloseMobileSheet()
  const rowRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLElement>(null)
  // While the menus' surface shows, the bar wears its colour (`data-menu-open` is what the caller's chrome classes key
  // on), fading back with it when the last menu closes.
  const menuOpen = useNavigationMenuSurfaceOpen()

  // A row that opens a section of a page (`/page#section`) is never drawn as the active row: the path never carries
  // the anchor, so every section of the page would light at once. Its menu still lights, through `groupActive`.
  const isActive: IsActive = ({ href, exact, pages }) => {
    if (pages) return pages.includes(pathname)
    return !href.includes('#') && (pathname === href || (!exact && pathname.startsWith(`${href}/`)))
  }

  const defaultLogo = buildDefaultLogo(logoUrl, logoText, logoTagline)

  // Desktop nav links: absolutely centred in the bar, or (`navAlign='start'`) in the
  // left group after the logo, where `relative` anchors a group's dropdown panel.
  const desktopLinks = (
    // it runs the bar's full height, so the way down from a name meets the open menu's surface at once
    <div
      ref={rowRef}
      className={cn(
        'hidden items-center gap-7 lg:flex',
        navClassName
          ? cn('absolute inset-y-0', navClassName)
          : navAlign === 'center'
            ? 'absolute inset-y-0 left-1/2 -translate-x-1/2'
            : 'relative self-stretch'
      )}
    >
      {links.map((item) => {
        if (isTopBarGroup(item)) {
          return (
            <DesktopNavGroup
              key={navItemKey(item)}
              item={item}
              isActive={isActive}
              rowRef={rowRef}
              align={navClassName ? 'start' : navAlign}
              panelClassName={navPanelClassName}
            />
          )
        }
        const { href, label, external, icon } = item
        return (
          <NextLink
            key={navItemKey(item)}
            variant='nav'
            active={isActive(item)}
            href={href}
            className='whitespace-nowrap text-sm'
            {...(external ? { target: '_blank', rel: 'noreferrer' } : {})}
          >
            {linkRowContent(icon, label)}
          </NextLink>
        )
      })}
    </div>
  )

  return (
    <nav ref={barRef} data-menu-open={menuOpen ? '' : undefined} className='w-full'>
      <MenuBackdrop bar={barRef} />
      {/* The one surface every menu hangs on: it glides from menu to menu while their content cross-fades. */}
      <NavigationMenuViewport />
      {/* the whole bar is the menu's hover zone with the open menu's surface (`NavigationMenuViewport`): anywhere on it,
          from its first element to its last, the open menu stays open; it closes once the pointer leaves both */}
      <ChromeFrame variant='topbar' className={chromeClassName} data-navigation-menu-zone=''>
        {/* Logo — pinned left, then any leading actions */}
        {/* With leading actions the left side sizes to its content and the right side takes the rest. */}
        <div className={cn('flex items-center gap-6', leadingActions ? 'shrink-0' : 'flex-1')}>
          {logo ? (
            logo
          ) : (
            <NextLink variant='unstyled' href={logoHref} className='flex shrink-0 items-center gap-2'>
              {defaultLogo}
            </NextLink>
          )}
          {leadingActions && <div className='hidden items-center gap-3 lg:flex'>{leadingActions}</div>}
          {!navClassName && navAlign === 'start' && desktopLinks}
        </div>

        {(navClassName || navAlign === 'center') && desktopLinks}

        {/* Desktop actions — pinned right (no auth UI) */}
        <div className='hidden flex-1 items-center justify-end gap-3 lg:flex'>
          {colorSchemeToggle === 'start' && <ColorSchemeToggle />}
          {extraActions}
          {colorSchemeToggle === 'end' && <ColorSchemeToggle />}
        </div>

        {/* Mobile actions */}
        <div className='ml-auto flex items-center gap-2 lg:hidden'>
          <ColorSchemeToggle />
          {links.length > 0 && (
            <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
              <SheetTrigger render={<Button variant='outline' size='icon' aria-label='Open menu' />}>
                <Menu className='h-4 w-4' />
                <span className='sr-only'>Open menu</span>
              </SheetTrigger>
              <SheetContent
                side='top'
                showCloseButton={false}
                className='flex flex-col gap-0 p-0 data-[side=top]:h-dvh'
              >
                <div className='flex h-14 shrink-0 items-center justify-between px-6'>
                  {logo ? (
                    logo
                  ) : (
                    <SheetClose
                      render={<NextLink variant='unstyled' href={logoHref} className='flex items-center gap-2' />}
                    >
                      {defaultLogo}
                    </SheetClose>
                  )}
                  <div className='flex items-center gap-2'>
                    <ColorSchemeToggle />
                    <SheetClose render={<Button variant='outline' size='icon' aria-label='Close menu' />}>
                      <X className='h-4 w-4' />
                      <span className='sr-only'>Close menu</span>
                    </SheetClose>
                  </div>
                </div>
                <nav className='flex min-h-0 flex-1 flex-col overflow-y-auto px-6'>
                  {/* Top-aligned, same as `TopBarWithAuth`'s sheet — never `justify-center` on
                      the scroll container, which clips the first row above `scrollTop: 0`. */}
                  <div className='pt-4 [&>*:last-child]:border-b-0'>
                    {links.map((item) => {
                      if (isTopBarGroup(item)) {
                        return <SheetNavGroup key={navItemKey(item)} item={item} isActive={isActive} />
                      }
                      const { href, label, external, icon } = item
                      return (
                        <SheetClose
                          key={navItemKey(item)}
                          render={
                            <NextLink
                              variant='nav'
                              active={isActive(item)}
                              href={href}
                              {...(external ? { target: '_blank', rel: 'noreferrer' } : {})}
                              className='flex h-12 shrink-0 items-center border-b border-border/30 text-sm'
                            />
                          }
                        >
                          {linkRowContent(icon, label)}
                        </SheetClose>
                      )
                    })}
                    {extraActions && (
                      <div className='flex h-12 shrink-0 items-center border-b border-border/30'>{extraActions}</div>
                    )}
                  </div>
                </nav>
              </SheetContent>
            </Sheet>
          )}
        </div>
      </ChromeFrame>
    </nav>
  )
}
