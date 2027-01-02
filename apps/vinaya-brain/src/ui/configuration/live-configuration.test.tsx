import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  CONFIGURATION_PARTS,
  type ConfigurationAnswer,
  type SettingControl,
  type SettingReading
} from '@vinaya/configuration'
import { mockNextNavigation, TestSearchParams } from '@/testing/next-navigation'

mockNextNavigation()
const { LiveConfiguration } = await import('@vinaya/ui')

const sample = (control: SettingControl) => {
  if (control.kind === 'switch' || control.kind === 'sides' || control.kind === 'soon') return true
  if (control.kind === 'select') return control.options[0]!
  return control.kind === 'number' ? '3' : 'words'
}

const readings: Record<string, SettingReading> = Object.fromEntries(
  CONFIGURATION_PARTS.flatMap((part) => part.sections.flatMap((section) => section.settings)).map((setting) => [
    setting.id,
    { value: sample(setting.control), more: setting.more?.map((each) => sample(each.control)) }
  ])
)

const answer = (over: Partial<Extract<ConfigurationAnswer, { state: 'read' }>> = {}): ConfigurationAnswer => ({
  state: 'read',
  source: 'github',
  changedHere: 0,
  readings,
  ...over
})

let dom: JSDOM
let root: Root
let container: HTMLElement
let answers: Response[] = []
const saved = new Map<string, PropertyDescriptor | undefined>()

beforeAll(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  const { window } = dom
  const globals = {
    window,
    document: window.document,
    navigator: window.navigator,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    fetch: async () => answers.shift() ?? new Response(null, { status: 500 }),
    IS_REACT_ACT_ENVIRONMENT: true
  }
  for (const [name, value] of Object.entries(globals)) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  }
})

afterAll(() => {
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
  dom.window.close()
})

beforeEach(() => {
  answers = []
  container = document.getElementById('root') as HTMLElement
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
})

async function show(reply: ConfigurationAnswer, address = '', props: { visitor?: boolean } = {}) {
  // each call draws the page afresh, as opening an address does
  await act(async () => root.unmount())
  root = createRoot(container)
  answers = [Response.json(reply)]
  await act(async () =>
    root.render(
      <TestSearchParams.Provider value={new URLSearchParams(address)}>
        {createElement(LiveConfiguration, props)}
      </TestSearchParams.Provider>
    )
  )
}

/** The address of a section's page. */
const page = (section: string) => {
  const part = CONFIGURATION_PARTS.find((each) => each.sections.some((one) => one.id === section))!
  return `part=${part.id}&section=${section}`
}
/** The address of the page that holds a setting. */
const at = (id: string) =>
  page(
    CONFIGURATION_PARTS.flatMap((part) => part.sections).find((section) =>
      section.settings.some((setting) => setting.id === id)
    )!.id
  )
const text = () => container.textContent ?? ''
const row = (id: string) => container.querySelector(`[data-setting="${id}"]`) as HTMLElement
/** Every value a row shows, in words. */
const shown = (at: Element) => [...at.querySelectorAll('[data-slot="setting-value"]')].map((each) => each.textContent)

test.each([
  ['batch.maxCapacity', '1', 'task'],
  ['reviewPolicy.maxRounds', '1', 'round'],
  ['reviewPolicy.maxTaskMinutes', '1', 'hour'],
  ['reviewPolicy.readyPushTimeoutMinutes', '1', 'minute'],
  ['batch.maxCapacity', '2', 'tasks'],
  ['reviewPolicy.maxTaskMinutes', '0.5', 'hours']
])('shows singular or plural units for %s at %s in its row and window', async (id, value, unit) => {
  await show(answer({ readings: { ...readings, [id]: { value } } }), at(id))
  expect(shown(row(id))).toEqual([`${value} ${unit}`])
  await act(async () => row(id).querySelector<HTMLButtonElement>('button[aria-label^="About:"]')!.click())
  expect(document.querySelector('[role="dialog"] dd')?.textContent).toBe(`${value} ${unit}`)
})

