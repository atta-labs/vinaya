import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Evals } from './index'
import { type EvalFile, parseEvals } from './parse'

/** The folder of the data files, from the app's own folder, where Next.js builds and runs. */
const FOLDER = join(process.cwd(), 'src', 'content', 'evals')

function fileAt(folder: string, name: string): EvalFile {
  try {
    return { name, data: JSON.parse(readFileSync(join(folder, name), 'utf8')) }
  } catch (error) {
    throw new Error(`Eval data: ${name} cannot be read: ${error instanceof Error ? error.message : error}`)
  }
}

const filesIn = (folder: string, name: string) =>
  readdirSync(join(folder, name))
    .filter((file) => file.endsWith('.json'))
    .toSorted()
    .map((file) => fileAt(folder, `${name}/${file}`))

/** Every set and every run in the folder. A wrong file throws, which stops the build. */
export function readEvals(folder: string = FOLDER): Evals {
  return parseEvals({
    suites: fileAt(folder, 'suites.json'),
    sets: filesIn(folder, 'sets'),
    runs: filesIn(folder, 'runs')
  })
}
