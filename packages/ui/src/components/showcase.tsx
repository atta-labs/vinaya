import type { ReactNode } from 'react'
import { useId } from 'react'
import { cn } from '../lib/utils'

/* Showcase framing for landing pages: a section's frame (ShowcaseSection), a piece laid over another (ShowcaseElement),
   and a bento grid of framed tiles (ShowcaseGrid, ShowcaseTile). Styled with Tailwind on the theme's variables only. */

/** A colour a section's fill can be washed with: the three role colours, and amber and red. */
export type ShowcaseColor = 'purple' | 'orange' | 'green' | 'amber' | 'red'

/** How long the comet takes for one turn, in seconds; kept in step with the comet's `[animation-duration:40s]`. */
const COMET_TURN_S = 40

/** How far each colour's arc trails the one before it, in seconds of the turn (about 50 degrees). */
const ARC_TRAIL_S = 5.5

/** Each wash colour's comet arc. */
const COMET_CLASS: Record<ShowcaseColor, string> = {
  purple: 'via-chart-5/25',
  orange: 'via-ring/25',
  green: 'via-success/25',
  amber: 'via-warning/25',
  red: 'via-destructive/25'
}

/** Each wash colour's glow. */
const WASH_CLASS: Record<ShowcaseColor, string> = {
  purple: 'from-chart-5/10',
  orange: 'from-ring/8',
  green: 'from-success/7',
  amber: 'from-warning/8',
  red: 'from-destructive/8'
}

/** A small, stable number from a string (FNV-1a), so each frame gets its own start and spots on server and client. */
function seedOf(text: string): number {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return hash >>> 0
}

/** Where each wash sits along the top edge: its width by how many colours there are, its left edge spread across the
 * top and moved by the frame's seed, so no two sections glow from the same places. */
function spotsOf(count: number, seed: number): { left: string; width: string }[] {
  const width = count === 1 ? 70 : count === 2 ? 55 : 45
  const room = 100 - width
  return Array.from({ length: count }, (_, i) => {
    // One colour may sit anywhere along the top; several are spread out, each moved a little.
    const even = count === 1 ? ((seed >>> 3) % 101) / 100 : i / (count - 1)
    const jitter = count === 1 ? 0 : (((seed >>> (i * 5)) % 41) - 20) / 100
    const at = Math.min(1, Math.max(0, even + jitter))
    return { left: `${Math.round(at * room)}%`, width: `${width}%` }
  })
}

/**
 * A showcase section's frame: the thick band a section shows its picture in (a big panel, a tile). Its border carries
 * a slow streak of the section's own colours round it, and its fill is washed at the top with the section's own
 * `colors`: one colour glows across the top, two or three sit side by side and blend. Give each section on a page its
 * own mix. Size, position and grid span come from `className`; `contentClassName` lays out what it holds.
 */
export function ShowcaseSection({
  colors,
  className,
  contentClassName,
  children
}: {
  colors: [ShowcaseColor, ...ShowcaseColor[]]
  className?: string
  contentClassName?: string
  children: ReactNode
}) {
  const seed = seedOf(useId())
  const shown = colors.slice(0, 3)
  const spots = spotsOf(shown.length, seed)
  return (
    <div className={cn('relative isolate overflow-hidden rounded-[1.5rem] bg-border p-px', className)}>
      {/* One arc per wash colour, each trailing the one before; a runtime start point on the turn puts each frame's
          streak somewhere else on its border. */}
      {shown.map((color, i) => (
        <div
          key={`comet-${color}-${i}`}
          aria-hidden
          className={cn(
            // A conic sweep far larger than the frame, centred on it and turning slowly: only the 1px the fill leaves
            // uncovered shows it, a short arc of the colour.
            'absolute left-1/2 top-1/2 -z-10 aspect-square w-[250%] -translate-1/2 animate-spin [animation-duration:40s] motion-reduce:animate-none',
            'bg-conic from-transparent from-0% via-11% to-transparent to-25%',
            COMET_CLASS[color]
          )}
          style={{ animationDelay: `-${(seed % COMET_TURN_S) + i * ARC_TRAIL_S}s` }}
        />
      ))}
      <div className={cn('relative isolate h-full rounded-[calc(1.5rem-1px)] bg-card p-4 lg:p-6', contentClassName)}>
        {shown.map((color, i) => (
          <div
            key={`${color}-${i}`}
            aria-hidden
            className={cn(
              'pointer-events-none absolute top-0 -z-10 h-3/5 bg-radial-[60%_70%_at_50%_0%] to-transparent to-70%',
              WASH_CLASS[color]
            )}
            style={spots[i]}
          />
        ))}
        {children}
      </div>
    </div>
  )
}

/**
 * A showcase element's frame: the thin band round one piece laid over another inside a showcase section, so it reads
 * as on top. Thinner and plainer than the section's frame; its band is the muted fill, so it reads apart from the piece it holds. Size, position and stacking come from `className`.
 */
export function ShowcaseElement({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('rounded-[22px] border border-border bg-muted p-3 lg:p-4', className)}>{children}</div>
}

