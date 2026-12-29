import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { BASELINE_FILE, type Baseline, isScanned, parseDiff, scanLine } from './ui-rules'

const PAGE = 'apps/vinaya-portal/src/app/page.tsx'
const LIB = 'packages/ui/src/components/button.tsx'
const rules = (text: string, file = PAGE) => scanLine(file, 1, text).map((f) => f.rule)

describe('forbidden', () => {
  test.each([
    ['<p className="text-green-500">', 'Tailwind palette colour class'],
    ['<p className="hover:bg-zinc-900/40">', 'Tailwind palette colour class'],
    ['<p className="border-amber-200">', 'Tailwind palette colour class'],
    ['<p className="bg-[#1a1610]">', 'arbitrary colour value'],
    ['<p className="text-[oklch(65%_0.17_145)]">', 'arbitrary colour value'],
    ['<p className="border-[rgb(1,2,3)]">', 'arbitrary colour value'],
    ['<p className="text-white">', 'absolute colour class'],
    ['<p className="bg-black/80">', 'absolute colour class'],
    ["<p style={{ color: '#fff' }}>", 'colour literal in a style'],
    ['<p style={{ background: "oklch(1 0 0)" }}>', 'colour literal in a style'],
    ['<path fill="#abc" />', 'colour literal in a style'],
    ['<path stroke="rgba(0,0,0,.5)" />', 'colour literal in a style'],
    ["<p style={{ '--brand': 'x' }}>", 'CSS variable declaration'],
    ['<p className="[--gap:4px]">', 'CSS variable declaration'],
    ["el.style.setProperty('--brand', v)", 'CSS variable declaration'],
    ["import { FaBeer } from 'react-icons/fa'", 'icon package other than lucide-react'],
    ["import { A } from '@heroicons/react/24/solid'", 'icon package other than lucide-react'],
    ["import { A } from '@phosphor-icons/react'", 'icon package other than lucide-react'],
    ["import { A } from '@tabler/icons-react'", 'icon package other than lucide-react'],
    ["import { A } from '@fortawesome/free-solid-svg-icons'", 'icon package other than lucide-react'],
    ["import { A } from '@radix-ui/react-icons'", 'icon package other than lucide-react'],
    ["import { A } from 'iconoir-react'", 'icon package other than lucide-react'],
    ["const A = require('react-icons/md')", 'icon package other than lucide-react'],
    ['<button onClick={f}>', 'raw interactive HTML element outside the component library'],
    ['<a href="/x">', 'raw interactive HTML element outside the component library'],
    ['<input', 'raw interactive HTML element outside the component library'],
    ['<textarea />', 'raw interactive HTML element outside the component library'],
    ['<select>', 'raw interactive HTML element outside the component library'],
    ['<details>', 'raw interactive HTML element outside the component library'],
    ['<dialog open>', 'raw interactive HTML element outside the component library']
  ])('%s', (text, rule) => {
    expect(rules(text)).toContain(rule)
  })

  test('colour literals and variable declarations in a stylesheet', () => {
    const css = 'apps/vinaya-portal/src/app/extra.css'
    expect(rules('a { color: #fff; }', css)).toContain('colour literal in a stylesheet')
    expect(rules('a { color: oklch(1 0 0); }', css)).toContain('colour literal in a stylesheet')
    expect(rules(':root { --brand: red; }', css)).toContain('CSS variable declaration')
  })

  test('a finding carries its file, line and the rule file', () => {
    const [finding] = scanLine(PAGE, 7, '<p className="text-white">')
    expect(finding).toMatchObject({ file: PAGE, line: 7, ruleFile: '.claude/rules/ui-theme-tokens.md' })
    const [raw] = scanLine(PAGE, 3, '<button>')
    expect(raw?.ruleFile).toBe('.claude/rules/ui-components.md')
  })
})

