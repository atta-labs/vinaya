import { ReadingBar } from '@vinaya/ui'

/** The bar as a docs page wears it, three levels deep, and as Configuration does, two. */
export function ReadingBars() {
  return (
    <div className='flex w-full flex-col gap-4'>
      <div className='h-12'>
        <ReadingBar shown title='Overview' section='Vinaya Brain' sub='Mission Control' />
      </div>
      <div className='h-12'>
        <ReadingBar shown title='Harness' section='Reviews' />
      </div>
    </div>
  )
}