/** The page's own fill under a faint square grid: what a showcase's pictures sit on. */
export const SHOWCASE_BACKDROP =
  'bg-background bg-[linear-gradient(color-mix(in_oklch,var(--foreground)_6%,transparent)_1px,transparent_1px),linear-gradient(90deg,color-mix(in_oklch,var(--foreground)_6%,transparent)_1px,transparent_1px)] bg-[size:28px_28px] bg-[position:-1px_-1px]'

/**
 * A picture's backdrop: the square grid, rounded, with the picture inside it. On a wide screen `bleed` pins the
 * picture to the top left so it runs off the right and bottom edges; otherwise it sits centred under the top edge. On
 * a phone it sits 16px in on every side. Height comes from `className`.
 */
export function ShowcaseBackdrop({
  bleed,
  className,
  children
}: {
  bleed?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        'relative min-w-0 overflow-hidden rounded-2xl p-4 lg:pb-0',
        bleed ? 'lg:pl-11 lg:pr-0 lg:pt-11' : 'lg:px-9 lg:pt-10',
        SHOWCASE_BACKDROP,
        className
      )}
    >
      {children}
    </div>
  )
}

/**
 * A showcase's big panel: a section frame round the square grid, with pieces laid on it by ShowcasePiece. Its foot
 * fades into the frame's fill unless `floor` says the pieces run into it and are cut there. `height` sizes it.
 */
export function ShowcasePanel({
  colors,
  height = 'h-[760px] lg:h-[700px]',
  floor,
  children
}: {
  colors: [ShowcaseColor, ...ShowcaseColor[]]
  height?: string
  floor?: boolean
  children: ReactNode
}) {
  return (
    <ShowcaseSection colors={colors}>
      <div className={cn('relative overflow-hidden rounded-2xl', SHOWCASE_BACKDROP, height)}>
        {children}
        {!floor && (
          <div
            aria-hidden
            className='pointer-events-none absolute inset-x-0 bottom-0 z-10 h-32 bg-linear-to-t from-card from-35% to-transparent'
          />
        )}
      </div>
    </ShowcaseSection>
  )
}

/**
 * One piece on a ShowcasePanel. The piece behind fills the top of the panel on a phone; a `front` piece is laid over
 * its lower half, in a ShowcaseElement so it reads as on top. On a wide screen `at` (lg: position and width) and
 * `height` (an lg: height) place each. `fade` fades the piece out at its foot.
 */
export function ShowcasePiece({
  front,
  at,
  height,
  fade,
  inert,
  className,
  children
}: {
  front?: boolean
  at: string
  height: string
  fade?: boolean
  inert?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <div
      inert={inert}
      className={cn(
        'absolute lg:inset-x-auto',
        front ? 'inset-x-6 top-[330px] z-[2] h-[460px]' : 'inset-x-3 top-3 h-[440px]',
        at,
        height,
        className
      )}
    >
      <div className={cn('h-full', fade && 'mask-b-from-72%')}>
        {front ? (
          <ShowcaseElement className='h-full shadow-[0_30px_70px_-20px_color-mix(in_oklch,var(--background)_80%,transparent)]'>
            {children}
          </ShowcaseElement>
        ) : (
          children
        )}
      </div>
    </div>
  )
}

/**
 * A bento grid of showcase tiles on six tracks. A wide screen sets tiles side by side by their size; a tablet halves
 * the sizes (small and medium tiles two to a row, large and full ones alone); a phone stacks every tile. Every tile's
 * picture is cut at the same height, so the tiles of a row always line up, whatever the picture holds.
 */
export function ShowcaseGrid({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('grid grid-cols-1 gap-4 md:grid-cols-6 lg:gap-6', className)}>{children}</div>
}

/** How many of the six tracks a tile takes on a wide screen: a third, a half, two thirds or all of the row. */
type TileSize = 'sm' | 'md' | 'lg' | 'full'

const SPAN: Record<TileSize, string> = {
  sm: 'md:col-span-3 xl:col-span-2',
  md: 'md:col-span-3',
  lg: 'md:col-span-6 xl:col-span-4',
  full: 'md:col-span-6'
}

/** One tile of a ShowcaseGrid: its picture on top, cut at the grid's height and faded at its foot, its title and line below. */
export function ShowcaseTile({
  colors,
  size = 'sm',
  title,
  picture,
  className,
  children
}: {
  colors: [ShowcaseColor, ...ShowcaseColor[]]
  size?: TileSize
  title: ReactNode
  picture: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <ShowcaseSection
      colors={colors}
      className={cn('min-w-0', SPAN[size], className)}
      contentClassName='flex flex-col gap-5'
    >
      <div className={'relative h-[300px] overflow-hidden mask-b-from-[calc(100%-56px)] lg:h-[340px]'}>{picture}</div>
      <div className='flex flex-col gap-2 px-1.5 pb-1.5'>
        <h3 className='m-0 text-xl font-semibold leading-tight tracking-[-0.02em] text-foreground'>{title}</h3>
        <p className='m-0 max-w-[620px] text-base leading-normal text-muted-foreground'>{children}</p>
      </div>
    </ShowcaseSection>
  )
}