test('keeps the unit of a number written in scientific notation', async () => {
  await show(
    answer({ readings: { ...readings, findings: { value: '1e+22', more: ['2', '30', '5'] } } }),
    at('findings')
  )
  expect(shown(row('findings'))[0]).toBe('1e+22 times')
  await act(async () => row('findings').querySelector<HTMLButtonElement>('button[aria-label^="About:"]')!.click())
  expect(document.querySelector('[role="dialog"] dd')?.textContent).toBe('1e+22 times')
})

test.each(['1', '2'])('keeps "a day" at %s regardless of singular or plural', async (value) => {
  const id = 'council.automatic'
  await show(
    answer({ readings: { ...readings, [id]: { value: true, more: ['Claude Sonnet 5.6', '1', value, '10'] } } }),
    at(id)
  )
  expect(shown(row(id))).toContain(`${value} a day`)
})

test('shows the named parts under Who decides', async () => {
  await show(answer({ readings: { ...readings, riskyChanges: { value: 'Billing, Shipping' } } }))
  expect(container.querySelector('#who-decides [data-setting="riskyChanges"]')?.textContent).toContain(
    'Billing, Shipping'
  )
})

test.each(['1 minute and 10 minutes', '1.004 and 10 minutes'])(
  'shows the Mission Control reading %s in its row and window',
  async (value) => {
    const id = 'missionControl'
    await show(answer({ readings: { ...readings, [id]: { value } } }), at(id))
    expect(row(id).textContent).toContain(value)
    await act(async () => row(id).querySelector<HTMLButtonElement>('button[aria-label^="About:"]')!.click())
    expect(document.querySelector('[role="dialog"] dd')?.textContent).toBe(value)
  }
)

for (const section of CONFIGURATION_PARTS.flatMap((part) => part.sections)) {
  test(`${section.title} is a page of its own, with each of its settings once and nothing that looks like it can be changed`, async () => {
    await show(answer(), page(section.id))
    expect(container.querySelector('h1')!.textContent).toBe(section.title)
    expect([...container.querySelectorAll('section')].map((each) => each.id)).toEqual([section.id])
    const rows = [...container.querySelectorAll('[data-setting]')]
    expect(rows.map((each) => each.getAttribute('data-setting'))).toEqual(section.settings.map((setting) => setting.id))
    for (const each of rows) {
      expect(each.querySelector('[role="switch"], [role="combobox"], input, select, textarea')).toBeNull()
      const buttons = [...each.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))
      expect(buttons).toEqual([expect.stringMatching(/^About: /)])
    }
    expect(container.querySelector('[data-slot="read-only"]')!.textContent).toBe('Read only')
    expect(text()).toContain(
      'most are in vinaya.config.json in the project, and the info icon beside each one says where'
    )
  })
}

test('the list at the left names every part and section, and marks the page that is open', async () => {
  await show(answer(), page('reviews'))
  const list = container.querySelector('nav[aria-label="Parts of Vinaya"]')!
  const names = [...list.querySelectorAll('button')].map((each) => each.textContent)
  expect(names).toEqual([
    'vinaya.config.json',
    ...CONFIGURATION_PARTS.flatMap((part) => [part.name, ...part.sections.map((each) => each.title)])
  ])
  expect(list.querySelector('[aria-current="page"]')!.textContent).toBe('Harness')
  expect(list.querySelector('[aria-current="location"]')!.textContent).toBe('Reviews')
})

test('the whole file is a page of its own, marked alone in the list', async () => {
  await show(answer({ file: { factoryMode: true } }), 'json=file')
  const current = [...container.querySelectorAll('[aria-current]')].map((each) => each.getAttribute('aria-label'))
  expect(current).toEqual(['The whole vinaya.config.json'])
  expect(container.querySelector('[data-slot="file-view"]')!.textContent).toContain('"factoryMode": true')
})

