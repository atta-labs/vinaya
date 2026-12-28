import { MissionControlIcon } from '../components'

/** The radar standing still: the drawing of a Brain screen that has nothing because the Log was not read. */
export function UnreadMark() {
  return (
    <span aria-hidden data-slot='unread-mark' className='block size-24 text-muted-foreground'>
      <MissionControlIcon size='fill' still />
    </span>
  )
}
