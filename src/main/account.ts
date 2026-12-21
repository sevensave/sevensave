import { acceptsProfile } from '../shared/profiles'
import type { Game } from '../shared/catalog'
import { app, safeStorage } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { AccountProfile, AccountAction } from '../preload/api'

type PrivateProfile = Omit<AccountProfile, 'linkedRiver'> & { riverCode: string | null }
type Session = { token: string; profile: PrivateProfile }
type Reply = { token?: string; profile?: PrivateProfile; recovery?: string; error?: string }

export class Account {
  restoreFailed = false
  private session: Session | null = null
  private busy = false
  private temporary = false
  private get path() { return join(app.getPath('userData'), 'account.bin') }
  get profile(): AccountProfile | null {
    if (!this.session) return null
    const { id, login, name, avatar, riverCode } = this.session.profile
    return { id, login, name, avatar, temporary: this.temporary, linkedRiver: !!riverCode }
  }
  gameEnv(game: Game, version: string): NodeJS.ProcessEnv {
    if (!this.session || !acceptsProfile(game, version)) return {}
    const { id, name, avatar, riverCode } = this.session.profile
    const env: NodeJS.ProcessEnv = { SEVENSAVE_PROFILE: JSON.stringify({ id, name, avatar }) }
    if (game.id === 'river' && riverCode) env.SEVENSAVE_RIVER_CODE = riverCode
    return env
  }
  private async withTimeout<T>(pending: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([pending, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Системное хранилище не ответило')), 45000)
      })])
    } finally { clearTimeout(timer) }
  }
  async init() {
    try {
      const bytes = await fs.readFile(this.path)
      const data = await this.withTimeout(safeStorage.decryptStringAsync(bytes))
      const stored: Session = JSON.parse(data.result)
      if (!stored?.profile?.id || !stored.token) return
      this.session = stored
    } catch (error) {
      this.restoreFailed = (error as NodeJS.ErrnoException).code !== 'ENOENT'
      return
    }
    try { await this.run('me', {}) } catch { /* Офлайн используем последний профиль. */ }
  }
  async run(action: AccountAction, body: Record<string, unknown>) {
    if (this.busy) throw new Error('Дождитесь завершения запроса.')
    this.busy = true
    try {
      const base = process.env.SEVENSAVE_ACCOUNTS_URL || 'https://river.wkiseven.me/sevensave/'
      const url = new URL(action, base.endsWith('/') ? base : base + '/')
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) throw new Error('Требуется HTTPS.')
      if (!['register','login','recover','logout','me','profile','river'].includes(action)) throw new Error('Неизвестное действие.')
      const res = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(action === 'me' ? 2500 : 10000),
        headers: { 'content-type': 'application/json', ...(this.session ? { authorization: 'Bearer ' + this.session.token } : {}) }, body: JSON.stringify(body) })
      if (res.status === 401 && ['me','profile','river','logout'].includes(action)) await this.clear()
      const data = await res.json() as Reply
      if (!res.ok) throw new Error(data.error || 'Сервис аккаунтов недоступен.')
      if (action === 'logout') await this.clear()
      else if (data.profile) {
        const token = data.token ?? this.session?.token
        if (!token) throw new Error('Сервис не вернул сеанс.')
        this.restoreFailed = false
        const session = { profile: data.profile, token }
        try {
          if (action === 'me' && !this.temporary && JSON.stringify(this.session) === JSON.stringify(session)) return null
          const encrypted = await this.withTimeout(safeStorage.encryptStringAsync(JSON.stringify(session)))
          await fs.writeFile(this.path + '.tmp', encrypted, { mode: 0o600 })
          await fs.rename(this.path + '.tmp', this.path)
        } catch {
          // A successful registration/recovery must still deliver its one-time code.
          await fs.rm(this.path + '.tmp', { force: true }).catch(() => {})
          await fs.rm(this.path, { force: true }).catch(() => {})
          this.session = session
          this.temporary = true
          return data.recovery ?? null
        }
        this.temporary = false
        this.session = session
      }
      return data.recovery ?? null
    } catch (err) {
      if (action === 'logout') { await this.clear(); return null }
      if (err instanceof SyntaxError || err instanceof TypeError) throw new Error('Не удалось связаться с сервисом аккаунтов.')
      throw err
    } finally { this.busy = false }
  }
  private async clear() {
    this.session = null
    this.temporary = false
    await fs.rm(this.path, { force: true })
  }
}
