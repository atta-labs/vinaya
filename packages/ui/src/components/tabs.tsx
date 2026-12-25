'use client'

import * as Ariakit from '@ariakit/react'
import { cva, type VariantProps } from 'class-variance-authority'
import { MotionConfig, motion } from 'motion/react'
import * as React from 'react'
import { cn } from '../lib/utils'

// Ariakit selects tabs by element id; the public API selects by value, as
// before. Each Tabs gets its own id prefix, so two lists that share values
// ("npm") never share DOM ids.
type TabValue = string | number

const TabsContext = React.createContext<{ prefix: string } | null>(null)

function useTabId(value: TabValue) {
  const context = React.useContext(TabsContext)
  if (!context) throw new Error('Tabs parts must be used within Tabs')
  return { id: `${context.prefix}-${value}`, prefix: context.prefix }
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
}

/**
 * The panels crossfade in place (Ariakit's animated-TabPanel recipe), so
 * they share one grid cell: Tabs gathers every `TabsContent` child into a
 * clipped stack where the first one stood. Everything else stays in place.
 */
function Tabs({
  value,
  defaultValue,
  onValueChange,
  orientation = 'horizontal',
  className,
  children,
  ...props
}: TabsProps) {
  const prefix = React.useId()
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
    <TabsContext.Provider value={{ prefix }}>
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
 * `steps`: a numbered list of steps, each a row with its number in a disc; the selected one's disc and row turn to the
 * accent (`--ring`), and the warm row slides from step to step. The steps always run across: on a phone each number
 * over its words in two short lines, from the `md` breakpoint number beside words on one line; give each trigger its
 * number as `step`.
 */
type TabsVariant = 'underline' | 'steps'

const TabsVariantContext = React.createContext<TabsVariant>('underline')

const tabsListVariants = cva('relative', {
  variants: {
    variant: {
      underline: 'flex items-center gap-0 border-b border-border/20',
      steps: 'grid grid-cols-3 gap-1 md:gap-2'
    }
  },
  defaultVariants: { variant: 'underline' }
})

type TabsListProps = Ariakit.TabListProps & VariantProps<typeof tabsListVariants>

function TabsList({ variant, className, ...props }: TabsListProps) {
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
  return (
    <Ariakit.Tab
      id={id}
      data-slot='tabs-trigger'
      data-active={selected ? '' : undefined}
      data-state={selected ? 'active' : 'inactive'}
      className={cn(
        'relative h-auto cursor-pointer rounded-none bg-transparent px-4 pt-0 pb-3',
        'font-mono text-xs tracking-widest uppercase',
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
          className='absolute inset-x-0 -bottom-px h-0.5 bg-foreground'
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
 * A panel that crossfades, in place, with the one it replaces, by opacity alone. `data-was-open` marks the panel that was showing a moment
 * ago; nothing animates on first render, only once a panel has been left.
 */
function TabsContent({ value, keepMounted, className, ...props }: TabsContentProps) {
  const { id } = useTabId(value)
  const store = Ariakit.useTabContext()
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
        className
      )}
      {...props}
    />
  )
}

export { Tabs, TabsContent, TabsList, type TabsListProps, TabsTrigger, type TabsTriggerProps, type TabsVariant }
