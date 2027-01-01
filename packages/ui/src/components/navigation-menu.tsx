'use client'

import * as Ariakit from '@ariakit/react'
import { AnimatePresence, MotionConfig, motion, type Variants } from 'motion/react'
import * as React from 'react'
import { LAYER } from '../lib/layers'
import { cn } from '../lib/utils'

// A site-navigation dropdown on Ariakit's menu: hovering or clicking the
// trigger opens a panel of links, arrow keys move between them, Escape closes
// it and returns focus. Ariakit has no NavigationMenu; this covers what the top
// bar uses (one trigger, one panel of links per group).
//
// Animation follows Ariakit's "Menu with Motion" recipe: the store's `mounted`
// state drives `AnimatePresence`, the menu stays `alwaysVisible` so Motion owns
// the exit, and variants fade the panel in and stagger its links in.

// How long the surface stays after one menu closes: long enough for the next menu to take its place when the pointer
// moves across, too short for the surface to show empty.
const VIEWPORT_HOLD_MS = 30
// How long the surface, its content and the bar's colour take to fade out together when the last menu closes.
const SURFACE_FADE_S = 0.04

// An attached panel draws no surface of its own: `NavigationMenuViewport` is the one surface every attached panel
// shows on, so moving from one menu to the next only cross-fades the content while the surface glides to its new
// place and size.
const attachedPanel = {
  // Closing, the content fades on the surface's own clock (`VIEWPORT_HOLD_MS`, then `SURFACE_FADE_S`), so the surface
  // never shows empty.
  closed: { opacity: 0, transition: { duration: SURFACE_FADE_S, delay: VIEWPORT_HOLD_MS / 1000, ease: 'easeIn' } },
  open: {
    opacity: 1,
    transition: { duration: 0.05, ease: 'easeOut', staggerChildren: 0.003 }
  }
} satisfies Variants

// Where the open attached panel sits on screen, for the viewport to draw the surface under it.
type PanelRect = { x: number; y: number; width: number; height: number }
let openPanel: { owner: object; rect: PanelRect } | null = null
const panelListeners = new Set<() => void>()
function setOpenPanel(next: typeof openPanel) {
  openPanel = next
  for (const listener of panelListeners) listener()
}

/** The open attached panel's place on screen, or null while none is open. */
function useOpenPanelRect() {
  return React.useSyncExternalStore(
    (listener) => {
      panelListeners.add(listener)
      return () => {
        panelListeners.delete(listener)
      }
    },
    () => openPanel?.rect ?? null,
    () => null
  )
}

/** While `open`, reports the element's place on screen every frame it changes; clears it when closed. */
function useReportPanelRect(element: HTMLElement | null, open: boolean) {
  React.useEffect(() => {
    if (!element || !open) return
    const owner = {}
    let frame = 0
    let last = ''
    let seen = ''
    let reported = false
    const read = () => {
      const r = element.getBoundingClientRect()
      const key = `${r.x}|${r.y}|${r.width}|${r.height}`
      // The first place is reported only once it holds for two frames: on its first frame the panel is not yet
      // positioned under its anchor.
      const settled = reported || key === seen
      seen = key
      if (key !== last && r.width > 0 && settled) {
        last = key
        reported = true
        setOpenPanel({ owner, rect: { x: r.x, y: r.y, width: r.width, height: r.height } })
      }
      frame = requestAnimationFrame(read)
    }
    read()
    return () => {
      cancelAnimationFrame(frame)
      if (openPanel?.owner === owner) setOpenPanel(null)
    }
  }, [element, open])
}

// Whether the surface is showing, for the bar to wear the surface's colour exactly as long.
let surfaceShowing = false
const surfaceListeners = new Set<() => void>()
function setSurfaceShowing(next: boolean) {
  if (surfaceShowing === next) return
  surfaceShowing = next
  for (const listener of surfaceListeners) listener()
}
function subscribeSurface(listener: () => void) {
  surfaceListeners.add(listener)
  return () => {
    surfaceListeners.delete(listener)
  }
}

