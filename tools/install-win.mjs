import { execFileSync } from 'node:child_process'
import { _electron } from 'playwright'
import { accountsServer } from '../server/accounts.mjs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const data=mkdtempSync(join(tmpdir(),'published-'))
writeFileSync(join(data,'settings.json'),JSON.stringify({minimizeOnLaunch:false}))
const server=accountsServer({file:join(data,'qa.sqlite'),key:randomBytes(32).toString('hex')})
server.listen(0,'127.0.0.1')
await once(server,'listening')
server.unref()
const watchdog=setTimeout(()=>{console.error('test deadline');process.exit(2)},150000)
const app=await _electron.launch({executablePath:resolve('Launcher/Sevensave.exe'),
 args:['--user-data-dir='+data],env:{...process.env,SEVENSAVE_ACCOUNTS_URL:'http://127.0.0.1:'+server.address().port+'/'}})
try {
 const w=await app.firstWindow()
 await w.locator('.rail').waitFor()
 const state=()=>w.evaluate(()=>window.sevensave.state())
 assert.equal((await state()).version,'0.1.3')
 await w.evaluate(()=>window.sevensave.account('register',{login:'qa_player',password:crypto.randomUUID()}))
 for(const id of ['chess','alias','river']) {
   console.log('Installing', id)
   const watch=setInterval(async()=>{ const s=await state(); console.log(id,s.jobs[id]?.phase,s.jobs[id]?.received,s.errors[id]) },5000)
   for(let i=0;i<2;i++){
     await w.evaluate(id=>window.sevensave.install(id),id)
     if((await state()).installed[id]) break
     console.log(id,(await state()).errors[id])
   }
   clearInterval(watch)
   const s=await state()
   assert(s.installed[id],id)
   console.log(id,s.installed[id].version)
   if(id==='river') continue
   await w.evaluate(id=>window.sevensave.play(id),id)
   await w.waitForTimeout(5000)
   assert((await state()).running[id],id+' must stay open')
   console.log('Started',id)
   execFileSync('powershell.exe',['-NoProfile','-Command','Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($env:QA_FOLDER) } | Stop-Process -Force -ErrorAction SilentlyContinue'],{env:{...process.env,QA_FOLDER:s.installed[id].dir+'\\'}})
   await w.waitForFunction(async id=>!(await window.sevensave.state()).running[id],id)
   console.log('Closed',id)
 }
} finally { console.log('Closing launcher'); await app.close();server.close();clearTimeout(watchdog) }
console.log('PASS')
process.exit(0)
