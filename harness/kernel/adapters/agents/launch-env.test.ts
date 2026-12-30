import { describe, expect, test } from 'bun:test'
import { agentEnvAllowlist } from './launch-env'

describe('agentEnvAllowlist', () => {
  test('forwards PATH, HOME, the Keychain login names USER and LOGNAME, and JAVA_HOME', () => {
    expect(agentEnvAllowlist()).toEqual(['PATH', 'HOME', 'USER', 'LOGNAME', 'JAVA_HOME'])
    expect(agentEnvAllowlist({ extra: [] })).toEqual(['PATH', 'HOME', 'USER', 'LOGNAME', 'JAVA_HOME'])
  })

  test('adds exactly the extra names the caller forwards', () => {
    expect(agentEnvAllowlist({ extra: ['SOME_OPT_IN'] })).toEqual([
      'PATH',
      'HOME',
      'USER',
      'LOGNAME',
      'JAVA_HOME',
      'SOME_OPT_IN'
    ])
  })
})
