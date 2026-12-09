import type { StatisticsLinks } from './picture'

/** Fixed links for a page that shows Statistics: answers under `base`, and a run's task page under `taskBase` when it names a task. */
export function statisticsPageLinks(base: string, taskBase: string | null): StatisticsLinks {
  return {
    answerHref: (id) => `${base}/${id}`,
    boardHref: base,
    runHref: (r) => (taskBase !== null && r.taskNumber !== null ? `${taskBase}/${r.taskNumber}` : null),
    connectHref: 'https://vinaya.attalabs.dev/docs/start'
  }
}
