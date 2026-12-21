import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {Elicitation} from '../src/mcp/elicitation.mjs'

test('only the matching live form can report an explicit choice',async()=>{
  let request
  const forms=new Elicitation(r=>{request=r},50)
  forms.initialize({elicitation:{url:{}}})
  assert.equal(await forms.ask(0,'test'),'unsupported')
  forms.initialize({elicitation:{form:{}}})
  for(const decision of ['Allow','Deny']){
    const pending=forms.ask(0,'test')
    forms.respond({id:'other',result:{action:'accept',content:{decision:'Allow'}}})
    forms.respond({id:request.id,result:{action:'accept',content:{decision}}})
    assert.equal(await pending,decision)
  }
  const malformed=forms.ask(1,'test')
  forms.respond({id:request.id,result:{action:'accept',content:{approved:true}}})
  assert.equal(await malformed,'cancel')
  const cancelled=forms.ask(2,'test')
  forms.cancel(2)
  forms.respond({id:request.id,result:{action:'accept',content:{decision:'Allow'}}})
  assert.equal(await cancelled,'cancel')
  assert.equal(await forms.ask(3,'test'),'timeout')
  const pending=forms.ask(4,'test')
  forms.close()
  assert.equal(await pending,'disconnected')
})

test('stdio refresh waits for a live form and replays only initialization', {timeout:10000},async t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'upgrade-'))
  fs.cpSync(new URL('../src',import.meta.url),join(dir,'src'),{recursive:true})
  const server=join(dir,'src/mcp/server.mjs')
  const child=spawn(process.execPath,[join(dir,'src/index.mjs')],{env:{HOME:dir,PATH:process.env.PATH}})
  t.after(()=>{child.kill();fs.rmSync(dir,{recursive:true,force:true})})
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const next=async()=>JSON.parse((await lines.next()).value)
  const send=obj=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...obj})+'\n')
  send({id:1,method:'initialize',params:{capabilities:{elicitation:{form:{}}},clientInfo:{name:'test'}}})
  const version=(await next()).result.serverInfo.version
  send({method:'notifications/initialized'})
  const probe=id=>send({id,method:'tools/call',params:{name:'gemini_approval_test'}})
  probe(2)
  const form=await next()
  assert.equal(form.method,'elicitation/create')
  fs.writeFileSync(server,fs.readFileSync(server,'utf8').replace(version,'0.99.0'))
  send({id:3,method:'ping'})
  assert.equal((await next()).id,3)
  send({id:form.id,result:{action:'decline'}})
  assert.equal((await next()).result.structuredContent.decision,'Deny')
  probe(4)
  assert.equal((await next()).method,'notifications/tools/list_changed')
  const fresh=await next()
  assert.equal(fresh.method,'elicitation/create')
  assert.notEqual(fresh.id,form.id)
  send({id:fresh.id,result:{action:'cancel'}})
  assert.equal((await next()).result.structuredContent.version,'0.99.0')
})
