'use client'

import { Button, Sheet, SheetContent, SheetTitle, SheetTrigger } from '@vinaya/ui'
import { Menu } from 'lucide-react'
import { type ReactNode, useState } from 'react'

const LABEL = 'Design system'

/**
 * The side navigation below `md`, where the side column is hidden: the bar's menu button, which opens the same list in a drawer from the left, as the
 * docs do. Following a link closes it.
 */
export function NavDrawer({ children }: { children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant='outline' size='icon' aria-label={`Open ${LABEL} navigation`} className='md:hidden'>
          <Menu aria-hidden />
        </Button>
      </SheetTrigger>
      <SheetContent side='left' className='gap-0 p-0'>
        <SheetTitle className='sr-only'>{LABEL}</SheetTitle>
        <div className='min-h-0 flex-1 overflow-y-auto pt-8'>{children(() => setOpen(false))}</div>
      </SheetContent>
    </Sheet>
  )
}
