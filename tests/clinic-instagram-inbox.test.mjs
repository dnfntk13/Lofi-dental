import test from 'node:test';
import {clinicSnapshots} from '../lib/clinic-instagram-snapshots.mjs';
import {requestHints} from '../lib/clinic-instagram-history.mjs';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {createInbox,cancellations,inboxState,peerKey} from '../lib/clinic-instagram-inbox.mjs';
import {createClinicInstagram} from '../lib/clinic-instagram.mjs';

const account='111',other='222',peer=peerKey(account,other);
const clinic={id:account},patient={id:other,username:'test_profile'};
const time=Date.parse('2026-12-16T02:30:00Z');
const make=(id,out=false,delta=0,body='Example')=>({id,from:out?clinic:patient,to:{data:[out?patient:clinic]},message:body,created_time:new Date(time+delta).toISOString()});
const payload=(out=false)=>({sender:out?clinic:patient,recipient:out?patient:clinic,message:{mid:'abc',is_deleted:true}});
const signed=e=>({object:'instagram',entry:[{id:account,messaging:[e]}]});
const origin='https://lofiesthetic.com';
function fixture(opts={}){
  let clock=time+5000,latestRead,unknown=false,dup=new Set(),calls=0;
  const revoked=new Map(),posted=[];
  const state={
    async revision(a){assert.equal(a,account);return opts.revision||'sample'},
    async forget(a,list){for(const r of list)revoked.set([r.peer,r.key,r.direction].join(),r)},
    async mask(a,items){for(const m of items)if(revoked.has([m.peer,m.key,m.direction].join())){m.body='';m.unsent=true}},
    async flags(){return new Map([[peer,{pending:unknown,seen:[latestRead],blocked:opts.blocked}]])},
    async mark(a,p,m){assert.equal(p,peer);latestRead=m.key},
    async removed(){return []},
    async localCheck(){return opts.local||{}},
    async reserve(a,p,now,fp){if(unknown||dup.has(fp))return null;unknown=true;return async r=>{if(r)dup.add(fp);unknown=false}}
  };
  const list=opts.list||[make('abc')];
  const row={id:'thread',updated_time:new Date(time).toISOString(),participants:{data:[clinic,patient]},messages:{data:list}};
  const box={seal:(k,v)=>JSON.stringify(v),open:(k,v)=>JSON.parse(v)};
  const inbox=createInbox({snapshots:opts.snapshots,account,box,origin,hints:opts.hints,now:()=>clock,store:{state},credential:async()=>({token:'fixture'}),
    readRaw:async req=>Buffer.from(JSON.stringify(req.data)),graph:'https://test.invalid',
    read:async (path,args,token,schema)=>{
      if(opts.onRead)opts.onRead(path,args);
      if(opts.nestedFailure&&path==='/thread'&&args.fields.includes('messages'))throw Object.assign(Error(),{reason:'provider_error'});
      if(opts.pages&&path.endsWith('conversations'))return schema.parse(opts.pages(args,row));
      if(opts.fallback&&path.endsWith('conversations')){
        if(args.fields.includes('messages'))throw Object.assign(Error(),{reason:'provider_error'});
        return schema.parse({data:[{...row,messages:undefined}]});
      }
      if(path.endsWith('conversations')&&args.limit==='6'){
        assert.equal(args.fields.includes('messages'),false);
        return schema.parse({data:[{...row,messages:undefined}],paging:{next:'next',cursors:{after:'after'}}});
      }
      if(opts.failDetail)throw Object.assign(Error(),{reason:'provider_error'});
      return schema.parse(path.endsWith('conversations')?{data:[row]}:path.endsWith('/messages')?row.messages:row);
    },
    fetchMeta:async(url,opts2)=>{
      calls++;posted.push(JSON.parse(opts2.body).message.text);
      assert.equal(url,'https://test.invalid/111/messages');assert.equal(opts2.method,'POST');
      assert.equal(JSON.parse(opts2.body).recipient.id,other);
      if(opts.timeout)throw Error();
      if(opts.reject)return Response.json({error:{code:10,error_subcode:123,message:'never expose provider text'}},{status:403});
      return Response.json({recipient_id:opts.wrong?'333':other,message_id:'new'+calls});
    }});
  const request=(path='',data,extra={})=>inbox('/inbox'+path,{method:data?'POST':'GET',data,headers:{
    origin,'content-type':'application/json','x-clinic-action':'manual',
    'x-clinic-thread':box.seal('',{exp:clock+2000,other,id:'thread'}),...extra}},(status,b)=>({status,...b}));
  const send=async(body='Hello',submissionId=randomUUID())=>{
    const {latest,inbound,version}=await request();
    return request('/send',{latest,inbound,version,body,submissionId});
  };
  return {request,send,posted,list,row,state,calls:()=>calls,tick:n=>{clock+=n}};
}
test('only exact signed pairs can tombstone; both directions, messages changes and replay',async()=>{
  for(const out of [true,false]){
    const e=payload(out),data=signed(e);
    const del=cancellations(data,account);
    assert.equal(del[0].peer,peer);assert.equal(del[0].direction,out?'out':'in');
    assert.deepEqual(cancellations({object:'instagram',entry:[{id:account,changes:[{field:'messages',value:e}]}]},account),del);
    assert.deepEqual(cancellations(data,'333'),[]);
    for(const invalid of [{sender:clinic,recipient:clinic},{message:{mid:'abc'}},{message:{mid:'abc',is_deleted:'true'}},{recipient:{id:'bad'}}])
      assert.deepEqual(cancellations(signed({...e,...invalid}),account),[]);
    const f=fixture({list:[make('abc',out)]});
    for(const wrong of [{direction:out?'in':'out'},{peer:'wrong'},{key:'unknown'}]){
      await f.state.forget(account,[{...del[0],...wrong}]);
      assert.equal((await f.request()).items[0].body,'Example');
    }
    await f.state.forget(account,del);
    assert.equal((await f.request()).items[0].unsent,true);
    assert(!JSON.stringify(await f.request('',null,{'x-clinic-thread':''})).includes('Example'));
    assert(!JSON.stringify(await f.request()).includes('Example'));
  }
});
test('explicit removal survives stale fetch, missing data alone does not mark unsent',async()=>{
  const f=fixture();const item=f.list[0];
  f.list.pop();assert.equal((await f.request()).items.length,0);
  f.list.push(item);assert.equal((await f.request()).items[0].body,'Example');
  item.is_deleted=true;assert.equal((await f.request()).items[0].body,'');
  delete item.is_deleted;assert.equal((await f.request()).items[0].unsent,true);
});
test('read state does not answer; stale view, wrong person and wrong origins cannot send',async()=>{
  const f=fixture();const {latest,inbound,version,unread}=await f.request();
  assert(unread);const v={latest,inbound,version};
  assert.equal((await f.request('/read',v)).read,true);
  const again=await f.request();assert(!again.unread&&again.unanswered);
  assert.equal((await f.request('/send',{...v,body:'x'},{origin:'https://example.org'})).status,403);
  f.list.unshift(make('extra',false,2000));
  assert.equal((await f.request('/send',{...v,body:'x'})).error,'changed');
  assert.equal((await f.request('/read',v)).error,'changed');
  assert((await f.request()).unread);
  f.row.participants.data[1]={id:'333'};
  assert.equal((await f.send()).error,'unverified');assert.equal(f.calls(),0);
});
test('manual replies only, follow-on allowed; 24h boundary, denied contacts and unknown lock',async()=>{
  const f=fixture();
  assert((await f.send()).sent);f.list.unshift(make('new1',true,1000,'Hello'));
  assert((await f.send('  Hello ')).sent);
  assert((await f.send('Another reply')).sent);
  assert((await f.send('Another  reply')).sent);
  f.tick(86400000-5000);
  assert.equal((await f.send('Late')).error,'expired');assert.equal(f.calls(),4);
  for(const options of [{blocked:true},{list:[make('abc',false,0,'Please do not contact me')]},{local:{blocked:true}}]){
    const b=fixture(options);assert.equal((await b.send()).error,'blocked');assert.equal(b.calls(),0);
  }
  for(const options of [{timeout:true},{wrong:true}]){
    const u=fixture(options);assert.equal((await u.send()).error,'unknown');assert.equal((await u.send('next')).error,'unknown');assert.equal(u.calls(),1);
  }
  assert.deepEqual(await fixture({reject:true}).send(),{status:409,error:'rejected',code:10,subcode:123});
});
test('exact manual text, distinct submissions, and replay protection independent of content',async()=>{
  const f=fixture();
  const body='  한글 🇰🇷 ￥ 価格 99% https://example.org/?q=hi&price=0\n'+'가'.repeat(1200)+'\n   ';
  const id=randomUUID();
  assert((await f.send(body,id)).sent);
  assert.equal((await f.send(body,id)).error,'reserved');
  assert.equal((await f.send('different',id)).error,'reserved');
  assert((await f.send(body)).sent);
  f.list.unshift(make('new2',true,1000,body));
  assert((await f.send(body)).sent);
  assert((await f.send('Do not contact me')).sent);
  assert.equal((await f.send('')).error,'invalid');
  assert.equal((await f.send(body,'not-an-id')).error,'invalid');
  assert.deepEqual(f.posted,[body,body,body,'Do not contact me']);
});
test('verified inbound attachments and ties allow manual replies only on the same current pair',async()=>{
  for(const list of [[{...make('image',false,0,''),is_unsupported:true}],
    [make('same1'),make('same2')]]){
    const f=fixture({list});
    assert((await f.send('Yes')).sent);
    assert.equal(f.calls(),1);
  }
  for(const opts of [{local:{latest:{at:new Date(time+1),_id:'missing'}}},
    {list:[make('only-out',true)]},{list:[make('known'),{...make('broken'),to:undefined}]}]){
    const f=fixture(opts);assert(!(await f.send()).sent);assert.equal(f.calls(),0);
  }
});
test('atomic reservation for simultaneous clicks and immutable identity filter for clearing',async()=>{
  const f=fixture();
  const responses=await Promise.all([f.send(),f.send()]);
  assert.equal(responses.filter(s=>s.sent).length,1);assert.equal(f.calls(),1);
  let changed,filter;
  const state=inboxState(()=>({async updateOne(){}}),async()=>({async updateOne(q,u){filter=q;changed=u}}));
  const [del]=cancellations(signed(payload()),account);
  await state.forget(account,[del]);
  assert.deepEqual(filter,{account,_id:del.key,thread:peer});
  assert.deepEqual(changed.$set,{unsent:true,body:'',types:[]});
});
test('fallback is unknown, preview checks are read-only and do not resolve empty or ambiguous data',async()=>{
  const list={'x-clinic-thread':''};
  for(const out of [true,false]){
    const f=fixture({fallback:true,list:[make('abc',out)]});
    const page=await f.request('',null,list);
    assert.equal(page.previews,false);assert.equal(page.reviewCount,1);
    assert.equal(page.items[0].unanswered,null);assert.equal(page.items[0].unread,null);
    assert.equal(page.items[0].reviewRequired,true);
    const headers={'x-clinic-thread':page.items[0].thread};
    const checked=await f.request('/preview',null,headers);
    assert.equal(checked.reviewRequired,false);assert.equal(checked.unanswered,!out);
    assert.equal(checked.preview.direction,out?'out':'in');assert(!checked.items);
    assert.equal((await f.request()).unread,!out);
    assert.equal((await f.request('/preview',{},headers)).status,405);
    assert.equal((await f.request('/preview',null,headers)).error,'checked_recently');
    f.tick(60000);
    assert.equal((await f.request('/preview')).status,200);assert.equal(f.calls(),0);
  }
  for(const data of [[],[make('a'),make('b',true)],[{...make('a'),from:undefined}],[{...make('a'),is_deleted:true}]]){
    const f=fixture({list:data});
    const page=await f.request('',null,list);
    assert.equal(page.reviewCount,1);assert.equal(page.items[0].unanswered,null);
    assert.equal((await f.request('/preview')).reviewRequired,true);
  }
  const f=fixture({fallback:true,failDetail:true});
  await assert.rejects(f.request('/preview'),{reason:'provider_error'});
  assert.equal((await f.request('',null,list)).items[0].unanswered,null);
});
test('same timestamp inbound media and text stay unanswered in list, preview and detail',async()=>{
  const photo={...make('photo',false,0,''),is_unsupported:true},text=make('abc',false,0,'Question');
  for(const list of [[photo,text],[text,photo]]){
    const f=fixture({list});
    const page=await f.request('',null,{'x-clinic-thread':''});
    assert.equal(page.reviewCount,0);
    const preview=await f.request('/preview'),detail=await f.request();
    for(const row of [page.items[0],preview,detail]){
      assert.equal(row.reviewRequired,false);assert.equal(row.unanswered,true);
      assert.equal(row.unread,true);assert.equal(new Set(row.simultaneousInbound).size,2);
      if(row.preview)assert.equal(row.preview.body,'Question');
    }
    assert.equal(detail.items.length,2);assert.equal(f.calls(),0);
    list.push(make('out',true));
    assert.equal((await f.request()).unanswered,null);
    list.unshift(make('later',true,1000));
    assert.equal((await f.request()).unanswered,false);
  }
});
test('the provisional list never marks messages read, decides reply status or advances the full cursor',async()=>{
  const f=fixture();
  const fast=await f.request('',null,{'x-clinic-thread':'','x-clinic-index':'1'});
  assert(fast.index&&fast.limited);assert.equal(fast.next,null);assert.equal(fast.items[0].unanswered,null);
  assert.equal(fast.items[0].preview,undefined);
  const detailed=await f.request('',null,{'x-clinic-thread':fast.items[0].thread});
  assert(detailed.unread&&detailed.unanswered);assert.equal(f.calls(),0);
});
test('preview budget is shared, rejects wrong pairs and resets after a minute',async()=>{
  const f=fixture();
  for(let i=0;i<7;i++){
    const other=String(222+i);
    f.row.participants.data[1]={id:other};f.list[0].from={id:other};
    const t=(await f.request('',null,{'x-clinic-thread':''})).items[0];
    const result=await f.request('/preview',null,{'x-clinic-thread':t.thread});
    assert.equal(result.status,i<6?200:429);
  }
  f.tick(60001);assert.equal((await f.request('/preview')).error,'unverified');
  assert.equal(f.calls(),0);
});
test('admin auth gates all inbox endpoints',async()=>{
  const handler=createClinicInstagram({env:{}});
  for(const route of ['', '/send','/read','/removed','/preview','/media','/react','/attach','/resolve','/revision']){
    await handler({method:'POST'},{writeHead(s){assert.equal(s,401)},end(){}},new URL(origin+'/api/admin/instagram-crm/inbox'+route),false);
  }
});

