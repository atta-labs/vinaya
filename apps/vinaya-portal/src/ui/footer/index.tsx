import { NextLink, Text } from '@vinaya/ui'
import type * as React from 'react'
import { AttaMark } from './marks/atta-mark'
import { AttalabsMark } from './marks/attalabs-mark'
import { GithubMark } from './marks/github-mark'
import { HeraldMark } from './marks/herald-mark'
import { VadaMark } from './marks/vada-mark'
import { VinayaMark } from './marks/vinaya-mark'

export type ProductId = 'attalabs' | 'atta' | 'vada' | 'herald' | 'vinaya'

export interface FooterLink {
  label: string
  href: string
  external?: boolean
}

export interface FooterProps {
  product: ProductId
  tagline?: string
  links?: FooterLink[]
  /** Overrides the default mark + product name block entirely — for a consumer whose
   * header uses a real uploaded logo asset (not the built-in glyph) and wants the
   * footer to show the exact same mark and text instead of the generic product name. */
  logo?: React.ReactNode
  /** A full map of the site, drawn above the mark and links on a band of its own background. */
  map?: React.ReactNode
}

const PRODUCT_NAMES: Record<ProductId, string> = {
  attalabs: 'AttaLabs',
  atta: 'Atta',
  vada: 'Vāda',
  herald: 'Herald',
  vinaya: 'Vinaya'
}

type MarkComponent = React.ComponentType<{ className?: string }>
const MARKS: Record<ProductId, MarkComponent> = {
  attalabs: AttalabsMark,
  atta: AttaMark,
  vada: VadaMark,
  herald: HeraldMark,
  vinaya: VinayaMark
}

export function Footer({ product, tagline, links = [], logo, map }: FooterProps) {
  const Mark = MARKS[product]
  const currentYear = new Date().getFullYear()

  return (
    // Two bands, each with its own ink, and every quieter ink is that band's ink at reduced strength
    // (`text-current/…`): the site map sits on the page's own background in the page's ink, and
    // the footer bar is the theme's recessed surface (`--muted`), one step off the page, in the page's own ink.
    <footer>
      {/* Row 1 — the site map */}
      {map && (
        <div className='bg-background px-6 py-16 text-foreground lg:py-20'>
          <div className='mx-auto max-w-5xl'>{map}</div>
        </div>
      )}
      <div className='bg-muted px-6 py-12 text-foreground'>
        {/* Rows 2 and 3 share the site map's column, so their left and right edges line up with its first and last columns */}
        <div className='mx-auto flex max-w-5xl flex-col gap-8'>
          {/* Row 2 — Mark + product name + tagline | links */}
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
              {tagline && (
                <Text size='sm' className='text-current/65'>
                  {tagline}
                </Text>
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
                      <NextLink
                        variant='quiet'
                        href={link.href}
                        target='_blank'
                        rel='noreferrer'
                        className='uppercase tracking-wide'
                      >
                        <Text as='span' size='xs' family='mono'>
                          {link.label}
                        </Text>
                      </NextLink>
                    ) : (
                      <NextLink variant='quiet' href={link.href} className='uppercase tracking-wide'>
                        <Text as='span' size='xs' family='mono'>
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
            <Text as='span' size='xs' className='italic text-current/50'>
              An AttaLabs product
            </Text>
            <div className='flex flex-col items-end gap-1 leading-tight'>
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
            </div>
          </div>
        </div>
      </div>
    </footer>
  )
}
