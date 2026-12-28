import { describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The site's demos are what the real code makes of a made-up Log. Each is written again here and compared with the
 * committed file, so a change to the Log reading, to Statistics or to the made-up runs cannot leave a demo behind.
 */

const DEMOS = [
  { script: 'demo-board.ts', committed: '../../../packages/mission-control/src/demo-board.json' },
  { script: 'demo-statistics.ts', committed: '../../../packages/statistics/src/demo-answers.json' }
] as const

describe('the committed demos', () => {
  for (const { script, committed } of DEMOS)
    it(`${script} still writes what is committed`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'vinaya-demo-check-'))
      try {
        const out = join(dir, 'demo.json')
        const run = Bun.spawn(['bun', join(import.meta.dir, script), out], { stdout: 'ignore', stderr: 'pipe' })
        const errors = new Response(run.stderr).text()
        expect({ code: await run.exited, errors: await errors }).toMatchObject({ code: 0 })
        // Compared as data: the file's layout is the formatter's, which does not run outside the repository.
        const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
        expect(read(out)).toEqual(read(join(import.meta.dir, committed)))
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }, 120_000)
})