describe('allowed', () => {
  test.each([
    '<p className="bg-primary text-primary-foreground border-border">',
    '<p className="bg-primary/10 text-success border-success/40">',
    '<p className="text-transparent bg-current">',
    '<p className="bg-[var(--header-background)]">',
    '<p style={{ width: `${w}px`, background: `color-mix(in oklch, var(--primary) ${p}%, transparent)` }}>',
    '<p className="rounded-full rounded-none">',
    'const x = "is-blue-team-500"',
    "import { Check } from 'lucide-react'",
    "import { siGithub } from 'simple-icons'",
    "import { ELEMENT_ICONS } from '@/app/(site)/_components/icons/registry'",
    "import { Mark } from './icons/react-icons-like'",
    "import { Mark } from '../marks'",
    "import { NextLink } from '@vinaya/ui'",
    '<Button variant="primary">',
    '<NextLink href="/x">',
    '// text-white is explained here',
    '{/* <button> in a comment */}',
    'const t = a < b && c > d'
  ])('%s', (text) => {
    expect(rules(text)).toEqual([])
  })

  test('raw elements are allowed inside the component library', () => {
    expect(rules('<button type="button">', LIB)).toEqual([])
    expect(rules('<a href="/x">', LIB)).toEqual([])
  })

  test('exempt files hold colour literals and variable declarations', () => {
    for (const file of [
      'packages/ui/src/styles/globals.css',
      'apps/vinaya-portal/src/ui/styles/site.css',
      'packages/ui/src/lib/preview-theme-utils.ts',
      'apps/vinaya-portal/src/app/(site)/_components/hero-canvas/cosmos.js'
    ]) {
      expect(rules(':root { --x: #fff; color: oklch(1 0 0) } text-white', file)).toEqual([])
    }
  })

  test('files outside the web apps and non-code files are not scanned', () => {
    expect(isScanned('apps/cli/src/index.ts')).toBe(false)
    expect(isScanned('apps/vinaya-portal/README.md')).toBe(false)
    expect(isScanned('packages/cms/src/utils/theme-corpus.fixture.json')).toBe(false)
    expect(isScanned('packages/widgets/src/index.ts')).toBe(false)
    expect(isScanned(PAGE)).toBe(true)
    expect(isScanned('apps/vinaya-other/src/x.ts')).toBe(true)
  })
})

describe('a card or a table built by hand', () => {
  const SCREEN = 'packages/ui/src/statistics/answer-page.tsx'
  const CARD = 'card built by hand'
  const TABLE = 'table built by hand'

  test.each([
    ["<div className='rounded-xl border border-border bg-card text-card-foreground'>", CARD],
    ["  'relative grid min-w-0 bg-card px-5 border rounded-lg',", CARD],
    ['<table>', TABLE],
    ['<td className="p-2">', TABLE],
    ["<div role='row'>", TABLE],
    ['<div style={{ gridTemplateColumns: template }}>', TABLE]
  ])('%s is refused in an app and in a screen of the library', (text, rule) => {
    expect(rules(text)).toContain(rule)
    expect(rules(text, SCREEN)).toContain(rule)
    expect(rules(text, 'packages/ui/src/components/card.tsx')).toEqual([])
    expect(rules(text, 'packages/ui/src/statistics/statistics.test.tsx')).toEqual([])
  })

  test.each([
    "<Card className='flex flex-col gap-3 px-5 py-4'>",
    "<Table aria-label='Runs' containerClassName='bg-card'>",
    "<TableRow className='grid grid-cols-2'>",
    "<div className='rounded-xl border border-border'>",
    "<div className='rounded-xl border-t bg-card'>",
    "<div className='grid grid-cols-2 border-b border-border'>"
  ])('%s is allowed', (text) => {
    expect(rules(text)).toEqual([])
  })

  test('its finding names the component to use', () => {
    expect(scanLine(PAGE, 1, '<table>')[0]?.recovery).toContain('`Table`')
  })
})