/**
 * True while `NavigationMenuViewport`'s surface shows: from a menu opening until the last one closes and the surface
 * starts to fade. A bar the menus hang from wears the surface's colour exactly this long, fading with it over the same
 * time, so the two never disagree.
 */
function useNavigationMenuSurfaceOpen() {
  return React.useSyncExternalStore(
    subscribeSurface,
    () => surfaceShowing,
    () => false
  )
}

/**
 * The one surface attached panels hang on: the bar's colour, rounded at the foot, joined to the bar by a straight
 * slant on each top corner. It follows the open attached panel, gliding to the next menu's place and size, unfolds
 * downward from the bar when the first opens, and fades out with its content when the last closes. Render it once,
 * beside the bar.
 */
function NavigationMenuViewport({ className }: { className?: string }) {
  const rect = useOpenPanelRect()
  const [shown, setShown] = React.useState<PanelRect | null>(rect)
  const [open, setOpen] = React.useState(rect !== null)
  React.useEffect(() => {
    if (rect) {
      setShown(rect)
      setOpen(true)
      return
    }
    const timer = window.setTimeout(() => setOpen(false), VIEWPORT_HOLD_MS)
    return () => window.clearTimeout(timer)
  }, [rect])
  React.useEffect(() => setSurfaceShowing(open), [open])
  React.useEffect(() => () => setSurfaceShowing(false), [])
  const spring = { type: 'spring', bounce: 0, duration: 0.12 } as const
  return (
    <MotionConfig reducedMotion='user'>
      <AnimatePresence>
        {open && shown && (
          // Each opening is a new surface: it unfolds downward from the bar at the open menu's place, glides from
          // menu to menu while open, and leaves by fading out whole, in step with its content and the bar.
          // The surface is the band, like a bento grid's frame (`Frame`'s `--secondary`); the menu's blocks sit on it
          // as tiles of the popover. It hangs flush from the bar, which keeps its own look.
          <motion.div
            aria-hidden='true'
            data-slot='navigation-menu-viewport'
            data-navigation-menu-zone=''
            // it takes the pointer, so resting on the band around the panel counts as being on the menu (the zone)
            className={cn(
              LAYER.menuSurface,
              'fixed top-0 left-0 rounded-b-3xl bg-secondary [[data-navigation-menu-gone]_&]:invisible',
              className
            )}
            initial={{ x: shown.x, y: shown.y, width: shown.width, height: 0, opacity: 1 }}
            animate={{ x: shown.x, y: shown.y, width: shown.width, height: shown.height, opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: SURFACE_FADE_S, ease: 'easeOut' } }}
            transition={spring}
          />
        )}
      </AnimatePresence>
    </MotionConfig>
  )
}

const link = {
  closed: { opacity: 0, y: -4 },
  open: { opacity: 1, y: 0, transition: { duration: 0.06, ease: 'easeOut' } }
} satisfies Variants

// Every open top-bar menu, so opening one closes the others: hovering from one trigger to the next never leaves
// two panels open.
const openMenus = new Set<Ariakit.MenuStore>()

// Who wants to know whether any of them is open (the top bar dims and blurs the page while one is).
const openListeners = new Set<() => void>()
const notifyOpen = () => {
  for (const listener of openListeners) listener()
}

/** True while any top-bar menu is open. */
function useAnyNavigationMenuOpen() {
  return React.useSyncExternalStore(
    (listener) => {
      openListeners.add(listener)
      return () => {
        openListeners.delete(listener)
      }
    },
    () => openMenus.size > 0,
    () => false
  )
}

/** Closes every open top-bar menu (a click on the blurred page). */
/* Closing for a link: the page is about to change, and building the next page can hold the screen for a moment. A menu
   fading out then would freeze half faded, its surface showing empty, so it goes at once: the root carries
   `data-navigation-menu-gone` until the fade would have ended, which hides the surface and every panel. */
