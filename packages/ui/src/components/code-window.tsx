'use client'

import * as React from 'react'
import { ScrollBox } from '../lib/scroll-box'
import { cn } from '../lib/utils'
import { ChromeFrame, type ChromeFrameProps } from './chrome-frame'
import { CopyButton } from './copy-button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs'
import { Text } from './typography/text'

/** One file, as the window shows it. */
export type CodeFile = {
  /** The file's name, in the bar or on its tab. */
  name?: string
  /** Its text: what is drawn, and what is copied. */
  code: string
  /** A sign before the name. */
  icon?: React.ReactNode
  /** Where it lives, on a line of its own over the code. */
  path?: React.ReactNode
  /** The number of its first line, for a file shown from its middle. */
  firstLine?: number
  /** The lines drawn on a tint, by their numbers. */
  highlight?: readonly number[]
  /** The code already drawn, by a highlighter for one, in place of its plain lines; it takes no numbers and no tint. */
  children?: React.ReactNode
}

type Files =
  | (CodeFile & { files?: never; label?: never; value?: never; defaultValue?: never; onValueChange?: never })
  | {
      /** Several files, a tab to each. Every one needs its own name. */
      files: readonly (CodeFile & { name: string })[]
      /** What the row of tabs is, for a screen reader. */
      label: string
      /** The open file's name. */
      value?: string
      defaultValue?: string
      onValueChange?: (name: string) => void
    }

export type CodeWindowProps = Omit<
  ChromeFrameProps,
  'variant' | 'children' | 'defaultValue' | 'onChange' | 'ref' | keyof CodeFile
> &
  Files & {
    /** What stands at the bar's right, before the copy button, such as a `Badge`. */
    status?: React.ReactNode
    /** A quiet strip under the code. */
    foot?: React.ReactNode
    lineNumbers?: boolean
    /** Draws one line, to colour it. Only a client component can hand it over. */
    renderLine?: (text: string, n: number) => React.ReactNode
    /** Offers to copy the open file. */
    copy?: boolean
    /** Cut at the window's foot instead of scrolled: a file in a picture, in a window whose height is set. */
    cut?: boolean
    /** `md` is `sm` with more room between the lines, for a file read beside something as tall. */
    size?: 'xs' | 'sm' | 'md'
  }

const CODE_SIZE = { xs: 'text-xs leading-5', sm: 'text-sm leading-6', md: 'text-sm leading-6.5' } as const

type Look = Pick<CodeWindowProps, 'lineNumbers' | 'renderLine' | 'cut'> & { size: keyof typeof CODE_SIZE }

/** A file's lines, each with its number and its tint. */
function Lines({ file, lineNumbers, renderLine }: { file: CodeFile } & Omit<Look, 'size' | 'cut'>) {
  const first = file.firstLine ?? 1
  return file.code
    .replace(/\n$/, '')
    .split('\n')
    .map((text, at) => {
      const n = first + at
      return (
        <span
          key={n}
          data-line={n}
          data-highlighted={file.highlight?.includes(n) ? '' : undefined}
          // a line with no text keeps its height
          className='flex min-h-lh px-4 data-[highlighted]:bg-ring/15'
        >
          {lineNumbers && (
            <span aria-hidden className='w-8 shrink-0 pr-3 text-right text-muted-foreground select-none'>
              {n}
            </span>
          )}
          <span className='whitespace-pre'>{renderLine ? renderLine(text, n) : text}</span>
        </span>
      )
    })
}

/** One file: where it lives, then its code, which scrolls sideways inside itself. */
function FilePage({ file, size, cut, grow, ...look }: { file: CodeFile; grow?: boolean } & Look) {
  return (
    <>
      {file.path && (
        <Text as='div' size='xs' family='mono' tone='muted' leading='normal' className='truncate px-4 pt-2.5'>
          {file.path}
        </Text>
      )}
      <ScrollBox
        as='pre'
        data-slot='code-window-code'
        className={cn(
          'm-0 min-h-0 py-3 font-mono text-foreground -outline-offset-2',
          CODE_SIZE[size],
          grow && 'grow',
          cut ? 'overflow-hidden' : 'overflow-auto'
        )}
      >
        <code className={cn('block w-max min-w-full', file.children !== undefined && 'px-4')}>
          {file.children ?? <Lines file={file} {...look} />}
        </code>
      </ScrollBox>
    </>
  )
}

