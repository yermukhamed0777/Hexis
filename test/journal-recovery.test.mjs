import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const guestSrc = readFileSync(resolve(root, 'src/lib/guestJournal.ts'), 'utf8')
assert.match(guestSrc, /try\s*\{\s*localStorage\.setItem\(key,\s*claimed\)\s*\}\s*catch\s*\{\s*return null\s*\}/, 'claimGuestJournal must guard setItem')
assert.match(guestSrc, /localStorage\.removeItem\(key\)/, 'claimGuestJournal.finish must release guest slot')

const remSrc = readFileSync(resolve(root, 'src/hooks/useReminder.ts'), 'utf8')
assert.match(remSrc, /let active = true/, 'useReminder must track mount state')
assert.match(remSrc, /active = false/, 'useReminder cleanup must clear active flag')
assert.match(remSrc, /navigator\.locks\.request\(sentKey,\s*check\)/, 'useReminder must deduplicate across tabs via navigator.locks')

const trackSrc = readFileSync(resolve(root, 'src/lib/tracking.ts'), 'utf8')
const colorBlock = trackSrc.match(/export const colors = \{([\s\S]*?)\}/)?.[1] ?? ''
const colorIds = [...colorBlock.matchAll(/^\s*([a-z]+):/gm)].map((m) => m[1])
assert.equal(colorIds.length, 16, 'main migrated palette must have 16 colors')
for (const legacy of ['iris', 'aqua', 'mint', 'amber', 'rose']) {
  assert.ok(colorIds.includes(legacy), 'legacy color ' + legacy + ' must remain supported')
}

const migSrc = readFileSync(resolve(root, 'supabase/migrations/20261121175928_expand_habit_accent_palette.sql'), 'utf8')
for (const c of colorIds) {
  assert.ok(migSrc.includes("'" + c + "'"), 'migration must allow color ' + c)
}

const jiSrc = readFileSync(resolve(root, 'src/lib/journalImport.ts'), 'utf8')
for (const exp of ['export const isRecord', 'export const dayKey', 'export function validPeriod', 'export function validHabit', 'export function validLog']) {
  assert.ok(jiSrc.includes(exp), 'journalImport must export ' + exp)
}
console.log('journal-recovery regression suite: 5/5 PASS')