test('first inquiry is an inbound-only complete visible thread, never a folder assertion',async()=>{
  const f=fixture({list:[make('second',false,1000),make('first')]});
  const head={'x-clinic-thread':''};
  const result=await f.request('',null,head);
  assert.equal(result.items[0].firstInquiry,true);
  assert.equal(result.items[0].history,undefined);
  assert.equal((await f.request('/preview')).firstInquiry,true);
  assert.equal((await f.request()).firstInquiry,true);
  f.row.messages.paging={next:'next'};
  assert.equal((await f.request()).firstInquiry,false);
  assert.equal((await f.request('',null,head)).items[0].firstInquiry,false);
  delete f.row.messages.paging;
  f.list.unshift(make('response',true,3000));
  assert.equal((await f.request()).firstInquiry,false);
  for(const item of [{...make('f'),is_deleted:true},{...make('f'),from:undefined},{...make('f'),is_unsupported:true}]){
    assert.equal((await fixture({list:[item]}).request()).firstInquiry,false);
  }
  assert.equal(f.calls(),0);
});
test('fresh signed peer is resolved by its scoped sender, then manually replied to with fresh verification',async()=>{
  let now=time+5000;
  const hints=requestHints(account,'test-secret','test-salt',()=>now);
  const key='stored';
  hints.remember(peer,key,'333',new Date(time));
  assert.equal(hints.lookup(peer,key),null);
  hints.remember(peer,key,other,new Date(time));
  assert.equal(hints.lookup(peer,'different'),null);
  const paths=[];
  const f=fixture({hints,nestedFailure:true,onRead:(path,args)=>paths.push([path,args]),local:{latest:{_id:key,at:new Date(time-2000)}}});
  const headers={'x-clinic-thread':'','x-clinic-peer':peer};
  assert.equal((await f.request('/revision',null,headers)).revision,'sample');
  assert.equal(paths.length,0);
  const ref=await f.request('/resolve',null,headers);
  assert.equal(paths[0][1].user_id,other);
  assert.equal(ref.peer,peer);assert.equal(ref.unread,null);
  assert.equal(f.calls(),0);
  const detail=await f.request('',null,{'x-clinic-thread':ref.thread});
  assert.equal(detail.unread,true);assert.equal(detail.firstInquiry,true);
  assert((await f.send('Hello')).sent);
  assert.equal(f.calls(),1);
  now=time+86400000;
  assert.equal(hints.lookup(peer,key),null);
});
test('resolve can find old receipts by exact peer across pages, refuses nonmatching, absent or ambiguous pairs',async()=>{
  const local={latest:{_id:'stored',at:new Date(time)}},headers={'x-clinic-thread':'','x-clinic-peer':peer};
  const f=fixture({local,pages:(args,row)=>args.after?{data:[row]}:{data:[],paging:{next:'more',cursors:{after:'page2'}}}});
  assert.equal((await f.request('/resolve',null,headers)).peer,peer);
  assert.equal((await f.request('/resolve',null,headers)).status,429);
  assert.equal((await fixture().request('/resolve',null,headers)).error,'unverified');
  assert.equal((await fixture().request('/resolve',{},headers)).status,405);
  for(const data of [[],[{id:'thread',updated_time:new Date(time).toISOString(),participants:{data:[clinic,{id:'444'}]}}]]){
    const bad=fixture({local,pages:()=>({data})});
    assert.equal((await bad.request('/resolve',null,headers)).error,'not_listed');
    assert.equal(bad.calls(),0);
  }
  const dup=fixture({local,pages:(_,row)=>({data:[row,row]})});
  assert.equal((await dup.request('/resolve',null,headers)).error,'unverified');
  assert.equal(f.calls(),0);
});

