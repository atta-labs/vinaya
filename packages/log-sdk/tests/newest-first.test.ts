import { afterEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanLocalCopy, resetCleanedFolders } from '../src/local-copy/file-exporters.js'
import { FINISHED_FILES, sendLocalCopy, writtenHere } from '../src/sender/send.js'
import { repoSegment } from '../src/writer/settings.js'

const roots: string[] = []
const unlistable: string[] = []
afterEach(() => {
  for (const state of unlistable.splice(0)) chmodSync(state, 0o700)
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  writtenHere().clear()
  resetCleanedFolders()
})

function copy() {
  const root = mkdtempSync(join(tmpdir(), 'log-newest-'))
  roots.push(root)
  const directory = join(root, repoSegment(undefined))
  mkdirSync(directory, { recursive: true })
  return { root, directory }
}

const file = (run: string) => `${run}~w~000000000000.logs.jsonl`
const url = 'http://127.0.0.1:9'

async function posted(folder: string): Promise<string[]> {
  const bodies: string[] = []
  await sendLocalCopy({
    folder,
    url,
    fetch: async (_url, init) => {
      bodies.push(String(init.body))
      return new Response('{}')
    }
  })
  return bodies
}

/** The delivery state can be written and opened by name but not listed, so no pass that lists it can post anything. */
function hideDeliveryState(directory: string) {
  const state = join(directory, '.otlp-delivery')
  chmodSync(state, 0o300)
  unlistable.push(state)
}

test('a file the summary never listed is posted without listing the delivery state', async () => {
  const { root, directory } = copy()
  writeFileSync(join(directory, file('old')), '{"n":1}\n')
  await posted(root)
  writeFileSync(join(directory, file('new')), '{"n":2}\n')
  hideDeliveryState(directory)
  expect(await posted(root)).toEqual(['{"n":2}'])
})

test('a line appended to a finished file this process wrote is posted without listing the delivery state', async () => {
  const { root, directory } = copy()
  const path = join(directory, file('mine'))
  writeFileSync(path, '{"n":1}\n')
  await posted(root)
  writtenHere().add(path)
  writeFileSync(path, '{"n":1}\n{"n":2}\n')
  hideDeliveryState(directory)
  expect(await posted(root)).toContain('{"n":2}')
})

test('a file the summary never listed is posted once by the two passes, and joins the summary', async () => {
  const { root, directory } = copy()
  writeFileSync(join(directory, file('old')), '{"n":1}\n')
  expect(await posted(root)).toEqual(['{"n":1}'])
  writeFileSync(join(directory, file('new')), '{"n":2}\n')
  expect(await posted(root)).toEqual(['{"n":2}'])
  expect(await Bun.file(join(directory, '.otlp-delivery', FINISHED_FILES)).text()).toContain(file('new'))
})

test('a line appended to a finished file this process wrote is posted', async () => {
  const { root, directory } = copy()
  const path = join(directory, file('mine'))
  writeFileSync(path, '{"n":1}\n')
  await posted(root)
  writtenHere().add(path)
  writeFileSync(path, '{"n":1}\n{"n":2}\n')
  expect(await posted(root)).toEqual(['{"n":2}'])
})

test('cleanup keeps an undelivered file past the window once records are sent, up to the longer window', async () => {
  const { root, directory } = copy()
  const day = 24 * 60 * 60 * 1000
  const now = Date.now()
  writeFileSync(join(directory, file('sent')), '{"n":1}\n')
  await posted(root)
  for (const [run, days] of [
    ['sent', 5],
    ['unsent', 5],
    ['ancient', 40]
  ] as const) {
    if (run !== 'sent') writeFileSync(join(directory, file(run)), '{"n":9}\n')
    utimesSync(join(directory, file(run)), new Date(now - days * day), new Date(now - days * day))
  }
  cleanLocalCopy({ folder: directory, keepDays: 3, keepUnsentDays: 30, now })
  expect(['sent', 'unsent', 'ancient'].map((run) => existsSync(join(directory, file(run))))).toEqual([
    false,
    true,
    false
  ])
})
