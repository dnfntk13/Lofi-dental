import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createInbox} from '../lib/clinic-instagram-inbox.mjs';
import {identify,download} from '../lib/clinic-instagram-media.mjs';

const origin='https://test.invalid';
const now=Date.parse('2026-12-17T00:00:00Z');
const pdf=Buffer.from('%PDF-1.7 test only');
function fixture(opts={}){
  const user={id:'222'},clinic={id:'111'};
  const input={id:'abc',from:user,to:{data:[clinic]},created_time:new Date(now-10000).toISOString(),message:'hello',
    attachments:{data:[{id:'1',file_url:'https://cdn.example.fbcdn.net/file.pdf?private=1'}]}};
  const sent=[],fingerprints=new Set(),refs=new Map();
  let locked=false,pending=false;
  const box={seal(k,v){const key=randomUUID();refs.set(key,{k,v});return key},
    open(k,key){const ref=refs.get(key);assert.equal(ref.k,k);return ref.v}};
  const state={
    async forget(){},async mask(_,items){if(opts.removed)items.forEach(m=>m.unsent=true)},
    async flags(){return new Map()},async removed(){return []},
    async mark(){assert.fail('no read change')},async localCheck(){return {blocked:opts.blocked}},
    async lockReaction(){if(locked)return null;locked=true;return ()=>{locked=false}},
    async reserve(a,p,t,key){
      if(pending||fingerprints.has(key))return null;
      pending=true;return r=>{pending=false;if(r)fingerprints.add(key)};
    }
  };
  const room={id:'room',participants:{data:[clinic,user]},updated_time:input.created_time,messages:{data:[input]}};
  const route=createInbox({origin,account:clinic.id,now:()=>now,store:{state},box,
    credential:async()=>({token:'test'}),readRaw:async req=>Buffer.from(JSON.stringify(req.data)),
    graph:origin,read:async(path,q,token,schema)=>{
      if(opts.fallback&&q.fields.includes('reactions'))throw {reason:'provider_error'};
      return schema.parse(path==='/abc'?input:path==='/room'?room:path==='/room/messages'?room.messages:{data:[room]});
    },
    fetchMeta:async(url,init)=>{
      if(init.method==='GET'){
        assert.equal(init.redirect,'error');assert.equal(init.headers,undefined);
        return new Response(pdf,{headers:{'Content-Type':'application/pdf'}});
      }
      const data=init.body instanceof FormData?init.body:JSON.parse(init.body);
      sent.push(data);
      if(opts.timeout)throw Error();
      if(opts.reject)return Response.json({error:{code:10}},{status:403});
      if(data.sender_action&&!opts.lag)input.reactions={data:data.sender_action==='react'?[{reaction:'❤️',users:[clinic]}]:[]};
      return Response.json({recipient_id:'222',message_id:'new'});
    }});
  const thread=box.seal('inbox:peer'+(digest('test')),{id:'room',other:'222',exp:now+10000});
  function request(path='',data,headers={},bytes,res){
    const req={method:data||bytes?'POST':'GET',data,headers:{origin,'content-type':'application/json',
      'x-clinic-action':'manual','x-clinic-thread':thread,...headers},async *[Symbol.asyncIterator](){yield bytes}};
    return route('/inbox'+path,req,(status,r)=>({status,...r}),res);
  }
  async function send(bytes=pdf){
    const {version,inbound,latest}=await request();
    const headers={'content-type':'application/octet-stream','content-length':String(bytes.length),
      'x-clinic-view':JSON.stringify({version,inbound,latest,submissionId:randomUUID()})};
    return ()=>request('/attach',null,headers,bytes);
  }
  return {request,send,sent,input};
}
import {createHash} from 'node:crypto';
const digest=s=>createHash('sha256').update(s).digest('hex');
test('heart toggle reads the exact account back without sending text or affecting reply eligibility',async()=>{
  const f=fixture(),before=await f.request(),ref=before.items[0].reactionRef;
  const like=()=>f.request('/react',{ref,liked:true});
  assert.equal((await like()).verified,true);
  assert.equal((await like()).verified,true);
  assert.equal(f.sent.length,1);
  assert.deepEqual(f.sent[0],{recipient:{id:'222'},sender_action:'react',payload:{message_id:'abc',reaction:'❤️'}});
  const after=await f.request();
  assert.equal(after.items[0].liked,true);assert.equal(after.unanswered,true);
  assert.equal(after.version,before.version);
  assert.equal((await f.request('/react',{ref,liked:false})).verified,true);
  assert.deepEqual(f.sent[1].payload,{message_id:'abc'});assert.equal(f.sent[1].sender_action,'unreact');
});
test('stale, blocked, refused and unverified reaction results cannot appear successful',async()=>{
  for(const [opts,error] of [[{lag:true},'reaction_unknown'],[{timeout:true},'reaction_unknown'],[{reject:true},'rejected'],[{blocked:true},'blocked'],[{},'changed']]){
    const f=fixture(opts),ref=(await f.request()).items[0].reactionRef;
    if(error==='changed')opts.removed=true;
    const r=await f.request('/react',{ref,liked:true});assert.equal(r.error,error);assert(!r.verified);
    if(opts.removed||opts.blocked)assert.equal(f.sent.length,0);
  }
});
test('metadata fallback preserves messages and private download revalidates tombstones',async()=>{
  const opts={fallback:true},f=fixture(opts),page=await f.request();
  assert.equal(page.reactionsEnabled,false);assert.equal(page.items[0].body,'hello');
  assert(!JSON.stringify(page).includes('fbcdn'));
  const headers={'x-clinic-media':page.items[0].files[0].ref};
  let bytes;
  const read=()=>f.request('/media',null,headers,null,{writeHead(status,h){assert.equal(status,200);assert.match(h['Cache-Control'],/no-store/)},end(data){bytes=data}});
  await read();assert.deepEqual(bytes,pdf);
  opts.removed=true;assert.equal((await read()).error,'changed');
});
test('multipart direct send uses generic name, no public URL or text, and prevents repeated submission',async()=>{
  const f=fixture(),send=await f.send();
  assert.equal((await send()).sent,true);
  assert.equal((await send()).error,'reserved');assert.equal(f.sent.length,1);
  const form=f.sent[0];assert.equal(form.get('filedata').name,'attachment.pdf');
  assert.deepEqual(JSON.parse(form.get('message')),{attachment:{type:'file',payload:{is_reusable:false}}});
  assert.deepEqual(JSON.parse(form.get('recipient')),{id:'222'});
});
test('definite failures release reservation, ambiguous delivery cannot be retried',async()=>{
  const opts={reject:true},f=fixture(opts),send=await f.send();
  assert.equal((await send()).error,'rejected');
  opts.reject=false;opts.timeout=true;
  assert.equal((await send()).error,'unknown');
  assert.equal((await send()).error,'reserved');assert.equal(f.sent.length,2);
});
test('invalid bytes, unsafe host, oversize and unsupported media fail closed',async()=>{
  for(const [bytes,kind] of [['GIF89a','image'],['RIFF1234WAVE','audio'],['0000ftypisom','video'],['%PDF-','file']])
    assert.equal(identify(Buffer.from(bytes)).kind,kind);
  assert.throws(()=>identify(Buffer.from('<svg/>')),/file_type/);
  assert.throws(()=>identify(Buffer.concat([Buffer.from('GIF89a'),Buffer.alloc(8388608)])),/file_size/);
  const f=fixture();assert.equal((await (await f.send(Buffer.from('bad')))()).error,'file_type');assert.equal(f.sent.length,0);
  await assert.rejects(download({attachments:{data:[{id:'1',file_url:'https://evil.invalid/file'}]}},
    {index:0,tag:digest('1')},()=>assert.fail()),/media_unavailable/);
});
