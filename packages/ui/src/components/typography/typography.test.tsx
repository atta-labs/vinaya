import { describe, expect, test } from 'bun:test'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Heading } from './heading'
import { Text } from './text'

/** The class list the element renders, one class per entry. */
function classesOf(element: ReactElement): string[] {
  return (/class="([^"]*)"/.exec(renderToStaticMarkup(element))?.[1] ?? '').split(/\s+/)
}

const SIZE = /^(?:sm:|lg:)?text-(?:xs|sm|base|lg|\d?xl)$/
const sizesOf = (element: ReactElement) => classesOf(element).filter((name) => SIZE.test(name))

describe('a written prop beats the role, in Text and in Heading alike', () => {
  test('a size takes the place of every step of the role’s own', () => {
    expect(sizesOf(<Text variant='lead' />)).toEqual(['text-lg', 'sm:text-xl'])
    expect(sizesOf(<Text variant='lead' size='sm' />)).toEqual(['text-sm'])
    expect(sizesOf(<Heading variant='display' />)).toEqual(['text-5xl', 'sm:text-6xl', 'lg:text-7xl'])
    expect(sizesOf(<Heading variant='display' size='xl' />)).toEqual(['text-xl'])
  })

  test('a text’s size can grow with the window', () => {
    expect(sizesOf(<Text size={{ base: 'lg', lg: '2xl' }} />)).toEqual(['text-lg', 'lg:text-2xl'])
    expect(sizesOf(<Text variant='lead' size={{ base: 'sm', sm: 'lg' }} />)).toEqual(['text-sm', 'sm:text-lg'])
  })

  test('a size leaves the rest of the role as it is', () => {
    expect(classesOf(<Text variant='title' size='lg' />)).toEqual(
      expect.arrayContaining(['leading-tight', 'tracking-tight'])
    )
    expect(classesOf(<Heading variant='docTitle' size='xl' />)).toEqual(
      expect.arrayContaining(['font-semibold', 'leading-tight'])
    )
  })

  test('a weight, a tracking and a line height take the place of the role’s own', () => {
    const text = classesOf(<Text variant='eyebrow' weight='normal' tracking='normal' leading='none' />)
    expect(text).toEqual(expect.arrayContaining(['font-normal', 'tracking-normal', 'leading-none']))
    expect(text).not.toContain('font-bold')
    expect(text).not.toContain('tracking-widest')
    const heading = classesOf(<Heading variant='docTitle' weight='bold' leading='none' />)
    expect(heading).toEqual(expect.arrayContaining(['font-bold', 'leading-none']))
    expect(heading).not.toContain('font-semibold')
    expect(heading).not.toContain('leading-tight')
    expect(classesOf(<Heading variant='display' tracking='normal' />)).not.toContain('tracking-tighter')
  })

  test('a role that sets no weight or tracking takes the heading’s own', () => {
    expect(classesOf(<Heading variant='title' />)).toEqual(expect.arrayContaining(['font-bold', 'tracking-tight']))
    expect(classesOf(<Heading variant='display' />)).toEqual(expect.arrayContaining(['font-bold', 'tracking-tighter']))
  })
})
