#!/usr/bin/env bun

import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BASELINE_FILE, UI_PATHS, buildBaseline } from './ui-rules'

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trimEnd()
const files = execFileSync('git', ['ls-files', '-z', '--', ...UI_PATHS], {
  cwd: root,
  encoding: 'utf8'
})
  .split('\0')
  .filter(Boolean)

const baseline = buildBaseline(root, files)
writeFileSync(join(root, BASELINE_FILE), `${JSON.stringify({ baseline }, null, 2)}\n`)