const GONE = 'data-navigation-menu-gone'
let goneTimer = 0
function hideMenusAtOnce() {
  document.documentElement.setAttribute(GONE, '')
  window.clearTimeout(goneTimer)
  goneTimer = window.setTimeout(() => document.documentElement.removeAttribute(GONE), 600)
}
function closeNavigationMenus() {
  hideMenusAtOnce()
  for (const store of openMenus) store.hide()
}

// The pointer leaving both the trigger and the panel closes the menu after a short grace, however it was opened
// (Ariakit's own rule only covers a menu opened by hover). Re-entering either within the grace keeps it open.
const LEAVE_GRACE_MS = 20

/**
 * The menu's hover zone: the surface under the open menu (`NavigationMenuViewport`), the open panel, and the part of
 * whatever the app marks `data-navigation-menu-zone` (the top bar) that lies between its first menu trigger and its
 * last. While the pointer is on it the open menu stays open, so a pointer resting on the bar between two triggers, or
 * on its way down to the panel, never closes it; once it leaves (below the bar, out of the surface, or along the bar
 * past the first or last trigger) the menu closes.
 */
const ZONE = '[data-navigation-menu-zone]'
const SURFACE = '[data-slot=navigation-menu-viewport], [data-slot=navigation-menu-content]'
function inZone(target: EventTarget | null) {
  return target instanceof Element && target.closest(ZONE) !== null
}
/** A panel of controls has a list of its own open: it is drawn outside the panel, and the pointer on it is still here. */
function holdsOpenList(store: Ariakit.MenuStore | undefined) {
  return store?.getState().contentElement?.querySelector('[aria-expanded=true]') != null
}
/**
 * Whether the pointer is within the open panel's own box, whatever is drawn on top of it there: a tip or a list the
 * panel opens stands outside the panel in the page, and the pointer on it has not left.
 */
function overPanel(store: Ariakit.MenuStore | undefined, x: number, y: number) {
  const box = store?.getState().contentElement?.getBoundingClientRect()
  return !!box && box.width > 0 && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
}
/** The pointer's last position, so a check later in time reads where it is now. */
let pointer: { x: number; y: number; target: EventTarget | null } = { x: 0, y: 0, target: null }
function onMenu(target: EventTarget | null, x: number) {
  if (!(target instanceof Element)) return false
  if (target.closest(SURFACE)) return true
  const bar = target.closest(ZONE)
  if (!bar) return false
  const triggers = bar.querySelectorAll('[data-slot=navigation-menu-trigger]')
  if (triggers.length === 0) return true
  const first = (triggers[0] as Element).getBoundingClientRect()
  const last = (triggers[triggers.length - 1] as Element).getBoundingClientRect()
  return x >= first.left && x <= last.right
}
function zoneHovered() {
  return onMenu(pointer.target, pointer.x)
}

const HoverIntent = React.createContext<{ enter: () => void; leave: (event: React.PointerEvent) => void } | null>(null)

function useHoverIntentProps() {
  const intent = React.useContext(HoverIntent)
  return {
    onPointerEnter: () => intent?.enter(),
    onPointerLeave: (event: React.PointerEvent) => intent?.leave(event)
  }
}

// How long the pointer rests on a trigger before its menu opens, when no menu is open yet: enough to ignore a pointer
// passing over the bar. Moving from an open menu's trigger to the next one opens it at once.
const FIRST_OPEN_MS = 40

