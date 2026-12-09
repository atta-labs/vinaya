import { describe, expect, test } from 'bun:test'
import { chosenRepository, chosenWorkflow } from './scope'

describe('the repository a page shows', () => {
  test('is the one the address names when the launch has it, else the first by owner/repo, never all of them', () => {
    const launch = ['acme/widgets', 'acme/gadgets']
    expect(chosenRepository(launch, 'acme/widgets')).toBe('acme/widgets')
    expect(chosenRepository(launch, null)).toBe('acme/gadgets')
    expect(chosenRepository(launch, 'acme/none')).toBe('acme/gadgets')
    expect(chosenRepository([], null)).toBeNull()
  })

  test('the workflow is the one the address names, else Vinaya strict, never all of them', () => {
    expect(chosenWorkflow('superpowers')).toBe('superpowers')
    expect(chosenWorkflow(null)).toBe('vinaya-strict')
  })
})
