import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {clinicSnapshots} from '../lib/clinic-instagram-snapshots.mjs';
import {inboxState} from '../lib/clinic-instagram-inbox.mjs';
import {createClinicPC} from '../lib/clinic-instagram-pc.mjs';
import {createClinicInstagram} from '../lib/clinic-instagram.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const handle='lofi_esthetic_dentistry',account='111',other='222';
const person={id:other,username:'fixture_only'},clinic={id:account,username:handle};
const iso=v=>new Date(v).toISOString();
const start=Date.parse('2026-12-18T06:00:00Z');
const msg=(id,text,out=false,at=start-10000)=>({id,created_time:iso(at),from:out?clinic:person,
  to:{data:[out?person:clinic]},message:text});
const question='How much does dental implant cost?';
const random=()=>randomBytes(48).toString('base64url');
function fixture(opts={}){
  let clock=opts.boot??start,pending=false,receipt,posts=0,used=false,reads=0;
  const token=random(),key=random(),cache=new Map(),list=[msg('a',opts.text??question)];
  const thread={id:'thread',participants:{data:[clinic,person]},updated_time:list[0].created_time,messages:{data:list}};
  const box={seal(type,data){const code=random();cache.set(code,{type,data});return code},
    open(type,code){const c=cache.get(code);assert.equal(c.type,type);return c.data}};
  const db={
    revision:async()=>opts.revision||hash('revision'),recent:async()=>opts.recent||[],removed:async()=>[],signal:async()=>{},
    mask:async(a,rows)=>{for(const row of rows)if(row.key===opts.gone){row.unsent=true;row.body=''}else if(row.key===opts.system)row.systemVerified=true},
    forget:async()=>{opts.forget?.()},flags:async(a,peers)=>new Map(peers.map(p=>[p,{blocked:opts.blocked,pending,receipt,...opts.flags,...opts.peerFlags?.[p]}])),
    signedSince:async()=>opts.signed||[],
    original:async()=>opts.arrivals??(opts.unsigned?[]:[{_id:hash(account+':a'),at:new Date(start-10000),types:[],userTextVerified:!opts.card,...opts.source,body:opts.text??question}]),
    localCheck:async()=>opts.local||{},
    contextArrivals:async(a,p,from)=>{
      assert.equal(a,account);assert.equal(p,hash(account+':'+other));assert.equal(from,start-10000);
      return opts.arrivals||(await db.original()).map(m=>({...m,body:m.body.trim()}));
    },
    consume:async()=>{if(used)return false;used=true;return true},
    reserve:async(a,p,time,fp,at,first,guard)=>{assert(first);opts.guard?.(guard);if(opts.hold||pending||receipt)return null;pending=true;
      return async value=>{pending=false;receipt=value}}
  };
  const pc=createClinicPC({snapshots:opts.cache?clinicSnapshots(()=>clock):null,account,handle,now:()=>clock,pcVerifier:hash(key),credential:async()=>({token}),
    box,store:{state:db},graph:'https://fixture.invalid',readRaw:async req=>Buffer.from(JSON.stringify(req.input)),
    read:async(path,q,t,schema)=>{
      assert.equal(t,token);reads++;opts.onRead?.(path);
      if(path==='/222')return schema.parse({...person,id:opts.profileId||other,name:opts.noName?'':'Test User'});
      if(path==='/thread')return schema.parse(thread);
      assert.equal(path,'/111/conversations');
      if(opts.heavy&&q.fields.includes('messages.limit(8)'))throw Object.assign(Error(),{reason:'provider_error'});
      if(opts.missing&&q.fields.includes('messages')&&(opts.bothFail||!q.fields.includes('limit(4)')))throw Object.assign(Error(),{reason:'provider_error'});
      const data=q.after?[]:[...(opts.extras||[]),opts.missing?{...thread,messages:undefined}:thread];
      return schema.parse({data,...(opts.page&&!q.after?{paging:{next:'later',cursors:{after:'cursor'}}}:{})});
    },
    fetchMeta:async(url,request)=>{
      posts++;
      assert.equal(url,'https://fixture.invalid/111/messages');
      const data=JSON.parse(request.body);assert.equal(data.recipient.id,other);
      assert.equal(data.message.text,opts.reply||'Dental implants are 700,000 won per tooth.\n\nWhat are your dental concerns?');
      if(opts.timeout)throw Error();
      const row=msg('sent',opts.wrong?'different':data.message.text,true,clock);
      if(opts.revoked)row.is_deleted=true;
      if(!opts.missingReceipt)list.unshift(row);
      return Response.json({recipient_id:other,message_id:'sent'});
    }});
  clock=start;
  const call=(path,input,headers={})=>pc({method:input?'POST':'GET',input,
    headers:{authorization:'Bearer '+key,'content-type':'application/json',...headers}},
    new URL('https://fixture.invalid/api/instagram-pc/'+path),(code,r)=>({code,...r}));
  const changes=async()=> (await call('changes')).data.events[0];
  const claim=async e=>(await startClaim({call},e,policy(e.templateId||'lofi_implant'))).data;
  const complete=async (c,action='reply',extra={})=>call('complete',{messageId:c.id,claimToken:c.claimToken,action,...policy(c.templateId),...extra});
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
  for(const route of ['status','changes','claim','complete','context','reply'])await handler({method:'GET'},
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
  const f=fixture();f.advance(890000);assert(!(await f.changes()).templateId);
  const g=fixture();g.list[0].attachments={data:[{id:'mock'}]};assert(!(await g.changes()).templateId);
  const h=fixture();h.list.push(msg('prior','earlier',true,start-20000));assert(!(await h.changes()).templateId);
  const k=fixture();k.thread.participants={data:[clinic,{id:'444'}]};assert(!(await k.changes()).templateId);
});
test('template reply requires fresh claim and readback and cannot replay',async()=>{
  for(const o of [{},{text:'Where are you located?',reply:'lofi esthetic dentistry is on the 3rd floor at 49 Apgujeong-ro 28-gil, Gangnam-gu, Seoul.\n\nNaver Map: https://naver.me/GlRG56vU\n\nWhat are your dental concerns?'}]){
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
const policy=(templateId,mode='OFF')=>({extended:true,templateId,mode,firstQuestion:true,activatedAt:iso(start-60000)});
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
    const suffix='What are your dental concerns?';
    const reply=id==='lofi_meta'?row.reply:id==='lofi_cost'?
      'Checkup and cleaning are 26,000 won with insurance.\n\nWhat are your dental concerns?':
      row.reply+'\n\n'+suffix;
    assert(reply.endsWith(suffix));assert.equal(reply.split(suffix).length,2);
    const f=fixture({text,reply,source}),e=await f.changes();
    assert.equal(e.templateId,id);assert(e.userTextVerified);
    const p=policy(id);
    const c=(await startClaim(f,e,p)).data;assert(c?.userTextVerified&&c.firstContact&&c.externalChecked);
    const r=await f.complete(c,'reply',p);
    assert.deepEqual(r.data,{status:'sent',verified:true});assert.equal(f.posts(),1);
  }
});
test('veneer questions never fall back to cleaning, old policies or a conflicting quote',async()=>{
  const reply='Veneers cost 200,000–500,000 won per tooth.\n\nWhat are your dental concerns?';
  assert.equal(answers.lofi_veneer.questions.length,5);
  for(const text of answers.lofi_veneer.questions){
    const f=fixture({text,reply}),e=await f.changes(),p=policy('lofi_veneer');
    assert.equal(e.templateId,'lofi_veneer');
    assert.equal((await startClaim(f,e,policy('lofi_cost'))).data,null);
    for(const activatedAt of ['2026-12-17T23:55:08.494Z',e.receivedAt])
      assert.equal((await startClaim(f,e,{...p,activatedAt})).data,null);
    const c=(await startClaim(f,e,p)).data;
    assert.deepEqual((await f.complete(c)).data,{status:'sent',verified:true});
    assert.equal(f.posts(),1);
  }
  const text=answers.lofi_veneer.questions[0];
  for(const source of [{clinicConflict:true},{treatmentConflict:true},{clinicIdentified:false},
    {clinicSlug:'other'},{videoClinic:'other'},{individualQuote:true},{existingQuote:0},{agreedPrice:0}]){
    assert(!(await fixture({text,source}).changes()).templateId);
    const flags={},f=fixture({text,source:flags}),c=await f.claim(await f.changes());
    Object.assign(flags,source);
    assert.equal((await f.complete(c)).data.status,'skipped');
    assert.equal(f.posts(),0);
  }
  assert(!(await fixture({text:text+' And whitening?'}).changes()).templateId);
});
test('activatedAt and mode are bound to claim, no legacy extension, no guessing topics',async()=>{
  const text='How much is whitening?',f=fixture({text}),e=await f.changes(),p=policy(e.templateId,'ON');
  assert.equal((await startClaim(f,e,{})).code,400);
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

const targetOf=({messageId,threadId,reviewRef,version})=>({messageId,threadId,reviewRef,version});
test('same-time arrivals preserve both keys and one stable text representative without automatic sending',async()=>{
  const f=fixture();
  f.list.unshift({...msg('file',''),is_unsupported:true});
  const events=async()=> (await f.call('changes')).data.events;
  const rows=await events();
  assert.equal(rows.length,2);
  assert.equal(new Set(rows.map(e=>e.id)).size,2);
  assert.equal(new Set(rows.map(e=>e.sameTimeGroup)).size,1);
  assert(rows.every(e=>e.sameTimeGroup&&e.unanswered&&e.externalChecked&&e.needsOriginal&&!e.templateId));
  assert.equal(rows.filter(e=>e.sameTimePrimary).length,1);
  const text=rows.find(e=>e.sameTimePrimary);
  assert.equal(text.id,hash(account+':a'));
  assert.equal(await f.claim(text),null);
  const c=(await f.call('context',targetOf(text))).data;
  assert(c.unanswered&&c.needsOriginal&&!c.complete&&!c.latest&&!c.replyEnabled);
  assert.equal(c.sendStatus,'none');assert.equal(c.sameTimeGroup,text.sameTimeGroup);
  f.list.reverse();
  const stable=await events();
  assert(rows.every(e=>stable.some(m=>e.id===m.id&&e.version===m.version&&e.sameTimePrimary===m.sameTimePrimary)));
  f.list.push(msg('other','Reply',true));
  assert((await events()).every(e=>e.kind==='unknown'&&e.unanswered===null&&!e.sameTimeGroup));
  f.list.unshift(msg('verified','Later reply',true,start-5000));
  assert((await events()).filter(e=>e.direction==='inbound').every(e=>e.kind==='resolved'&&!e.unanswered));
  assert.equal(f.posts(),0);
});
test('in-flight attempts remain uncertain for simultaneous arrivals',async()=>{
  const f=fixture({flags:{pending:true}});
  assert.equal((await f.call('status')).data.sameTimeInboundEnabled,true);
  f.list.push(msg('other','Additional question'));
  const data=(await f.call('changes')).data;
  assert(data.events.every(e=>e.kind==='unknown'&&e.sendStatus==='unknown'&&!e.sameTimeGroup&&!e.templateId));
  assert.equal(f.posts(),0);
});
test('same-time cancellations and truncated boundaries do not create duplicate decisions',async()=>{
  const f=fixture();
  f.list.push({...msg('cancelled','removed'),is_deleted:true},msg('third','second text'));
  const rows=(await f.call('changes')).data.events;
  assert.equal(rows.filter(e=>e.kind==='cancelled'&&!e.sameTimeGroup).length,1);
  assert.equal(rows.filter(e=>e.sameTimePrimary).length,1);
  f.thread.messages.paging={next:'more'};
  const partial=(await f.call('changes')).data.events;
  assert.equal(partial.filter(e=>e.kind==='unknown'&&!e.sameTimeGroup).length,2);
  assert.equal(f.posts(),0);
});
test('PC context is a scoped read only, never an approval to send',async()=>{
  const paths=[],o={text:'  Original text  ',onRead:p=>paths.push(p)},f=fixture(o);
  f.list.push(msg('previous','Answer',true,start-20000),msg('older','Earlier',false,start-30000));
  const row=targetOf(await f.changes());
  paths.length=0;
  o.forget=()=>assert.fail('unexpected persistence');
  const c=(await f.call('context',row)).data;
  assert.deepEqual(paths,['/thread','/222']);
  assert.equal(c.text,o.text);
  assert.equal(c.username,person.username);assert.equal(c.displayName,'Test User');
  assert(c.contextId&&c.contextEnabled&&!c.replyEnabled&&c.complete&&c.userTextVerified&&c.latest);
  assert(c.externalChecked&&c.unanswered&&!c.cancelled&&!c.changed&&!c.needsOriginal);
  assert.equal(c.draftPresent,null);assert.equal(c.ownerActive,null);
  assert.deepEqual(c.history.map(m=>[m.direction,m.text]),[['inbound','Earlier'],['outbound','Answer']]);
  assert.equal((await f.call('reply',{...row,mode:'ON',policyVerified:true,contextId:c.contextId,body:'No'})).error,'reply_disabled');
  assert.equal((await f.call('complete',{messageId:c.messageId,claimToken:c.contextId,action:'reply'})).code,400);
  const st=(await f.call('status')).data;
  assert(st.contextEnabled&&st.templateEnabled&&!st.replyEnabled);
  assert.equal(f.posts(),0);
});
test('reject foreign keys, changed account, expired reference and unscoped requests',async()=>{
  const f=fixture({text:'General'}),row=targetOf(await f.changes()),before=f.reads();
  for(const change of [{version:hash('v')},{messageId:hash('m')},{threadId:hash('p')},
    {reviewRef:undefined},{reviewRef:random()},{account:'other'},{limit:100},{text:'anything'}])
    assert.equal((await f.call('context',{...row,...change})).code,400);
  assert.equal((await f.call('context?since=0',row)).code,400);
  assert.equal((await f.call('context',row,{cookie:'session'})).code,403);
  assert.equal((await f.call('context',row,{authorization:''})).code,401);
  assert.equal((await f.call('context')).code,405);
  f.advance(7*86400000);
  assert.equal((await f.call('context',row)).code,400);
  assert.equal(f.reads(),before);
  const g=fixture({profileId:'333'}),t=targetOf(await g.changes());
  assert.equal((await g.call('context',t)).code,400);
  g.thread.participants.data[0]={id:'333'};
  assert.equal((await g.call('context',t)).code,400);
});
test('outside replies and follow-up inbound are distinguished from pending and incomplete',async()=>{
  for(const out of [true,false]){
    const f=fixture({text:'General'}),row=targetOf(await f.changes());
    f.list.unshift(msg('later','Follow-up',out,start-5000));
    f.thread.updated_time=f.list[0].created_time;
    const c=(await f.call('context',row)).data;
    assert(c.hasLater&&!c.latest&&c.externalChecked&&!c.contextId);
    assert.equal(c.history.at(-1).text,'Follow-up');
    assert.equal(c.changed,out);assert.equal(c.unanswered,!out);
    assert.equal(c.sendStatus,out?'sent':'none');
  }
  for(const opts of [{flags:{pending:'p'}},{flags:{receipt:{at:new Date(start),key:hash('missing')}}},
    {local:{latest:{at:new Date(start-1000),_id:hash('later')}}},
    {arrivals:[{_id:hash(account+':a'),at:new Date(start-10000),body:'modified'}]}]){
    const f=fixture({...opts,text:'General'}),row=targetOf(await f.changes());
    const c=(await f.call('context',row)).data;
    assert.equal(c.sendStatus,'unknown');assert.equal(c.unanswered,null);
    assert(!c.complete&&!c.contextId);
  }
});
test('unsent content never resurfaces and a missing original alone does not prove cancellation',async()=>{
  for(const state of ['removed','missing','masked','deleted']){
    const o={text:'must not return'},f=fixture(o),row=targetOf(await f.changes());
    if(state==='removed'||state==='masked')o.gone=row.messageId;
    if(state==='removed'||state==='missing')f.list.pop();
    if(state==='deleted')f.list[0].is_deleted=true;
    const c=(await f.call('context',row)).data;
    assert.equal(c.cancelled,state==='missing'?null:true);
    assert.equal(c.text,null);assert(!JSON.stringify(c).includes(o.text));
    assert(!c.complete&&!c.contextId);
  }
});
test('limited conversation, media, ambiguous time and missing evidence never count as a complete review',async()=>{
  for(const kind of ['long','media','unsupported','tie','unsigned','noName','blocked']){
    const f=fixture({text:'General',[kind]:true}),row=targetOf(await f.changes());
    if(kind==='long')for(let i=0;i<7;i++)f.list.push(msg('old'+i,'earlier',true,start-20000-i*1000));
    if(kind==='media')f.list[0].attachments={data:[{id:'privateattachment'}]};
    if(kind==='unsupported')f.list[0].is_unsupported=true;
    if(kind==='tie')f.list.push(msg('tie','reply',true));
    const c=(await f.call('context',row)).data;
    assert(!c.contextId&&!c.replyEnabled);
    if(kind==='blocked')assert.equal(c.contactAllowed,false);
    else assert(!c.complete);
    if(kind==='long')assert(c.historyLimited&&c.history.length===5);
    if(kind==='media')assert(c.attachment&&!JSON.stringify(c).includes('privateattachment'));
    if(kind==='unsupported')assert.equal(c.text,null);
  }
});

test('signed evidence query is indexed by clinic, thread and time with a hard limit',async()=>{
  const peer=hash(account+':'+other);
  const state=inboxState(null,async()=>({
    find(filter,options){
      assert.deepEqual(filter,{account,thread:peer,at:{$gte:new Date(start)},unsent:{$ne:true}});
      assert(options.maxTimeMS<=2500);
      return {sort(order){assert.deepEqual(order,{at:-1,_id:-1});return this},
        limit(n){assert.equal(n,21);return this},toArray(){return []}};
    }
  }));
  assert.deepEqual(await state.contextArrivals(account,peer,start),[]);
});
test('masked history and provider failure cannot restore text or imply no new messages',async()=>{
  const opts={text:'General'},f=fixture(opts);
  f.list.push(msg('old','removed body',true,start-20000));
  const row=targetOf(await f.changes());
  opts.gone=hash(account+':old');
  assert.deepEqual((await f.call('context',row)).data.history,[]);
  opts.onRead=()=>{throw Error('provider failed')};
  const failure=await f.call('context',row);
  assert.deepEqual(failure,{code:503,success:false,error:'unavailable'});
  assert.equal(f.posts(),0);
});

async function historyCase(change=()=>{},options={}){
  const at=new Date(start-10000),opts={text:'New question',flags:{lastSigned:at},
    local:{latest:{_id:hash(account+':a'),at},blocked:false}};
  Object.assign(opts,options);
  const f=fixture(opts);
  for(let i=0;i<6;i++)f.list.push(msg('prior'+i,'Previous',i%2===0,start-20000-i*1000));
  const row=targetOf(await f.changes());
  change(f,opts);
  const res=await f.call('context',row);
  assert.equal(res.code,200);assert.equal(f.posts(),0);
  assert.equal(res.data.replyEnabled,false);
  return res.data;
}
test('only older history omitted: latest verified text for manual review, no reply capability',async()=>{
  for(const change of [()=>{}, f=>{
    f.list.length=3;f.thread.messages.paging={next:'older'};
  },(f,o)=>{
    o.flags.attemptAt=new Date(start-21000);
    o.flags.receipt={key:hash(account+':prior0'),at:new Date(start-19000)};
  }]){
    const c=await historyCase(change);
    assert.equal(c.currentTextVerified,true);
    assert(c.historyLimited&&c.latest&&!c.complete&&!c.hasLater&&!c.needsOriginal);
    assert(c.externalChecked&&c.userTextVerified&&c.unanswered);
    assert.equal(c.text,'New question');assert.equal(c.contextId,null);
  }
  const full=await historyCase(f=>{f.list.length=5});
  assert(full.complete&&full.contextId&&!full.historyLimited&&!full.currentTextVerified);
});
test('any additional gap prevents the history exception',async()=>{
  for(const change of [
    f=>{f.list[0].message='Edited'},
    f=>{f.list[0].is_deleted=true},
    f=>{f.list[0].attachments={data:[{id:'file'}]}},
    f=>{f.list[2].is_unsupported=true},
    f=>{f.list[6].attachments={data:[{}]}},
    f=>{f.list[1]=msg('previous','Second open question',false,start-20000)},
    f=>{f.list[1].created_time=f.list[0].created_time},
    f=>{f.thread.updated_time=iso(start)},
    f=>{f.list.unshift(msg('later','Also',false,start-5000));f.thread.updated_time=f.list[0].created_time},
    f=>{f.list.unshift(msg('later','Answered',true,start-5000));f.thread.updated_time=f.list[0].created_time},
    f=>{f.list.length=1;f.thread.messages.paging={next:'unverified'}},
    (f,o)=>{o.flags.attemptAt=new Date(start-5000)},
    (f,o)=>{o.flags.lastSigned=new Date(start-9999)},
    (f,o)=>{o.flags.pending='sending'},
    (f,o)=>{o.local.blocked=true},
    (f,o)=>{o.local.latest=null},
    (f,o)=>{o.local.latest._id=hash('different')},
    (f,o)=>{o.noName=true},
    (f,o)=>{o.card=true},
    (f,o)=>{o.unsigned=true},
    (f,o)=>{o.gone=hash(account+':a')},
    (f,o)=>{o.arrivals=[{_id:hash(account+':missing'),body:'New question',at:new Date(start-10000)}]},
  ]){
    const c=await historyCase(change);
    assert.equal(c.currentTextVerified,false,String(change));
    assert.equal(c.contextId,null);
  }
});

test('only the new first-question contract can claim or complete, even for an old template',async()=>{
  const f=fixture(),page=(await f.call('changes')).data,e=page.events[0],p=policy(e.templateId);
  assert.equal(page.firstQuestionEnabled,true);
  assert.equal((await f.call('status')).data.firstQuestionEnabled,true);
  const {firstQuestion,...old}=p;
  const invalid=[{},old,{...old,firstQuestion:false},{...old,firstQuestion:'true'},{firstQuestion}];
  for(const args of invalid)assert.equal((await startClaim(f,e,args)).code,400);
  const c=(await startClaim(f,e,p)).data;
  for(const args of invalid){
    const r=await f.call('complete',{messageId:e.id,claimToken:c.claimToken,action:'reply',...args});
    assert.equal(r.code,400);
  }
  assert.equal(f.posts(),0);
  assert.deepEqual((await f.complete(c)).data,{status:'sent',verified:true});
  assert.equal(f.posts(),1);
});
test('verified whitening referral uses the updated first reply; later messages cannot claim',async()=>{
  const source={adTopicVerified:true,adTopic:'whitening'};
  const f=fixture({text:'Can I get more info on this?',source,
    reply:answers.lofi_whitening.reply+'\n\nWhat are your dental concerns?'});
  const e=await f.changes(),c=await f.claim(e);
  assert.equal(c.templateId,'lofi_whitening');
  assert.deepEqual((await f.complete(c)).data,{status:'sent',verified:true});
  assert.equal(await f.claim(e),null);assert.equal(f.posts(),1);
});

test('signed one-second conversation rounding is read-only and never relaxes template guards',async()=>{
  for(const offset of [1,2]){
    const f=fixture();
    f.thread.updated_time=iso(start-10000+offset*1000);
    const row=await f.changes();
    assert(!row.templateId);
    const c=(await f.call('context',targetOf(row))).data;
    assert.equal(c.externalChecked,offset===1);
    assert.equal(c.sendStatus,offset===1?'none':'unknown');
    assert.equal(f.posts(),0);
  }
  for(const opts of [{unsigned:true},{flags:{pending:'id'}},{flags:{nativeReply:hash('absent')}}]){
    const f=fixture(opts);
    f.thread.updated_time=iso(start-9000);
    const c=(await f.call('context',targetOf(await f.changes()))).data;
    assert(!c.complete&&!c.contextId);
    assert.equal(c.sendStatus,'unknown');
  }
});
test('revision status is local, reconciliation is bounded, and a missing native echo remains incomplete',async()=>{
  const opts={text:'Other',cache:true};
  const f=fixture(opts),status=async()=>(await f.call('status')).data;
  const delta=async()=>(await f.call('changes?since='+iso(start-20000))).data;
  assert((await status()).needsReconcile);
  assert((await delta()).complete);
  for(let i=0;i<12;i++)assert.equal((await status()).coverage.mode,'stored');
  assert.equal(f.reads(),1);
  f.advance(300000);assert((await status()).needsReconcile);
  opts.recent=[{nativeAt:new Date(start),peer:hash(account+':'+other),key:hash(account+':native'),direction:'out'}];
  assert((await delta()).gaps.includes('native_unconfirmed'));
  assert.equal((await status()).needsReconcile,false);
  opts.revision=hash('different');
  assert.equal((await status()).needsReconcile,true);
  f.list.unshift(msg('native','Native reply',true,start));
  f.thread.updated_time=iso(start);
  const latest=await delta();
  assert(latest.complete&&latest.events.some(e=>e.kind==='resolved'));
  assert.equal(f.posts(),0);
});

test('an unseen signed echo cannot authorize an automated reply or present as verified unanswered',async()=>{
  const f=fixture({flags:{nativeReply:hash(account+':echo')}});
  const event=await f.changes();
  assert(!event.externalChecked&&!event.templateId);
  assert.equal(event.unanswered,null);
  assert.equal(f.posts(),0);
});

import catalog from '../lib/clinic-instagram-wide-rules.mjs';
import {classifyWide} from '../lib/clinic-instagram-classifier.mjs';
const suffix='\n\nWhat are your dental concerns?';
const answer=id=>catalog.rules.find(r=>r.id==='lofi_'+id).reply;
function wideFixture(turns,opts={}){
  const messages=turns.map((body,i)=>msg('w'+i,typeof body==='string'?body:body.out,
    typeof body!=='string',start-10000-(turns.length-1-i)*5000)).reverse();
  opts.arrivals=messages.filter(m=>m.from.id===other).map(m=>({_id:hash(account+':'+m.id),
    at:new Date(m.created_time),body:m.message,types:[],userTextVerified:true,...opts.source}));
  opts.flags={lastSigned:new Date(start-10000),...opts.flags};
  const f=fixture(opts);
  f.list.splice(0,1,...messages);
  const query=async()=> (await f.call('changes?since='+iso(start-60000))).data;
  const params=(e,mode='ON')=>({...policy('wide',mode),wide:true,firstQuestion:e.firstReply,
    inboundIds:e.inboundIds,replyHash:e.replyHash,intentIds:e.intentIds,
    ...(e.infoOnlyVerified?{infoOnlyVerified:true}:{})});
  const claimWide=async(e,extra={})=>startClaim(f,e,{...params(e),...extra});
  const finishWide=(c,extra={})=>f.call('complete',{messageId:c.id,claimToken:c.claimToken,
    action:'reply',...params(c),...extra});
  return {...f,query,params,claimWide,finishWide,opts};
}
test('clinic catalog recognizes approved examples only in their proper context',()=>{
  for(const r of catalog.rules)for(const q of r.questions){
    assert.equal(r.inbox,'lofi');
    const firstReply=r.id!=='lofi_uninsured';
    const result=classifyWide({inbox:r.inbox,firstReply,firstContact:firstReply,followupVerified:!firstReply,
      previousIntent:'checkup',historyClear:true,inboundTexts:[q],adTopicVerified:true,adTopic:'general'},catalog);
    assert.deepEqual(result.intentIds,[r.id],q);
    assert.equal(result.reply,r.reply+(firstReply?suffix:''),q);
  }
});
test('wide FAQ preserves each event but only the head can claim and send one exact, verified response',async()=>{
  const reply=answer('whitening')+'\n\n'+answer('location')+suffix;
  let guard;
  const f=wideFixture(['Hey!','WHITNING prcie?','adress pls'],{reply,guard:g=>{guard=g}});
  assert.equal((await f.call('status')).data.wideEnabled,true);
  const p=await f.query(),[e]=p.events;
  assert(p.wideEnabled&&p.complete&&e.wideCandidate);
  assert.equal(p.events.filter(m=>m.wideCandidate).length,1);
  assert.deepEqual(e.inboundIds,p.events.map(m=>m.id).reverse());
  assert.equal(e.replyHash,hash(reply));assert.equal(e.expiresAt,iso(start+880000));
  assert.deepEqual(e.inboundTexts,['Hey!','WHITNING prcie?','adress pls']);
  for(const change of [{mode:'OFF'},{firstQuestion:false},{intentIds:['lofi_implant']},
    {activatedAt:iso(start-19000)},{replyHash:hash('wrong')},{inboundIds:[e.id]}])
    assert.equal((await f.claimWide(e,change)).data,null);
  const c=(await f.claimWide(e)).data;
  assert.deepEqual(c.intentIds,e.intentIds);
  assert.equal((await f.finishWide(c,{mode:'OFF'})).code,400);
  assert.equal((await f.finishWide(c,{body:'override'})).code,400);
  assert.deepEqual((await f.finishWide(c)).data,{status:'sent',verified:true});
  assert.deepEqual(guard.ids,e.inboundIds);
  assert.equal((await f.finishWide(c)).data.status,'unknown');assert.equal(f.posts(),1);
});
test('OFF retains one existing first intent only and never approves a new category',async()=>{
  for(const [q,ok] of [['Where r u locatd?',true],['How to book?',false],['opening hours',false],
    ['WHITENING COST & location?',false],['check up price?',false]]){
    const f=wideFixture([q]),e=(await f.query()).events[0];assert(e.wideCandidate,q);
    assert.equal(!!(await f.claimWide(e,{mode:'OFF'})).data,ok,q);
  }
});
test('verified followup after an insured checkup quote does not ask the first question again',async()=>{
  const reply=answer('uninsured'),f=wideFixture(['Scaling cost?',{out:answer('checkup')+suffix},'Without NHIS?'],{reply});
  const e=(await f.query()).events[0];
  assert(e.followupVerified&&!e.firstReply&&!e.firstContact);
  assert.equal(e.replyHash,hash(reply));assert.equal(e.previousIntent,'checkup');
  assert.equal((await f.claimWide(e,{mode:'OFF'})).data,null);
  assert.equal((await f.claimWide(e,{firstQuestion:true})).data,null);
  const c=(await f.claimWide(e)).data;assert.equal((await f.finishWide(c)).data.verified,true);
});
test('unresolved, conflicting, clinical and non-text turns never become a batch',async()=>{
  for(const turns of [['Without insurance?'],['Can I get more info on this?'],['How much does it cost?'],
    ['SureSmile price?'],['Where are you?','I have pain'],['I want an implant','location?'],
    ['How do I book?', 'tomorrow 3 pm?'],['Opening hours on Christmas?'],['Cancel my booking'],
    ['Address?',{out:'a custom price'},'hours?'],['Address?',{out:answer('location')+suffix},'address pls'],
    ['Hi','Location?','hours?','clinical diagnosis'],['Veneer price & Rosetta veneer price?']]){
    const f=wideFixture(turns);
    assert(!(await f.query()).events[0].wideCandidate);assert.equal(f.posts(),0);
  }
  for(const opts of [{flags:{manualUntil:new Date(start+30000)}},{flags:{pending:'x'}},{flags:{blocked:true}},
    {flags:{attemptAt:new Date(start-60000)}},{flags:{seen:[hash(account+':w0')]}},{noName:true},
    {source:{individualQuote:true}},{source:{userTextVerified:false}},{source:{types:['image']}}]){
    const f=wideFixture(['opening hours?'],opts);
    assert(!(await f.query()).events[0].wideCandidate);
  }
});
test('a new event, same-second ambiguity, changed source, draft or race cancels delivery',async()=>{
  for(const alter of [f=>f.list.unshift(msg('new','Wait')),f=>f.list.unshift(msg('out','answered',true)),
    f=>f.list[1].message='Hey',f=>f.list[0].is_deleted=true,f=>f.list[1].attachments={data:[{}]},
    f=>f.opts.arrivals[0].userTextVerified=false,f=>f.opts.flags.manualUntil=new Date(start+90000),
    f=>f.opts.hold=true,f=>f.thread.messages.paging={next:'more'},f=>f.list[1].created_time=f.list[0].created_time]){
    const f=wideFixture(['Hi','Location?']),e=(await f.query()).events[0];
    const c=(await f.claimWide(e)).data;assert(c);
    alter(f);assert.equal((await f.finishWide(c)).data.status,'skipped');assert.equal(f.posts(),0);
  }
});
test('wide post with missing receipt stays unknown, no retry',async()=>{
  const f=wideFixture(['Opening hours?'],{missingReceipt:true,reply:answer('hours')+suffix});
  const c=(await f.claimWide((await f.query()).events[0])).data;
  for(let i=0;i<2;i++)assert.deepEqual((await f.finishWide(c)).data,{status:'unknown',verified:false});
  assert.equal(f.posts(),1);
});

test('the official history and approved reply are checked again after a claim',async()=>{
  for(const mutate of [f=>f.list[1].message='different terms',f=>f.opts.flags.nativeReply='unseen',
    f=>f.opts.flags.pending='external',f=>f.opts.flags.blocked=true,
    f=>f.opts.flags.seen=[hash(account+':w2')],f=>f.opts.arrivals.pop()]){
    const f=wideFixture(['Where are you located?',{out:answer('location')+suffix},'Booking link?']);
    const e=(await f.query()).events[0];
    assert.equal(e.previousIntent,'location');
    const c=(await f.claimWide(e)).data;assert(c);
    mutate(f);assert.equal((await f.finishWide(c)).data.status,'skipped');
    assert.equal(f.posts(),0);
  }
});
test('wide requires a fresh complete delta and cannot use a historical review or stale bundle',async()=>{
  const f=wideFixture(['Hi','Implant cost?']);
  const e=(await f.query()).events[0];
  assert(e.wideCandidate);
  assert(!(await f.changes()).wideCandidate);
  const review=await f.call('changes',null,{'x-clinic-review':e.reviewRef});
  assert(!review.data.events.some(m=>m.wideCandidate));
  assert.equal((await f.claimWide({...e,reviewRef:review.data.events[0].reviewRef})).data,null);
  f.advance(885000);
  assert.equal((await f.claimWide(e)).data,null);
  assert.equal(f.posts(),0);
  for(const options of [{page:true},{signed:[{thread:'missing',_id:'absent',at:new Date(start-9000)}]}]){
    const partial=wideFixture(['Opening hours?'],options);
    const p=await partial.query();
    assert(!p.complete&&!p.events.some(m=>m.wideCandidate));
  }
});

test('booking and location together, and an insurance follow-up only with the correct context',async()=>{
  const f=wideFixture(['Where are you and how do I book?']);
  const e=(await f.query()).events[0];
  assert.deepEqual(e.intentIds,['lofi_location','lofi_booking']);
  assert.equal(e.replyHash,hash(answer('location')+'\n\n'+answer('booking')+suffix));
  assert.equal((await f.claimWide(e,{mode:'OFF'})).data,null);
  const q='And without insurance?';
  const follow=wideFixture(['Scaling price?',{out:answer('checkup')+suffix},q]);
  assert.equal((await follow.query()).events[0].replyHash,hash(answer('uninsured')));
  for(const turns of [[q],['Implant cost?',{out:answer('implant')+suffix},q]]){
    assert(!(await wideFixture(turns).query()).events[0].wideCandidate);
  }
});


test('reason codes explain a delta without exposing noncandidate text or changing the review key',async()=>{
  for(const [texts,opts,expected] of [
    [['Opening hours?'],{},'candidate'],[[question],{},'candidate'],
    [['How do I book?'],{noName:true},'profile'],[['Location?'],{flags:{blocked:true}},'contact'],
    [['Hello, help me with my case'],{},'no_match'],[['How much does it cost?'],{},'ambiguous'],
    [['Location?'],{source:{userTextVerified:false}},'unverified'],
    [['Location?'],{page:true},'coverage'],[['Location?'],{flags:{attemptAt:new Date(start-9000)}},'prior'],
    [['Where?',{out:'Custom'},'Location?'],{},'history']
  ]){
    const f=wideFixture(texts,opts);
    const e=(await f.query()).events[0];
    assert.equal(e.templateReason,expected);
    if(expected!=='candidate')assert(!e.templateId&&!e.inboundTexts&&!e.text&&!e.displayName);
    const review=(await f.call('changes',null,{'x-clinic-review':e.reviewRef})).data.events[0];
    assert.equal(review.version,e.version);
    assert(!review.templateReason&&!review.templateId);
    assert.equal(f.posts(),0);
  }
});
test('latest, time of day, age and unsupported are diagnostic only and do not trigger provider requests',async()=>{
  const a=wideFixture(['Hi','Location?']);
  const page=await a.query();
  assert.deepEqual(page.events.map(e=>e.templateReason),['candidate','not_latest']);
  assert.equal(a.reads(),2);
  const f=wideFixture(['Opening hours?']);
  f.list[0].is_unsupported=true;
  assert.equal((await f.query()).events[0].templateReason,'unsupported');
  assert.equal(f.reads(),1);
  const b=fixture({text:'Location?'});
  b.advance(900000);
  assert.equal((await b.changes()).templateReason,'expired');
  const g=fixture({text:'Location?'});
  g.advance(10*3600000);
  g.thread.updated_time=g.list[0].created_time=iso(start+10*3600000-10000);
  assert.equal((await g.changes()).templateReason,'outside_hours');
  assert.equal(g.reads(),1);
  assert(g.posts()===0&&f.posts()===0&&a.posts()===0);
});
test('latest scoped profile and prior outbound proof use exact UTF-8 without expanding the history',async()=>{
  const text='  Héllo! \n안녕하세요 👋  ';
  for(const limited of [true,false]){
    const paths=[];
    const c=await historyCase(f=>{f.list[1].message=text;if(!limited)f.list.length=4},
      {onRead:path=>paths.push(path)});
    assert.deepEqual(paths,['/111/conversations','/thread','/222']);
    assert(c.profileVerified&&c.priorOutboundVerified);
    assert.equal(c.priorOutboundAt,iso(start-20000));
    assert.equal(c.priorOutboundHash,hash(text));
    assert.equal(c.history.at(-1).text,text);
    assert.equal(c.currentTextVerified,limited);
    assert.equal(c.complete,!limited);
    assert.equal(c.history.length,limited?5:3);
    assert(!c.replyEnabled);
  }
});
test('an ambiguous or missing predecessor, unconfirmed send or mismatched receipt never yields outbound proof',async()=>{
  for(const change of [
    f=>{f.list[1].is_deleted=true},f=>{f.list[1].is_unsupported=true},
    f=>{f.list[1].attachments={data:[{}]}},f=>{f.list[1].message=''},
    f=>{f.list[1]=msg('new','More',false,start-13000)},
    f=>{f.list[1].created_time=iso(start-10000)},f=>{f.list[1].created_time=iso(start-19500);f.list[2].created_time=iso(start-20000)},
    (f,o)=>{o.flags.nativeReply=hash(account+':prior2')},
    (f,o)=>{o.flags.pending='sending'},(f,o)=>{o.flags.attemptAt=new Date(start-15000)},
    (f,o)=>{o.flags.attemptAt=new Date(start-24000);o.flags.receipt={at:new Date(start-21000),key:hash(account+':prior2')}},
    (f,o)=>{o.unsigned=true},(f,o)=>{o.local.blocked=true},(f,o)=>{o.local.latest=null}
  ]){
    const c=await historyCase(change);
    assert.equal(c.priorOutboundVerified,false,String(change));
    assert(!('priorOutboundAt' in c)&&!('priorOutboundHash' in c));
  }
});
test('missing or noncurrent profile is never attested; standalone profile does not imply a reply',async()=>{
  for(const change of [
    (f,o)=>{o.noName=true},f=>{f.list[0].is_deleted=true},
    f=>{f.list[0].message='edited'},f=>{f.list.shift()},
    f=>{f.list.unshift(msg('later','new',false,start-5000));f.thread.updated_time=f.list[0].created_time}
  ]){
    const c=await historyCase(change);
    assert.equal(c.profileVerified,false);
    assert.equal(c.priorOutboundVerified,false);
  }
  const f=fixture({text:'Hello'}),c=(await f.call('context',targetOf(await f.changes()))).data;
  assert(c.profileVerified&&!c.priorOutboundVerified);
  assert.equal(f.posts(),0);
});

// The extension changes the candidate window only, never the manual reply window.
import {systemHints} from '../lib/clinic-instagram.mjs';
const emptyPeer={id:'empty',updated_time:iso(start-1000),participants:{data:[clinic,{id:'333',username:'other_fixture'}]},messages:{data:[]}};
test('signed but empty conversation stays unresolved without suppressing an independent FAQ',async()=>{
  const peer=hash(account+':333'),at=new Date(start-1500);
  const signed=[{thread:peer,_id:hash('empty-latest'),at},{thread:peer,_id:hash('empty-older'),at:new Date(start-6000)}];
  const opts={extras:[emptyPeer],signed,peerFlags:{[peer]:{lastSigned:at}},reply:answer('location')+suffix};
  const f=wideFixture(['Hi','Address?'],{...opts});
  const p=await f.query();
  assert.equal(p.complete,false);assert.equal(p.partial,true);assert.deepEqual(p.gaps,['no_messages']);
  const blocked=p.events.find(e=>e.threadId===peer);
  assert(blocked.needsOriginal&&!blocked.externalChecked&&!blocked.threadVerified&&!blocked.templateId);
  const e=p.events.find(e=>e.wideCandidate);
  assert(e?.threadVerified);assert.equal(f.reads(),2);
  assert.equal((await f.call('status')).data.templateMetrics.isolatedCandidates,1);
  const c=(await f.claimWide(e)).data;
  assert(c?.threadVerified);assert.equal((await f.finishWide(c)).data.verified,true);assert.equal(f.posts(),1);
  for(const change of [
    {peerFlags:{}},{extras:[{...emptyPeer,messages:undefined}]},
    {extras:[{...emptyPeer,updated_time:iso(start-3000)}]},
    {extras:[{...emptyPeer,messages:{data:[],paging:{next:'cursor'}}}]},
    {extras:[emptyPeer,emptyPeer]},{page:true},
    {signed:[{...signed[0],_id:hash(account+':w0')}]},
    {signed:[{...signed[0],thread:hash('other')}]},
    {signed:[...signed,{...signed[0],_id:'bad'}]}
  ]){
    const g=wideFixture(['Location?'],{...opts,...change}),page=await g.query();
    assert(!page.complete&&!page.events.some(x=>x.threadVerified||x.templateId));assert.equal(g.posts(),0);
    const {isolatedCandidates,coverageReasons}= (await g.call('status')).data.templateMetrics;
    assert.equal(isolatedCandidates,0);assert.equal(Object.values(coverageReasons).reduce((a,b)=>a+b,0),1);
  }
});
test('approved generic price turn with greetings preserves the immediate treatment follow-up',async()=>{
  const out=answer('cost')+suffix,source={adTopicVerified:true,adTopic:'general'};
  for(const first of [['Hi','How much does it cost?'],['Hello, how much does it cost?'],['How much does it cost?','How much does it cost?']]){
    const f=wideFixture([...first,{out},'Teeth whitening'],{source,reply:answer('whitening')});
    const e=(await f.query()).events[0];assert(e.priceFollowupVerified&&!e.firstReply);
    assert.deepEqual(e.intentIds,['lofi_whitening']);
    assert.equal((await f.claimWide(e,{mode:'OFF'})).data,null);
    const c=(await f.claimWide(e)).data;
    assert.equal((await f.finishWide(c)).data.verified,true);assert.equal(f.posts(),1);
  }
  for(const [prompt,reply,topic] of [['How much does it cost?',out,{}],['How much does it cost?',out+'!',source],
    ['How much does it cost? I have pain',out,source],['How much does it cost?',out,{...source,adTopic:'whitening'}]]){
    const f=wideFixture(['Hi',prompt,{out:reply},'Teeth whitening'],{source:topic});
    assert(!(await f.query()).events.some(e=>e.templateId));assert.equal(f.posts(),0);
  }
});
test('a scoped empty peer preserves partial status and permits only a separate verified group',async()=>{
  const f=wideFixture(['Hello','Location?','Location?','Address?'],{extras:[emptyPeer],reply:answer('location')+suffix});
  const p=await f.query(),e=p.events.find(x=>x.wideCandidate);
  assert.deepEqual(p.gaps,['no_messages']);assert(p.partial&&!p.complete&&p.isolatedCoverageEnabled);
  assert(p.extendedTemplatesEnabled&&p.templateWindowMs===900000);
  assert.equal(p.events.filter(x=>x.threadVerified).length,4);
  assert.equal(p.events.find(x=>!x.threadVerified).kind,'unknown');
  assert.deepEqual(e.intentIds,['lofi_location']);assert.equal(e.inboundIds.length,4);
  assert.equal((await f.claimWide(e,{extended:false})).code,400);
  assert.equal((await f.claimWide(e,{activatedAt:iso(start-24000)})).data,null);
  const c=(await f.claimWide(e)).data;assert(c.threadVerified);
  assert.equal((await f.finishWide(c)).data.verified,true);
  assert.equal((await f.finishWide(c)).data.verified,false);
  const reads=f.reads(),m=(await f.call('status')).data.templateMetrics;
  assert.equal(f.reads(),reads);assert.equal(m.verified,1);assert.equal(m.attempts,1);
  assert.equal(m.gaps.no_messages,1);assert.equal(m.candidates,1);assert.equal(m.reasons.not_latest,3);
  assert(!JSON.stringify(m).includes('Location'));assert.equal(f.posts(),1);
});
test('common failure, same-peer missing reply and pagination do not authorize claims',async()=>{
  const native=peer=>({nativeAt:new Date(start),peer,key:hash(account+':unseen'),direction:'out'});
  for(const opt of [{extras:[{...emptyPeer,participants:undefined}]},{page:true},{missing:true},
      {recent:[native(hash(account+':'+other))]},{signed:[{thread:'missing',_id:'absent',at:new Date(start-9000)}]}]){
    const f=wideFixture(['Location?'],opt),p=await f.query();
    assert(!p.complete&&!p.events.some(e=>e.templateId||e.threadVerified));assert.equal(f.posts(),0);
  }
  const f=wideFixture([question],{recent:[native(hash(account+':333'))]});
  const p=await f.query(),e=p.events[0];assert(p.partial&&e.threadVerified&&e.templateId==='lofi_implant');
  const c=await f.claim(e);assert(c.threadVerified);f.opts.flags.manualUntil=new Date(start+60000);
  assert.equal((await f.complete(c)).data.status,'skipped');
  assert.equal(f.posts(),0);
});
test('entire 8-line turn, multiple intents, first arrival expiry and no renewal by newer messages',async()=>{
  const f=wideFixture(['Hi','Location','Location','Address?','opening hours','booking link','booking link','implant cost?']);
  const e=(await f.query()).events[0];assert.equal(e.inboundIds.length,8);
  assert.deepEqual(e.intentIds,['lofi_location','lofi_hours','lofi_booking','lofi_implant']);
  assert.equal(e.expiresAt,iso(start+855000));assert.equal((await f.claimWide(e,{mode:'OFF'})).data,null);
  f.advance(854999);const c=(await f.claimWide(e)).data;assert(c);f.advance(1);
  assert(!(await f.finishWide(c)).data?.verified);assert.equal(f.posts(),0);
  assert(!(await f.query()).events.some(x=>x.templateId));
  const g=fixture();g.advance(300001);assert((await g.changes()).templateId);
  g.advance(589999);assert(!(await g.changes()).templateId);
  for(const last of ['I have pain','SureSmile price','approval please','I need a discount']){
    const x=wideFixture(['Hi','Location?','Location?',last]);
    assert(!(await x.query()).events.some(y=>y.templateId));
  }
});
test('an immediate price clarification allows the specific follow-up only, with no repeated prompt',async()=>{
  const f=wideFixture(['How much?',{out:'What are your dental concerns?'},'Teeth whitning'],{reply:answer('whitening')});
  const e=(await f.query()).events[0];assert(e.priceFollowupVerified&&!e.firstReply&&e.previousIntent==='price');
  assert.equal((await f.claimWide(e,{mode:'OFF'})).data,null);
  const c=(await f.claimWide(e)).data;assert(c.priceFollowupVerified);
  assert.equal((await f.finishWide(c)).data.verified,true);
  for(const a of [['whitening'],['Hi',{out:'What are your dental concerns?'},'whitening'],
    ['How much?',{out:'custom offer'},'whitening'],['How much?',{out:'What are your dental concerns?'},'whitening safe?']]){
    const x=wideFixture(a);assert(!(await x.query()).events.some(y=>y.templateId));
  }
});
test('only content-free, signed markers are separated, never an unknown or an attachment',async()=>{
  const event={timestamp:start-20000,sender:person,recipient:clinic,referral:{source:'ADS',ad_id:'123'},message:{mid:'ad',ad_card:true}};
  const hints=e=>systemHints({object:'instagram',entry:[{id:account,messaging:[e]}]},account);
  const [hint]=hints(event);assert.equal(hint.peer,hash(account+':'+other));
  for(const message of [{mid:'ad'},{...event.message,text:'hello'},{...event.message,attachments:[{}]},{...event.message,is_deleted:true}])
    assert.equal(hints({...event,message}).length,0);
  assert.equal(hints({...event,sender:clinic}).length,0);
  for(const proof of [true,false]){
    const f=fixture({system:proof?hint.key:null});
    f.list.push(msg('ad','',false,start-20000));
    const p=(await f.call('changes?since='+iso(start-30000))).data;
    assert.equal(p.events.some(e=>e.kind==='system'&&e.systemVerified),proof);
    assert.equal(p.events.some(e=>!!e.templateId),proof);
    assert.equal(f.posts(),0);
  }
});
test('a unique, signed attachment can wake verification only; incomplete identity and timestamps cannot',async()=>{
  const at=new Date(start-10000),s={_id:hash(account+':w0'),thread:hash(account+':'+other),at,inboundVerified:true};
  for(const change of [{},{inboundVerified:false},{edited:true},{at:new Date(start-11000)}]){
    const f=wideFixture([''],{signed:[{...s,...change}]});
    const e=(await f.query()).events[0];assert(!e.templateId&&e.needsOriginal);
    assert.equal(!!e.inboundVerified,!Object.keys(change).length);
    if(e.inboundVerified)assert(e.kind==='unknown'&&e.checkedAt&&e.externalChecked&&e.threadVerified&&e.unanswered);
    assert.equal(f.posts(),0);
  }
});

test('fallback retains compact previews, independent isolation and the two-call list budget',async()=>{
  const f=wideFixture(['Hi','Address','Location','location'],{heavy:true,extras:[emptyPeer]});
  const p=await f.query();
  assert.deepEqual(p.gaps,['no_messages']);assert(p.partial&&!p.complete);
  assert.equal(f.reads(),3); // full list, compact list, existing profile verification
  assert.equal(p.events.find(e=>e.wideCandidate).inboundIds.length,4);
  assert.equal(f.posts(),0);
});
test('no reliable preview after two provider failures blocks the entire request',async()=>{
  const f=fixture({missing:true,bothFail:true});
  const response=await f.call('changes?since='+iso(start-20000));
  assert.equal(response.code,503);assert.equal(f.reads(),2);assert.equal(f.posts(),0);
});

test('old signed arrival outside a proven truncated peer is isolated, never marked collected',async()=>{
  const peer=hash(account+':333'),id=hash(account+':omitted');
  const old={...emptyPeer,updated_time:iso(start-5000),messages:{paging:{next:'older'},data:[
    {...msg('tail','old text',false,start-6000),from:{id:'333',username:'other_fixture'}}
  ]}};
  for(const [change,isolated] of [[{},true],[{at:new Date(start-5900)},false],
    [{thread:hash('unrelated')},false],[{_id:hash(account+':w0')},false]]){
    const f=wideFixture(['Where is the clinic?'],{extras:[old],signed:[{_id:id,thread:peer,at:new Date(start-12000),...change}]});
    const p=await f.query();
    assert(p.partial&&!p.complete&&p.gaps.includes('message_window'));
    assert.equal(p.gaps.includes('signed_unconfirmed'),!isolated);
    assert.equal(p.events.some(e=>e.threadId!==peer&&e.wideCandidate&&e.threadVerified),isolated);
    assert(!p.events.some(e=>e.threadId===peer&&(e.templateId||e.threadVerified)));
    assert.equal(f.posts(),0);
  }
});
import {inbound as signedInbound} from '../lib/clinic-instagram.mjs';
const infoQuestion='Hello, can I get more info on this?';
const infoReply='Yes, I can share more details.'+suffix;
const infoBoot=start-120000;
function infoFixture(texts=[infoQuestion],options={}){
  return wideFixture(texts,{boot:infoBoot,reply:infoReply,...options});
}
test('info-only first turn uses the same sealed plan at every gate and never quotes a price',async()=>{
  for(const texts of [[infoQuestion],['  HELLO,  can I get MORE info ON this? '],[infoQuestion,infoQuestion]]){
    const f=infoFixture(texts);
    for(const m of f.opts.arrivals)m.body=m.body.trim();
    const p=await f.query(),[e]=p.events;
    assert(p.infoOnlyEnabled&&e.infoOnlyVerified&&e.firstReply&&e.firstContact&&e.threadVerified);
    assert.deepEqual(e.intentIds,['lofi_info']);assert.equal(e.replyHash,hash(infoReply));
    assert.equal(e.inboundIds.length,texts.length);
    for(const change of [{mode:'OFF'},{infoOnlyVerified:undefined},{intentIds:['lofi_whitening']},
      {activatedAt:iso(start-10000)},{replyHash:hash('overridden')}])
      assert(!(await f.claimWide(e,change)).data?.claimToken);
    const c=(await f.claimWide(e)).data;assert(c.infoOnlyVerified&&c.threadVerified);
    assert.equal((await f.finishWide(c,{infoOnlyVerified:undefined})).code,400);
    assert.deepEqual((await f.finishWide(c)).data,{status:'sent',verified:true});
    assert(!(await f.finishWide(c)).data?.verified);assert.equal(f.posts(),1);
  }
});
test('info-only is new, single-intent, ON-only and does not override campaign templates',async()=>{
  for(const [topic,template] of [['whitening','lofi_whitening'],['general','lofi_meta']]){
    const f=infoFixture([infoQuestion],{source:{adTopicVerified:true,adTopic:topic}});
    const [e]=(await f.query()).events;assert.equal(e.templateId,template);assert(!e.infoOnlyVerified);
    assert.equal((await f.claim(e)).templateId,template);assert.equal(f.posts(),0);
  }
  for(const [texts,options] of [
    [[infoQuestion],{boot:start-10000}],[[infoQuestion],{boot:start-9000}],
    [[infoQuestion,infoQuestion],{boot:start-12000}],
    [['Can I get more info on this?']],[[infoQuestion+' I have pain']],[[infoQuestion,'How much?']],
    [['Hi',infoQuestion]],[[infoQuestion,{out:'Already answered'},infoQuestion]],
    [[infoQuestion],{source:{adTopic:'unverified'}}],[[infoQuestion],{source:{edited:true}}],
    [[infoQuestion],{source:{clinicConflict:true}}],[[infoQuestion],{source:{types:['image']}}],
    [[infoQuestion],{blocked:true}],[[infoQuestion],{flags:{pending:'busy'}}],
    [[infoQuestion],{flags:{manualUntil:new Date(start+10000)}}],[[infoQuestion],{noName:true}]
  ]){
    const f=infoFixture(texts,options);
    assert(!(await f.query()).events.some(e=>e.templateId),JSON.stringify([texts,options]));
    assert.equal(f.posts(),0);
  }
});
test('signed shared post requires an unambiguous Instagram permalink and a matching empty provider row',async()=>{
  const share={type:'share',payload:{url:'https://www.instagram.com/p/fixture_ABC/'}};
  const row=message=>signedInbound({object:'instagram',entry:[{id:account,messaging:[{
    sender:person,recipient:clinic,timestamp:start-15000,message:{mid:'w0',...message}
  }]}]},account)[0];
  const post=row({attachments:[share]});
  assert(post.sharedPostVerified);assert(!JSON.stringify(post).includes('fixture_ABC'));
  for(const m of [{attachments:[share],text:'hi'},{attachments:[share,share]},
    {attachments:[{...share,type:'image'}]},{attachments:[{type:'reel',payload:{url:'https://www.instagram.com.invalid/p/test/'}}]},
    {attachments:[share],reply_to:{}},{attachments:[share],is_deleted:true}]){
    assert(!row(m)?.sharedPostVerified);
  }
  for(const variant of ['ok','unknown','unsent','edited','different_id','time','unsupported','attached','later','changed']){
    const f=infoFixture(['',infoQuestion]);f.opts.arrivals[1]={...post};
    const card=f.opts.arrivals[1];
    if(variant==='unknown')delete card.sharedPostVerified;
    if(variant==='unsent')card.unsent=true;
    if(variant==='edited')card.edited=true;
    if(variant==='time')card.at=new Date(start-16000);
    if(variant==='different_id')card._id=hash('foreign');
    if(variant==='unsupported')f.list[1].is_unsupported=true;
    if(variant==='attached')f.list[1].attachments={data:[{id:'file'}]};
    const p=await f.query(),e=p.events.find(x=>x.infoOnlyVerified);
    if(!['ok','later','changed'].includes(variant)){
      assert(!e&&!p.events.some(x=>x.templateId||x.systemVerified),variant);continue;
    }
    const system=p.events.find(x=>x.kind==='system');
    assert(system.systemVerified&&system.direction==='system'&&!system.unanswered&&system.templateId===null);
    assert(e?.infoOnlyVerified);
    const c=(await f.claimWide(e)).data;assert(c.infoOnlyVerified);
    if(variant==='later')f.list.unshift(msg('other','replied',true,start-500));
    if(variant==='changed')card.edited=true;
    assert.equal((await f.finishWide(c)).data.verified,variant==='ok');
    assert.equal(f.posts(),variant==='ok'?1:0);
  }
});
test('context distinguishes reconciliation failures from delivery evidence without unlocking a send',async()=>{
  for(const reason of ['send_pending','receipt_missing','signed_gap','timestamp_mismatch','ambiguous_order']){
    const f=fixture({flags:reason==='send_pending'?{pending:'p'}:reason==='receipt_missing'?{receipt:{at:new Date(start),key:hash('missing')}}:{},
      ...(reason==='signed_gap'?{arrivals:[{_id:hash(account+':a'),at:new Date(start-10000),body:'edited'}]}:{})});
    if(reason==='timestamp_mismatch')f.thread.updated_time=iso(start-8000);
    if(reason==='ambiguous_order')f.list.push(msg('b','older',false,start-14000),msg('c','older',false,start-14000));
    const e=await f.changes(),d=(await f.call('context',targetOf(e))).data;
    assert.equal(d.checkReason,reason);assert.equal(d.sendStatus,'unknown');assert(!d.complete&&!d.contextId);
    assert.equal(f.posts(),0);
  }
});
test('only a strictly older tie behind the verified reply can supply a manual current-only excerpt',async()=>{
  for(const variant of ['short','limited','older-page','native','receipt','multiple']){
    const paths=[];
    const c=await historyCase((f,o)=>{
      f.list[3].created_time=f.list[2].created_time;
      if(variant==='short')f.list.length=4;
      if(variant==='older-page')f.thread.messages.paging={next:'more'};
      if(variant==='native')o.flags.nativeReply=hash(account+':prior0');
      if(variant==='multiple')f.list[6].created_time=f.list[5].created_time;
      if(variant==='receipt'){
        o.flags.attemptAt=new Date(start-21000);
        o.flags.receipt={key:hash(account+':prior0'),at:new Date(start-19000)};
      }
    },{onRead:path=>paths.push(path)});
    assert.deepEqual(paths,['/111/conversations','/thread','/222']);
    assert.equal(c.checkReason,'prior_tie_isolated',variant);
    assert(c.priorTieIsolated&&c.historyLimited&&!c.complete&&!c.replyEnabled&&!c.contextId);
    assert(c.userTextVerified&&c.currentTextVerified&&c.profileVerified&&c.priorOutboundVerified);
    assert(c.latest&&!c.changed&&!c.needsOriginal&&c.externalChecked&&c.unanswered&&!c.cancelled&&!c.hasLater);
    assert.equal(c.sendStatus,'none');
    assert.equal(c.text,'New question');
    assert.deepEqual(c.history,[{direction:'outbound',at:iso(start-20000),text:'Previous',attachment:false}]);
    assert.equal(c.priorOutboundHash,hash('Previous'));
  }
});
test('historical tie isolation cannot bypass other gaps, same-second turns or uncertain delivery',async()=>{
  for(const change of [
    f=>{f.list[1].created_time=f.list[0].created_time},
    f=>{f.list[1].created_time=iso(start-10000);f.list[0].created_time=iso(start-9950)},
    f=>{f.list[2].created_time=f.list[1].created_time},
    f=>{f.list[2].created_time=iso(start-19999)},
    f=>{f.list[1]=msg('other','second question',false,start-16000)},
    f=>{f.list[1].is_deleted=true},f=>{f.list[0].is_deleted=true},
    f=>{f.list[1].attachments={data:[{}]}},f=>{f.list[3].is_unsupported=true},
    f=>{f.list[0].message='changed'},f=>{f.list[2].to.data=[]},
    f=>{f.list.unshift(msg('later','already answered',true,start-1000));f.thread.updated_time=iso(start-1000)},
    f=>{f.thread.updated_time=iso(start-2000)},
    (f,o)=>{o.flags.pending='pending'},(f,o)=>{o.flags.blocked=true},
    (f,o)=>{o.flags.nativeReply=hash(account+':prior2')},
    (f,o)=>{o.flags.attemptAt=new Date(start-21000)},
    (f,o)=>{o.flags.receipt={key:hash('unknown'),at:new Date(start-1000)}},
    (f,o)=>{o.flags.attemptAt=new Date(start-18000);o.flags.receipt={key:hash(account+':prior0'),at:new Date(start-17000)}},
    (f,o)=>{o.flags.manualUntil=new Date(start+2000)},(f,o)=>{o.local.blocked=true},
    (f,o)=>{o.flags.lastSigned=new Date(start-8000)},(f,o)=>{o.local.latest=null},
    (f,o)=>{o.unsigned=true},(f,o)=>{o.noName=true},(f,o)=>{o.card=true},
    (f,o)=>{o.arrivals=[{_id:hash(account+':missing'),body:'New question',at:new Date(start-10000)}]}
  ]){
    const c=await historyCase((f,o)=>{
      f.list[5].created_time=f.list[4].created_time;
      change(f,o);
    });
    assert(!c.priorTieIsolated&&!c.currentTextVerified&&!c.priorOutboundVerified,String(change));
    assert(!c.contextId&&!c.replyEnabled&&!c.complete);
    if(!c.cancelled&&!c.sameTimeGroup)assert.equal(c.sendStatus,'unknown',String(change));
  }
});