describe('the shared packages', () => {
  const UI_PACKAGE_FILE = 'packages/ui/src/components/card.tsx'
  const CMS_PACKAGE_FILE = 'packages/cms/src/utils/theme.ts'

  test('both shared package folders are scanned', () => {
    expect(isScanned(UI_PACKAGE_FILE)).toBe(true)
    expect(isScanned('packages/ui/src/styles/extra.css')).toBe(true)
    expect(isScanned(CMS_PACKAGE_FILE)).toBe(true)
  })

  test('a theme violation is reported in either package', () => {
    expect(rules('<p className="text-white">', UI_PACKAGE_FILE)).toContain('absolute colour class')
    expect(rules("<p style={{ color: '#fff' }}>", UI_PACKAGE_FILE)).toContain('colour literal in a style')
    expect(rules('const c = "bg-zinc-900"', CMS_PACKAGE_FILE)).toContain('Tailwind palette colour class')
    expect(rules("el.style.setProperty('--brand', v)", CMS_PACKAGE_FILE)).toContain('CSS variable declaration')
  })

  test('raw interactive elements are the library’s inside the UI package, not the CMS package', () => {
    expect(rules('<button type="button">', UI_PACKAGE_FILE)).toEqual([])
    expect(rules('<a href="/x">', UI_PACKAGE_FILE)).toEqual([])
    expect(rules('<button type="button">', 'packages/cms/src/preview.tsx')).toContain(
      'raw interactive HTML element outside the component library'
    )
  })

  test('the installed verbatim pastes inside the UI package are exempt', () => {
    for (const file of [
      'packages/ui/src/components/table/installed.tsx',
      'packages/ui/src/libraries/retro/installed/button.tsx'
    ]) {
      expect(isScanned(file)).toBe(false)
    }
    expect(isScanned('packages/ui/src/libraries/retro/button.tsx')).toBe(true)
  })

  test('the library lives only in the UI package: an app’s own chrome and pastes are app code', () => {
    expect(rules('<button type="button">', 'apps/vinaya-portal/src/ui/topbar/index.tsx')).toContain(
      'raw interactive HTML element outside the component library'
    )
    expect(isScanned('apps/vinaya-portal/src/ui/components/table/installed.tsx')).toBe(true)
    expect(isScanned('apps/vinaya-portal/src/ui/lib/preview-theme-utils.ts')).toBe(true)
  })
})

describe('diff lines', () => {
  test('numbers added and removed lines including content resembling patch headers', () => {
    const diff = [
      `:100644 100644 be526ce db8d2b1 M\0${PAGE}\0\0diff --git a/${PAGE} b/${PAGE}`,
      `--- a/${PAGE}`,
      `+++ b/${PAGE}`,
      '@@ -3,0 +4,2 @@',
      '+one',
      '+two',
      '@@ -10 +12 @@',
      '--- old',
      '+++ three'
    ].join('\n')
    expect(parseDiff(diff)).toEqual([
      {
        file: PAGE,
        added: [
          { file: PAGE, line: 4, text: 'one' },
          { file: PAGE, line: 5, text: 'two' },
          { file: PAGE, line: 12, text: '++ three' }
        ],
        removed: [{ file: PAGE, line: 10, text: '-- old' }]
      }
    ])
  })
})

describe('the check run against a git branch', () => {
  const root = mkdtempSync(join(tmpdir(), 'ui-rules-test-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  const write = (file: string, body: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), body)
  }
  const run = () =>
    Bun.spawnSync(['bun', join(import.meta.dir, 'ui-rules.ts')], {
      cwd: root,
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', BASE_SHA: 'main' },
      stderr: 'pipe',
      stdout: 'pipe'
    })

  test('reports an added violation, never a pre-existing one', () => {
    git('init', '-q', '-b', 'main')
    git('config', 'user.email', 't@t.t')
    git('config', 'user.name', 't')
    git('config', 'commit.gpgsign', 'false')
    write(PAGE, 'export const a = <p className="text-white">old</p>\n')
    write(BASELINE_FILE, '{"baseline":{}}\n')
    git('add', '.')
    git('commit', '-q', '-m', 'base')
    git('checkout', '-q', '-b', 'feature')

    write(
      PAGE,
      'export const a = <p className="text-white">old</p>\nexport const b = <p className="text-foreground">ok</p>\n'
    )
    git('commit', '-qam', 'clean change')
    const clean = run()
    expect(clean.exitCode).toBe(0)

    write(
      PAGE,
      'export const a = <p className="text-white">old</p>\nexport const b = <p className="text-foreground">ok</p>\nexport const c = <p className="bg-zinc-900">bad</p>\n'
    )
    git('commit', '-qam', 'bad change')
    const bad = run()
    expect(bad.exitCode).toBe(1)
    const findings = bad.stderr
      .toString()
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      check: 'atta-labs/ui-rules',
      file: PAGE,
      line: 3,
      schema: 1,
      severity: 'error'
    })
    expect(findings[0].message).toContain('Tailwind palette colour class')

    write(PAGE, 'export const a = <p className="text-foreground">ok</p>\n')
    git('commit', '-qam', 'remove legacy violations')
    expect(run().exitCode).toBe(0)
  })

  test('reports added violations in both shared package folders', () => {
    const uiFile = 'packages/ui/src/components/card.tsx'
    const cmsFile = 'packages/cms/src/utils/theme.ts'
    git('checkout', '-q', '-b', 'shared-packages', 'main')
    write(uiFile, 'export const a = <p className="text-white">bad</p>\n')
    write(cmsFile, "export const b = 'bg-zinc-900'\n")
    git('add', '.')
    git('commit', '-qm', 'shared package change')
    const bad = run()
    expect(bad.exitCode).toBe(1)
    const files = bad.stderr
      .toString()
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l).file)
      .sort()
    expect(files).toEqual([cmsFile, uiFile])
  })
})

