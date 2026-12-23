/**
 * Lets Turbopack compile the Log SDK from its TypeScript sources. Those sources name each other by their built names
 * (`./records.js` for `records.ts`), as a package compiled by `tsc` does, and Turbopack looks for a file of exactly
 * that name. This drops the `.js` from the relative imports, so each one resolves to its source.
 */
const RELATIVE_JS_IMPORT = /(\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\.js\2/g

module.exports = function typescriptSourcesLoader(source) {
  return source.replace(RELATIVE_JS_IMPORT, '$1$2$3$2')
}
