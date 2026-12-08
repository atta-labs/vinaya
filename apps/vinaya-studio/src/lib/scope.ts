/**
 * Studio never mixes repositories: every screen shows one. This is the one rule that picks it, shared by the header,
 * Mission Control's list and the Statistics endpoint, so they always agree on which repository a page shows.
 */

/**
 * The repository a page shows: `named` when the launch has it, else the first of `repositories` by `owner/repo`;
 * `null` only while no repository is known yet.
 */
export function chosenRepository(repositories: readonly string[], named: string | null): string | null {
  if (named !== null && repositories.includes(named)) return named
  return [...repositories].sort()[0] ?? null
}
