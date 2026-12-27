import { ImageResponse } from 'next/og'
import { getLogoMarkup } from '@vinaya/cms/logo'
import { getPortalCms } from '@/lib/portal-cms'
import { SHARE_PICTURE_ALT, SHARE_PICTURE_SIZE, SITE_DESCRIPTION, SITE_TITLE } from '@/lib/site-metadata'
import { darkThemeHex, paintDark } from '@/lib/theme-hex'

// The picture a shared link shows, one for the whole site. The generator lays out through inline styles and sees no
// page CSS, so the theme's dark colours are written into it as values. Drawn on request, as `/favicon.svg` is: the CMS
// read behind it is cached, and a failed read must not be kept. Without the theme's colours there is no picture, a 404
// that is not stored, so the card falls back to words alone.
export const dynamic = 'force-dynamic'

export const alt = SHARE_PICTURE_ALT
export const size = SHARE_PICTURE_SIZE
export const contentType = 'image/png'

const LOGO_SIZE = 184

export default async function SharePicture() {
  const { config, branding } = await getPortalCms()
  const theme = config?.userInterface?.theme
  const ground = darkThemeHex(theme, 'background')
  const ink = darkThemeHex(theme, 'foreground')
  const quietInk = darkThemeHex(theme, 'mutedForeground')
  if (!ground || !ink || !quietInk) {
    return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } })
  }

  const markup = await getLogoMarkup(branding)
  const logo = markup ? paintDark(markup, theme) : null

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 80,
        backgroundColor: ground,
        textAlign: 'center'
      }}
    >
      {logo ? (
        // biome-ignore lint/performance/noImgElement: the picture generator draws a plain img, not next/image
        <img
          src={`data:image/svg+xml;base64,${Buffer.from(logo).toString('base64')}`}
          width={LOGO_SIZE}
          height={LOGO_SIZE}
          alt=''
          style={{ marginBottom: 44 }}
        />
      ) : null}
      <div style={{ color: ink, fontSize: 66, letterSpacing: -2, lineHeight: 1.1 }}>{SITE_TITLE}</div>
      <div style={{ color: quietInk, fontSize: 34, lineHeight: 1.4, marginTop: 28, textWrap: 'balance' }}>
        {SITE_DESCRIPTION}
      </div>
    </div>,
    { ...size, headers: { 'cache-control': 'public, max-age=300, s-maxage=3600' } }
  )
}
