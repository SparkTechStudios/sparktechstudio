// zod before 4.6.6 lists a fault for every item of an oversized list, even one with a set maximum, until memory runs out
// (GHSA-mrhx-c7xc-m3w5). Nothing here names zod: it comes in through `ai` and the lint rules, so package-lock.json decides.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const SAFE = [4, 6, 6]

test('every installed copy of zod has the memory fix', () => {
  const { packages } = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))
  const copies = Object.entries(packages).filter(([path]) => path.endsWith('node_modules/zod'))
  assert.ok(copies.length > 0, 'zod is no longer installed: this test can go')
  for (const [path, { version }] of copies) {
    const have = version.split(/[.-]/).map(Number)
    const at = SAFE.findIndex((n, i) => have[i] !== n)
    assert.ok(at === -1 || have[at] > SAFE[at], `${path} is ${version}, older than ${SAFE.join('.')}`)
  }
})
