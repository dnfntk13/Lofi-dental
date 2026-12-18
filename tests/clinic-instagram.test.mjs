import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeHints, inbound, clinicStore, createClinicInstagram } from '../lib/clinic-instagram.mjs';

const account = '1111';
const event = { sender: { id:'2222' }, recipient: { id:account }, timestamp: 1800000000000,
  message: { mid:'msg1', text:'Hello!', attachments:[{ type:'audio', payload:{ url:'discard-me' } }] } };
function payload(...events) { return {object:'instagram', entry:[{id:account,messaging:events}]}; }

test('account, recipient, sender, event type and message ID are required', () => {
  for (const change of [{sender:{id:account}},{recipient:{id:'2222'}},{message:null},{timestamp:'unknown'},
      ...['is_echo','is_self','is_deleted'].map(key=>({message:{...event.message,[key]:true}})),{message:{text:'no mid'}}]) {
    assert.deepEqual(inbound(payload({...event,...change}),account),[]);
  }
  assert.deepEqual(inbound(payload(event),'2222'),[]);
  assert.deepEqual(inbound({...payload(event),object:'page'},account),[]);
  assert.deepEqual(inbound({object:'instagram',entry:[null,{}]},account),[]);
});
test('media is metadata only, opaque thread and account-scoped stable id',()=>{
  const [a,b]=inbound(payload(event,{...event,message:{...event.message,mid:'msg2',text:''}}),account);
  assert.equal(a.thread,b.thread);
  assert.notEqual(a._id,b._id);
  assert.deepEqual(b.types,['audio']);
  assert.equal(a.body,'Hello!');
  assert(!JSON.stringify(a).includes('discard-me'));
  assert.equal(a._id,inbound(payload(event),account)[0]._id);
  assert.equal(a.sender,undefined);
});
test('retry and batch duplicates are insert-only',async()=>{
  const seen=new Map();
  const store=clinicStore(async()=>({createIndex:async()=>true,bulkWrite:async ops=>{
    assert.equal(ops.length,1);
    const {filter,update,upsert}=ops[0].updateOne;
    assert(upsert);
    assert.deepEqual(Object.keys(update),['$setOnInsert']);
    assert.equal(filter.account,account);
    if(!seen.has(filter._id))seen.set(filter._id,update.$setOnInsert);
  }}));
  await store.receive(inbound(payload(event,event),account));
  await store.receive(inbound(payload({...event,message:{...event.message,text:'changed'}}),account));
  assert.equal(seen.size,1);
  assert.equal([...seen.values()][0].body,'Hello!');
});
test('unconfirmed account or missing secret is closed, including admin APIs',async()=>{
  const handler=createClinicInstagram({env:{LOFI_IG_ACCOUNT_ID:account,LOFI_IG_USERNAME:'other'},storageReady:true});
  for(const [route,method,auth,expected] of [
    ['/api/admin/instagram-crm','GET',false,401],['/api/admin/instagram-crm','POST',true,405],
    ['/api/admin/instagram-crm','GET',true,503],['/api/instagram/crm/webhook','POST',false,503],
    ['/api/instagram/crm/webhook','GET',false,403]
  ]){
    const res={writeHead(status,headers){this.status=status;this.headers=headers},end(){}};
    await handler({method},res,new URL('https://example.test'+route),auth);
    assert.equal(res.status,expected);
    assert.match(res.headers['Cache-Control'],/no-store/);
  }
});
test('concurrent duplicate delivery is accepted only for a complete stored batch', async()=>{
  const rows=inbound(payload(event,{...event,message:{mid:'other',text:'example'}}),account);
  const error=Object.assign(new Error('duplicate'),{code:11000});
  let count=2;
  const store=clinicStore(async()=>({createIndex:async()=>true,bulkWrite:async()=>{throw error},
    countDocuments:async filter=>{assert.equal(filter.account,account);assert.deepEqual(filter._id.$in,rows.map(r=>r._id));return count}}));
  await store.receive(rows);
  count=1;
  await assert.rejects(store.receive(rows),error);
  error.code=500;
  count=2;
  await assert.rejects(store.receive(rows),error);
});
test('only matching raw bytes pass, counts contain no request or secret values',async()=>{
  const {signatureCheck}=await import('../lib/clinic-instagram.mjs');
  const {randomBytes,createHmac}=await import('node:crypto');
  const key=randomBytes(32);
  const bytes=Buffer.from('{\r\n  "text": "테스트 🦷", "spacing" : 3\r\n}\r\n');
  const sig='sha256='+createHmac('sha256',key).update(bytes).digest('hex');
  const v=signatureCheck(key,async req=>{
    if(req.fail)throw new Error('Payload too large');
    return req.raw;
  });
  const send=(header,raw=bytes,extra={})=>v.check({headers:{'x-hub-signature-256':header,...extra},raw});
  assert.equal(await send(undefined),null);
  for(const bad of ['',sig.toUpperCase(),sig+', '+sig,'sha256=bad',[sig]])assert.equal(await send(bad),null);
  assert.equal(await send(sig,Buffer.from(JSON.stringify(JSON.parse(bytes)))),null);
  assert.equal(await send(sig,bytes.toString()),null);
  assert.equal(await send(sig,bytes,{'content-length':String(bytes.toString().length)}),null);
  assert.equal(await send(sig,bytes.subarray(1),{'content-encoding':'gzip'}),null);
  assert.deepEqual(await send(sig,Buffer.concat([...bytes].map(b=>Buffer.from([b]))),{'content-length':String(bytes.length)}),bytes);
  await assert.rejects(v.check({headers:{'x-hub-signature-256':sig},fail:true}),/Payload too large/);
  assert.deepEqual(v.snapshot(),{missing:1,malformed:5,readFailed:1,invalidBytes:1,lengthMismatch:1,encoded:1,mismatch:2,verified:1});
});
test('verification counts are private to authenticated admins and read-only',async()=>{
  const handler=createClinicInstagram({env:{}});
  for (const [auth,method,expected] of [[false,'GET',401],[true,'POST',405],[true,'GET',200]]) {
    const res={writeHead(s,h){this.status=s;assert.match(h['Cache-Control'],/no-store/)},end(text){this.body=JSON.parse(text)}};
    await handler({method},res,new URL('https://example.test/api/admin/instagram-crm/signature-status'),auth);
    assert.equal(res.status,expected);
    if(expected===200)assert(Object.values(res.body.counts).every(n=>n===0));
    else assert.equal(res.body.counts,undefined);
  }
});

