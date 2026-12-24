'use client'

import { ChromeFrame, Tabs, TabsContent, TabsList, TabsTrigger, cn } from '@vinaya/ui'
import { FileCode2, FileText } from 'lucide-react'
import { useState } from 'react'
import { ENGINE_FILES, type EngineFile } from './engine-files'

/* The Engine's files in an editor window, one tab each: the flow, the grant files that say what an agent may do and
   which tools it gets, and the Developer's doctrine. The tabs (the library's Tabs) stay on the flow; a click opens another file. The
   window shows the top of each file, cut at its foot: no scrolling. The flow opens at its agents, where the steps
   name the roles the grant files define. */

/** Where a file's window opens: the flow at its agents, every other file at its top. */
function firstLine(file: EngineFile): number {
  if (file.key !== 'flow') return 0
  const at = file.text.split('\n').findIndex((line) => line.startsWith('agents:'))
  return Math.max(at, 0)
}

/** One line of YAML or front matter, coloured the way an editor does: comments faint, keys in the accent. */
function Line({ text }: { text: string }) {
  const comment = text.indexOf('#') >= 0 && /^\s*#/.test(text)
  if (comment) return <span className='text-muted-foreground/70'>{text}</span>
  const key = /^(\s*-?\s*)([A-Za-z_][\w-]*)(:)(.*)$/.exec(text)
  if (!key) return <span className='text-foreground'>{text}</span>
  const [, lead, name, colon, rest] = key
  return (
    <>
      <span className='text-muted-foreground'>{lead}</span>
      <span className='text-ring'>{name}</span>
      <span className='text-muted-foreground'>{colon}</span>
      <span className='text-foreground'>{rest}</span>
    </>
  )
}

/** One file's page: where it lives, as an editor's breadcrumb, then its lines, numbered, cut at the window's foot. */
function Page({ file }: { file: EngineFile }) {
  const from = firstLine(file)
  const lines = file.text.split('\n').slice(from, from + 40)
  return (
    <>
      <div className='truncate px-4 pt-2.5 pb-1.5 font-mono text-xs text-muted-foreground'>
        {file.path.split('/').join(' › ')}
      </div>
      <pre className='m-0 overflow-hidden px-0 py-1 font-mono text-xs leading-5 max-md:overflow-visible'>
        {lines.map((line, i) => (
          <div key={`${file.key}-${from + i}`} className='flex'>
            <span className='w-12 shrink-0 pr-4 text-right text-muted-foreground/50 select-none'>{from + i + 1}</span>
            <span className='whitespace-pre'>
              <Line text={line} />
            </span>
          </div>
        ))}
      </pre>
    </>
  )
}

export function EngineEditor() {
  // the editor holds still on the flow, so its lines can be read while the graph beside it runs; a tab opens another
  // file, which replaces the one shown at once, never laid over it
  const [shown, setShown] = useState(ENGINE_FILES[0]?.key ?? 'flow')
  return (
    <ChromeFrame variant='window' className='h-full'>
      <Tabs value={shown} onValueChange={setShown} className='flex h-full flex-col'>
        {/* the tabs, one to a file, the open one lit like an editor's */}
        <TabsList aria-label='Engine files' className='shrink-0 overflow-x-auto border-border'>
          {ENGINE_FILES.map((file) => (
            <TabsTrigger
              key={file.key}
              value={file.key}
              className='flex shrink-0 items-center gap-2 border-r border-border px-4 py-2.5 normal-case tracking-normal data-[active]:bg-card'
            >
              {file.name.endsWith('.md') ? (
                <FileText aria-hidden className='size-3.5' />
              ) : (
                <FileCode2 aria-hidden className={cn('size-3.5', file.key === shown && 'text-ring')} />
              )}
              {file.name}
            </TabsTrigger>
          ))}
        </TabsList>
        {ENGINE_FILES.map((file) => (
          <TabsContent
            key={file.key}
            value={file.key}
            className='mt-0 min-h-0 overflow-hidden transition-none duration-0'
          >
            <Page file={file} />
          </TabsContent>
        ))}
      </Tabs>
    </ChromeFrame>
  )
}
