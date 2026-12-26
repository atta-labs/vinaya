import { redirect } from 'next/navigation'
import { CONTROLS_HREF } from '../_data/nav'

/** An old address, kept for the links already made to it. */
export default function MovedPage() {
  redirect(CONTROLS_HREF)
}
