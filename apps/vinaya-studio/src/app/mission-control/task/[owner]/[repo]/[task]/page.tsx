import { TaskRoute, type TaskRouteParams } from '@/ui/mission-control/task-route'

/** One task's Mission Control page at `/mission-control/task/<owner>/<repo>/<task number>`. */
export default function MissionControlTaskPage({ params }: { params: TaskRouteParams }) {
  return TaskRoute({ params })
}
