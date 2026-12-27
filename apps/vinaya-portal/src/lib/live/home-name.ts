/**
 * `text` with the account name taken out of every home folder it names, as a path (`/Users/ada/…`) or as the folder
 * name a tool makes of one (`-Users-ada-…`). An agent's commands are shown on a public page; whose machine ran them
 * is not.
 */
export function withoutHomeName(text: string): string {
  return text
    .replace(/([/\\](?:Users|home)[/\\])[^/\\\s"':]+/g, '$1…')
    .replace(/(-(?:Users|home)-)[A-Za-z0-9_.]+/g, '$1…')
}

/** The fields of a board picture that hold words someone wrote or a command someone ran. */
const WRITTEN = new Set(['title', 'reason', 'decision', 'command', 'nowLine', 'text', 'detail', 'words'])

/** `value` with `withoutHomeName` applied to every written field, at any depth. */
export function withoutHomeNames<T>(value: T, field = ''): T {
  if (typeof value === 'string') return (WRITTEN.has(field) ? withoutHomeName(value) : value) as T
  if (Array.isArray(value)) return value.map((item) => withoutHomeNames(item, field)) as T
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutHomeNames(item, key)])) as T
}