function NavigationMenu({ children }: { children?: React.ReactNode }) {
  const store = Ariakit.useMenuStore({ placement: 'bottom', showTimeout: FIRST_OPEN_MS, hideTimeout: LEAVE_GRACE_MS })
  const open = Ariakit.useStoreState(store, 'open')
  React.useEffect(() => {
    if (!open) return
    for (const other of openMenus) other.hide()
    openMenus.add(store)
    notifyOpen()
    return () => {
      openMenus.delete(store)
      notifyOpen()
    }
  }, [open, store])
  const timer = React.useRef<number | undefined>(undefined)
  const intent = React.useMemo(
    () => ({
      enter: () => {
        window.clearTimeout(timer.current)
        timer.current = undefined
      },
      leave: (event: React.PointerEvent) => {
        if (event.pointerType !== 'mouse') return
        window.clearTimeout(timer.current)
        // still on the zone (the bar between triggers, the band, the surface): check again later instead of closing
        const later = () => {
          timer.current = window.setTimeout(
            () =>
              zoneHovered() || overPanel(store, pointer.x, pointer.y) || holdsOpenList(store) ? later() : store.hide(),
            LEAVE_GRACE_MS
          )
        }
        later()
      }
    }),
    [store]
  )
  React.useEffect(() => () => window.clearTimeout(timer.current), [])
  // While open, the pointer anywhere off the menu — off the bar, the surface and the panel — closes it after the short
  // grace, wherever it left from (the surface has no leave event of its own).
  React.useEffect(() => {
    if (!open) return
    const move = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      pointer = { x: event.clientX, y: event.clientY, target: event.target }
      if (
        onMenu(event.target, event.clientX) ||
        overPanel(store, event.clientX, event.clientY) ||
        holdsOpenList(store)
      ) {
        window.clearTimeout(timer.current)
        timer.current = undefined
        return
      }
      if (timer.current !== undefined) return
      timer.current = window.setTimeout(() => {
        timer.current = undefined
        store.hide()
      }, LEAVE_GRACE_MS)
    }
    // a finger lifting off the screen leaves everything too, but it is no pointer going away
    const out = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || event.relatedTarget !== null) return
      if (!overPanel(store, event.clientX, event.clientY)) store.hide()
    }
    document.addEventListener('pointermove', move, { passive: true })
    document.addEventListener('pointerout', out)
    return () => {
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerout', out)
      window.clearTimeout(timer.current)
      timer.current = undefined
    }
  }, [open, store])
  return (
    <MotionConfig reducedMotion='user'>
      <HoverIntent.Provider value={intent}>
        <Ariakit.MenuProvider store={store}>{children}</Ariakit.MenuProvider>
      </HoverIntent.Provider>
    </MotionConfig>
  )
}

type NavigationMenuTriggerProps = Omit<Ariakit.MenuButtonProps, 'store'> & {
  /** The current page is in this menu: sets `data-active` and `aria-current`. */
  active?: boolean
}

// A click landing this soon after the menu opened was meant to open it (the pointer arrived and pressed in one move),
// so it leaves the menu open instead of closing it.
const JUST_OPENED_MS = 200

/** Opens on hover; a click opens it when closed and closes it when open, and once closed so it stays closed until the
 * pointer leaves the trigger and comes back. `data-state="open|closed"` is kept for styling. */
function NavigationMenuTrigger({ active, className, ...props }: NavigationMenuTriggerProps) {
  const store = Ariakit.useMenuContext()
  const open = Ariakit.useStoreState(store, 'open')
  const hover = useHoverIntentProps()
  const openedAt = React.useRef(0)
  const closedByClick = React.useRef(false)
  React.useEffect(() => {
    if (open) openedAt.current = performance.now()
  }, [open])
  return (
    <Ariakit.MenuButton
      {...hover}
      onPointerEnter={(event: React.PointerEvent<HTMLButtonElement>) => {
        hover.onPointerEnter()
        // Another menu already open: switch to this one at once, with no hover delay.
        if (event.pointerType === 'mouse' && openMenus.size > 0 && !openMenus.has(store as Ariakit.MenuStore))
          store?.show()
      }}
      onPointerLeave={(event: React.PointerEvent<HTMLButtonElement>) => {
        closedByClick.current = false
        hover.onPointerLeave(event)
      }}
      toggleOnClick={(event) => {
        // `detail` is 0 for Enter and Space, which always toggle
        if (open && event.detail > 0 && performance.now() - openedAt.current < JUST_OPENED_MS) return false
        closedByClick.current = open === true && event.detail > 0
        return true
      }}
      data-slot='navigation-menu-trigger'
      data-state={open ? 'open' : 'closed'}
      data-active={active ? '' : undefined}
      aria-current={active ? 'true' : undefined}
      showOnHover={() => !closedByClick.current}
      className={cn(
        'group inline-flex w-max cursor-pointer items-center justify-center text-sm font-medium transition-colors',
        'disabled:pointer-events-none disabled:opacity-50',
        className
      )}
      {...props}
    />
  )
}

