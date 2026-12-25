import type { CMSTheme } from '@vinaya/cms'
import { ColorSchemeToggle, FrameSurface, Frame, Text, ThemeSwitch } from '@vinaya/ui'
import type { ReactNode } from 'react'

function Control({ name, line, children }: { name: string; line: string; children: ReactNode }) {
  return (
    <FrameSurface className='flex flex-col items-center gap-5 px-6 py-8 text-center'>
      <div className='flex h-20 items-center'>{children}</div>
      <span className='flex max-w-80 flex-col gap-1'>
        <Text as='span' weight='semibold' tone='foreground'>
          {name}
        </Text>
        <Text as='span' size='sm' tone='muted'>
          {line}
        </Text>
      </span>
    </FrameSurface>
  )
}

/** The site's own two switches, from its footer and its top bar: what is picked here is picked everywhere. */
export function LookSwitch({ themes }: { themes: CMSTheme[] }) {
  // one theme is no choice, and the switch then draws nothing
  const choice = themes.length > 1
  return (
    <Frame className={`grid grid-cols-1 ${choice ? 'md:grid-cols-2' : ''}`}>
      {choice && (
        <Control
          name='Theme and material'
          line='The left half opens the themes, the right half the three materials. It is in the site’s footer too.'
        >
          <ThemeSwitch themes={themes} />
        </Control>
      )}
      <Control name='Light and dark' line='The switch in the site’s top bar.'>
        <ColorSchemeToggle />
      </Control>
    </Frame>
  )
}
