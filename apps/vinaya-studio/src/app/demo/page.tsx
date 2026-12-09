import { redirect } from 'next/navigation'

/** The demo opens on Mission Control, as Vinaya Brain does. */
export default function DemoHome() {
  redirect('/demo/mission-control')
}
