import { readFileSync } from 'node:fs'

const root = new URL('..', import.meta.url)
const criteria = readFileSync(new URL('docs/acceptance_criteria.md', root), 'utf8')
const report = readFileSync(
  new URL('docs/archive/m5_01_full_ac_regression_report.md', root),
  'utf8',
)
const expected = [...criteria.matchAll(/\*\*(AC-(\d{2}))\b/g)].map((match) => match[1])
if (expected.length !== 58 || new Set(expected).size !== 58) {
  throw new Error(`acceptance criteria AC count invalid: ${expected.length}`)
}
const missing = expected.filter((id) => !new RegExp(`^\\| ${id} \\|`, 'm').test(report))
if (missing.length > 0) {
  throw new Error(`full AC regression report missing AC evidence rows: ${missing.join(', ')}`)
}
console.log(
  `AC traceability check passed: ${expected.length}/58 rows in the full AC regression report`,
)
