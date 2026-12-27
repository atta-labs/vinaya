import { describe, expect, test } from 'bun:test'
import { withoutHomeName, withoutHomeNames } from './home-name'

describe('the account name of a home folder', () => {
  test('is taken out of a path and of a folder name made from one', () => {
    expect(withoutHomeName('Read /Users/ada/work/a.ts and /home/ada/b.ts')).toBe(
      'Read /Users/…/work/a.ts and /home/…/b.ts'
    )
    expect(withoutHomeName('/private/tmp/-Users-ada-Work-repo/x')).toBe('/private/tmp/-Users-…-Work-repo/x')
    expect(withoutHomeName('C:\\Users\\ada\\a.ts')).toBe('C:\\Users\\…\\a.ts')
  })

  test('leaves any other text as it is', () => {
    const text = 'Edited packages/ui/src/Users.tsx, then ran bun test'
    expect(withoutHomeName(text)).toBe(text)
  })
})

test('a board picture loses the account name from its written fields only', () => {
  const picture = { task: '/home/ada/x', story: [{ text: 'read /Users/ada/a.ts', command: null }], round: 2 }
  expect(withoutHomeNames(picture)).toEqual({
    task: '/home/ada/x',
    story: [{ text: 'read /Users/…/a.ts', command: null }],
    round: 2
  })
})
