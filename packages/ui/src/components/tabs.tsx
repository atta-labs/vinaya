'use client'

import * as Ariakit from '@ariakit/react'
import { cva, type VariantProps } from 'class-variance-authority'
import { MotionConfig, motion, useReducedMotion } from 'motion/react'
import * as React from 'react'
import { useScrollEdges } from '../lib/use-scroll-edges'
import { cn } from '../lib/utils'

// Ariakit selects tabs by element id; the public API selects by value, as
// before. Each Tabs gets its own id prefix, so two lists that share values
// ("npm") never share DOM ids.
type TabValue = string | number

/**
 * How one panel takes the place of another. `swap`: the one that leaves goes at once and only the new one fades in, for
 * panels of text, code or tables, which read as printed over each other while two show. `crossfade`: the two fade through
 * each other, for pictures in one frame.
 */
type TabsChange = 'swap' | 'crossfade'

interface TabsContextValue {
  prefix: string
  change: TabsChange
  /** Told by a `text` list, whose panels swap unless `Tabs` says otherwise. */
  setHasTextList: (has: boolean) => void
}

const TabsContext = React.createContext<TabsContextValue | null>(null)

function useTabId(value: TabValue) {
  const context = React.useContext(TabsContext)
  if (!context) throw new Error('Tabs parts must be used within Tabs')
  return { id: `${context.prefix}-${value}`, prefix: context.prefix, change: context.change }
}

function useSelected(id: string) {
  const store = Ariakit.useTabContext()
  return Ariakit.useStoreState(store, (state) => state?.selectedId === id)
}

type TabsProps = Omit<React.ComponentProps<'div'>, 'defaultValue' | 'onChange'> & {
  value?: TabValue
  defaultValue?: TabValue
  onValueChange?: (value: string) => void
  /** Which arrow keys move between the triggers, as shadcn's `orientation`: left and right (the default) or up and down. */
  orientation?: 'horizontal' | 'vertical'
  /** How the panels change: `swap` for text, code and tables, `crossfade` for pictures. Unsaid, a `text` list swaps and the others crossfade. */
  change?: TabsChange
}

/**
 * The panels change in place, as `change` says (Ariakit's animated-TabPanel recipe), so
 * they share one grid cell: Tabs gathers every `TabsContent` child into a
 * clipped stack where the first one stood. Everything else stays in place.
 */
function Tabs({
  value,
  defaultValue,
  onValueChange,
  orientation = 'horizontal',
  change,
  className,
  children,
  ...props
}: TabsProps) {
  const prefix = React.useId()
  const [hasTextList, setHasTextList] = React.useState(false)
  const changes = change ?? (hasTextList ? 'swap' : 'crossfade')
  const context = React.useMemo(() => ({ prefix, change: changes, setHasTextList }), [prefix, changes])
  const toId = (v: TabValue | undefined) => (v === undefined ? undefined : `${prefix}-${v}`)
  const items = React.Children.toArray(children)
  const isPanel = (child: React.ReactNode) => React.isValidElement(child) && child.type === TabsContent
  const panels = items.filter(isPanel)
  const firstPanel = items.findIndex(isPanel)
  const laidOut =
    firstPanel < 0
      ? items
      : [
          ...items.slice(0, firstPanel).filter((child) => !isPanel(child)),
          // In a Tabs laid out as a flex column the panels take the room left under the list, so a panel can fill it.
          <div key='tabs-panels' data-slot='tabs-panels' className='grid min-h-0 flex-1 overflow-x-clip'>
            {panels}
          </div>,
          ...items.slice(firstPanel).filter((child) => !isPanel(child))
        ]
  return (
    <TabsContext.Provider value={context}>
      <Ariakit.TabProvider
        selectedId={toId(value)}
        defaultSelectedId={toId(defaultValue)}
        orientation={orientation}
        setSelectedId={(id) => {
          if (id && onValueChange) onValueChange(id.slice(prefix.length + 1))
        }}
      >
        <MotionConfig reducedMotion='user'>
          <div data-slot='tabs' data-orientation={orientation} className={className} {...props}>
            {laidOut}
          </div>
        </MotionConfig>
      </Ariakit.TabProvider>
    </TabsContext.Provider>
  )
}

/**
 * How the triggers look. `underline` (the default): small caps words on a line, the selected one underlined.
 * `text`: the same line in body text and sentence case, for longer or many names. They stay on one line: where they do
 * not fit it scrolls sideways, fades at each end that holds more, and brings the selected name into view.
 * `steps`: a numbered list of steps, each a row with its number in a disc; the selected one's disc and row turn to the
 * accent (`--ring`), and the warm row slides from step to step. The steps always run across: on a phone each number
 * over its words in two short lines, from the `md` breakpoint number beside words on one line; give each trigger its
 * number as `step`.
 * `parts`: the parts of one screen under its top bar, each a drawing and a name in sentence case, the selected one on a
 * thin accent line.
 */