test('a page offers its list and its JSON side by side, the list first', async () => {
  const on = () => container.querySelector('[role="radio"][aria-checked="true"]')!.getAttribute('aria-label')
  await show(answer(), page('limits'))
  expect([...container.querySelectorAll('[role="radio"]')].map((each) => each.getAttribute('aria-label'))).toEqual([
    'List',
    'JSON'
  ])
  expect(on()).toBe('List')
  await show(answer(), `${page('limits')}&json=page`)
  expect(on()).toBe('JSON')
  expect(container.querySelector('[data-setting]')).toBeNull()
})

test('an address that names no section opens the part at its first', async () => {
  await show(answer(), 'part=log')
  expect(container.querySelector('h1')!.textContent).toBe(CONFIGURATION_PARTS[1]!.sections[0]!.title)
})

test('a switch, a choice, a list and an empty text read as words', async () => {
  const some = {
    factoryMode: { value: true },
    'planning.autoApprove': { value: false },
    scopeBoundary: { value: true },
    agentPackageServers: { value: '' }
  }
  const words: string[] = []
  for (const id of Object.keys(some)) {
    await show(answer({ readings: { ...readings, ...some } }), at(id))
    words.push(shown(row(id))[0]!)
  }
  expect(words).toEqual(['On', 'Off', 'Allow', 'Empty'])
})

test('a limit this computer changes shows both values, a bar and the note', async () => {
  const id = 'reviewPolicy.readyPushTimeoutMinutes'
  const changed = answer({ changedHere: 1, readings: { ...readings, [id]: { value: '180', team: '20 minutes' } } })
  const badge = (setting: string) => row(setting).querySelector('[data-slot="own-badge"]')
  const title = (section: string) => container.querySelector(`section[id="${section}"] > div`)!
  await show(changed, at(id))
  expect(shown(row(id))).toEqual(['180 minutes'])
  expect(row(id).textContent).toContain('Yours, not the team’s 20 minutes')
  expect(row(id).className).toContain('before:bg-ring')
  expect(badge(id)!.textContent).toBe('Yours')
  expect(text()).toContain('On this computer, 1 is yours')
  expect(text()).toContain('180 minutes, not the team’s 20 minutes')
  expect(title('limits').querySelector('[data-slot="own-badge"]')!.textContent).toBe('1 is yours')
  expect(title('limits').querySelector('button')!.getAttribute('aria-label')).toBe('About your own values in Limits')
  expect(text()).toContain('You can change 15 more. Look forCan be yoursCan be stricter')
  await show(changed, page('reviews'))
  expect(badge('reviewPolicy.maxRounds')!.textContent).toBe('Can be yours')
  expect(badge('reviewPolicy.codeReviewThreshold')).toBeNull()
  expect(title('reviews').querySelector('[data-slot="own-badge"]')!.textContent).toBe('2 can be yours')
  await show(changed, page('who-decides'))
  expect(title('who-decides').querySelector('[data-slot="own-badge"]')!.textContent).toBe('4 can be stricter')
  await show(changed, page('texts-and-tests'))
  expect(title('texts-and-tests').querySelector('[data-slot="own-badge"]')).toBeNull()
  await show(changed, 'part=log')
  expect(text()).toContain('These are the team’s settings, read from the main branch on GitHub.')
  expect(text()).not.toContain('On this computer')
  expect(text()).not.toContain('Longest wait at the end')
})

test('a visitor sees every setting and no sign about a computer of their own', async () => {
  await show(answer(), page('reviews'), { visitor: true })
  expect(text()).toContain('These are the settings Vinaya’s own team uses, read from the main branch on GitHub.')
  expect(text()).toContain('Your own project has its own, in vinaya.config.json.')
  expect(text()).not.toContain('the info icon beside each one')
  expect(text()).not.toMatch(/can be yours|is yours|On this computer,/)
  expect(container.querySelector('[data-slot="own-badge"]')).toBeNull()
  expect(container.querySelectorAll('[data-setting]').length).toBeGreaterThan(5)
  await act(async () =>
    row('reviewPolicy.maxRounds').querySelector<HTMLButtonElement>('button[aria-label^="About:"]')!.click()
  )
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('The team, for everyone.')
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('vinaya.config.local.json')
})

