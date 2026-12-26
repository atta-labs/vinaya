import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Alert, AlertDescription, AlertTitle, type AlertVariant } from './alert'

const draw = (variant: AlertVariant) =>
  renderToStaticMarkup(
    <Alert variant={variant}>
      <AlertTitle level={2}>What is so</AlertTitle>
      <AlertDescription>What to do</AlertDescription>
    </Alert>
  )

describe('Alert', () => {
  test('a failure is spoken at once, the rest when the reader is free', () => {
    expect(draw('destructive')).toContain('role="alert"')
    expect(draw('warning')).toContain('role="status"')
    expect(draw('info')).toContain('role="status"')
  })

  test('is loud only where it is asked to call a person: a tinted box, its title in the same colour', () => {
    const strong = (variant: 'warning' | 'destructive') =>
      renderToStaticMarkup(
        <Alert variant={variant} emphasis='strong'>
          <AlertTitle>Waiting on you</AlertTitle>
        </Alert>
      )
    for (const [variant, box, ink] of [
      ['warning', 'border-warning/40 bg-warning/10', 'alert-title]]:text-warning-ink'],
      ['destructive', 'border-destructive/40 bg-destructive/8', 'alert-title]]:text-destructive']
    ] as const) {
      expect(strong(variant)).toContain('data-emphasis="strong"')
      expect(strong(variant)).toContain(box)
      expect(strong(variant).replaceAll('&amp;', '&')).toContain(ink)
      expect(draw(variant)).toContain('data-emphasis="quiet"')
    }
  })

  test('is quiet unless told otherwise: no box, no bold word, a colour only on the sign of a warning or a failure', () => {
    for (const variant of ['info', 'warning', 'destructive'] as const) {
      const markup = draw(variant)
      expect(markup).not.toMatch(/\b(border|bg-|shadow|font-(medium|semibold|bold))/)
      expect(markup.match(/<svg[^>]*>/)?.[0]).toContain(
        { info: 'text-muted-foreground', warning: 'text-warning-ink', destructive: 'text-destructive' }[variant]
      )
      expect(markup.replace(/<svg.*?<\/svg>/, '')).not.toMatch(/text-(warning|destructive)/)
    }
  })

  test('a notice whose words keep changing can be a named place instead, and a title is a heading only with a level', () => {
    const markup = renderToStaticMarkup(
      <Alert role='region' aria-label='Needs you'>
        <AlertTitle>Waiting 4m</AlertTitle>
      </Alert>
    )
    expect(markup).toContain('role="region"')
    expect(markup).not.toContain('role="status"')
    expect(markup).not.toMatch(/<h\d/)
    expect(draw('info')).toMatch(/<h2[^>]*>What is so<\/h2>/)
  })
})
