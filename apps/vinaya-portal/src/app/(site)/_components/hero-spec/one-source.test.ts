import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { describe, expect, it } from 'bun:test'
import ts from 'typescript'

/* What the heroes share has one home each: the hexagon, its metal, its fire and what it stands in, this folder; the
   material a visitor picked, packages/ui/src/lib/material.ts. This keeps a second copy from growing in a hero, its `.js`
   scenes included. It reads the code's own names and texts, never its comments, and sees three things: a name of this
   folder made again elsewhere, a hexagon's outline written out again, and the picked material read past its reader. It does
   not see a copy under another name with its corners worked out another way, or a shared number typed again. It follows
   the imports of the pages listed here, those a scene makes later too: a file that none of them reaches is not read until
   one does, nor is a new page until it is listed. */

const SITE = join(import.meta.dir, '../..')
const HEROES = [
  '_components/hero-canvas',
  '_components/hero-factory',
  '_components/hero-spec',
  '_components/hero-tiles',
  'harness',
  'brain'
]
const SPEC = '_components/hero-spec/'

/** the file an import means, from the site's folder; none for a package's or for one that is no code */
const fileOf = (from: string, name: string) => {
  const at = name.startsWith('@/') ? join(SITE, '../..', name.slice(2)) : join(SITE, dirname(from), name)
  if (!/^(\.|@\/)/.test(name)) return undefined
  const found = ['', '.ts', '.tsx', '.js', '/index.ts', '/index.tsx'].map((end) => at + end)
  const file = found.find((path) => /\.(tsx?|js)$/.test(path) && existsSync(path))
  return file && relative(SITE, file)
}
const reached = new Map<string, ReturnType<typeof parse>>()
const follow = (file: string) => {
  if (reached.has(file)) return
  const source = parse(
    file,
    readFileSync(join(SITE, file), 'utf8'),
    file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.TSX
  )
  reached.set(file, source)
  for (const name of source.imports) {
    const next = fileOf(file, name)
    if (next) follow(next)
  }
}
const PAGES = [
  '',
  'harness/',
  'harness/dev-review-loop/',
  'harness/engine/',
  'harness/plan-review-loop/',
  'brain/',
  'brain/findings/',
  'brain/mission-control/',
  'brain/proposals/',
  'brain/statistics/',
  'factory/'
]
for (const page of PAGES) follow(`${page}page.tsx`)
const sources = [...reached.values()].filter(({ file }) => HEROES.some((folder) => file.startsWith(`${folder}/`)))

/** a file's own top-level names, its texts and numbers, what it imports, and whether it reads `dataset.material` */
function parse(file: string, code: string, kind = ts.ScriptKind.TSX) {
  const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind)
  const names: string[] = []
  const texts: string[] = []
  const imports: string[] = []
  let readsMark = false
  for (const line of tree.statements) {
    const from = ts.isImportDeclaration(line) || ts.isExportDeclaration(line) ? line.moduleSpecifier : undefined
    if (from && ts.isStringLiteral(from)) imports.push(from.text)
    if (ts.isFunctionDeclaration(line) && line.name) names.push(line.name.text)
    if (ts.isVariableStatement(line)) names.push(...line.declarationList.declarations.map(({ name }) => name.getText()))
  }
  const visit = (node: ts.Node) => {
    if (ts.isLiteralExpression(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node))
      texts.push(node.text)
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [from] = node.arguments
      if (from && ts.isStringLiteralLike(from)) imports.push(from.text)
    }
    if (ts.isJsxText(node)) texts.push(node.text)
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'material' &&
      /\bdataset$/.test(node.expression.getText())
    )
      readsMark = true
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return { file, names, texts, imports, readsMark }
}

const HOME = sources.filter(({ file }) => file.startsWith(SPEC))
const OTHERS = sources.filter(({ file }) => !file.startsWith(SPEC))
const outlined = ({ texts }: { texts: string[] }) =>
  texts.some((text) => /0?\.5773\d*/.test(text) || /polygon\(50%[ _]0%?,[ _]?100%[ _]25%/.test(text))
const pastTheReader = ({ texts, readsMark }: { texts: string[]; readsMark: boolean }) =>
  readsMark || texts.some((text) => /data-material|vinaya-material/.test(text))
const filesWhere = (test: (source: (typeof sources)[number]) => boolean) =>
  OTHERS.filter(test)
    .map(({ file }) => file)
    .sort()

describe('what the heroes share', () => {
  it('is looked for in every scene, those a page loads later too', () => {
    expect([...reached.keys()]).toEqual(
      expect.arrayContaining([
        '_components/hero-canvas/hero-scene.js',
        '_components/hero-canvas/factory-scene.js',
        '_components/hero-canvas/sky-scene.js',
        '_components/hero-factory/deploy-scene.js',
        '_components/hero-tiles/tiles-scene.js',
        '_components/hero-tiles/tiles-backdrop.js'
      ])
    )
  })

  it('is made in one place: none of its names is made again in a hero', () => {
    /* the names that mean nothing else; `FIRE` or `FLOW` is a fair name for something of a file's own */
    const shared = [
      'hexagonPath',
      'outside',
      'TALL',
      'CORNER',
      'COLORS',
      'LIGHT_FROM',
      'MACHINE',
      'METAL',
      'OWN',
      'gathered'
    ]
    expect(HOME.flatMap(({ names }) => names)).toEqual(expect.arrayContaining(shared))
    expect(filesWhere(({ names }) => names.some((name) => shared.includes(name)))).toEqual([])
  })

  it('is one hexagon, whose outline no hero writes out', () => {
    /* these two do: a shader that works out how far round the hexagon a pixel is, and the portal's own opening. Never add one */
    expect(filesWhere(outlined)).toEqual([
      '_components/hero-canvas/factory-hexagon.js',
      '_components/hero-canvas/portal-dive.js'
    ])
  })

  it("reads the picked material through the library's reader alone", () => {
    /* this one gives the older 3D harness finishes of its own. Never add one */
    expect(filesWhere(pastTheReader)).toEqual(['_components/hero-canvas/harness-metal.js'])
  })

  it('is what both drawings of the machine are made from', () => {
    const readers = OTHERS.filter(({ imports }) => imports.some((from) => from.endsWith('hero-spec/metal'))).map(
      ({ file }) => relative('_components', file)
    )
    expect(readers).toEqual(
      expect.arrayContaining([
        'hero-canvas/factory-hexagon.js',
        'hero-canvas/factory-scene.js',
        'hero-tiles/tiles-scene.js'
      ])
    )
  })

  it('would see a copy', () => {
    const copy = parse(
      'copy.js',
      'const METAL = {}\nconst glsl = `k = vec3(-0.866, 0.5, 0.57735);`\nroot.dataset.material'
    )
    expect(copy.names).toContain('METAL')
    expect(outlined(copy)).toBe(true)
    expect(pastTheReader(copy)).toBe(true)
    expect(outlined(parse('fine.js', '// 0.57735 in a comment\nconst a = 1'))).toBe(false)
  })
})
