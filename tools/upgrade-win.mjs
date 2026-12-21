import { _electron } from 'playwright'
import { accountsServer } from '../server/accounts.mjs'
import { randomBytes, createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'upgrade-'))
const dir = join(data, 'library')
mkdirSync(dir)
const games = { alias: { version: '0.1.0', installedAt: '', dir } }
const play = { alias: { seconds: 480, lastPlayed: null } }
writeFileSync(join(data, 'installed.json'), JSON.stringify({games, play}))
writeFileSync(join(data, 'settings.json'), JSON.stringify({libraryDir: dir, minimizeOnLaunch:false}))
const code = 'ABCDEFGHJKMNPQRSTVWX'
const river = createServer((req,res) => res.end(JSON.stringify({id:createHash('sha256').update('river:'+code).digest('hex').slice(0,24)})))
const serve = async server => {
  server.listen(0, '127.0.0.1')
  await once(server,'listening')
  return 'http://127.0.0.1:'+server.address().port+'/'
}
const server = accountsServer({file:join(data,'qa.sqlite'), key:randomBytes(32).toString('hex'), river:await serve(river)})
const url = await serve(server)
async function run(old, check) {
  const app = await _electron.launch({
    executablePath:resolve(old ? 'old' : '.', 'release/win-unpacked/Sevensave.exe'),
    args:['--user-data-dir='+data,'--host-resolver-rules=MAP * ~NOTFOUND'],
    env:{...process.env,SEVENSAVE_ACCOUNTS_URL:url}
  })
  try {
    const w=await app.firstWindow()
    await w.locator('.rail').waitFor()
    await w.waitForFunction(async()=>!(await window.sevensave.state()).restoring)
    const state=()=>w.evaluate(()=>window.sevensave.state())
    const s=await state()
    assert.equal(s.version,old?'0.1.2':'0.1.3')
    assert.deepEqual(s.installed,games)
    assert.deepEqual(s.play,play)
    assert.equal(s.settings.libraryDir,dir)
    if(check) await check(w,state)
    console.log(s.version,'library and session OK')
  } finally {await app.close()}
}
try {
  await run(true)
  await run(false,async(w,state)=>{
    await w.evaluate(async code=>{
      await window.sevensave.account('register',{login:'qa_player',password:crypto.randomUUID()})
      await window.sevensave.account('river',{code})
    },code)
    assert.equal((await state()).profile.temporary,false)
  })
  await run(false,async(w,state)=>{
    assert.equal((await state()).profile.linkedRiver,true)
    await w.evaluate(()=>window.sevensave.account('logout',{}))
    assert(!existsSync(join(data,'account.bin')))
  })
  await run(true)
} finally {server.close();river.close()}
