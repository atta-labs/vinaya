/**
 * `vinaya council` — the seven subcommands (`investigate`, `next`, `list`, `show`, `decide`, `send`, `advise`) over
 * the council's investigation, proposal store and Advisor (the council's own document). The program's entry hands in the function that runs one subcommand,
 * so this file reaches no process itself.
 */

/** Runs one subcommand against this repository and sets the exit code. */
export type CouncilRunner = (subcommand: string, args: string[]) => Promise<void>

export const councilInvestigateCommand = (args: string[], run: CouncilRunner): Promise<void> => run('investigate', args)
export const councilNextCommand = (args: string[], run: CouncilRunner): Promise<void> => run('next', args)
export const councilListCommand = (args: string[], run: CouncilRunner): Promise<void> => run('list', args)
export const councilShowCommand = (args: string[], run: CouncilRunner): Promise<void> => run('show', args)
export const councilDecideCommand = (args: string[], run: CouncilRunner): Promise<void> => run('decide', args)
export const councilSendCommand = (args: string[], run: CouncilRunner): Promise<void> => run('send', args)
export const councilAdviseCommand = (args: string[], run: CouncilRunner): Promise<void> => run('advise', args)