/**
 * A file, or several in tabs, in a window of the app: its name in a bar with a copy button, its code under it. The one
 * way to show a file. A command to run is a `TerminalCommand`, code in a sentence a `Code`.
 */
export function CodeWindow(props: CodeWindowProps) {
  const {
    files,
    label,
    value,
    defaultValue,
    onValueChange,
    name,
    code,
    icon,
    path,
    firstLine,
    highlight,
    children,
    status,
    foot,
    lineNumbers,
    renderLine,
    copy = true,
    cut,
    size = 'sm',
    className,
    ...rest
  } = props as Omit<CodeWindowProps, 'files' | 'label' | 'value' | 'defaultValue' | 'onValueChange'> &
    CodeFile & {
      files?: readonly (CodeFile & { name: string })[]
      label?: string
      value?: string
      defaultValue?: string
      onValueChange?: (name: string) => void
    }
  const [picked, setPicked] = React.useState(defaultValue ?? files?.[0]?.name ?? '')
  const open = value ?? picked
  const file: CodeFile = files?.find((each) => each.name === open) ??
    files?.[0] ?? { name, code, icon, path, firstLine, highlight, children }
  const look: Look = { lineNumbers, renderLine, cut, size }
  const copyButton = copy && <CopyButton value={file.code} label={file.name ? `Copy ${file.name}` : 'Copy code'} />

  const bar = (names: React.ReactNode) => (
    <div
      data-slot='code-window-bar'
      className={cn('flex min-h-11 shrink-0 items-center gap-3 border-b border-border pr-2', !files && 'pl-4')}
    >
      {names}
      {(status || copyButton) && (
        <span className='ml-auto flex shrink-0 items-center gap-2'>
          {status}
          {copyButton}
        </span>
      )}
    </div>
  )

  return (
    <ChromeFrame variant='window' data-code-window='' className={cn('relative flex flex-col', className)} {...rest}>
      {files ? (
        <Tabs
          value={open}
          onValueChange={(next) => {
            setPicked(next)
            onValueChange?.(next)
          }}
          change='swap'
          className='flex min-h-0 flex-1 flex-col'
        >
          {bar(
            <TabsList aria-label={label} className='min-w-0 self-stretch overflow-x-auto border-b-0'>
              {files.map((each) => (
                <TabsTrigger
                  key={each.name}
                  value={each.name}
                  className='flex h-full shrink-0 items-center gap-2 border-r border-border px-4 py-0 tracking-normal normal-case [&_svg]:size-3.5 data-[active]:[&_svg]:text-ring'
                >
                  {each.icon}
                  {each.name}
                </TabsTrigger>
              ))}
            </TabsList>
          )}
          {files.map((each) => (
            <TabsContent
              key={each.name}
              value={each.name}
              // the file opened stands there at once, with no fade of its own
              className='mt-0 flex min-h-0 min-w-0 flex-col overflow-hidden rounded-none transition-none duration-0'
            >
              <FilePage file={each} {...look} />
            </TabsContent>
          ))}
        </Tabs>
      ) : (
        <>
          {file.name || status
            ? bar(
                <span className='flex min-w-0 items-center gap-2 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-ring'>
                  {file.icon}
                  <Text as='span' size='sm' family='mono' tone='foreground' leading='normal' className='truncate'>
                    {file.name}
                  </Text>
                </span>
              )
            : // with no bar the button lies on the code's corner, on the window's own fill so no line runs through it
              copyButton && <div className='absolute top-1.5 right-1.5 z-1 rounded-md bg-card'>{copyButton}</div>}
          {/* in a window drawn taller than its code, the foot stays at the bottom */}
          <FilePage file={file} grow={Boolean(foot)} {...look} />
        </>
      )}
      {foot && (
        <div data-slot='code-window-foot' className='shrink-0 border-t border-border bg-muted px-4 py-2'>
          {foot}
        </div>
      )}
    </ChromeFrame>
  )
}
