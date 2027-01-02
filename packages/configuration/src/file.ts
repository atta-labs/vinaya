import { addressText, commandText, isAbsolutePath, OWN_FOLDER } from './readings'

/*
 * The team's file as the Configuration screen may show it: the same names and shape, and nothing the screen hides
 * elsewhere. A header or an environment value reads "…", an address shows its server,
 * a command its program, and a folder of a computer nothing.
 */

export type ShownFile = { [key: string]: unknown }

const HIDDEN = '…'
const SECRET_NAME = /token|secret|passw|api.?key|authorization|cookie|credential/i
const SECRET_VALUE = /(?:ghp|gho|github_pat|sk|xox[abp]|AKIA|lin_api)[-_A-Za-z0-9]{12,}|Bearer\s+(?!\$)\S{8,}/
const VALUES_HIDDEN = new Set(['headers', 'readHeaders', 'env'])
const COMMANDS = new Set(['command', 'commands', 'collect', 'setup'])
function text(value: string, path: readonly string[]): string {
  // a header or an environment value is hidden whole, the name of a variable too
  const key = path.at(-1) ?? ''
  if (path.some((each) => VALUES_HIDDEN.has(each)) || SECRET_NAME.test(key) || SECRET_VALUE.test(value)) return HIDDEN
  if (/^[a-z]+:\/\//i.test(value)) return addressText(value) || HIDDEN
  if (COMMANDS.has(key)) return commandText(value.trim().split(/\s+/))
  if (isAbsolutePath(value) || /\/(?:Users|home)\//.test(value)) return OWN_FOLDER
  return value
}

function shown(value: unknown, path: readonly string[]): unknown {
  if (typeof value === 'string') return text(value, path)
  if (Array.isArray(value)) {
    // a command written as its words: the program alone
    if (COMMANDS.has(path.at(-1) ?? '') && value.every((each) => typeof each === 'string')) {
      return [commandText(value as string[])]
    }
    return value.map((each) => shown(each, path))
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, shown(each, [...path, key])]))
  }
  return value
}

export const shownFile = (config: object): ShownFile => shown(config, []) as ShownFile
