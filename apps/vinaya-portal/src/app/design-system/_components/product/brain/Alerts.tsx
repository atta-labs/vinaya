'use client'

import { Alert, AlertAction, AlertDescription, AlertTitle, Button, TerminalCommand } from '@vinaya/ui'
import { Row } from '../../sheet'

/** Examples, not news: none is spoken when the page opens. */
export function Alerts() {
  return (
    <>
      <Row name='info'>
        <Alert role='group' aria-label='A notice'>
          <AlertTitle>A plain notice</AlertTitle>
          <AlertDescription>Said beside what it is about.</AlertDescription>
        </Alert>
      </Row>
      <Row name='warning'>
        <Alert variant='warning' role='group' aria-label='A notice of something left out'>
          <AlertTitle>Something was left out</AlertTitle>
          <AlertDescription>What is shown comes from the rest.</AlertDescription>
        </Alert>
      </Row>
      <Row name='warning, strong'>
        <Alert variant='warning' emphasis='strong' role='group' aria-label='A notice that needs a person'>
          <AlertTitle>This needs a person</AlertTitle>
          <AlertDescription>Nothing goes on until someone answers.</AlertDescription>
          <AlertAction>
            <TerminalCommand size='sm' command='vinaya doctor' />
          </AlertAction>
        </Alert>
      </Row>
      <Row name='destructive'>
        <Alert variant='destructive' role='group' aria-label='A notice of a failure'>
          <AlertTitle>The file could not be saved</AlertTitle>
          <AlertDescription>The last saved copy is shown.</AlertDescription>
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
