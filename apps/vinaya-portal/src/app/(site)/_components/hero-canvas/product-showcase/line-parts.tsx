import { Badge, type BadgeTone, cn, stationCentre as centre, Text, type TypeTone } from '@vinaya/ui'
import { ChevronDown, Undo2 } from 'lucide-react'

/* What a line of stations adds to its wire, wherever the site draws one (the Harness's stages in ShippingDetail.tsx, the
   factory line): a way back over them and the words under it. The wire and its light are the library's. */

/** How high a way back rises over the line: over the stations, over another way back, or over what stands between. */
const RISE = { low: '-top-16 h-16', high: '-top-28 h-28', top: '-top-36 h-36' } as const

/** A way back, dashed, from one station over the line to an earlier one, with its words over its middle. */
export function LoopArc({
  from,
  to,
  of,
  words,
  rise = 'low',
  className
}: {
  from: number
  to: number
  of: number
  words: string
  rise?: keyof typeof RISE
  className?: string
}) {
  return (
    <div
      aria-hidden
      className={cn('absolute', RISE[rise], className)}
      style={{ left: centre(to, of), width: `${((from - to) / of) * 100}%` }}
    >
      <div className='absolute inset-0 rounded-t-2xl border-x border-t border-dashed border-muted-foreground' />
      <ChevronDown
        className='absolute bottom-0 left-0 size-3.5 -translate-x-1/2 translate-y-1/2 text-muted-foreground'
        strokeWidth={2.25}
      />
      <LoopWords className='absolute -top-6 left-1/2 -translate-x-1/2'>{words}</LoopWords>
    </div>
  )
}

/** What a way back carries, behind its turning arrow. */
export function LoopWords({ className, children }: { className?: string; children: string }) {
  return (
    <Text
      as='span'
      size='xs'
      family='mono'
      tone='muted'
      className={cn('inline-flex items-center gap-1.5 whitespace-nowrap', className)}
    >
      <Undo2 className='size-3.5' strokeWidth={1.75} />
      {children}
    </Text>
  )
}

/** What is happening on the line, under it: where it stands in mono, then its title and one plain sentence. With a
 * `status` the note is a status pill: its words in plain ink, the colour on its dot and border. */
export function LineWords({
  note,
  tone = 'muted',
  status,
  title,
  line
}: {
  note: string
  tone?: TypeTone
  status?: BadgeTone
  title: string
  line: string
}) {
  return (
    <>
      {status ? (
        <Badge variant='status' size='sm' tone={status}>
          {note}
        </Badge>
      ) : (
        <Text as='span' size='xs' family='mono' tone={tone}>
          {note}
        </Text>
      )}
      <Text as='span' size='xl' weight='semibold' tone='foreground' leading='snug'>
        {title}
      </Text>
      <Text as='span' tone='muted' leading='normal'>
        {line}
      </Text>
    </>
  )
}