test('signed messages change format shares the same key and never widens PC reply eligibility',()=>{
  const first={...event,message:{mid:'request',text:'Where are you located?'}};
  const changes=value=>({object:'instagram',entry:[{id:account,changes:[{field:'messages',value}]}]});
  const [direct]=inbound(payload(first),account);
  const [changed]=inbound(changes(first),account);
  assert.equal(changed._id,direct._id);
  assert.equal(changed.thread,direct.thread);
  assert.equal(changed.userTextVerified,undefined);
  assert.equal(changed.sender,undefined);
  for(const bad of [{recipient:{id:'555'}},{is_echo:true},{reaction:{}},{read:{}},{message_edit:{}}])
    assert.deepEqual(inbound(changes({...first,...bad}),account),[]);
});

test('native replies and edit hints are scoped to both endpoints and never classified as inbound',()=>{
  const echo={sender:{id:account},recipient:event.sender,message:{mid:'out',is_echo:true,text:'private'}};
  const edit={sender:event.sender,recipient:{id:account},message_edit:{mid:'edited',text:'private'}};
  const batch=payload(echo,edit,{...echo,recipient:{id:account}},{...edit,recipient:{id:'999'}});
  assert.deepEqual(inbound(batch,account),[]);
  const hints=nativeHints(batch,account);
  assert.deepEqual(hints.map(e=>[e.direction,e.edit]),[['out',false],['in',true]]);
  assert(!JSON.stringify(hints).includes('private'));
});
