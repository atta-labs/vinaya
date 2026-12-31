import { mock } from 'bun:test'
import type { GhIssue } from '@harness/kernel/adapters/code-host/github/gh'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import type { Group, Label, Task, TaskQuery } from '@harness/kernel/adapters/tracker/tracker'

/** Convert an existing fixture into the shape furnished by the tracker. */
export function trackerTask(issue: Omit<GhIssue, 'state'> & { state: string }): Task {
  return {
    ref: String(issue.number),
    title: issue.title,
    body: issue.body,
    state: issue.state === 'OPEN' ? 'open' : 'closed',
    labels: issue.labels.map((label) => label.name),
    group: issue.milestone?.title ?? null,
    closeReason:
      issue.stateReason === 'NOT_PLANNED' ? 'not_planned' : issue.stateReason === 'COMPLETED' ? 'completed' : null,
    assignees: [],
    url: '',
    createdAt: '',
    updatedAt: ''
  }
}

export type GroupFixture = Pick<Group, 'title' | 'description'> & { state: string; number?: number }

export function trackerGroups(groups: GroupFixture[]): Group[] {
  return groups.map(({ number, title, description, state }, i) => ({
    ref: String(number ?? i + 1),
    title,
    description,
    state: state === 'closed' ? 'closed' : 'open',
    url: ''
  }))
}

export function trackerLabels(labels: { name: string }[]): Label[] {
  return labels.map(({ name }) => ({ name, description: null, color: null }))
}

export function createTrancheTrackerMock() {
  return {
    ...createMemoryTracker(),
    listGroups: mock(async (): Promise<Group[]> => []),
    listLabels: mock(async (): Promise<Label[]> => []),
    listTasks: mock(async (_query: TaskQuery = {}): Promise<Task[]> => []),
    countTasksByLabel: mock(async (_prefix: string): Promise<{ name: string; open: number; total: number }[]> => [])
  }
}
