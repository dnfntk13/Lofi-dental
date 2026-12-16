import test from 'node:test';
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
  const revoked=new Map();
  const state={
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
  const inbox=createInbox({account,box,origin,now:()=>clock,store:{state},credential:async()=>({token:'fixture'}),
    readRaw:async req=>Buffer.from(JSON.stringify(req.data)),graph:'https://test.invalid',
    read:async (path,args,token,schema)=>schema.parse(path.endsWith('conversations')?{data:[row]}:path.endsWith('/messages')?row.messages:row),
    fetchMeta:async(url,opts2)=>{
      calls++;
      assert.equal(url,'https://test.invalid/111/messages');assert.equal(opts2.method,'POST');
      assert.equal(JSON.parse(opts2.body).recipient.id,other);
      if(opts.timeout)throw Error();
      if(opts.reject)return Response.json({error:{code:10}},{status:403});
      return Response.json({recipient_id:opts.wrong?'333':other,message_id:'new'+calls});
    }});
  const request=(path='',data,extra={})=>inbox('/inbox'+path,{method:data?'POST':'GET',data,headers:{
    origin,'content-type':'application/json','x-clinic-action':'manual',
    'x-clinic-thread':box.seal('',{exp:clock+2000,other,id:'thread'}),...extra}},(status,b)=>({status,...b}));
  const send=async(body='Hello')=>{
    const {latest,inbound,version}=await request();
    return request('/send',{latest,inbound,version,body});
  };
  return {request,send,list,row,state,calls:()=>calls,tick:n=>{clock+=n}};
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
  assert.equal((await f.send('  Hello ')).error,'duplicate');
  assert((await f.send('Another reply')).sent);
  assert.equal((await f.send('Another  reply')).error,'reserved');
  f.tick(86400000-5000);
  assert.equal((await f.send('Late')).error,'expired');assert.equal(f.calls(),2);
  for(const options of [{blocked:true},{list:[make('abc',false,0,'Please do not contact me')]},{local:{blocked:true}}]){
    const b=fixture(options);assert.equal((await b.send()).error,'blocked');assert.equal(b.calls(),0);
  }
  for(const options of [{timeout:true},{wrong:true}]){
    const u=fixture(options);assert.equal((await u.send()).error,'unknown');assert.equal((await u.send('next')).error,'unknown');assert.equal(u.calls(),1);
  }
  assert.equal((await fixture({reject:true}).send()).error,'rejected');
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
test('admin auth gates all inbox endpoints',async()=>{
  const handler=createClinicInstagram({env:{}});
  for(const route of ['', '/send','/read','/removed']){
    await handler({method:'POST'},{writeHead(s){assert.equal(s,401)},end(){}},new URL(origin+'/api/admin/instagram-crm/inbox'+route),false);
  }
});
