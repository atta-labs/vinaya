import type { ReactNode } from 'react'
import { Alert, AlertTitle, Heading } from '../components'

export type ScreenPlaceholderProps = {
  name: string
  /** The line under the name. By default it says the screen is not built yet. */
  children?: ReactNode
}

/** The page a Brain screen shows until there is something to show: its name as the heading, and a line saying why. */
export function ScreenPlaceholder({ name, children }: ScreenPlaceholderProps) {
  return (
    <section className='flex flex-col gap-3 p-6'>
      <Heading level={1} size='2xl'>
        {name}
      </Heading>
      <Alert>
        <AlertTitle>{children ?? `${name} is not built yet.`}</AlertTitle>
      </Alert>
    </section>
  )
}