type TabsVariant = 'underline' | 'text' | 'steps' | 'parts'

const TabsVariantContext = React.createContext<TabsVariant>('underline')

const tabsListVariants = cva('relative', {
  variants: {
    variant: {
      underline: 'flex items-center gap-0 border-b border-border/20',
      // the line under the names is the frame's (`TextTabsList`), so it does not fade with them
      // (its scrollbar is hidden over an app's own rule for all of them; the fade says there is more)
      text: '-mx-1 flex scroll-px-12 items-center gap-x-4 overflow-x-auto [scrollbar-width:none]!',
      steps: 'grid grid-cols-3 gap-1 md:gap-2',
      parts: 'flex items-center gap-6 border-b border-border'
    }
  },
  defaultVariants: { variant: 'underline' }
})

type TabsListProps = Ariakit.TabListProps & VariantProps<typeof tabsListVariants>

/** The `text` list: its names on one line that scrolls inside a frame. `className` places the frame. */
function TextTabsList({ className, ...props }: Omit<TabsListProps, 'variant'>) {
  const list = React.useRef<HTMLDivElement>(null)
  const { start, end } = useScrollEdges(list)
  const selectedId = Ariakit.useStoreState(Ariakit.useTabContext(), 'selectedId')
  const still = useReducedMotion()
  const shown = React.useRef(false)
  const setHasTextList = React.useContext(TabsContext)?.setHasTextList
  React.useEffect(() => {
    setHasTextList?.(true)
    return () => setHasTextList?.(false)
  }, [setHasTextList])
  React.useEffect(() => {
    const box = list.current
    const tab = selectedId ? box?.querySelector<HTMLElement>(`[id="${CSS.escape(selectedId)}"]`) : null
    if (!box || !tab) return
    // the list alone moves, never the page: `scrollIntoView` would bring the page to a list out of sight
    const room = 48
    const from = tab.offsetLeft - room
    const to = tab.offsetLeft + tab.offsetWidth + room - box.clientWidth
    const left = box.scrollLeft > from ? from : box.scrollLeft < to ? to : null
    if (left !== null) box.scrollTo?.({ left, behavior: shown.current && !still ? 'smooth' : 'auto' })
    shown.current = true
  }, [selectedId, still])
  return (
    <div data-slot='tabs-list-frame' className={cn('min-w-0 border-b border-border/20', className)}>
      <Ariakit.TabList
        ref={list}
        data-slot='tabs-list'
        data-variant='text'
        data-more-start={start ? '' : undefined}
        data-more-end={end ? '' : undefined}
        className={cn(
          tabsListVariants({ variant: 'text' }),
          'data-more-start:mask-l-from-[calc(100%-48px)] data-more-end:mask-r-from-[calc(100%-48px)]'
        )}
        {...props}
      />
    </div>
  )
}

function TabsList({ variant, className, ...props }: TabsListProps) {
  if (variant === 'text')
    return (
      <TabsVariantContext.Provider value='text'>
        <TextTabsList className={className} {...props} />
      </TabsVariantContext.Provider>
    )
  return (
    <TabsVariantContext.Provider value={variant ?? 'underline'}>
      <Ariakit.TabList
        data-slot='tabs-list'
        data-variant={variant ?? 'underline'}
        className={cn(tabsListVariants({ variant }), className)}
        {...props}
      />
    </TabsVariantContext.Provider>
  )
}

type TabsTriggerProps = Omit<Ariakit.TabProps, 'id'> & {
  value: TabValue
  /** The step's number, in its disc: the `steps` variant only. */
  step?: React.ReactNode
}