test('stored display coalesces two tabs, filters and reopening; a send rechecks a changed original',async()=>{
  let reads=0;
  const snapshots=clinicSnapshots(()=>time);
  const f=fixture({snapshots,onRead:()=>reads++});
  const display={'x-clinic-stored':'1'},head={...display,'x-clinic-thread':undefined};
  const list=()=>f.request('',null,head),open=()=>f.request('',null,display);
  await Promise.all([list(),list()]);
  const a=await open();
  for(let i=0;i<6;i++){await list();assert.equal((await open()).storedAt,time)}
  assert.equal(reads,2);
  f.list.unshift(make('external',true,1000,'Already replied'));
  const {latest,inbound,version}=a;
  assert.equal((await f.request('/send',{latest,inbound,version,body:'fixture'})).error,'changed');
  assert.equal(reads,3);assert.equal(f.calls(),0);
  assert.equal((await open()).unanswered,false);
  assert.equal(reads,4);
});
test('signed change evicts affected peer; a silent native reply appears on reconciliation',async()=>{
  let clock=time,reads=0;
  const snapshots=clinicSnapshots(()=>clock);
  const opts={snapshots,onRead:()=>reads++},f=fixture(opts);
  const opt={'x-clinic-stored':'1'};
  const list=()=>f.request('',null,{...opt,'x-clinic-thread':undefined});
  const open=()=>f.request('',null,opt);
  await list();await open();
  snapshots.changed(opts.revision='other',['unrelated']);
  await list();await open();assert.equal(reads,3);
  f.list[0].message='Edited';
  snapshots.changed(opts.revision='edit',[peer]);
  assert.equal((await open()).items[0].body,'Edited');
  f.list.unshift(make('out',true,1500));
  clock+=300000;
  assert.equal((await list()).items[0].unanswered,false);
  assert.equal((await open()).unanswered,false);
  f.list[0].is_deleted=true;
  snapshots.changed(opts.revision='delete',[peer]);
  assert.equal((await open()).items[0].body,'');
});
test('no stale cache refill across an in-flight webhook, and no sharing across bindings',async()=>{
  let release;
  const s=clinicSnapshots(()=>time);
  const slow=s.display('a',peer,()=>new Promise(resolve=>{release=resolve}));
  s.changed('rev',[peer]);release('outdated');
  await assert.rejects(slow,/changed/);
  await s.display('a',peer,async()=>'one');
  assert.equal((await s.display('b',peer,async()=>'two')).value,'two');
});

