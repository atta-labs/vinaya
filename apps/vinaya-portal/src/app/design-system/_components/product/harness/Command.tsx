import { TerminalCommand } from '@vinaya/ui'

export function Command() {
  return (
    <div className='flex max-w-full flex-col items-start gap-4'>
      <TerminalCommand command='vinaya init' />
      <TerminalCommand size='sm' command='vinaya doctor' />
    </div>
  )
}
