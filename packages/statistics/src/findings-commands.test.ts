import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { decideCommand, investigateCommand } from './findings-commands'

/** The arguments a real shell hands a program for the command's last word. */
function shellArguments(command: string): string[] {
  const words = command.replace('vinaya council investigate ', "printf '%s\\0' ")
  return spawnSync('/bin/sh', ['-c', words], { encoding: 'utf8' }).stdout.split('\0').slice(0, -1)
}

describe('the command texts', () => {
  test('a key with quotes, a dollar sign, a semicolon and a backtick reaches a shell as one unchanged argument', () => {
    const key = `check-refusal:lint:it's "not" $HOME; rm -rf /tmp/nothing \`whoami\` $(id) \\ & | > !`
    const command = investigateCommand(key)
    if (command === null) throw new Error('no command')
    expect(shellArguments(command)).toEqual([key])
  })

  test('a key with a line break or a control character, or read as an option, gives no command', () => {
    for (const key of ['pause:a\nb', 'pause:a\rb', 'pause:a\u0000b', 'pause:a\u001bb', 'pause:a\u2028b', '--model', ''])
      expect(investigateCommand(key)).toBeNull()
  })

  test('accept and dismiss name the proposal and leave the reason to fill in', () => {
    const id = '20261207T000000000Z-0123abcd'
    expect(decideCommand(id, 'accept')).toBe(`vinaya council decide ${id} --accept --reason ''`)
    expect(decideCommand(id, 'dismiss')).toBe(`vinaya council decide ${id} --dismiss --reason ''`)
    expect(decideCommand('x; rm -rf /', 'accept')).toBeNull()
  })
})