type NavigationMenuContentProps = Omit<Ariakit.MenuProps, 'store' | 'render'> & {
  /** Where the panel opens relative to its anchor (the trigger, unless `getAnchorRect` says otherwise). */
  placement?: Ariakit.MenuStoreState['placement']
}

/**
 * A menu's panel. It hangs from the bar it opens under, flush to the bar's edge, and draws no surface of its own:
 * `NavigationMenuViewport`, rendered once beside the bar, is the surface under it. Its anchor's bottom must be the bar's
 * bottom edge.
 */
function NavigationMenuContent({ className, placement, children, ...props }: NavigationMenuContentProps) {
  const [element, setElement] = React.useState<HTMLDivElement | null>(null)
  const store = Ariakit.useMenuContext()
  // Placement lives on the store; the panel sets it, as the caller passes it here.
  React.useLayoutEffect(() => {
    if (placement) store?.setState('placement', placement)
  }, [store, placement])
  const mounted = Ariakit.useStoreState(store, 'mounted')
  const open = Ariakit.useStoreState(store, 'open')
  const hover = useHoverIntentProps()
  useReportPanelRect(element, open === true)
  return (
    <AnimatePresence>
      {mounted && (
        <Ariakit.Menu
          ref={setElement}
          {...hover}
          data-slot='navigation-menu-content'
          portal
          alwaysVisible
          // a pointer on the zone around the panel (the bar, its band, the surface) is not outside it
          hideOnHoverOutside={(event) =>
            !inZone(event.target) &&
            !holdsOpenList(store) &&
            !overPanel(store, (event as MouseEvent).clientX, (event as MouseEvent).clientY)
          }
          // nor is a press on something the panel drew over itself; a focus event has no position and reads as before
          hideOnInteractOutside={(event) =>
            !overPanel(store, (event as MouseEvent).clientX, (event as MouseEvent).clientY)
          }
          gutter={0}
          className={cn(
            LAYER.popup,
            'bg-transparent text-popover-foreground outline-none [[data-navigation-menu-gone]_&]:invisible',
            className
          )}
          render={
            <motion.div variants={attachedPanel} initial='closed' animate={open ? 'open' : 'closed'} exit='closed' />
          }
          {...props}
        >
          {children}
        </Ariakit.Menu>
      )}
    </AnimatePresence>
  )
}

type NavigationMenuLinkProps = Omit<Ariakit.MenuItemProps, 'store'> & {
  /** The current page: sets `data-active` and `aria-current`. */
  active?: boolean
}

// Motion processes its own props first, then hands the rest to Ariakit's
// MenuItem, as in Ariakit's recipe; the link inherits the panel's variants.
const MotionMenuItem = motion.create(Ariakit.MenuItem)

/** A link in the panel. Pass the link element through `render` (`render={<NextLink href=… />}`). */
function NavigationMenuLink({ active, onClick, ...props }: NavigationMenuLinkProps) {
  return (
    <MotionMenuItem
      // following a link changes the page: the menu goes at once rather than fading over the page being built
      onClick={(event: React.MouseEvent<HTMLDivElement>) => {
        hideMenusAtOnce()
        ;(onClick as ((e: React.MouseEvent<HTMLDivElement>) => void) | undefined)?.(event)
      }}
      data-slot='navigation-menu-link'
      data-active={active ? '' : undefined}
      aria-current={active ? 'page' : undefined}
      variants={link}
      {...(props as React.ComponentProps<typeof MotionMenuItem>)}
    />
  )
}

export {
  closeNavigationMenus,
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuLink,
  NavigationMenuTrigger,
  NavigationMenuViewport,
  useAnyNavigationMenuOpen,
  useNavigationMenuSurfaceOpen
}
