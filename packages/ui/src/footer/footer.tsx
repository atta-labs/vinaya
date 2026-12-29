import { Text, VinayaMarkIcon } from '../components'
import { Frame } from '../components/frame'
import { CONTAINER_MATERIAL, CONTAINER_TONE, textureClass } from '../lib/texture'
import { cn } from '../lib/utils'
import { NextLink } from '../lib/next-link'
import type * as React from 'react'
import { AttaMark } from './marks/atta-mark'
import { AttalabsMark } from './marks/attalabs-mark'
import { GithubMark } from './marks/github-mark'
import { HeraldMark } from './marks/herald-mark'
import { VadaMark } from './marks/vada-mark'

export type ProductId = 'attalabs' | 'atta' | 'vada' | 'herald' | 'vinaya'

export interface FooterLink {
  label: string
  href: string
  external?: boolean
}

export interface FooterProps {
  product: ProductId
  links?: FooterLink[]
  /** Overrides the default mark + product name block entirely — for a consumer whose
   * header uses a real uploaded logo asset (not the built-in glyph) and wants the
   * footer to show the exact same mark and text instead of the generic product name. */
  logo?: React.ReactNode
  /** A full map of the site, drawn above the mark and links on a band of its own background. */
  map?: React.ReactNode
  /**
   * `bands` (default): two full-width bands, the map on the page's background and the bar on the recessed one.
   * `card`: the site map and the bar, two cards of the site's material stacked in one frame
   * (`Frame`, grounded) that rises from the page's foot with large rounded top corners and curves out into the page at
   * its foot on each side.
   */
  variant?: 'bands' | 'card'
  /** A mark cut into the site map's metal, in the corner at its foot, beside the map and never under it (an `EngravedMark`): a `card` footer's, on a wide screen. */
  stamp?: React.ReactNode
  /**
   * A small extra, such as a theme switch: in a `card` footer it sits on the middle of the frame's top band, in a
   * `bands` footer beside the attribution.
   */
  aside?: React.ReactNode
}

const PRODUCT_NAMES: Record<ProductId, string> = {
  attalabs: 'AttaLabs',
  atta: 'Atta',
  vada: 'Vāda',
  herald: 'Herald',
  vinaya: 'Vinaya'
}

/** Vinaya's own mark, as large as the box its class draws. */
function VinayaMark({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex', className)}>
      <VinayaMarkIcon size='fill' weight='bold' />
    </span>
  )
}

type MarkComponent = React.ComponentType<{ className?: string }>
const MARKS: Record<ProductId, MarkComponent> = {
  attalabs: AttalabsMark,
  atta: AttaMark,
  vada: VadaMark,
  herald: HeraldMark,
  vinaya: VinayaMark
}

