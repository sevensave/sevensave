import { useEffect, useState } from 'react'
import type { AccountAction, AccountProfile } from '../../../preload/api'

async function avatarImage(file: File) {
  if (file.size > 8_000_000) throw new Error('Выберите картинку меньше 8 МБ.')
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 96
    const side = Math.min(bitmap.width, bitmap.height)
    canvas.getContext('2d')!.drawImage(bitmap, (bitmap.width-side)/2, (bitmap.height-side)/2, side, side, 0, 0, 96, 96)
    return canvas.toDataURL('image/jpeg', 0.6)
  } finally { bitmap.close() }
}

export function AccountPage({ profile, visible, restoring, restoreFailed }: { restoring?: boolean; restoreFailed?: boolean; visible: boolean; profile: AccountProfile | null }) {
  const [mode, setMode] = useState<'login' | 'register' | 'recover'>('login')
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [avatar, setAvatar] = useState<string | null>(null)
  const [recovery, setRecovery] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setName(profile?.name ?? ''); setAvatar(profile?.avatar ?? null) }, [profile?.id, profile?.name, profile?.avatar])
  useEffect(() => {
    if (!visible) { setPassword(''); setCode('') }
  }, [visible])
  useEffect(() => { if (!profile) setRecovery('') }, [profile?.id])
  async function run(action: AccountAction, body: Record<string, unknown>) {
    setBusy(true)
    setMessage('')
    try {
      const newCode = await window.sevensave.account(action, body)
      if (newCode) setRecovery(newCode)
      else if (action === 'logout') setRecovery('')
      setPassword('')
      setCode('')
      if (action === 'river') setMessage('Рейтинг привязан. Закрой Ривер и запусти совместимую версию из библиотеки.')
      if (action === 'profile') setMessage('Профиль сохранён. Игры получат его при следующем запуске.')
    } catch (e) { setMessage(String(e).replace(/^.*?Error: (?:Error: )?/, '')) }
    finally { setBusy(false) }
  }
  if (restoring) return <section hidden={!visible} className="settings account"><h1>Восстанавливаем профиль</h1><p role="status">Если система запросит доступ к связке ключей, подтверди его.</p></section>
  const titles = { login: 'Войти', register: 'Создать аккаунт', recover: 'Восстановить доступ' }
  return <section hidden={!visible} className="settings account"><h1>{profile ? 'Мой профиль' : 'Аккаунт Seven Save'}</h1>
    {busy && <p role="status">Подожди немного. Если система запросит доступ к связке ключей, подтверди его.</p>}
    {restoreFailed && !profile && <p role="status">Не удалось открыть сохранённый сеанс. Разблокируй системное хранилище и перезапусти приложение или войди заново.</p>}
    {profile?.temporary && <p role="status">Не удалось сохранить вход на устройстве. После закрытия лаунчера войди заново.</p>}
    {recovery && <div className="account-code" role="status"><h2>Сохрани код восстановления</h2>
      <p>Он понадобится, если забудешь пароль.</p><code>{recovery}</code><button className="ghost" onClick={() => setRecovery('')}>Я сохранил код</button></div>}
    {!profile ? <form onSubmit={e => { e.preventDefault(); void run(mode, { login, password, code }) }}>
      <label>Логин<input required minLength={3} maxLength={32} pattern="[A-Za-z0-9_]{3,32}" title="Латинские буквы, цифры и подчёркивания" autoComplete="username" value={login} onChange={e => setLogin(e.target.value)} /></label>
      {mode === 'recover' && <label>Код восстановления Seven Save<input required value={code} onChange={e => setCode(e.target.value)} /></label>}
      <label>{mode === 'recover' ? 'Новый пароль' : 'Пароль'}<input required type="password" minLength={8} maxLength={128} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={e => setPassword(e.target.value)} /></label>
      <button className="ghost" disabled={busy}>{titles[mode]}</button>
      <div>{(Object.keys(titles) as (keyof typeof titles)[]).filter(k => k !== mode).map(k =>
        <button type="button" className="ghost" key={k} disabled={busy} onClick={() => {setMode(k); setCode(''); setPassword(''); setMessage('')}}>{titles[k]}</button>)}</div>
    </form> : <>
      <form onSubmit={e => { e.preventDefault(); void run('profile',{name, avatar}) }}>
        <p className="muted">@{profile.login}</p>
        {avatar && <img className="account-avatar" src={avatar} alt="Аватар игрока" />}
        <label>Аватар<input type="file" accept="image/png,image/jpeg,image/webp" onChange={async e => {
          const file = e.target.files?.[0]
          if (file) try { setAvatar(await avatarImage(file)) } catch { setMessage('Не удалось открыть картинку. Выберите PNG, JPEG или WebP до 8 МБ.') }
        }} /></label>
        {avatar && <button type="button" className="ghost" onClick={() => setAvatar(null)}>Убрать аватар</button>}
        <label>Имя в играх<input required maxLength={20} value={name} onChange={e => setName(e.target.value)} /></label>
        <button className="ghost" disabled={busy}>Сохранить профиль</button>
      </form>
      <h2>Аккаунт Ривера</h2>
      {profile.linkedRiver ? <p>Привязан к Seven Save</p> : <form onSubmit={e => {e.preventDefault(); void run('river',{code})}}>
        <p className="muted">В Ривере открой свой профиль и нажми «Показать код». Введи код того аккаунта, рейтинг которого хочешь использовать.</p>
        <label>Код Ривера<input type="password" autoComplete="off" required value={code} onChange={e => setCode(e.target.value)} /></label>
        <button className="ghost" disabled={busy}>Привязать этот аккаунт</button>
      </form>}
      <button className="ghost" disabled={busy} onClick={() => void run('logout',{})}>Выйти</button>
    </>}
    {message && <p role="status">{message}</p>}
  </section>
}
