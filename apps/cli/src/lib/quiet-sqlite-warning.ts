/**
 * Node 22 prints an `ExperimentalWarning` for its built-in SQLite on every run, which reads to a new user as a fault.
 * That one warning is dropped; every other warning reaches Node's own printer unchanged. Imported first, so it is in
 * place before the queued warning is delivered.
 */
const printers = process.listeners('warning')

process.removeAllListeners('warning')
process.on('warning', (warning) => {
  if (warning.name === 'ExperimentalWarning' && warning.message.startsWith('SQLite')) return
  for (const print of printers) print(warning)
})
