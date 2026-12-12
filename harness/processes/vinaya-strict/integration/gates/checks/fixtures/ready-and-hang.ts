#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'

// A readiness marker from the check itself, without inspecting host process metadata.
const readyFile = process.argv[2]
if (readyFile === undefined) throw new Error('ready-and-hang requires a marker path')
writeFileSync(readyFile, 'ready\n')
await new Promise((resolve) => setTimeout(resolve, 60_000))
