import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {createClinicPC} from '../lib/clinic-instagram-pc.mjs';
import {createClinicInstagram} from '../lib/clinic-instagram.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const handle='lofi_esthetic_dentistry',account='111',other='222';
const person={id:other,username:'fixture_only'},clinic={id:account,username:handle};
const iso=v=>new Date(v).toISOString();
const start=Date.parse('2026-12-16T03:00:00Z');
const msg=(id,text,out=false,at=start-10000)=>({id,created_time:iso(at),from:out?clinic:person,
  to:{data:[out?person:clinic]},message:text});
const question='How much does dental implant cost?';
const random=()=>randomBytes(48).toString('base64url');
function fixture(opts={}){
  let clock=start,pending=false,receipt,posts=0,used=false,reads=0;
  const token=random(),key=random(),cache=new Map(),list=[msg('a',opts.text??question)];
  const thread={id:'thread',participants:{data:[clinic,person]},updated_time:list[0].created_time,messages:{data:list}};
  const box={seal(type,data){const code=random();cache.set(code,{type,data});return code},
    open(type,code){const c=cache.get(code);assert.equal(c.type,type);return c.data}};
  const db={
    revision:async()=>hash('revision'),recent:async()=>opts.recent||[],removed:async()=>[],signal:async()=>{},
    mask:async()=>{},forget:async()=>{},flags:async(a,peers)=>new Map(peers.map(p=>[p,{blocked:opts.blocked,pending,receipt}])),
    signedSince:async()=>opts.signed||[],
    original:async()=>opts.unsigned?[]:[{_id:hash(account+':a'),at:new Date(start-10000),types:[],userTextVerified:!opts.card,...opts.source,body:opts.text??question}],
    consume:async()=>{if(used)return false;used=true;return true},
    reserve:async(a,p,time,fp,at,first)=>{assert(first);if(pending||receipt)return null;pending=true;
      return async value=>{pending=false;receipt=value}}
  };
  const pc=createClinicPC({account,handle,now:()=>clock,pcVerifier:hash(key),credential:async()=>({token}),
    box,store:{state:db},graph:'https://fixture.invalid',readRaw:async req=>Buffer.from(JSON.stringify(req.input)),
    read:async(path,q,t,schema)=>{
      assert.equal(t,token);reads++;
      if(path==='/222')return schema.parse({...person,name:opts.noName?'':'Test User'});
      if(path==='/thread')return schema.parse(thread);
      assert.equal(path,'/111/conversations');
      if(opts.missing&&q.fields.includes('messages'))throw Object.assign(Error(),{reason:'provider_error'});
      const data=q.after?[]:[opts.missing?{...thread,messages:undefined}:thread];
      return schema.parse({data,...(opts.page&&!q.after?{paging:{next:'later',cursors:{after:'cursor'}}}:{})});
    },
    fetchMeta:async(url,request)=>{
      posts++;
      assert.equal(url,'https://fixture.invalid/111/messages');
      const data=JSON.parse(request.body);assert.equal(data.recipient.id,other);
      assert.equal(data.message.text,opts.reply||'Dental implants are 700,000 won per tooth.');
      if(opts.timeout)throw Error();
      const row=msg('sent',opts.wrong?'different':data.message.text,true,clock);
      if(opts.revoked)row.is_deleted=true;
      if(!opts.missingReceipt)list.unshift(row);
      return Response.json({recipient_id:other,message_id:'sent'});
    }});
  const call=(path,input,headers={})=>pc({method:input?'POST':'GET',input,
    headers:{authorization:'Bearer '+key,'content-type':'application/json',...headers}},
    new URL('https://fixture.invalid/api/instagram-pc/'+path),(code,r)=>({code,...r}));
  const changes=async()=> (await call('changes')).data.events[0];
  const claim=async (e)=> (await call('claim',{messageId:e.id,version:e.version,threadId:e.threadId,reviewRef:e.reviewRef})).data;
  const complete=async (c,action='reply',extra={})=>call('complete',{messageId:c.id,claimToken:c.claimToken,action,...extra});
  return {call,changes,claim,complete,list,thread,posts:()=>posts,reads:()=>reads,advance:ms=>{clock+=ms}};
}
test('PC only accepts dedicated bearer, no web login, arbitrary body or other routes',async()=>{
  const f=fixture();
  for(const h of [{authorization:'Basic other'},{authorization:'Bearer '+random()},{origin:'https://lofiesthetic.com'},{cookie:'a=b'}])
    assert([401,403].includes((await f.call('status',null,h)).code));
  assert.equal((await f.call('send',{})).code,404);
  assert.equal((await f.call('claim')).code,405);
  assert.equal((await f.call('changes?since=bad')).code,400);
  assert.equal((await f.call('changes?cursor=bad')).code,400);
  const st=await f.call('status');assert(st.data.connected&&st.data.enabled);assert.equal(st.data.account,handle);
  assert.equal(f.reads(),0);
  const handler=createClinicInstagram({env:{}});
  for(const route of ['status','changes','claim','complete'])await handler({method:'GET'},
    {writeHead(code){assert.equal(code,503)},end(){}},new URL('https://fixture.invalid/api/instagram-pc/'+route),true);
});
test('stable keys, inclusive boundary, resumable page, limited text, external reply and cancellation',async()=>{
  const f=fixture({text:'Unrelated private text',page:true});
  const since=iso(start-10000),p=(await f.call('changes?since='+since)).data;
  assert(p.hasMore&&!p.complete&&p.nextCursor&&!p.partial&&!p.nativeCoverage);
  const e=p.events[0];assert(!JSON.stringify(p).includes('Unrelated private text'));
  assert.equal(e.id,e.messageId);assert.equal(e.version,(await f.changes()).version);
  const last=(await f.call('changes?since='+since+'&cursor='+p.nextCursor)).data;
  assert(last.complete&&!last.hasMore&&!last.events.length);
  assert.equal((await f.call('changes?since='+iso(start))).data.events.length,0);
  f.list.unshift(msg('answer','Answered elsewhere',true,start-5000));
  const review=async()=> (await f.call('changes',null,{'x-clinic-review':e.reviewRef})).data.events;
  const result=await review();assert.equal(result[0].kind,'outbound');
  assert.equal(result[1].id,e.id);assert.equal(result[1].kind,'resolved');assert.equal(result[1].sendStatus,'sent');
  assert.notEqual(e.version,result[1].version);
  f.list[1].is_deleted=true;assert.equal((await review())[1].kind,'cancelled');
  assert.equal(f.posts(),0);
});
test('gaps, empty content and unsupported formats do not result in false replies',async()=>{
  const f=fixture({missing:true}),d=(await f.call('changes')).data;
  assert(d.partial&&!d.complete);assert.equal(d.events[0].kind,'unknown');assert.equal(d.events[0].unanswered,null);
  const u=fixture();u.list[0].is_unsupported=true;const e=await u.changes();
  assert(e.needsOriginal&&!e.text&&!e.templateId);
  const m=fixture({recent:[{peer:'missing',lastSigned:new Date(start-500)}]});
  assert((await m.call('changes')).data.gaps.includes('signed_unconfirmed'));
});
test('a later reply cannot cover an uncollected signed inbound, and old preview failures stay out of the delta',async()=>{
  const signed=[{_id:hash(account+':missing'),thread:hash(account+':'+other),at:new Date(start-9000)}];
  const f=fixture({signed});
  f.list.unshift(msg('reply','Already answered',true,start-5000));
  const p=(await f.call('changes?since='+iso(start-12000))).data;
  assert(p.partial&&!p.complete&&p.gaps.includes('signed_unconfirmed'));
  signed[0]._id=hash(account+':a');
  assert((await f.call('changes?since='+iso(start-12000))).data.complete);
  assert((await fixture({missing:true}).call('changes?since='+iso(start))).data.complete);
});
test('only signed fresh first contact, exact profile and allowed questions may claim',async()=>{
  for(const o of [{text:'SureSmile price?'},{text:question+' More?'},{unsigned:true},{blocked:true},{noName:true}]){
    const f=fixture(o),e=await f.changes();
    assert(!e.templateId);assert.equal(await f.claim(e),null);assert.equal(f.posts(),0);
  }
  const f=fixture();f.advance(290000);assert(!(await f.changes()).templateId);
  const g=fixture();g.list[0].attachments={data:[{id:'mock'}]};assert(!(await g.changes()).templateId);
  const h=fixture();h.list.push(msg('prior','earlier',true,start-20000));assert(!(await h.changes()).templateId);
  const k=fixture();k.thread.participants={data:[clinic,{id:'444'}]};assert(!(await k.changes()).templateId);
});
test('template reply requires fresh claim and readback and cannot replay',async()=>{
  for(const o of [{},{text:'Where are you located?',reply:'lofi esthetic dentistry is on the 3rd floor at 49 Apgujeong-ro 28-gil, Gangnam-gu, Seoul.\n\nNaver Map: https://naver.me/GlRG56vU'}]){
    const f=fixture(o),e=await f.changes(),c=await f.claim(e);assert(c&&c.firstContact&&c.text&&c.contactAllowed);
    assert.equal(c.version,e.version);assert.equal(f.posts(),0);
    assert.equal((await f.complete(c,'reply',{text:'arbitrary'})).code,400);
    const [a,b]=await Promise.all([f.complete(c),f.complete(c)]);
    assert.equal([a,b].filter(x=>x.data.status==='sent'&&x.data.verified).length,1);assert.equal(f.posts(),1);
  }
});
test('post-claim reply, skip, stale, timeout and mismatched readback are never verified',async()=>{
  for(const o of [{skip:true},{stale:true},{answered:true},{timeout:true},{wrong:true},{missingReceipt:true},{revoked:true}]){
    const f=fixture(o),e=await f.changes(),c=await f.claim(e);
    if(o.stale)f.advance(46000);
    if(o.answered)f.list.unshift(msg('external','Answered elsewhere',true,start-5000));
    const r=await f.complete(c,o.skip?'skip':'reply');
    assert(!r.data?.verified);if(o.stale||o.skip||o.answered)assert.equal(f.posts(),0);
    else assert.equal(r.data.status,'unknown');
    await f.complete(c);assert(f.posts()<=1);
  }
});

