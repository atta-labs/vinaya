/**
 * `vinaya lessons` — the four subcommands (`find`, `list`, `show`, `decide`) over the lessons the reviews of merged pull requests
 * teach. The program's entry hands in the function that runs one subcommand, so this file reaches no process itself.
 */

/** Runs one subcommand against this repository and sets the exit code. */
export type LessonsRunner = (subcommand: string, args: string[]) => Promise<void>

export const lessonsFindCommand = (args: string[], run: LessonsRunner): Promise<void> => run('find', args)
export const lessonsListCommand = (args: string[], run: LessonsRunner): Promise<void> => run('list', args)
export const lessonsShowCommand = (args: string[], run: LessonsRunner): Promise<void> => run('show', args)
export const lessonsDecideCommand = (args: string[], run: LessonsRunner): Promise<void> => run('decide', args)
