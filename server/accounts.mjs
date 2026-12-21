import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'

const derive = promisify(scrypt)
const token = () => randomBytes(32).toString('hex')
const digest = value => createHash('sha256').update(value).digest('hex')
function fail(status, message) { throw Object.assign(new Error(message), { status }) }

export function accountsServer({ file, key, river = 'https://river.wkiseven.me/api/me' }) {
  if (!/^[0-9a-f]{64}$/i.test(key ?? '')) throw new Error('Требуется SEVENSAVE_KEY (32 случайных байта в hex)')
  const encryptionKey = Buffer.from(key, 'hex')
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, login TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, password TEXT NOT NULL,
      recovery TEXT NOT NULL, name TEXT NOT NULL, avatar TEXT, river_id TEXT UNIQUE, river_code TEXT);
    CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, uid TEXT NOT NULL, expires INTEGER NOT NULL);`)
  // Check before accepting logins or rotating any recovery codes.
  try {
    const sample = db.prepare('SELECT river_code FROM users WHERE river_code IS NOT NULL LIMIT 1').get()
    if (sample) open(sample.river_code)
  } catch {
    db.close()
    throw new Error('Не удалось открыть привязки Ривера. Проверьте SEVENSAVE_KEY и резервную копию.')
  }
  const byLogin = db.prepare('SELECT * FROM users WHERE login=?')
  function seal(code) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv)
    const bytes = Buffer.concat([cipher.update(code), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64')
  }
  function open(value) {
    if (!value) return null
    const data = Buffer.from(value, 'base64')
    const cipher = createDecipheriv('aes-256-gcm', encryptionKey, data.subarray(0, 12))
    cipher.setAuthTag(data.subarray(12, 28))
    return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString()
  }
  function profile(user) {
    return { id: user.id, login: user.login, name: user.name, avatar: user.avatar, riverCode: open(user.river_code) }
  }
  function session(user) {
    const value = token()
    db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now())
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(value), user.id, Date.now()+30*86400000)
    return { profile: profile(user), token: value }
  }
  let active = 0
  const attempts = new Map()
  const sweep = setInterval(() => attempts.clear(), 60000).unref()
  const dummySalt = token()
  async function handle(req) {
    if (req.method !== 'POST') fail(405, 'Требуется POST')
    const action = req.url
    if (['/login','/register','/recover'].includes(action)) {
      const ip = req.headers['x-real-ip'] || req.socket.remoteAddress
      const count = (attempts.get(ip) || 0) + 1
      attempts.set(ip, count)
      if (count > 30) fail(429, 'Слишком много попыток. Попробуйте через минуту.')
    }
    let size = 0
    const chunks = []
    for await (const chunk of req) {
      size += chunk.length
      if (size > 16384) fail(413, 'Слишком большой запрос')
      chunks.push(chunk)
    }
    let body
    try { body = JSON.parse(Buffer.concat(chunks).toString()) } catch { fail(400, 'Некорректные данные') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Некорректные данные')
    if (['/login','/register','/recover'].includes(action)) {
      const login = String(body.login ?? '').trim().toLowerCase()
      if (!/^[a-z0-9_]{3,32}$/.test(login)) fail(400, 'Логин должен содержать от 3 до 32 латинских букв, цифр или подчёркиваний.')
      if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 128) fail(400, 'Длина пароля — от 8 до 128 символов.')
      const user = byLogin.get(login)
      if (action === '/login') {
        const hash = await derive(body.password, user?.salt ?? dummySalt, 64)
        if (!user || !timingSafeEqual(hash, Buffer.from(user.password,'hex')) || byLogin.get(login)?.password !== user.password) fail(401, 'Проверьте логин и пароль.')
        return session(byLogin.get(login))
      }
      if (action === '/recover' && (!user || typeof body.code !== 'string' || user.recovery !== digest(body.code.trim()))) fail(401, 'Проверьте логин и код восстановления.')
      const salt = token()
      const password = (await derive(body.password, salt, 64)).toString('hex')
      const recovery = randomBytes(16).toString('hex')
      if (action === '/register') {
        const result = db.prepare('INSERT OR IGNORE INTO users (id,login,salt,password,recovery,name) VALUES (?,?,?,?,?,?)').run(token(), login, salt, password, digest(recovery), login.slice(0,20))
        if (!result.changes) fail(409, 'Логин уже занят.')
      } else {
        db.exec('BEGIN IMMEDIATE')
        try {
          const changed = db.prepare('UPDATE users SET salt=?,password=?,recovery=? WHERE id=? AND recovery=?').run(salt,password,digest(recovery),user.id,user.recovery)
          if (!changed.changes) fail(409, 'Код уже использован.')
          db.prepare('DELETE FROM sessions WHERE uid=?').run(user.id)
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      }
      return { ...session(byLogin.get(login)), recovery }
    }
    const authorization = req.headers.authorization ?? ''
    const hash = digest(authorization.replace(/^Bearer /,''))
    const user = db.prepare('SELECT users.* FROM users JOIN sessions ON uid=id WHERE hash=? AND expires>?').get(hash,Date.now())
    if (!user) fail(401, 'Войдите в Seven Save.')
    if (action === '/logout') { db.prepare('DELETE FROM sessions WHERE hash=?').run(hash); return {} }
    if (action === '/profile') {
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (!name || name.length > 20 || /[\u0000-\u001f]/.test(name)) fail(400, 'Имя должно содержать от 1 до 20 символов.')
      if (body.avatar !== null && (typeof body.avatar !== 'string' || body.avatar.length > 12000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(body.avatar))) fail(400, 'Неподходящая картинка.')
      db.prepare('UPDATE users SET name=?, avatar=? WHERE id=?').run(name,body.avatar,user.id)
    } else if (action === '/river') {
      const code = String(body.code ?? '').toUpperCase().replace(/[\s-]/g,'').replace(/O/g,'0').replace(/[IL]/g,'1')
      if (!/^[0-9A-HJKMNP-TV-Z]{20}$/.test(code)) fail(400,'Введите код Ривера из 20 знаков.')
      const res = await fetch(river,{ method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({secret:code,existing:true}), signal:AbortSignal.timeout(8000), redirect:'error' })
      if (!res.ok) fail(res.status === 404 ? 404 : 502, res.status === 404 ? 'Ривер не нашёл этот аккаунт.' : 'Сервер Ривера недоступен.')
      const me = await res.json()
      if (me.id !== digest('river:'+code).slice(0,24)) fail(502,'Сервер Ривера вернул неожиданный ответ.')
      if (!db.prepare('SELECT 1 FROM sessions WHERE hash=? AND uid=? AND expires>?').get(hash,user.id,Date.now())) fail(401,'Войдите в Seven Save заново.')
      const result = db.prepare('UPDATE OR IGNORE users SET river_id=?,river_code=? WHERE id=? AND (river_id IS NULL OR river_id=?)').run(me.id,seal(code),user.id,me.id)
      if (!result.changes) fail(409,'У одного из аккаунтов уже есть другая привязка.')
    } else if (action !== '/me') fail(404, 'Неизвестный запрос')
    return { profile: profile(byLogin.get(user.login)) }
  }
  const server = createServer(async (req,res) => {
    res.setHeader('Content-Type','application/json')
    res.setHeader('Cache-Control','no-store')
    active++
    try {
      if (active > 12) fail(503,'Сервис занят.')
      res.end(JSON.stringify(await handle(req)))
    } catch (e) {
      res.statusCode = e.status || 500
      res.end(JSON.stringify({error:e.status ? e.message : 'Сервис временно недоступен.'}))
    } finally { active-- }
  })
  server.once('close', () => { clearInterval(sweep); db.close() })
  return server
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const key = process.env.SEVENSAVE_KEY_FILE ? readFileSync(process.env.SEVENSAVE_KEY_FILE,'utf8').trim() : process.env.SEVENSAVE_KEY
  const river = process.env.SEVENSAVE_RIVER_URL || 'https://river.wkiseven.me/api/me'
  if (!['https://river.wkiseven.me/api/me','http://127.0.0.1:8095/api/me'].includes(river)) throw Error('Проверьте адрес Ривера')
  accountsServer({file:process.env.SEVENSAVE_DB || 'accounts.sqlite', key, river})
    .listen(Number(process.env.PORT || 18198),'127.0.0.1')
}
