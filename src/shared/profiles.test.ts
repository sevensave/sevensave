import { describe, expect, it } from 'vitest'
import { acceptsProfile } from './profiles'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CatalogSchema } from './catalog'

const { games } = CatalogSchema.parse(JSON.parse(readFileSync(join(import.meta.dirname, '../../catalog/catalog.json'), 'utf8')))
const river = games.find(g => g.id === 'river')!
describe('совместимость с аккаунтами', () => {
  it('проверяет установленную версию, источник и приложение', () => {
    for (const v of ['1.8.3','1.8.4','bad','1.9.0-beta']) expect(acceptsProfile(river,v)).toBe(false)
    expect(acceptsProfile(river,'1.8.5')).toBe(true)
    expect(acceptsProfile({ ...river, repo: 'another/river' },'1.8.5')).toBe(false)
    expect(acceptsProfile({ ...river, executable: { ...river.executable, mac: 'Other.app' } },'1.8.5')).toBe(false)
  })
  it('остальные игры запускаются без данных пользователя', () => {
    for (const g of games) expect(acceptsProfile(g,'9.0.0')).toBe(['river','chess'].includes(g.id))
    expect(acceptsProfile(games.find(g => g.id === 'chess')!,'0.1.0')).toBe(true)
  })
})
