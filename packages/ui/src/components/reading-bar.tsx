import { FadeSwap } from './fade-swap'
import { cn } from '../lib/utils'

/** One level of the bar: its text cross-fades when it changes. */
function Crumb({ text, strong }: { text: string; strong: boolean }) {
  return (
    <FadeSwap swapKey={text} className='min-w-0 shrink grid-cols-[minmax(0,1fr)]'>
      <span
        className={`block truncate transition-colors ${strong ? 'font-medium text-foreground' : 'text-muted-foreground'}`}
      >
        {text}
      </span>
    </FadeSwap>
  )
}

const Slash = () => (
  <span className='text-muted-foreground/40' aria-hidden>
    /
  </span>
)

/**
 * A page's reading bar: pinned over the top of what scrolls, frosted, naming where the reader is in up to three levels.
 * It takes no height of its own, fades in when `shown`, and cross-fades each level as it changes.
 */
export function ReadingBar({
  shown,
  title,
  section,
  sub = null,
  className,
  boxClassName
}: {
  shown: boolean
  title: string
  section: string
  sub?: string | null
  /** Where the bar sticks, when not at the very top. */
  className?: string
  /** The box of the text under it, so the names start where the text starts. */
  boxClassName?: string
}) {
  return (
    // `h-0 overflow-visible`: the bar overlays the page and never takes flow height.
    <div
      data-slot='reading-bar'
      aria-hidden={!shown}
      className={cn('sticky top-0 z-20 h-0 overflow-visible', !shown && 'pointer-events-none', className)}
    >
      {/* The fade sits on the frosted element itself, never on an ancestor: an ancestor below full opacity cuts the
          blur off from the page behind it. `transform-gpu` keeps the frost on its own layer while the page scrolls. */}
      <div
        className={cn(
          'h-12 transform-gpu bg-background/70 font-sans text-sm backdrop-blur-md transition-opacity duration-300 supports-[backdrop-filter]:bg-background/60',
          shown ? 'opacity-100' : 'opacity-0'
        )}
      >
        <div className={cn('mx-auto flex h-full items-center gap-2 px-6', boxClassName)}>
          <span className='max-w-[40%] shrink-0 truncate text-muted-foreground'>{title}</span>
          <Slash />
          <Crumb text={section} strong={!sub} />
          <FadeSwap swapKey={sub ? 'sub' : 'none'} className='min-w-0 grid-cols-[minmax(0,1fr)]'>
            {sub && (
              <span className='flex min-w-0 items-center gap-2'>
                <Slash />
                <Crumb text={sub} strong />
              </span>
            )}
          </FadeSwap>
        </div>
      </div>
    </div>
  )
}
