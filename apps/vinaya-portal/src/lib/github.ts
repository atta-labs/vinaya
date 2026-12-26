/** The public repository. */
export const GITHUB = 'https://github.com/atta-labs/vinaya'

/** A file of the repository, by its path from the root, as the main branch has it now. */
export const githubFile = (path: string) => `${GITHUB}/blob/main/${path}`
