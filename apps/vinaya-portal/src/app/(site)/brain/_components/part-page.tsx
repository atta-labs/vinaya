import { ArrowUpRight } from 'lucide-react'
import { Badge, Button, NextLink, ShowcaseBackdrop, cn } from '@vinaya/ui'
import type { ReactNode } from 'react'

/* The page every Brain part gets (Mission Control, Statistics, Findings, Proposals), told the same way: a head, then
   one thing per section, each a big title and a line over one big panel or a bento of tiles, then a close. Every
   page builds from these pieces and from the showcase components in `@vinaya/ui`, so the four read as one site. */

/** The page: one column, as wide as the site's content, with the same room between every section. */
export function PartPage({ id, titleId, children }: { id: string; titleId: string; children: ReactNode }) {
  return (
    <section
      id={id}
      aria-labelledby={titleId}
      className='flex justify-center bg-background px-4 pb-24 pt-6 text-foreground lg:px-10 lg:pb-[160px] lg:pt-10'
    >
      <div className='flex w-full max-w-[1200px] flex-col gap-24 lg:gap-[160px]'>{children}</div>
    </section>
  )
}

/** Whether the part runs today or is only defined, said in the head's badge. */
export type PartStatus = 'built' | 'defined'

/** The page's head: the part's word and the Brain, its status, a docs link, the two-line title and its intro. */
export function PartHead({
  word,
  status,
  docs,
  titleId,
  name,
  line,
  children
}: {
  /** The part's verb, in capitals: SEE, MEASURE, LEARN, IMPROVE. */
  word: string
  status: PartStatus
  docs: string
  titleId: string
  /** The title's first line, the part's name. */
  name: string
  /** The title's second line, faded. */
  line: string
  children: ReactNode
}) {
  return (
    <header className='flex flex-col gap-[22px]'>
      <div className='flex flex-wrap items-center gap-x-4 gap-y-3'>
        <span className='font-mono text-xs font-bold tracking-[0.2em] text-ring'>{word}</span>
        <span aria-hidden className='h-px w-[18px] bg-input' />
        <span className='font-mono text-xs tracking-[0.2em] text-muted-foreground'>VINAYA BRAIN</span>
        {status === 'built' ? (
          <Badge variant='status' tone='success' size='sm' className='text-success'>
            Built · local app today
          </Badge>
        ) : (
          <Badge variant='status' size='sm' className='text-muted-foreground'>
            Defined · not built yet
          </Badge>
        )}
        <span className='grow' />
        <NextLink href={docs} variant='nav' className='inline-flex min-h-11 items-center gap-1.5 font-mono text-[13px]'>
          Read the docs <ArrowUpRight aria-hidden className='size-[13px]' />
        </NextLink>
      </div>
      <h1
        id={titleId}
        className='m-0 text-[40px] font-semibold leading-[1.02] tracking-[-0.035em] text-foreground lg:text-[76px]'
      >
        {name}.
        <br />
        <span className='text-foreground/42'>{line}</span>
      </h1>
      <p className='m-0 max-w-[640px] text-base leading-normal text-muted-foreground lg:text-[19px]'>{children}</p>
    </header>
  )
}

/** A section's big title and its line, centred, the way a landing page states one thing at a time. */
function Words({ id, title, children }: { id: string; title: ReactNode; children: ReactNode }) {
  return (
    <div className='flex flex-col items-center gap-4 text-center lg:gap-6'>
      <h2
        id={id}
        className='m-0 max-w-[900px] text-[34px] font-semibold leading-[1.05] tracking-[-0.03em] text-foreground lg:text-[56px]'
      >
        {title}
      </h2>
      <p className='m-0 max-w-[640px] text-lg leading-normal text-muted-foreground lg:text-[21px]'>{children}</p>
    </div>
  )
}

/** A section: its big title and line above one big panel or a bento. */
export function PartSection({
  id,
  title,
  line,
  children
}: {
  id: string
  title: ReactNode
  line: ReactNode
  children: ReactNode
}) {
  return (
    <section aria-labelledby={id} className='flex flex-col gap-10 lg:gap-14'>
      <Words id={id} title={title}>
        {line}
      </Words>
      {children}
    </section>
  )
}

/** The page's close: a last title and line, and the docs. */
export function PartClose({ id, title, line, docs }: { id: string; title: string; line: string; docs: string }) {
  return (
    <section aria-labelledby={id} className='flex flex-col items-center gap-10'>
      <Words id={id} title={title}>
        {line}
      </Words>
      <Button asChild size='lg'>
        <NextLink variant='unstyled' href={docs}>
          Read the docs <ArrowUpRight aria-hidden className='size-4' />
        </NextLink>
      </Button>
    </section>
  )
}

/** A bento tile's picture: the square grid, filling the tile's picture area, the picture inside it. */
export function TilePicture({
  bleed,
  className,
  children
}: {
  bleed?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <ShowcaseBackdrop bleed={bleed} className={cn('h-full lg:pt-7', bleed ? 'lg:pl-7 lg:pr-0' : 'lg:px-6', className)}>
      {children}
    </ShowcaseBackdrop>
  )
}