export function Footer({ product, links = [], logo, map, variant = 'bands', stamp, aside }: FooterProps) {
  const Mark = MARKS[product]
  const currentYear = new Date().getFullYear()
  const card = variant === 'card'

  return (
    // Two bands, each with its own ink, and every quieter ink is that band's ink at reduced strength
    // (`text-current/…`): the site map sits on the page's own background in the page's ink, and
    // the footer bar is the theme's recessed surface (`--muted`), one step off the page, in the page's own ink.
    <footer>
      {/* Row 1 — the site map: its own band, or in a `card` footer its own card in the frame */}
      {map && !card && (
        <div className='bg-background px-6 py-16 text-foreground lg:py-20'>
          <div className='mx-auto max-w-5xl'>{map}</div>
        </div>
      )}
      <div className={cn(card && 'relative bg-background px-8 pt-16 pb-2 lg:px-12 lg:pt-20')}>
        {/* the frame's foot: a strip of its colour along the page's bottom edge, from side to side */}
        {card && <div aria-hidden className='absolute inset-x-0 bottom-0 h-2 bg-secondary' />}
        <FrameOrNot card={card} notch={aside}>
          {map && card && (
            // clipped, never `overflow-hidden`: the mark runs past the plate, and a hidden overflow can still be scrolled
            // (by the browser, to bring the mark into view), which slides the light and the map off the plate's edges
            <div
              data-texture={CONTAINER_MATERIAL}
              className={cn(
                'relative flex overflow-clip rounded-xl px-6 py-12 text-foreground lg:py-16',
                textureClass(CONTAINER_MATERIAL, CONTAINER_TONE)
              )}
            >
              {/* on a dark plate a second light falls on the metal under the mark: shade needs lit metal around it to read
                  as a cut */}
              {stamp && (
                <div
                  aria-hidden
                  className='absolute right-0 bottom-0 hidden h-full w-4/5 bg-radial-[ellipse_60%_75%_at_82%_78%] from-foreground/11 via-foreground/5 to-transparent dark:xl:block'
                />
              )}
              {/* the map starts where the bar's column does, half its width (`max-w-5xl`) left of the middle, and is as wide
                  as that column wherever the mark leaves it the room; where it does not, the map's own columns narrow */}
              <div className='relative ml-[max(0px,calc(50%-32rem))] min-w-0 max-w-5xl flex-1'>{map}</div>
              {/* the mark takes its own place beside the map, so no text can lie under it. The negative margins carry it
                  over the plate's padding and past its edges, which crop it like a maker's stamp. Hidden when what was
                  given draws nothing */}
              {stamp && (
                <div className='relative -mr-34 -mb-37 ml-auto shrink-0 self-end empty:hidden max-xl:hidden'>
                  {stamp}
                </div>
              )}
            </div>
          )}
          <div
            data-texture={card ? CONTAINER_MATERIAL : undefined}
            className={cn(
              'px-6 py-12 text-foreground',
              card ? ['rounded-xl', textureClass(CONTAINER_MATERIAL, 'muted')] : 'bg-muted'
            )}
          >
            {/* Rows 2 and 3 share the site map's column, so their left and right edges line up with its first and last columns */}
            <div className='mx-auto flex max-w-5xl flex-col gap-8'>
              {/* Row 2 — Mark + product name | links */}
              <div className='flex flex-col gap-6 md:flex-row md:items-start md:justify-between'>
                <div>
                  {logo ?? (
                    <div className='flex items-center gap-2'>
                      <Mark className='h-8 w-8 text-current' />
                      <Text as='span' family='serif' size='lg'>
                        {PRODUCT_NAMES[product]}
                      </Text>
                    </div>
                  )}
                </div>
                {links.length > 0 && (
                  <nav className='flex flex-wrap items-center gap-y-1'>
                    {links.map((link, i) => (
                      <span key={link.href} className='flex items-center'>
                        {i > 0 && (
                          <Text as='span' size='xs' family='mono' className='mx-2 text-current/65' aria-hidden='true'>
                            ·
                          </Text>
                        )}
                        {link.external ? (
                          <NextLink variant='quiet' href={link.href} target='_blank' rel='noreferrer'>
                            <Text as='span' size='xs' family='mono' tracking='wide' caps>
                              {link.label}
                            </Text>
                          </NextLink>
                        ) : (
                          <NextLink variant='quiet' href={link.href}>
                            <Text as='span' size='xs' family='mono' tracking='wide' caps>
                              {link.label}
                            </Text>
                          </NextLink>
                        )}
                      </span>
                    ))}
                  </nav>
                )}
              </div>

              {/* Row 3 — Attribution + copyright */}
              <div className='flex items-end justify-between'>
                <div className='flex items-center gap-3'>
                  <Text italic as='span' size='xs' className='text-current/50'>
                    An AttaLabs product
                  </Text>
                  {!card && aside}
                </div>
                <Text as='div' size='xs' leading='tight' className='flex flex-col items-end gap-1'>
                  <Text as='span' size='xs' className='text-current/50'>
                    © {currentYear} AttaLabs ·{' '}
                    <NextLink
                      variant='unstyled'
                      href='https://attalabs.dev'
                      className='transition-colors hover:text-current'
                    >
                      attalabs.dev
                    </NextLink>
                  </Text>
                  <NextLink
                    variant='unstyled'
                    href='https://github.com/atta-labs/vinaya'
                    target='_blank'
                    rel='noreferrer'
                    className='flex items-center gap-1.5 text-current/50 transition-colors hover:text-current'
                  >
                    <GithubMark className='size-3.5' />
                    <Text as='span' size='xs'>
                      github.com/atta-labs/vinaya
                    </Text>
                  </NextLink>
                </Text>
              </div>
            </div>
          </div>
        </FrameOrNot>
      </div>
    </footer>
  )
}

/** A `card` footer's grounded frame round its two cards; a `bands` footer's rows stand on the page as they are. */
function FrameOrNot({ card, notch, children }: { card: boolean; notch?: React.ReactNode; children: React.ReactNode }) {
  if (!card) return <>{children}</>
  return (
    <div className='relative'>
      <Frame grounded className='flex flex-col'>
        {children}
      </Frame>
      {/* the notch: centred on the frame's top band, in its middle */}
      {notch && <div className='absolute top-1 left-1/2 z-10 flex -translate-x-1/2 -translate-y-1/2'>{notch}</div>}
    </div>
  )
}