test('a setting that can only be stricter says so, until the team’s value is the strictest', async () => {
  const sign = (id: string) => row(id).querySelector('[data-slot="own-badge"]')
  await show(
    answer({ readings: { ...readings, factoryMode: { value: true }, 'planning.autoApprove': { value: false } } })
  )
  expect(sign('factoryMode')!.textContent).toBe('Can be stricter')
  expect(sign('planning.autoApprove')).toBeNull()
  await act(async () => row('factoryMode').querySelector<HTMLButtonElement>('button[aria-label^="About:"]')!.click())
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('only to be stricter')
})

test('a limit the team locks carries the lock, and its window says the team locked it', async () => {
  const id = 'reviewPolicy.maxRounds'
  const locked = answer({ readings: { ...readings, [id]: { value: '8', locked: true } } })
  await show(locked, page('limits'))
  expect(row('reviewPolicy.maxTaskMinutes').querySelector('[data-slot="own-badge"]')).not.toBeNull()
  await show(locked, at(id))
  expect(row(id).querySelector('[data-slot="own-badge"]')!.textContent).toBe('Locked by the team')
  await act(async () => row(id).querySelector<HTMLButtonElement>('button[aria-label^="About:"]')!.click())
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('The team locked it')
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('vinaya.config.local.json')
})

test('there is no note when nothing is changed here, and it says when the own file is refused, and what in it is ignored', async () => {
  await show(answer())
  expect(text()).not.toContain('On this computer')
  expect(container.querySelector('[data-slot="configuration-note"]')).toBeNull()
  await act(async () => root.unmount())
  root = createRoot(container)
  await show(answer({ ownFile: { refused: true, strict: false, ignored: 0 } }))
  expect(text()).toContain('has a mistake. Until you correct it, Vinaya may not start work here.')
  expect(text()).not.toContain('the strictest value is used')
  await act(async () => root.unmount())
  root = createRoot(container)
  await show(answer({ ownFile: { refused: false, strict: true, ignored: 0 } }))
  expect(text()).toContain('has a mistake. Where a setting can only be stricter')
  expect(text()).not.toContain('may not start work')
  await act(async () => root.unmount())
  root = createRoot(container)
  await show(answer({ ownFile: { refused: false, strict: false, ignored: 2 } }))
  expect(text()).toContain('Vinaya ignores 2 other settings in your own file')
})

test('the note says where the configuration was read, and a missing setting is not known', async () => {
  await show(answer({ source: 'folder', readings: {} }))
  expect(text()).toContain('These settings come from this computer’s project folder, not from GitHub.')
  expect(row('factoryMode').textContent).toContain('Not known')
  expect(row('riskyChanges').textContent).toContain('Not known')
})

test('a configuration that could not be read says why and shows no settings', async () => {
  await show({ state: 'not-read', reason: 'no repository here' })
  expect(text()).toContain('Configuration could not be read')
  expect(text()).toContain('no repository here')
  expect(container.querySelector('[data-setting]')).toBeNull()
})

test('its windows wear the picked material, and name only the signs their section has', async () => {
  await show(answer())
  const open = async (label: string) => {
    await act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click())
    return [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!
  }
  const own = await open('About your own values in Who decides')
  expect(own.className).toContain('texture-titanium-toned')
  expect(own.textContent).toContain('your own value can only be stricter than the team’s')
  expect(own.textContent).not.toContain('you may use your own value here')
  const about = await open('About: Start a plan without asking me')
  expect(about.className).toContain('texture-titanium-toned')
})