describe('arbitrary values and the baseline ratchet', () => {
  const FONT = 'arbitrary font size'
  const fixture = (classes: string) => `  <Text className="${classes}" />\n`
  const debt = fixture('text-[13px]')
  const clean = fixture('grid gap-4')
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ui-rules-baseline-'))
    git('init', '-q', '-b', 'main')
    git('config', 'user.email', 't@t.t')
    git('config', 'user.name', 't')
    git('config', 'commit.gpgsign', 'false')
    baseline({})
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  function git(...args: string[]): Buffer {
    return execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  }
  function write(file: string, text: string): void {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  function baseline(counts: Baseline): void {
    write(BASELINE_FILE, JSON.stringify({ baseline: counts }))
  }
  function start(text: string, count = 0, file = PAGE): void {
    write(file, text)
    if (count) baseline({ [file]: { [FONT]: count } })
    git('add', '.')
    git('commit', '-qm', 'base')
    git('checkout', '-qb', 'feature')
  }
  function run(script = 'ui-rules.ts') {
    return Bun.spawnSync(['bun', join(import.meta.dir, script)], {
      cwd: root,
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', BASE_SHA: 'main' },
      stderr: 'pipe',
      stdout: 'pipe'
    })
  }
  function findings(result: ReturnType<typeof run>) {
    return result.stderr
      .toString()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  }

  function installRegisteredCheck(): void {
    const config = JSON.parse(readFileSync(join(import.meta.dir, '../../vinaya.config.json'), 'utf8'))
    const name = 'atta-labs/ui-rules'
    write('vinaya.config.json', JSON.stringify({ checks: { [name]: config.checks[name] } }))
    const script = 'scripts/vinaya-checks/ui-rules.ts'
    write(script, readFileSync(join(import.meta.dir, 'ui-rules.ts'), 'utf8'))
    chmodSync(join(root, script), 0o755)
  }

  function runRegisteredCheck() {
    return Bun.spawnSync(
      [
        'bun',
        join(import.meta.dir, '../../harness/processes/vinaya-strict/checks/check.ts'),
        'atta-labs/ui-rules',
        '--diff-only'
      ],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: process.env.HOME ?? '',
          TMPDIR: tmpdir(),
          VINAYA_RUNTIME_DIR: join(root, 'runtime'),
          BASE_SHA: 'main'
        },
        stderr: 'pipe',
        stdout: 'pipe'
      }
    )
  }

  test.each([
    PAGE,
    'packages/ui/src/features/example.tsx',
    'packages/cms/src/Résumé draft.tsx',
    'packages/cms/src/Two\nlines.tsx'
  ])(
    'a committed deletion of %s alone triggers the registered check',
    (file) => {
      installRegisteredCheck()
      git('config', 'core.quotePath', 'true')
      start(debt, 1, file)
      git('rm', file)
      git('commit', '-qm', 'delete UI source')
      const result = runRegisteredCheck()
      expect(result.stdout.toString()).toContain('arbitrary font size: 0 occurrences in the file, 1 in the baseline')
      expect(result.exitCode).toBe(1)
    },
    20_000
  )

  test('a baseline-only change triggers the registered check and cannot increase or erase debt', () => {
    installRegisteredCheck()
    start(debt, 1)
    baseline({ [PAGE]: { [FONT]: 2 } })
    git('commit', '-qam', 'change baseline only')
    const increased = runRegisteredCheck()
    expect(increased.stdout.toString()).toContain('the baseline count increased from 1 to 2')
    expect(increased.exitCode).toBe(1)
    baseline({})
    git('commit', '-qam', 'clear baseline only')
    const decreased = runRegisteredCheck()
    expect(decreased.stdout.toString()).toContain('1 occurrences in the file, 0 in the baseline')
    expect(decreased.exitCode).toBe(1)
  }, 20_000)

  test('a rename out of UI scope still triggers the check for the source path', () => {
    installRegisteredCheck()
    start(debt, 1)
    git('mv', PAGE, 'archived-page.tsx')
    git('commit', '-qm', 'move UI source out of scope')
    const result = runRegisteredCheck()
    expect(result.stdout.toString()).toContain('arbitrary font size: 0 occurrences in the file, 1 in the baseline')
    expect(result.exitCode).toBe(1)
  }, 20_000)

  test.each([
    ['text-[13px] text-[0.8125rem] sm:text-[2.6cqw]/tight', 'text-sm', FONT, '<Text size=', 3],
    ['hover:tracking-[.04em]', 'tracking-tight', 'arbitrary tracking', '<Text tracking=', 1],
    ['leading-[1.25]', 'leading-snug', 'arbitrary leading', '<Text leading=', 1],
    ['rounded-[6px] rounded-tl-[var(--radius)]', 'rounded-md', 'arbitrary radius', 'rounded-md', 2],
    ['p-[13px] p-[13PX] p-[1e1px] gap-[0.4rem] -mt-[.5em] space-x-[2px]', 'p-3 gap-2', 'arbitrary spacing', 'gap-2', 6]
  ])('flags %s with a concrete recovery prompt', (forbidden, allowed, rule, recovery, count) => {
    start(clean)
    write(PAGE, fixture(forbidden))
    const bad = run()
    expect(bad.exitCode).toBe(1)
    const matches = findings(bad).filter((f) => f.line === 1)
    expect(matches).toHaveLength(count)
    for (const match of matches) {
      expect(match.message).toContain(rule)
      expect(match.agent_recovery_prompt).toContain(recovery)
    }
    write(PAGE, fixture(allowed))
    expect(run().exitCode).toBe(0)
  })

  test('allows layout, semantic text, shared variants and comments', () => {
    start(clean)
    write(
      PAGE,
      `<Text variant='eyebrow' size='2xs'/>\n// text-[2rem]\n` +
        fixture(
          'grid gap-4 w-full w-[calc(100%-1rem)] grid-cols-[1fr_2fr] top-[2px] p-[var(--spacing)] gap-[calc(2*1rem)] text-[var(--foreground)]'
        )
    )
    write(LIB, fixture('text-[2rem] tracking-[.05em] leading-[1.5] rounded-[4px] space-y-[1px]'))
    write(
      'packages/ui/src/styles/extra.css',
      '@apply text-[2rem] tracking-[.05em] leading-[1.5] rounded-[4px] space-y-[1px];\n'
    )
    git('add', '.')
    expect(run().exitCode).toBe(0)
  })

  test('a swapped font size fails even when the per-rule count matches', () => {
    start(debt, 1)
    write(PAGE, fixture('text-[14px]'))
    const bad = run()
    expect(bad.exitCode).toBe(1)
    expect(findings(bad)).toEqual([
      expect.objectContaining({ file: PAGE, line: 1, message: expect.stringContaining('text-[14px]') })
    ])
  })

  test('Git binary diff attributes do not hide changes to source utility classes', () => {
    write('.gitattributes', '*.tsx -diff\n')
    start(debt, 1)
    write(PAGE, fixture('text-[14px]'))
    const bad = run()
    expect(bad.exitCode).toBe(1)
    expect(findings(bad)).toEqual([
      expect.objectContaining({ file: PAGE, line: 1, message: expect.stringContaining('text-[14px]') })
    ])
  })

  test.each(['.site', '/* example text-[42px] */ .site', '*'])(
    'app stylesheet selector %s is scanned while the legacy stylesheet exemption still applies',
    (selector) => {
      const stylesheet = 'apps/vinaya-portal/src/ui/styles/site.css'
      start('.site { color: #fff; }\n', 0, stylesheet)
      write(stylesheet, `${selector} { color: #abc; @apply text-[13px] gap-[0.4rem]; }\n`)
      const bad = run()
      expect(bad.exitCode).toBe(1)
      expect(findings(bad).filter((finding) => finding.line === 1)).toEqual([
        expect.objectContaining({ file: stylesheet, message: expect.stringContaining('arbitrary font size') }),
        expect.objectContaining({ file: stylesheet, message: expect.stringContaining('arbitrary spacing') })
      ])
      expect(findings(bad).filter((finding) => finding.line === undefined)).toHaveLength(2)
      write(stylesheet, `${selector} { color: #abc; @apply text-sm gap-2; }\n`)
      expect(run().exitCode).toBe(0)
    }
  )

  test('a large portal media addition does not enter the text patch', () => {
    start(clean)
    const media = 'apps/vinaya-portal/public/clips/large.mp4'
    write(media, '')
    truncateSync(join(root, media), 65 * 1024 * 1024)
    git('add', media)
    expect(run().exitCode).toBe(0)
  }, 20_000)

  test('utilities after a closed JSX comment are reported and counted', () => {
    start(clean)
    write(PAGE, '{/* Card label text-[42px] */}<Text className="text-[13px] gap-[0.4rem]" />\n')
    const bad = run()
    expect(bad.exitCode).toBe(1)
    expect(findings(bad)).toEqual([
      expect.objectContaining({ file: PAGE, line: 1, message: expect.stringContaining('text-[13px]') }),
      expect.objectContaining({ file: PAGE, line: 1, message: expect.stringContaining('gap-[0.4rem]') }),
      expect.objectContaining({
        file: PAGE,
        message: 'arbitrary font size: 1 occurrences in the file, 0 in the baseline.'
      }),
      expect.objectContaining({
        file: PAGE,
        message: 'arbitrary spacing: 1 occurrences in the file, 0 in the baseline.'
      })
    ])
  })

  test.each([0x2028, 0x2029])('keeps Unicode separator %d inside one Git patch section', (separator) => {
    start(clean)
    const line = `const template = \`${String.fromCodePoint(separator)}diff --git literal\``
    write(PAGE, `${clean}${line}\n`)
    const records = parseDiff(git('diff', '--raw', '-z', '-U0', '--patch', 'main').toString())
    expect(records).toEqual([{ file: PAGE, added: [{ file: PAGE, line: 2, text: line }], removed: [] }])
  })

  test('baseline regeneration refuses a symlink and preserves its target', () => {
    start(debt, 1)
    const target = join(root, 'baseline-target.json')
    write('baseline-target.json', 'keep this file\n')
    rmSync(join(root, BASELINE_FILE))
    symlinkSync(target, join(root, BASELINE_FILE))
    expect(run('ui-rules-baseline.ts').exitCode).toBe(1)
    expect(readFileSync(target, 'utf8')).toBe('keep this file\n')
  })

  test('the initial baseline must match the full tracked tree', () => {
    rmSync(join(root, BASELINE_FILE))
    start(debt)
    baseline({})
    const incomplete = run()
    expect(incomplete.exitCode).toBe(1)
    expect(findings(incomplete)[0].message).toContain('1 occurrences in the file, 0 in the baseline')
    expect(run('ui-rules-baseline.ts').exitCode).toBe(0)
    expect(run().exitCode).toBe(0)
  })

  test('moving one identical line within the file passes, adding a second copy fails', () => {
    const paragraph = clean.repeat(6)
    start(debt + paragraph, 1)
    write(PAGE, paragraph + debt)
    const [{ added, removed }] = parseDiff(git('diff', '--raw', '-z', '-U0', '--patch', 'main').toString())
    expect(added).toContainEqual({ file: PAGE, line: 7, text: debt.trimEnd() })
    expect(removed).toContainEqual({ file: PAGE, line: 1, text: debt.trimEnd() })
    expect(run().exitCode).toBe(0)
    write(PAGE, paragraph + debt + debt)
    const bad = run()
    expect(bad.exitCode).toBe(1)
    expect(findings(bad)).toEqual([
      expect.objectContaining({ file: PAGE, line: 8 }),
      expect.objectContaining({
        file: PAGE,
        message: expect.stringContaining('2 occurrences in the file, 1 in the baseline')
      })
    ])
  })

  test('an edit above a violation keeps its count valid', () => {
    start(clean + debt, 1)
    write(PAGE, clean + clean + debt)
    expect(run().exitCode).toBe(0)
  })

  test('a removal in one file cannot pay for an identical added line in another file', () => {
    const otherFile = 'packages/ui/src/features/example.tsx'
    write(otherFile, clean)
    start(debt, 1)
    write(PAGE, clean)
    write(otherFile, clean + debt)
    baseline({ [otherFile]: { [FONT]: 1 } })
    const bad = run()
    expect(bad.exitCode).toBe(1)
    expect(findings(bad)).toEqual([
      expect.objectContaining({ file: otherFile, line: 2 }),
      expect.objectContaining({ file: otherFile, message: expect.stringContaining('baseline count increased') })
    ])
  })

  test('removing a violation requires lowering the baseline', () => {
    start(debt, 1)
    write(PAGE, clean)
    const stale = run()
    expect(stale.exitCode).toBe(1)
    expect(findings(stale)[0].message).toContain('0 occurrences in the file, 1 in the baseline')
    expect(run('ui-rules-baseline.ts').exitCode).toBe(0)
    expect(readFileSync(join(root, BASELINE_FILE), 'utf8')).toBe('{\n  "baseline": {}\n}\n')
    expect(run().exitCode).toBe(0)
  })

  test('deleting a file requires removing its baseline row', () => {
    const file = 'packages/cms/src/Résumé draft.tsx'
    start(debt, 1, file)
    git('rm', file)
    expect(findings(run())[0]).toMatchObject({ file, message: expect.stringContaining('0 occurrences') })
    baseline({})
    expect(run().exitCode).toBe(0)
  })

  test('renaming a file requires cleaning debt instead of migrating its allowance', () => {
    const newFile = 'apps/vinaya-portal/src/app/renamed.tsx'
    start(debt + clean, 1)
    git('mv', PAGE, newFile)
    expect(findings(run())).toContainEqual(
      expect.objectContaining({ file: PAGE, message: expect.stringContaining('0 occurrences') })
    )
    baseline({ [newFile]: { [FONT]: 1 } })
    const moved = run()
    expect(moved.exitCode).toBe(1)
    expect(findings(moved)).toEqual([
      expect.objectContaining({ file: newFile, line: 1 }),
      expect.objectContaining({ file: newFile, message: expect.stringContaining('baseline count increased') })
    ])
    write(newFile, clean)
    baseline({})
    expect(run().exitCode).toBe(0)
  })

  test('a pure rename does not recheck existing legacy violations', () => {
    start(fixture('text-white'))
    git('mv', PAGE, 'apps/vinaya-portal/src/app/renamed.tsx')
    expect(run().exitCode).toBe(0)
  })

  test('a regular file replaced by a symlink has no remaining debt', () => {
    start(debt, 1)
    rmSync(join(root, PAGE))
    symlinkSync('target.tsx', join(root, PAGE))
    expect(findings(run())).toEqual([
      expect.objectContaining({ file: PAGE, message: expect.stringContaining('0 occurrences') })
    ])
    baseline({})
    expect(run().exitCode).toBe(0)
  })

  test('regeneration counts only tracked, in-scope debt and produces stable JSON', () => {
    start(debt + fixture('p-[13px] p-[14px]'), 1)
    write(LIB, fixture('text-[4px]'))
    git('add', LIB)
    write('packages/cms/src/untracked.tsx', debt)
    expect(run('ui-rules-baseline.ts').exitCode).toBe(0)
    const data = readFileSync(join(root, BASELINE_FILE), 'utf8')
    expect(data).toBe(`${JSON.stringify({ baseline: { [PAGE]: { [FONT]: 1, 'arbitrary spacing': 2 } } }, null, 2)}\n`)
    expect(run('ui-rules-baseline.ts').exitCode).toBe(0)
    expect(readFileSync(join(root, BASELINE_FILE), 'utf8')).toBe(data)
  })

  test('an invalid baseline fails with a structured finding', () => {
    start(clean)
    write(PAGE, clean + clean)
    baseline({ [PAGE]: { [FONT]: -1 } })
    const bad = run()
    expect(bad.exitCode).toBe(1)
    expect(findings(bad)).toEqual([
      expect.objectContaining({ check: 'atta-labs/ui-rules', message: expect.stringContaining(BASELINE_FILE) })
    ])
  })
})
