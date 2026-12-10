#!/usr/bin/env bun

import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BASELINE_FILE, buildBaseline } from './ui-rules'

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trimEnd()
const baseline = buildBaseline(root)
writeFileSync(join(root, BASELINE_FILE), `${JSON.stringify({ baseline }, null, 2)}\n`)
