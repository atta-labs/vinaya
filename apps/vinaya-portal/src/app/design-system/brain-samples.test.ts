import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/* Vinaya Brain's words come from its own components. A sample that types them by hand is a second drawing of the app,
   which stays as it was when the app changes. */
const FOLDER = join(import.meta.dir, '_components/product/brain')
const APP_WORDS = /Waiting on you|Needs you|Presumed dead|Stopped itself|Needs a look|Ready to merge|Running for/

describe('the design system’s Brain samples', () => {
  it('type none of the board’s words by hand', () => {
    const typed = readdirSync(FOLDER).filter((file) => APP_WORDS.test(readFileSync(join(FOLDER, file), 'utf8')))
    expect(typed).toEqual([])
  })
})
