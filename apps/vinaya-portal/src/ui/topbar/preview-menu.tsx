'use client'

import {
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  Card,
  closeNavigationMenus,
  cn,
  type IconProps,
  type IconSize,
  NavigationMenuLink,
  NextLink,
  SHOWCASE_TILE_HOVER,
  SHOWCASE_TILE_LIT,
  Text
} from '@vinaya/ui'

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
export function PreviewMenu({ list, panel, gap }: { list: ReactNode; panel: ReactNode; gap: string }) {
  // as far apart as the menu's band is thick: the caller passes its band's gap (`FRAME_BAND`)
  return (
    <div className={cn('grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)]', gap)}>
      {list}
      {/* the panel is laid over its cell, so it never makes the row taller than the list; it stands clear of the
          plate's edge by the list's own inset */}
      <div className='relative'>
        <div className='absolute inset-y-1.5 right-1.5 left-0'>{panel}</div>
      </div>
    </div>
  )
}

/** The left-hand list: its rows one under the other, each the same height. */
export function PreviewMenuList({ children }: { children: ReactNode }) {
  // one tile on the menu's band, its rows inside it
  return <ul className='flex flex-col gap-2 rounded-xl p-1.5'>{children}</ul>
}

/** A menu link's states, the same on every row and on the overview card above them. The current page's link keeps the
 * light it takes under the pointer. */
export const MENU_LINK = cn(SHOWCASE_TILE_HOVER, 'data-active:tile-lit')

/** How far a menu link's icon sits in from the panel's edge, the same on every row and on the overview card, so their
 * icons line up. */
export const MENU_INSET = 'px-2.5'

/** One row: its icon beside its eyebrow and label, its badge after the eyebrow (after the label in a row with none), its
 * line under both, all three on one left edge. */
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
          pointed && SHOWCASE_TILE_LIT
        )}
      >
        {entry.icon && (
          <span className={cn('size-7 self-start', entry.eyebrow ? 'row-span-3' : 'row-span-2')}>
            {menuIcon(entry.icon, 'row')}
          </span>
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
          <Text as='span' size='xs' tone='muted' leading='snug' className='col-start-2'>
            {entry.description}
          </Text>
        )}
      </NavigationMenuLink>
    </li>
  )
}

/**
 * The right-hand panel: a card of its own, so the rows read as the choice and this as what the choice shows. It holds
 * the pointed-at row's title and line, and its picture in the fixed picture area; the lit row names it already. The
 * card itself stays put while the pointer moves from row to row; only what is inside it fades to the new row's.
 */
export function PreviewMenuPanel({ entry }: { entry: PreviewMenuEntry }) {
  // The row the pointer just left: its content stays laid over the new row's and fades out as the new one fades in,
  // so the card never shows empty between the two.
  // It is decided while rendering, not in an effect, so the left row's content is never unmounted in between.
  const [shown, setShown] = useState(entry)
  const [leaving, setLeaving] = useState<PreviewMenuEntry | null>(null)
  if (shown.href !== entry.href) {
    setLeaving(shown)
    setShown(entry)
  }
  useEffect(() => {
    if (!leaving) return
    const timer = window.setTimeout(() => setLeaving(null), CROSS_FADE_MS)
    return () => window.clearTimeout(timer)
  }, [leaving])
  const layers = leaving && leaving.href !== entry.href ? [leaving, entry] : [entry]
  return (
    <NextLink
      variant='unstyled'
      href={entry.href}
      tabIndex={-1}
      aria-hidden='true'
      onClick={() => closeNavigationMenus()}
      className='block h-full text-foreground'
    >
      <Card className='grid h-full min-h-0 grid-cols-1 grid-rows-1 overflow-hidden rounded-xl p-4 shadow-none'>
        {layers.map((layer) => (
          <PreviewMenuContent key={layer.href} entry={layer} leaving={layer !== entry} />
        ))}
      </Card>
    </NextLink>
  )
}

// How long the panel's content takes to cross-fade from one row's to the next.
const CROSS_FADE_MS = 75

/** One row's content in the panel: fading in while it is the pointed-at row's, fading out once it is not. */
function PreviewMenuContent({ entry, leaving }: { entry: PreviewMenuEntry; leaving: boolean }) {
  const preview = entry.preview
  return (
    <span
      className={cn(
        'col-start-1 row-start-1 flex min-h-0 flex-col justify-between gap-4 duration-75 ease-out motion-reduce:animate-none motion-reduce:transition-none',
        leaving ? 'pointer-events-none opacity-0 transition-opacity' : 'animate-in fade-in'
      )}
    >
      <span className='flex flex-col gap-1.5'>
        <Text tracking='tight' as='span' size='lg' weight='medium' leading='tight'>
          {preview?.title ?? entry.label}
        </Text>
        {(preview?.line ?? entry.description) && (
          <Text as='span' size='sm' tone='muted' leading='normal'>
            {preview?.line ?? entry.description}
          </Text>
        )}
      </span>
      {preview?.art && <PreviewMenuArt>{preview.art}</PreviewMenuArt>}
    </span>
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