import {answers} from '../lib/clinic-instagram-questions.mjs';
import {verifiedSource} from '../lib/clinic-instagram.mjs';
const policy=(templateId,mode='OFF')=>({templateId,mode,activatedAt:iso(start-60000)});
const startClaim=(f,e,params)=>f.call('claim',{messageId:e.id,threadId:e.threadId,reviewRef:e.reviewRef,version:e.version,...params});
test('signed website messages reject ads-as-content, reactions, echoes and compound events',()=>{
  const text={text:question};
  for(const message of [{...text,is_echo:true},{...text,quick_reply:{}},{...text,ad_card:{}},{...text,attachments:[{}]}])
    assert(!verifiedSource({message}).userTextVerified);
  assert(!verifiedSource({message:text,reaction:{}}).userTextVerified);
  const source=url=>verifiedSource({message:text,referral:{source:'ADS',source_url:url}});
  assert(!source('https://www.instagram.com/p/DgHvselABOn/').adTopicVerified);
  assert(!source('https://www.instagram.com/p/DgHvselABOnx/').adTopicVerified);
  assert(!source('https://other.invalid/p/DgHvselABOn/').adTopicVerified);
});
test('approved exact first contacts use fixed text and checked receipts only',async()=>{
  for(const [id,row] of Object.entries(answers))for(const text of row.questions){
    const generic=id==='lofi_meta'||text==='How much does it cost?';
    if(generic)assert(!(await fixture({text}).changes()).templateId);
    const source=generic?{adTopicVerified:true,adTopic:'general'}:{};
    const f=fixture({text,reply:row.reply,source}),e=await f.changes();
    assert.equal(e.templateId,id);assert(e.userTextVerified);
    const p=policy(id);
    const c=(await startClaim(f,e,p)).data;assert(c?.userTextVerified&&c.firstContact&&c.externalChecked);
    const r=await f.complete(c,'reply',p);
    assert.deepEqual(r.data,{status:'sent',verified:true});assert.equal(f.posts(),1);
  }
});
test('activatedAt and mode are bound to claim, no legacy extension, no guessing topics',async()=>{
  const text='How much is whitening?',f=fixture({text}),e=await f.changes(),p=policy(e.templateId,'ON');
  assert.equal(await f.claim(e),null);
  assert.equal((await startClaim(f,e,{...p,activatedAt:e.receivedAt})).data,null);
  assert.equal((await startClaim(f,e,{...p,templateId:'lofi_implant'})).data,null);
  assert.equal((await startClaim(f,e,{templateId:p.templateId})).code,400);
  const c=(await startClaim(f,e,p)).data;
  assert.equal((await f.complete(c,'reply',{...p,mode:'OFF'})).code,400);
  assert.equal(f.posts(),0);
  assert(!(await fixture({text,card:true}).changes()).templateId);
  const source={adTopicVerified:true,adTopic:'whitening'};
  assert.equal((await fixture({text:'Can I get more info on this?',source}).changes()).templateId,'lofi_whitening');
  assert(!(await fixture({text:'How much does it cost?',source}).changes()).templateId);
});
