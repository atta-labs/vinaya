import { describe, expect, it, mock } from 'bun:test'
import { ensureLabelExists, LABEL_COLOR, labelExists } from './ensure-label'

const NAME = 'vinaya/direct-main-push'
const failure = (stderr: string) => Object.assign(new Error('Command failed: gh'), { stderr })

/**
 * A repository with more than 200 labels, the wanted one after all of them,
 * answering as `gh` does: a label list holds at most its limit (30 unless
 * asked), and a label read by name is found wherever it sits.
 */
function repository(labels: string[] = [...Array.from({ length: 250 }, (_, i) => `label-${i}`), NAME]) {
  return mock((args: string[]): string => {
    if (args[0] === 'label' && args[1] === 'list') {
      const at = args.indexOf('--limit')
      const limit = at === -1 ? 30 : Number(args[at + 1])
      return JSON.stringify(labels.slice(0, limit).map((name) => ({ name })))
    }
    const name = decodeURIComponent((args[1] as string).split('/labels/')[1] as string)
    if (!labels.includes(name)) throw failure('gh: Not Found (HTTP 404)')
    return JSON.stringify({ name })
  })
}

describe('labelExists', () => {
  it('reads the one label by its encoded name', () => {
    const gh = repository()
    expect(labelExists('owner/repo', NAME, gh)).toBe(true)
    expect(gh.mock.calls).toEqual([[['api', 'repos/owner/repo/labels/vinaya%2Fdirect-main-push']]])
  })

  it('is false for a label the code host does not have', () => {
    expect(labelExists('owner/repo', 'vinaya/tranche:absent', repository())).toBe(false)
  })

  it('throws another failure rather than reading it as missing', () => {
    const gh = () => {
      throw failure('gh: Bad credentials (HTTP 401)')
    }
    expect(() => labelExists('owner/repo', NAME, gh)).toThrow('Command failed')
  })

  it('answers the same three ways through an asynchronous runner', async () => {
    const gh = repository()
    const run = async (args: string[]) => gh(args)
    expect(await labelExists('owner/repo', NAME, run)).toBe(true)
    expect(await labelExists('owner/repo', 'absent', run)).toBe(false)
    await expect(
      labelExists('owner/repo', NAME, async () => {
        throw failure('gh: Server Error (HTTP 500)')
      })
    ).rejects.toThrow('Command failed')
  })
})

describe('ensureLabelExists', () => {
  const unreadable = () => {
    throw failure('gh: Server Error (HTTP 500)')
  }

  it('creates a missing label once, with its name, colour and description', () => {
    const createLabel = mock()
    ensureLabelExists('owner/repo', NAME, 'some description', { gh: repository([]), createLabel })
    expect(createLabel.mock.calls).toEqual([['owner/repo', NAME, 'some description', LABEL_COLOR]])
  })

  it('creates nothing when the label exists past the 200th', () => {
    const createLabel = mock()
    ensureLabelExists('owner/repo', NAME, 'some description', { gh: repository(), createLabel })
    expect(createLabel).not.toHaveBeenCalled()
  })

  it('throws another failure and creates nothing', () => {
    const createLabel = mock()
    expect(() => ensureLabelExists('owner/repo', NAME, 'd', { gh: unreadable, createLabel })).toThrow()
    expect(createLabel).not.toHaveBeenCalled()
  })

  it('still creates after another failure when the caller takes the report', () => {
    const createLabel = mock()
    const onReadFailure = mock()
    ensureLabelExists('owner/repo', NAME, 'd', { gh: unreadable, createLabel, onReadFailure })
    expect(onReadFailure).toHaveBeenCalledTimes(1)
    expect(createLabel).toHaveBeenCalledTimes(1)
  })
})
