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
