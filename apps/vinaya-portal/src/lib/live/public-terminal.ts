/**
 * Whether the public page shows a task's terminal: the commands its agents ran, the paths they touched and the text
 * they searched for. This is the one switch. `false` takes the terminal off the task's page and out of its drawer, and
 * the terminal route answers that there is none, so no line leaves the server.
 */
export const TERMINAL_IS_PUBLIC: boolean = false
