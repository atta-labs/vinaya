/**
 * Lets Turbopack compile the Log SDK and the harness from their TypeScript sources. Those sources name each other by
 * their built names (`./records.js` for `records.ts`), as a package compiled by `tsc` does, and Turbopack looks for a
 * file of exactly that name. This drops the `.js` from the relative imports and from the harness's own aliases
 * (`@harness/…`), so each one resolves to its source.
 *
 * The harness also loads a few repository scripts on demand, from a path it computes as it runs. No page calls those, and
 * Turbopack cannot follow them, so they are left as they are.
 */
const SOURCE_JS_IMPORT = /(\bfrom\s*|\bimport\s*\(?\s*)(['"])((?:\.{1,2}|@harness)\/[^'"]+)\.js\2/g
const COMPUTED_REQUIRE = /\brequire\((?=join\()/g

module.exports = function typescriptSourcesLoader(source) {
  return source.replace(SOURCE_JS_IMPORT, '$1$2$3$2').replace(COMPUTED_REQUIRE, 'require(/* turbopackIgnore: true */ ')
}
