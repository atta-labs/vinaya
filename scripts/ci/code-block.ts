/** Outside text as a code block no content of it can end, cut to `limit` characters. */
export function codeBlock(text: string, limit: number): string {
  const cut = text.length > limit ? `${text.slice(0, limit)}\n[cut: ${text.length - limit} more characters]` : text
  // A hidden marker quoted by a log must not read as the reporter's own.
  const inert = cut.replaceAll('<!--', '<! --')
  const longest = Math.max(2, ...(inert.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}text\n${inert}\n${fence}`
}
