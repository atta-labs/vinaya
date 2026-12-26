import { Card } from '@vinaya/ui'
import { BrandIcon } from './BrandIcon'

/** One line of a session: what the person says, what the agent answers, or the app's own output. */
export type ChatLine = { kind: 'me' | 'agent' | 'out'; text: string }

/** One line in the chat: people and agents are bubbles, output is a plain mono row. */
function ChatBubble({ line }: { line: ChatLine }) {
  if (line.kind === 'me')
    return (
      <div className='site-in max-w-[88%] justify-self-end rounded-lg rounded-br-sm bg-muted px-3 py-2 text-xs leading-5 text-foreground'>
        {line.text}
      </div>
    )
  if (line.kind === 'agent')
    return (
      <div className='site-in grid max-w-[92%] gap-1'>
        <span className='font-mono text-xs uppercase tracking-widest text-destructive'>Claude</span>
        <div className='rounded-lg rounded-bl-sm border border-border bg-card px-3 py-2 text-xs leading-5 text-foreground'>
          {line.text}
        </div>
      </div>
    )
  return (
    <div className='site-in min-w-0 whitespace-pre-wrap break-words font-mono text-xs leading-5 text-muted-foreground'>
      {line.text}
    </div>
  )
}

/** A simulated Claude Code session in its desktop app, as the vibe issue's card shows it. */
export function ChatWindow({ lines }: { lines: readonly ChatLine[] }) {
  return (
    <Card variant='flat' className='grid grid-cols-[44px_minmax(0,1fr)] overflow-hidden'>
      <div className='grid content-start justify-items-center gap-3 border-r border-border bg-muted py-3'>
        <BrandIcon brand='claude' className='size-5 text-foreground' />
        <i className='size-4 rounded-full border border-border' />
        <i className='size-4 rounded-full border border-border' />
      </div>
      <div className='grid min-w-0'>
        <div className='flex items-center gap-2 border-b border-border px-3 py-2 font-mono text-xs text-muted-foreground'>
          <span className='font-sans font-semibold text-foreground'>Claude Code</span>
          <span>· atta-labs/shop · main</span>
          <span className='ml-auto'>sonnet 5.5</span>
        </div>
        <div className='grid max-h-[400px] min-h-[96px] content-start gap-2 overflow-auto p-3'>
          {lines.map((line) => (
            <ChatBubble key={line.text} line={line} />
          ))}
        </div>
        <div className='border-t border-border px-3 py-2 font-mono text-xs text-muted-foreground'>
          Reply… · ⌘⏎ to send
        </div>
      </div>
    </Card>
  )
}