function TabsTrigger({ value, step, className, children, ...props }: TabsTriggerProps) {
  const { id, prefix } = useTabId(value)
  const selected = useSelected(id)
  const variant = React.useContext(TabsVariantContext)
  if (variant === 'steps')
    return (
      <Ariakit.Tab
        id={id}
        data-slot='tabs-trigger'
        data-active={selected ? '' : undefined}
        data-state={selected ? 'active' : 'inactive'}
        className={cn(
          'group/step relative flex min-h-11 cursor-pointer flex-col items-center gap-1.5 rounded-xl px-2 py-2.5 text-center',
          'md:flex-row md:justify-center md:gap-3 md:px-3 md:py-2.5 md:text-left',
          'text-muted-foreground transition-colors duration-300 hover:text-foreground data-[active]:text-foreground',
          'disabled:pointer-events-none disabled:opacity-40',
          className
        )}
        {...props}
      >
        {selected && (
          // The warm row moves from step to step (a shared layout animation).
          <motion.span
            aria-hidden
            layoutId={`${prefix}-step`}
            transition={{ type: 'spring', duration: 0.45, bounce: 0.12 }}
            className='absolute inset-0 rounded-xl border border-ring/35 bg-ring/10'
          />
        )}
        <span
          data-slot='tabs-step'
          className={cn(
            'relative grid size-8 shrink-0 place-items-center rounded-full border text-sm tabular-nums transition-colors duration-300 md:size-9 md:text-base',
            selected
              ? 'border-transparent bg-ring-ink text-background'
              : 'border-border group-hover/step:border-foreground/40'
          )}
        >
          {step}
        </span>
        {/* Across a phone the words take two lines on every step, so the three stand the same height; wider, one. */}
        <span className='relative max-w-20 text-sm leading-tight font-medium md:max-w-none md:text-base md:leading-snug md:whitespace-nowrap'>
          {children}
        </span>
      </Ariakit.Tab>
    )
  if (variant === 'parts')
    return (
      <Ariakit.Tab
        id={id}
        data-slot='tabs-trigger'
        data-active={selected ? '' : undefined}
        data-state={selected ? 'active' : 'inactive'}
        className={cn(
          '-mb-px flex h-12 cursor-pointer items-center gap-2 border-b border-transparent text-sm font-medium',
          'text-muted-foreground transition-colors hover:text-foreground motion-reduce:transition-none',
          'data-[active]:border-ring data-[active]:text-foreground -outline-offset-2',
          'disabled:pointer-events-none disabled:opacity-40',
          className
        )}
        {...props}
      >
        {children}
      </Ariakit.Tab>
    )
  return (
    <Ariakit.Tab
      id={id}
      data-slot='tabs-trigger'
      data-active={selected ? '' : undefined}
      data-state={selected ? 'active' : 'inactive'}
      className={cn(
        'relative h-auto cursor-pointer rounded-none bg-transparent',
        variant === 'text'
          ? 'min-h-11 shrink-0 whitespace-nowrap px-1 text-base'
          : 'px-4 pt-0 pb-3 font-mono text-xs tracking-widest uppercase',
        'text-muted-foreground transition-colors hover:bg-transparent hover:text-foreground',
        'data-[active]:text-foreground',
        // a long list scrolls sideways and cuts at its edges, so the focus line stands inside the tab
        '-outline-offset-2',
        'disabled:pointer-events-none disabled:opacity-40',
        className
      )}
      {...props}
    >
      {children}
      {selected && (
        // The underline moves from tab to tab (a shared layout animation).
        <motion.span
          aria-hidden
          layoutId={`${prefix}-indicator`}
          transition={{ type: 'spring', duration: 0.35, bounce: 0.15 }}
          // the `text` list cuts at its foot, so its line stands just inside
          className={cn('absolute inset-x-0 h-0.5 bg-foreground', variant === 'text' ? 'bottom-0' : '-bottom-px')}
        />
      )}
    </Ariakit.Tab>
  )
}

function usePrevious<T>(value: T) {
  const ref = React.useRef<T | undefined>(undefined)
  React.useEffect(() => {
    ref.current = value
  }, [value])
  return ref.current
}

type TabsContentProps = Omit<Ariakit.TabPanelProps, 'tabId'> & {
  value: TabValue
  /** Keep the panel in the DOM while hidden (Ariakit marks it `hidden`). */
  keepMounted?: boolean
}

/**
 * A panel that takes the place of the one before, by opacity alone, as the `change` of its `Tabs` says. `data-was-open`
 * marks the panel that was showing a moment ago; nothing animates on first render, only once a panel has been left.
 */
function TabsContent({ value, keepMounted, className, ...props }: TabsContentProps) {
  const { id, change } = useTabId(value)
  const store = Ariakit.useTabContext()
  const selected = useSelected(id)
  const previous = usePrevious(Ariakit.useStoreState(store, 'selectedId'))
  return (
    <Ariakit.TabPanel
      tabId={id}
      data-slot='tabs-content'
      data-was-open={previous === id || undefined}
      unmountOnHide={!keepMounted}
      className={cn(
        // a panel with nothing to press in it takes focus itself; the stack cuts at its sides, so the line stands inside
        'col-start-1 row-start-1 mt-6 rounded-md -outline-offset-2',
        'transition-opacity duration-300 ease-out motion-reduce:transition-none',
        // Hidden state, only once a panel has been left (no animation on load).
        '[:has(>[data-was-open])>&]:opacity-0',
        'data-enter:!opacity-100',
        className,
        // gone in the very render that shows the new one, which then sets the height of the stack alone
        change === 'swap' && !selected && 'hidden'
      )}
      {...props}
    />
  )
}

export {
  Tabs,
  type TabsChange,
  TabsContent,
  TabsList,
  type TabsListProps,
  TabsTrigger,
  type TabsTriggerProps,
  type TabsVariant
}
