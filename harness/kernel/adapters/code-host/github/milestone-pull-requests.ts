import { timedGhRunner } from './forge-read'

type RunGh = (args: string[]) => Promise<string>
const runner = timedGhRunner(30_000)
const runGh: RunGh = async (args) => runner(args, 16 * 1024 * 1024)

type AttachedItem = { number: number; kind: 'issue' | 'pull request'; state: string; title: string }
type AttachmentList = { status: 'ok'; items: AttachedItem[] } | { status: 'unreadable' | 'unnumbered' }

/** GitHub's Milestone counts include both Issues and pull requests. */
export async function readMilestoneItemCount(repository: string, number: string, run: RunGh = runGh): Promise<number> {
  const raw = await run(['api', `repos/${repository}/milestones/${number}`])
  const { open_issues, closed_issues } = JSON.parse(raw) as { open_issues?: number; closed_issues?: number }
  return (open_issues ?? 0) + (closed_issues ?? 0)
}

/** Read all attached pull requests and Issues in the forge's order for the deletion refusal. */
export async function listMilestoneItems(
  repository: string,
  number: string,
  run: RunGh = runGh
): Promise<AttachmentList> {
  const raw = await run(['api', '--paginate', `repos/${repository}/issues?milestone=${number}&state=all&per_page=100`])
  const listed = parsePagedArrays(raw)
  if (listed === null) return { status: 'unreadable' }

  const items: AttachedItem[] = []
  for (const entry of listed) {
    const e = entry as { number?: unknown; state?: unknown; title?: unknown; pull_request?: unknown } | null
    if (typeof e?.number !== 'number') return { status: 'unnumbered' }
    items.push({
      number: e.number,
      kind: e.pull_request ? 'pull request' : 'issue',
      state: String(e.state ?? 'unknown'),
      title: String(e.title ?? '')
    })
  }
  return { status: 'ok', items }
}

/**
 * Every top-level JSON array in `text`, concatenated — `gh api --paginate`
 * prints one array per page (or one merged array), and either shape must read
 * back as the same list. Returns `null` for anything that is not a run of
 * arrays, so the caller refuses rather than guessing.
 */
function parsePagedArrays(text: string): unknown[] | null {
  const items: unknown[] = []
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string
    if (inString) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') {
      if (depth === 0) return null
      inString = true
    } else if (c === '[' || c === '{') {
      if (depth === 0) {
        if (c !== '[') return null
        start = i
      }
      depth++
    } else if (c === ']' || c === '}') {
      depth--
      if (depth < 0) return null
      if (depth === 0) {
        try {
          const page = JSON.parse(text.slice(start, i + 1)) as unknown
          if (!Array.isArray(page)) return null
          items.push(...page)
        } catch {
          return null
        }
      }
    } else if (depth === 0 && !/\s/.test(c)) {
      return null
    }
  }
  return start !== -1 && depth === 0 && !inString ? items : null
}