test('Graph display request counts, six list/detail pairs, no change vs one native reply',async()=>{
  for(const change of [false,true]){
    for(const stored of [false,true]){
      let count=0;
      const snapshots=clinicSnapshots(()=>time),opts={snapshots,onRead:()=>count++},f=fixture(opts);
      const headers=stored?{'x-clinic-stored':'1'}:{};
      for(let n=0;n<6;n++){
        if(n===3&&change){
          f.list.unshift(make('external',true,2000));
          snapshots.changed(opts.revision='echo',[peer]);
        }
        const list=await f.request('',null,{...headers,'x-clinic-thread':undefined});
        const detail=await f.request('',null,headers);
        assert.equal(detail.unanswered,!(change&&n>=3));
        assert.equal(list.items[0].unanswered,detail.unanswered);
      }
      assert.equal(count,stored?change?4:2:12);
      assert.equal(f.calls(),0);
    }
  }
});

test('admin composing hold authenticates the sealed thread and never takes draft content or marks read',async()=>{
  const f=fixture({onRead:()=>assert.fail('no provider read')});
  const holds=[];
  f.state.hold=async(...args)=>holds.push(args);
  f.state.mark=()=>assert.fail('no read receipt');
  assert.equal((await f.request('/composing',{}, {origin:'https://example.invalid'})).status,403);
  assert.equal((await f.request('/composing',{draft:'forbidden'})).status,400);
  assert.equal((await f.request('/composing',{})).status,200);
  assert.deepEqual(holds,[[account,peer,time+5000]]);
  assert.equal(f.calls(),0);
});
test('PC lock checks the latest signed arrival, presence, manual read and prior reply atomically',async()=>{
  const ops=[];
  const db=inboxState(()=>({async updateOne(filter,update){ops.push({filter,update});return {modifiedCount:0}}}));
  const lastSigned=new Date(time-1000);
  await db.hold(account,peer,time);
  assert.equal(+ops[0].update.$max.manualUntil,time+90000);
  assert.equal(await db.reserve(account,peer,time,'fingerprint',lastSigned,true,
    {ids:['one','two'],lastSigned,nativeReply:'previous',receipt:'previous'}),null);
  const filter=ops.at(-1).filter;
  assert.equal(+filter.$and[0].$or[1].manualUntil.$lte,time);
  assert.equal(filter.lastSigned,lastSigned);
  assert.equal(filter.nativeReply,'previous');
  assert.equal(filter['receipt.key'],'previous');
  assert.deepEqual(filter.seen,{$nin:['one','two']});
  assert.deepEqual(filter.pending,{$exists:false});
});
