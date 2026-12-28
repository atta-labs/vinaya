/* The controls a page of the site or of the Brain really uses, in the order the Controls page shows them. Each has its rows
   in `SPECIMENS` (`_components/controls/specimens.tsx`), by its name: an entry without one is a type error.

   Update this file when the library changes: a control added, or no longer used by any page. */

export interface Control {
  /** As the library exports it. */
  name: string
  line: string
  /** What the keyboard does, for the table at the end of the page. */
  keys?: string
}

export const CONTROLS = [
  { name: 'Button', line: 'Starts an action', keys: 'Enter or Space presses it' },
  { name: 'Toggle', line: 'Stays on or off', keys: 'Enter or Space turns it' },
  {
    name: 'ToggleGroup',
    line: 'One of two or three, side by side',
    keys: 'Tab reaches it once, arrows move and pick, Home and End the first and last'
  },
  { name: 'Switch', line: 'Changes a setting at once', keys: 'Enter or Space flips it' },
  { name: 'CopyButton', line: 'Copies a text and says so', keys: 'Enter or Space copies' },
  {
    name: 'Tabs',
    line: 'One of several panels. Panels of text swap, pictures crossfade',
    keys: 'Arrows pick the next tab, Home and End the first and last'
  },
  {
    name: 'Select',
    line: 'Picks from a list',
    keys: 'Enter, Space or an arrow opens it, a letter jumps, Escape closes it'
  },
  { name: 'RadioGroup', line: 'One of a few, all in sight', keys: 'Arrows move and pick' },
  { name: 'Input', line: 'One line of text' },
  {
    name: 'DropdownMenu',
    line: 'Choices behind a button',
    keys: 'Enter, Space or Down opens it, arrows move, Escape closes it'
  },
  { name: 'Dialog', line: 'Interrupts for one thing', keys: 'Escape closes it, and the focus goes back' },
  { name: 'Sheet', line: 'A dialog on one edge', keys: 'Escape closes it, and the focus goes back' },
  { name: 'Tooltip', line: 'Names what is only a drawing', keys: 'Shows on focus, Escape hides it' },
  { name: 'Collapsible', line: 'Opens in place', keys: 'Enter or Space opens and closes it' },
  { name: 'Badge', line: 'Names a state or a version' },
  { name: 'Card', line: 'Groups one thing' },
  { name: 'Table', line: 'Rows and columns' },
  { name: 'Code', line: 'A word, or a block' },
  { name: 'CodeWindow', line: 'A file, with its name' },
  { name: 'Breadcrumb', line: 'Where a page sits' },
  { name: 'Text', line: 'Every sentence and label' },
  { name: 'Heading', line: 'Every title' }
] as const satisfies readonly Control[]

export type ControlName = (typeof CONTROLS)[number]['name']

/** The anchor of a control on its page. */
export const anchorOf = (name: string) => name.toLowerCase()
