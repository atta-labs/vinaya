// The server's time, so the page can count a picture's age on the clock that dated it, whatever the visitor's says.
// It reads nothing and is never shared.

export const dynamic = 'force-dynamic'

export function GET() {
  return Response.json({ now: Date.now() }, { headers: { 'cache-control': 'no-store' } })
}
