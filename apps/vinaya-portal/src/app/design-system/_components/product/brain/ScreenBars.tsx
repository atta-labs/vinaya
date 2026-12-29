'use client'

import {
  ChromeFrame,
  ScreenBar,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  ToggleGroup,
  ToggleGroupItem
} from '@vinaya/ui'

/** The bar over a Brain screen, with one menu and its views. */
export function ScreenBars() {
  return (
    <ChromeFrame variant='window' className='w-full'>
      <ScreenBar
        picture
        title='Findings'
        summary='12 in 40 runs'
        view={
          <>
            <Select defaultValue='7 days'>
              <SelectTrigger size='sm' aria-label='Period'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent aria-label='Period'>
                <SelectItem value='7 days'>7 days</SelectItem>
                <SelectItem value='30 days'>30 days</SelectItem>
              </SelectContent>
            </Select>
            <ToggleGroup type='single' size='sm' defaultValue='list' aria-label='View'>
              <ToggleGroupItem value='overview'>Overview</ToggleGroupItem>
              <ToggleGroupItem value='list'>List</ToggleGroupItem>
            </ToggleGroup>
          </>
        }
      />
    </ChromeFrame>
  )
}
