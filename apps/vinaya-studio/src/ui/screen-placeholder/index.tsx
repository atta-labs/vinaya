import { Heading, Text } from '@vinaya/ui'

/** The page a Studio screen shows until it is built: its name as the heading, and a line saying it is not built yet. */
export function ScreenPlaceholder({ name }: { name: string }) {
  return (
    <section className='flex flex-col gap-2 p-6'>
      <Heading level={1} size='2xl'>
        {name}
      </Heading>
      <Text tone='muted'>{name} is not built yet.</Text>
    </section>
  )
}
