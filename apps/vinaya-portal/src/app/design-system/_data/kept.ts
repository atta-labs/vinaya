/* What keeps the design system: every file in the repository that makes an agent or a person hold to it. The Guidance
   page lists these, and a test reads each path from the disk, so the list never names a file that is gone. Words between
   backticks are set as code. */

export interface Keeper {
  name: string
  /** What it does, in one line. */
  does: string
  /** When it applies. */
  when: string
  /** Where it is, from the root of the repository. */
  paths: readonly string[]
}

export interface KeeperGroup {
  id: string
  name: string
  /** Who reads the group, or when it runs. */
  line: string
  keepers: readonly Keeper[]
}

export const KEPT: readonly KeeperGroup[] = [
  {
    id: 'kept-agent-files',
    name: 'Agent files',
    line: 'One text for Claude Code and Codex. Codex reads the `AGENTS.md` of the folder it starts in. Claude Code reads the same text through a `CLAUDE.md` beside it that includes it. Gemini is set to read `AGENTS.md` too. Vinaya writes the `AGENTS.md` at the root itself, so the UI rules are named in these four.',
    keepers: [
      {
        name: 'Portal',
        does: 'Sends design work to the design document first, then names the four rule files and the three skills, and says how a helper starts.',
        when: 'Any work on the public site.',
        paths: ['apps/vinaya-portal/AGENTS.md', 'apps/vinaya-portal/CLAUDE.md']
      },
      {
        name: 'Brain',
        does: 'Names the Brain’s own specs, the three rule files and the two library skills.',
        when: 'Any work on the Brain.',
        paths: ['apps/vinaya-brain/AGENTS.md', 'apps/vinaya-brain/CLAUDE.md']
      },
      {
        name: 'UI library',
        does: 'Names the four rule files, the design document and the three skills. A status, a state of a screen and a time are never drawn by hand.',
        when: 'Any change to a component, a helper or a style of the library.',
        paths: ['packages/ui/AGENTS.md', 'packages/ui/CLAUDE.md']
      },
      {
        name: 'CMS package',
        does: 'Names the four rule files for the theme’s renderer and its field map.',
        when: 'Any change to the renderer, or to what writes a declaration.',
        paths: ['packages/cms/AGENTS.md', 'packages/cms/CLAUDE.md']
      }
    ]
  },
  {
    id: 'kept-rules',
    name: 'Rules',
    line: 'Claude Code loads the first three by itself for any file under `apps/vinaya-*`, `packages/ui` or `packages/cms`, and the fourth in every session. For Codex, all four agent files name the first three, and all but the Brain’s name the fourth.',
    keepers: [
      {
        name: 'Components',
        does: 'Components live in the library, on Ariakit, under shadcn’s names and props. App code renders no raw button, link or input. It lists the states, the focus line, the size and the name every control has.',
        when: 'Before writing or editing a component or a page.',
        paths: ['.claude/rules/ui-components.md']
      },
      {
        name: 'Theme tokens',
        does: 'Colours, radii and fonts come only from the theme’s variables. It says which colour is for what, the contrast each pair needs and how to measure it, and where icons come from.',
        when: 'Before writing a colour, a style or an icon.',
        paths: ['.claude/rules/ui-theme-tokens.md']
      },
      {
        name: 'CMS theme',
        does: 'How the theme in the CMS reaches those variables, and why theme work never adds one.',
        when: 'Before any work on a theme.',
        paths: ['.claude/rules/ui-cms-theme.md']
      },
      {
        name: 'Look first',
        does: 'Read the design document, open the live site in dark and in light, reuse a listed pattern, and look at the result rendered.',
        when: 'Before designing, drawing or building anything for the public site.',
        paths: ['.claude/rules/ui-look-first.md']
      }
    ]
  },
  {
    id: 'kept-skills',
    name: 'Skills and the helper',
    line: 'Each skill is written once, under `.agents/skills`, and the agent files name it. Its twin under `.claude/skills` prints the same text for Claude Code.',
    keepers: [
      {
        name: 'Use the library',
        does: 'One table of needs: for each, the library component and the props that carry the design.',
        when: 'Before a hand-written class, a new component or a plugin’s type choices.',
        paths: ['.agents/skills/ui-use-library/SKILL.md', '.claude/skills/ui-use-library/SKILL.md']
      },
      {
        name: 'New component',
        does: 'The steps to add a primitive to the library: its shadcn name, its Ariakit base, the theme’s variables, its place on these pages.',
        when: 'Only when the library has no such control.',
        paths: ['.agents/skills/ui-new-component/SKILL.md', '.claude/skills/ui-new-component/SKILL.md']
      },
      {
        name: 'Design a page',
        does: 'The steps for a page, a section or a drawing, from the live site to a side-by-side look, and the list of what to look at rendered.',
        when: 'Before any design work for the public site.',
        paths: ['.agents/skills/ui-design-page/SKILL.md', '.claude/skills/ui-design-page/SKILL.md']
      },
      {
        name: 'Designer helper',
        does: 'A Claude Code agent definition that starts with the three skills loaded and holds no rule of its own. Any other agent reads the same three, in the order the portal’s agent file gives.',
        when: 'When design work for the public site is handed to a helper.',
        paths: ['.claude/agents/portal-designer.md']
      }
    ]
  },
  {
    id: 'kept-documents',
    name: 'Design documents',
    line: 'Written for a reader who has not seen the site: an agent, or a person with a canvas.',
    keepers: [
      {
        name: 'The look',
        does: 'The look in ten lines, where 3D runs, the materials, and a table of every page pattern with its file.',
        when: 'Read in full before any design work for the public site.',
        paths: ['apps/vinaya-portal/design/DESIGN.md']
      },
      {
        name: 'Process diagram',
        does: 'The parts of the docs’ box-and-arrow diagram and the colour of each stage.',
        when: 'Before changing a diagram in the docs guides.',
        paths: ['apps/vinaya-portal/design/process-components.md']
      },
      {
        name: 'Document bindings',
        does: 'Ties the materials, the showcase, the frame and the main pages to the look’s document: a change to one of them changes the document too.',
        when: 'Checked with every pull request.',
        paths: ['.vinaya/doc-owners']
      }
    ]
  },
  {
    id: 'kept-check',
    name: 'Check',
    line: 'Registered as `atta-labs/ui-rules` in `vinaya.config.json`. It reads the lines a change adds, at every commit, every push and on every pull request.',
    keepers: [
      {
        name: 'UI rules',
        does: 'Refuses palette and absolute colours, colour literals, new CSS variables, other icon packages, raw interactive elements in app code, and arbitrary sizes, tracking, leading, radii and spacing.',
        when: 'Any change under `apps/vinaya-*`, `packages/ui` or `packages/cms`.',
        paths: ['scripts/vinaya-checks/ui-rules.ts']
      },
      {
        name: 'Its baseline',
        does: 'Counts the arbitrary values each file may keep. A count may fall, never rise. It lists no file today.',
        when: 'Read by the check on every run.',
        paths: ['scripts/vinaya-checks/ui-rules.baseline.json', 'scripts/vinaya-checks/ui-rules-baseline.ts']
      },
      {
        name: 'Its own test',
        does: 'Shows the check each forbidden line and each allowed one. It fails when the check lets one through or refuses the other.',
        when: 'Any change to the check.',
        paths: ['scripts/vinaya-checks/ui-rules.test.ts']
      },
      {
        name: 'Registration',
        does: 'The check’s name and the folders it reads, and the two hooks that run every check before a commit and before a push.',
        when: 'Read by every run of the checks.',
        paths: ['vinaya.config.json', '.vinaya/hooks/pre-commit', '.vinaya/hooks/pre-push']
      }
    ]
  },
  {
    id: 'kept-tests',
    name: 'Tests',
    line: 'Each holds one part of the look. CI runs the ones a pull request reaches, and all of them on the main branch.',
    keepers: [
      {
        name: 'One focus look',
        does: 'Fails when a component draws a focus look of its own, or hides the line anywhere but on a popup’s own container.',
        when: 'Any change to the library.',
        paths: ['packages/ui/src/focus.test.ts']
      },
      {
        name: 'Skill table',
        does: 'Fails when the table of needs names a component the library does not export.',
        when: 'A component renamed or removed, or a row added to the table.',
        paths: ['packages/ui/src/skill-table.test.ts']
      },
      {
        name: 'Shared lines',
        does: 'Fails when a row shape loses the rows its items share, or leaves one item over.',
        when: 'Any change to the four shapes for a row.',
        paths: ['packages/ui/src/components/shared-lines.test.tsx']
      },
      {
        name: 'Heading levels',
        does: 'Fails when a card’s title or a page head stops taking the level its place in the page asks for.',
        when: 'Any change to a card or a page head.',
        paths: ['packages/ui/src/components/heading-levels.test.tsx']
      },
      {
        name: 'Type props',
        does: 'Fails when a written size, weight, tracking or line height no longer takes the place of the role’s own.',
        when: 'Any change to `Text` or `Heading`.',
        paths: ['packages/ui/src/components/typography/typography.test.tsx']
      },
      {
        name: 'Status table',
        does: 'Fails when a state has no word, no colour role of the theme or no drawing, or when the table does not hold a state the server sends.',
        when: 'Any change to a status or to the states the server sends.',
        paths: ['packages/ui/src/components/status-mark.test.tsx']
      },
      {
        name: 'Screen states',
        does: 'Fails when empty and failed look or speak alike, or loading does not hold still for reduced motion.',
        when: 'Any change to `StatePanel`.',
        paths: ['packages/ui/src/components/state-panel.test.tsx']
      },
      {
        name: 'Theme renderer',
        does: 'Fails when the renderer writes other CSS for a recorded theme than the CSS recorded.',
        when: 'Any change to the theme’s renderer.',
        paths: ['packages/cms/src/theme.test.ts']
      },
      {
        name: 'Design system pages',
        does: 'Fails on a skipped heading level, an id used twice, a rail that points at no section, a piece with no specimen, or a contrast figure that differs from the one measured by hand. Fails too on an agent file Claude Code would not load, or a UI rule or skill no agent file names.',
        when: 'Any change to these pages, their lists or the agent files.',
        paths: ['apps/vinaya-portal/src/app/design-system/_components/design-system-page.test.tsx']
      },
      {
        name: 'Footer map',
        does: 'Fails when a name in the footer’s map is too long for one line, or two rows open the same address.',
        when: 'Any change to the site’s menus.',
        paths: ['apps/vinaya-portal/src/app/(site)/_components/site-pages.test.ts']
      },
      {
        name: 'Docs links',
        does: 'Fails when a link in a docs page leads to no page, or to a heading that page does not have.',
        when: 'Any change to the docs.',
        paths: ['apps/vinaya-portal/src/app/(site)/docs/_lib/portal-docs.test.ts']
      }
    ]
  }
]
