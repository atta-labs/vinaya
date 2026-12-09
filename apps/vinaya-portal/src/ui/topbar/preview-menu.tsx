'use client'

import {
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { closeNavigationMenus, cn, type IconProps, type IconSize, NavigationMenuLink, NextLink, Text } from '@vinaya/ui'

/**
 * A menu's icon, at a size of its family, its drawing against the start of its box: every row's icon and the overview
 * card's then share one left edge, whatever each drawing's shape.
 */
export function menuIcon(icon: ReactNode, size: IconSize): ReactNode {
  return isValidElement(icon) ? cloneElement(icon as ReactElement<IconProps>, { size, align: 'start' }) : icon
}

/**
 * The top bar's preview menu: a list of rows on the left and, on the right, a panel showing the pointed-at row's
 * picture. Every menu built on it is drawn the same way: each row is one fixed height, the menu is as tall as its rows,
 * and the panel beside them is exactly as tall as the list. A picture is drawn at its own size and, when the panel
 * has less room than that (a menu of fewer rows), scaled down to fit, never cropped.
 */

/** What one row of a preview menu shows, and what its panel shows while it is pointed at. */
export interface PreviewMenuEntry {
  label: ReactNode
  href: string
  external?: boolean
  icon?: ReactNode
  /** A small word above the label: the row's verb. */
  eyebrow?: ReactNode
  /** A tag after the label, such as "New". */
  badge?: ReactNode
  description?: ReactNode
  preview?: { title: ReactNode; line?: ReactNode; art?: ReactNode }
}

/** The menu's frame: the list on the left sets the height; the panel on the right takes exactly that height. */
export function PreviewMenu({ list, panel }: { list: ReactNode; panel: ReactNode }) {
  return (
    <div className='grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)] gap-3'>
      {list}
      {/* the panel is laid over its cell, so it never makes the row taller than the list */}
      <div className='relative'>
        <div className='absolute inset-0'>{panel}</div>
      </div>
    </div>
  )
}

/** The left-hand list: its rows one under the other, each the same height. */
export function PreviewMenuList({ children }: { children: ReactNode }) {
  return <ul className='flex flex-col gap-2'>{children}</ul>
}

/** A menu link's states, the same on every row and on the overview card above them. */
export const MENU_LINK =
  'outline-none transition-colors hover:bg-accent hover:text-accent-foreground data-[active]:bg-accent data-[active-item]:bg-accent'

/** How far a menu link's icon sits in from the panel's edge, the same on every row and on the overview card, so their
 * icons line up. */
export const MENU_INSET = 'px-2.5'

/** One row: its icon beside its eyebrow and label, its badge after the eyebrow (after the label in a row with none), its
 * line under both. */
export function PreviewMenuItem({
  entry,
  active,
  pointed,
  onPoint
}: {
  entry: PreviewMenuEntry
  /** The page this row leads to is the one open. */
  active: boolean
  /** Its picture is the one the panel shows. */
  pointed: boolean
  onPoint: () => void
}) {
  return (
    <li className='h-19'>
      <NavigationMenuLink
        active={active}
        render={
          <NextLink
            variant='unstyled'
            href={entry.href}
            {...(entry.external ? { target: '_blank', rel: 'noreferrer' } : {})}
          />
        }
        onMouseEnter={onPoint}
        // Opening focuses the first row; follow focus only when it comes from the keyboard.
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) onPoint()
        }}
        className={cn(
          'grid h-full grid-cols-[auto_minmax(0,1fr)] content-center items-center gap-x-3 gap-y-1 rounded-xl py-2.5 text-foreground',
          MENU_INSET,
          MENU_LINK,
          pointed && 'bg-accent'
        )}
      >
        {entry.icon && (
          <span className={cn('size-7 self-start', entry.eyebrow && 'row-span-2')}>{menuIcon(entry.icon, 'row')}</span>
        )}
        {entry.eyebrow && (
          <span className='col-start-2 flex items-center gap-2'>
            <Text tracking='widest' caps as='span' size='xs' family='mono' tone='accent' leading='none'>
              {entry.eyebrow}
            </Text>
            {entry.badge}
          </span>
        )}
        <span className='col-start-2 flex items-center gap-2'>
          <Text as='span' size='sm' weight='medium' leading='tight'>
            {entry.label}
          </Text>
          {!entry.eyebrow && entry.badge}
        </span>
        {entry.description && (
          <Text as='span' size='xs' tone='muted' leading='snug' className='col-span-full'>
            {entry.description}
          </Text>
        )}
      </NavigationMenuLink>
    </li>
  )
}

/** The right-hand panel: the pointed-at row's name, its title and line, and its picture in the fixed picture area. */
export function PreviewMenuPanel({ entry }: { entry: PreviewMenuEntry }) {
  const preview = entry.preview
  return (
    <NextLink
      key={entry.href}
      variant='unstyled'
      href={entry.href}
      tabIndex={-1}
      aria-hidden='true'
      onClick={() => closeNavigationMenus()}
      className='flex h-full min-h-0 animate-in flex-col justify-between gap-2 overflow-hidden rounded-xl border border-border bg-card p-2.5 text-foreground transition-colors duration-150 fade-in hover:border-foreground/15 motion-reduce:animate-none'
    >
      <span className='flex flex-col gap-1.5'>
        <Text tracking='widest' caps as='span' size='xs' family='mono' tone='accent'>
          {entry.label}
        </Text>
        <Text tracking='tight' as='span' size='xl' leading='tight'>
          {preview?.title ?? entry.label}
        </Text>
        {(preview?.line ?? entry.description) && (
          <Text as='span' size='sm' tone='muted' leading='normal'>
            {preview?.line ?? entry.description}
          </Text>
        )}
      </span>
      {preview?.art && <PreviewMenuArt>{preview.art}</PreviewMenuArt>}
    </NextLink>
  )
}

/**
 * The panel's picture area: the room under the panel's text. The picture keeps its own size when it fits and is scaled
 * down, centred, when it does not, so a shorter menu shows the same picture smaller.
 */
function PreviewMenuArt({ children }: { children: ReactNode }) {
  const room = useRef<HTMLSpanElement>(null)
  const art = useRef<HTMLSpanElement>(null)
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const box = room.current
    const content = art.current
    if (!box || !content) return
    const fit = () => {
      const height = content.offsetHeight
      setScale(height > 0 ? Math.min(1, box.clientHeight / height) : 1)
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(box)
    observer.observe(content)
    return () => observer.disconnect()
  }, [])
  return (
    <span ref={room} className='flex min-h-0 w-full flex-1 items-center justify-center'>
      <span ref={art} className='block w-full shrink-0 origin-center' style={{ transform: `scale(${scale})` }}>
        {children}
      </span>
    </span>
  )
}
