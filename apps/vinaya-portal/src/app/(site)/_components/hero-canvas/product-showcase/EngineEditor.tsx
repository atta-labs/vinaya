'use client'

import { CodeWindow } from '@vinaya/ui'
import { FileCode2, FileText } from 'lucide-react'
import { ENGINE_FILES, type EngineFile } from './engine-files'

/* The Engine's files in an editor window, one tab each: the flow, the grant files that say what an agent may do and
   which tools it gets, and the Developer's doctrine. It opens on the flow; a tab opens another file. The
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
  if (comment) return <span className='text-muted-foreground'>{text}</span>
  const key = /^(\s*-?\s*)([A-Za-z_][\w-]*)(:)(.*)$/.exec(text)
  if (!key) return <span className='text-foreground'>{text}</span>
  const [, lead, name, colon, rest] = key
  return (
    <>
      <span className='text-muted-foreground'>{lead}</span>
      <span className='text-ring-ink'>{name}</span>
      <span className='text-muted-foreground'>{colon}</span>
      <span className='text-foreground'>{rest}</span>
    </>
  )
}

/** The files as the window takes them, each cut to the lines it can show. */
const FILES = ENGINE_FILES.map((file) => {
  const from = firstLine(file)
  return {
    name: file.name,
    icon: file.name.endsWith('.md') ? <FileText aria-hidden /> : <FileCode2 aria-hidden />,
    path: file.path.split('/').join(' › '),
    code: file.text
      .split('\n')
      .slice(from, from + 40)
      .join('\n'),
    firstLine: from + 1
  }
})

export function EngineEditor() {
  // it holds still on the flow, so its lines can be read while the graph beside it runs
  return (
    <CodeWindow
      className='h-full'
      label='Engine files'
      files={FILES}
      size='xs'
      lineNumbers
      cut
      // only a part of each file is here
      copy={false}
      renderLine={(text) => <Line text={text} />}
    />
  )
}
