'use client'

import { Alert, AlertAction, AlertDescription, AlertTitle, Button, TerminalCommand } from '@vinaya/ui'
import { Row } from '../../sheet'

/** Examples, not news: none is spoken when the page opens. */
export function Alerts() {
  return (
    <>
      <Row name='info'>
        <Alert role='group' aria-label='A notice'>
          <AlertTitle>Findings is planned</AlertTitle>
          <AlertDescription>Statistics answers from the same Log today.</AlertDescription>
        </Alert>
      </Row>
      <Row name='warning'>
        <Alert variant='warning' role='group' aria-label='A notice of something left out'>
          <AlertTitle>One source was not reached</AlertTitle>
          <AlertDescription>The answers come from the sources that were read.</AlertDescription>
        </Alert>
      </Row>
      <Row name='warning, strong'>
        <Alert variant='warning' emphasis='strong' role='group' aria-label='A notice that needs a person'>
          <AlertTitle>Waiting on you</AlertTitle>
          <AlertDescription>The reviewers disagree on one change.</AlertDescription>
          <AlertAction>
            <TerminalCommand size='sm' command='vinaya task resume' />
          </AlertAction>
        </Alert>
      </Row>
      <Row name='destructive'>
        <Alert variant='destructive' role='group' aria-label='A notice of a failure'>
          <AlertTitle>The Log refused the read credential</AlertTitle>
          <AlertDescription>The tasks shown are the last ones read.</AlertDescription>
          <AlertAction>
            <Button variant='outline' size='sm'>
              Try again
            </Button>
          </AlertAction>
        </Alert>
      </Row>
    </>
  )
}
