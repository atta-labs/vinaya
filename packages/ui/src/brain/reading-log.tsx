import { Text, VinayaBrainIcon } from '../components'

/**
 * A Brain screen before anything is read: its mark at work and one line, in the middle. No head, tab or count stands
 * round it, since there is nothing yet for one to act on. Under reduced motion the mark is still.
 */
export function ReadingLog({ label, detail }: { label: string; detail?: string }) {
  return (
    <div
      role='status'
      aria-busy
      data-slot='reading-log'
      className='flex min-h-80 flex-1 flex-col items-center justify-center gap-5 px-6 py-16 text-center'
    >
      <span className='block size-20 text-foreground'>
        <VinayaBrainIcon size='fill' />
      </span>
      <span className='flex flex-col items-center gap-1'>
        <Text as='span' size='md' tone='foreground'>
          {label}
        </Text>
        {detail ? (
          <Text as='span' size='sm' tone='muted'>
            {detail}
          </Text>
        ) : null}
      </span>
    </div>
  )
}
