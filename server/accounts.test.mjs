import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accountsServer } from './accounts.mjs'

async function listen(server) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  return 'http://127.0.0.1:' + server.address().port
}
const close = server => new Promise(resolve => server.close(resolve))

test('вход с другого устройства, сохранение привязки, конфликт и восстановление', async t => {
  const folder = await mkdtemp(join(tmpdir(),'sevensave-test-'))
  const secret = 'ABCDEFGHJKMNPQRSTVWX'
  const legacy = { id: createHash('sha256').update('river:' + secret).digest('hex').slice(0,24), rating: 1532, games: 41 }
  const relay = createServer(async (req,res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    assert.equal(body.existing, true)
    res.statusCode = body.secret === secret ? 200 : 404
    res.end(JSON.stringify(legacy))
  })
  const options = { file: join(folder,'test.sqlite'), key: randomBytes(32).toString('hex'), river: await listen(relay) }
  let server = accountsServer(options)
  let url = await listen(server)
  t.after(async () => { await close(server); await close(relay); await rm(folder,{recursive:true,force:true}) })
  async function post(route,body,token,status=200) {
    const res = await fetch(url+'/'+route,{method:'POST',headers:token ? {authorization:'Bearer '+token} : {},body:JSON.stringify(body)})
    assert.equal(res.status,status)
    return res.json()
  }
  const credentials = {login:'player_1',password:'test-password'}
  const a = await post('register',credentials)
  const b = await post('register',{...credentials,login:'player_2'})
  await post('login',{...credentials,password:'wrong-password'},null,401)
  await post('river',{code:secret},null,401)
  await post('river',{code:'Z'.repeat(20)},a.token,404)
  await post('profile',{name:'Игрок',avatar:null},a.token)
  await post('river',{code:secret},a.token)
  await post('river',{code:secret},b.token,409)
  assert.equal((await post('me',{},b.token)).profile.riverCode,null)
  await close(server)
  server = accountsServer(options)
  url = await listen(server)
  const second = await post('login',credentials)
  assert.equal(second.profile.riverCode, secret)
  assert.equal(second.profile.name,'Игрок')
  assert.notEqual(second.token,a.token)
  const recovered = await post('recover',{...credentials,password:'new-password',code:a.recovery})
  assert.equal(recovered.profile.id,a.profile.id)
  assert.notEqual(recovered.recovery,a.recovery)
  await post('me',{},second.token,401)
  await post('me',{},a.token,401)
  await post('recover',{...credentials,code:a.recovery},null,401)
  await post('logout',{},recovered.token)
  await post('me',{},recovered.token,401)
})

test('восстановление из резервной копии и отказ при чужом ключе', async t => {
  const { copyFile } = await import('node:fs/promises')
  const folder = await mkdtemp(join(tmpdir(),'ss-backup-'))
  const code = 'ABCDEFGHJKMNPQRSTVWX'
  const relay = createServer((req,res) => res.end(JSON.stringify({id:createHash('sha256').update('river:'+code).digest('hex').slice(0,24)})))
  const options = { file: join(folder,'original.sqlite'), key: randomBytes(32).toString('hex'), river: await listen(relay) }
  let server = accountsServer(options)
  let url = await listen(server)
  t.after(async () => { if (server.listening) await close(server); await close(relay); await rm(folder,{recursive:true,force:true}) })
  const post = async (route,body,token) => {
    const res = await fetch(url+'/'+route,{method:'POST',headers:token ? {authorization:'Bearer '+token} : {},body:JSON.stringify(body)})
    assert.equal(res.status,200)
    return res.json()
  }
  const credentials = {login:'restore_test',password:'only-a-test'}
  const a = await post('register',credentials)
  await post('river',{code},a.token)
  await close(server)
  const file=join(folder,'restored.sqlite')
  await copyFile(options.file,file)
  assert.throws(()=>accountsServer({...options,file,key:randomBytes(32).toString('hex')}),/SEVENSAVE_KEY/)
  server=accountsServer({...options,file})
  url=await listen(server)
  const restored=await post('login',credentials)
  assert.equal(restored.profile.id,a.profile.id)
  assert.equal(restored.profile.riverCode,code)
})
