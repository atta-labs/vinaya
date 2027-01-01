import { describe, expect, it, mock } from 'bun:test'
import type { NewLabel } from '../../adapters/tracker/tracker'
import { ensureLabelExists, LABEL_COLOR, labelExists } from './ensure-label'

const NAME = 'vinaya/direct-main-push'
const DESCRIPTION = 'Audit finding'

function tracker(names: string[]) {
  return {
    listLabels: mock(async () => names.map((name) => ({ name, color: null, description: null }))),
    ensureLabel: mock(async ({ name, color = null, description = null }: NewLabel) => ({ name, color, description }))
  }
}

describe('repository labels', () => {
  it.each([NAME, NAME.toUpperCase()])('finds %s without creating or replacing it', async (name) => {
    const source = tracker([name])
    expect(await labelExists(source, NAME)).toBe(true)
    await ensureLabelExists(source, NAME, DESCRIPTION)
    expect(source.ensureLabel).not.toHaveBeenCalled()
  })

  it('creates an absent label only when asked to ensure it', async () => {
    const source = tracker([])
    expect(await labelExists(source, NAME)).toBe(false)
    expect(source.ensureLabel).not.toHaveBeenCalled()
    await ensureLabelExists(source, NAME, DESCRIPTION)
    expect(source.ensureLabel).toHaveBeenCalledWith({ name: NAME, color: LABEL_COLOR, description: DESCRIPTION })
  })

  it('rejects an inaccessible label list without trying to create a label', async () => {
    const source = tracker([])
    source.listLabels.mockRejectedValue(new Error('HTTP 404'))
    await expect(labelExists(source, NAME)).rejects.toThrow('HTTP 404')
    await expect(ensureLabelExists(source, NAME, DESCRIPTION)).rejects.toThrow('HTTP 404')
    expect(source.ensureLabel).not.toHaveBeenCalled()
  })
})
