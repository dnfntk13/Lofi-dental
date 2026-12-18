import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {clinicHistory} from '../lib/clinic-instagram-history.mjs';
import {createClinicInstagram,clinicStore,inbound} from '../lib/clinic-instagram.mjs';
const root='https://lofiesthetic.com/api/admin/instagram-crm';
const origin=new URL(root).origin;
const account='111',handle='lofi_esthetic_dentistry',app='1140170092183593';
const party={id:'222',username:'sample'},clinic={id:account,username:handle};
const updated_time='2026-12-15T05:00:00+0000';
const conv={id:'ig/thread',updated_time,participants:{data:[clinic,party]}};
const page={next:'https://example.invalid/never-follow?access_token=mock',cursors:{after:'internalcursor'}};
const msg={id:'mid',created_time:updated_time,from:party,to:{data:[clinic]},message:'example text'};
const scopes=['instagram_basic','instagram_manage_messages','public_profile'];
function fixture(options={}){
  const calls=[],writes=[];
  let clock=options.clock??Date.now(),record;
  const collection=()=>({findOne:async()=>record,updateOne:async(filter,op)=>{if(options.dbFail)throw new Error('hidden');writes.push(op);record=op.$set;}});
  const fetchMeta=async(url,opts)=>{
    const u=new URL(url);
    calls.push([u,opts]);
    const path=u.pathname.slice('/v27.0'.length);
    const responses={
      ['/'+app]:options.appResult||{id:app},
      '/oauth/access_token':options.exchange||{access_token:'private-token-fixture'},
      '/debug_token':{data:{is_valid:true,scopes,app_id:app,...options.grant}},
      '/me':{client_business_id:options.business||'333'},
      '/me/assigned_instagram_accounts':{data:options.accounts||[clinic]},
      '/111/conversations':options.list||{data:[conv,conv,{...conv,id:'another',participants:{data:[party]}}],paging:page},
      '/ig%2Fthread/messages':options.detail||{data:[msg,{...msg,id:'out',from:clinic,to:{data:[party]}},{...msg,id:'foreign',from:{id:'444'}},{...msg,id:'wrong',to:{data:[party]}}],paging:page},
      '/111/subscribed_apps':{data:[{app_id:app,subscribed_fields:['messages']}]}
    };
    if(options.httpFailure)return Response.json({error:{code:options.httpFailure,message:'hidden'}},{status:400});
    return Response.json(responses[path]||{error:{code:100}});
  };
  const handler=clinicHistory({account,handle,secret:options.testInput||'testing-only',verifyToken:'test-salt',collection,store:options.store,config:'4444',fetchMeta,
    businessHash:createHash('sha256').update('clinic-business:333').digest('hex'),now:()=>clock});
  async function request(path,headers={},method='GET'){
    let result;
    const res={setHeader(h,v){this.cookie=v},writeHead(status,h){result={status,location:h.Location}},end(){}};
    await handler({method,headers},res,new URL(root+path),(status,body)=>{result={status,body,cookie:res.cookie};return true});
    return result;
  }
  async function start(){
    const res=await request('/oauth/start',{origin,'x-clinic-login':'start'},'POST');
    const login=new URL(res.body.url);
    assert.equal(login.origin,'https://www.facebook.com');
    assert.equal(login.searchParams.get('redirect_uri'),root+'/oauth/callback');
    assert.equal(login.searchParams.get('config_id'),'4444');
    assert.match(res.cookie,/HttpOnly; Secure; SameSite=Lax/);
    return {cb:'/oauth/callback?code=example&state='+login.searchParams.get('state'),cookie:res.cookie.split(';')[0]};
  }
  async function login(){
    const {cb,cookie}=await start();
    return (await request(cb,{cookie})).location.split('#history=')[1];
  }
  return {request,start,login,writes,calls,tick:n=>{clock+=n}};
}

test('anonymous users cannot query, connect, check subscriptions or complete a login',async()=>{
  const h=createClinicInstagram({env:{}});
  for(const p of ['/oauth/app-check','/oauth/status','/oauth/start','/oauth/callback','/history','/delivery-check','/subscription']){
    await h({method:p.endsWith('start')?'POST':'GET'},{writeHead(s,headers){assert.equal(s,401);assert.match(headers['Cache-Control'],/no-store/)},end(){}},new URL(root+p),false);
  }
});
test('delivery check compares only inbound IDs and returns counts without content or identity',async()=>{
  const at=Date.parse(updated_time);
  const [stored]=inbound({object:'instagram',entry:[{id:account,messaging:[{
    sender:party,recipient:clinic,timestamp:at,message:{mid:msg.id,text:msg.message}
  }]}]},account);
  let reads=0;
  const store=clinicStore(async()=>({find(filter,opts){
    reads++;
    assert.equal(filter.account,account);
    assert.deepEqual(opts.projection,{_id:1});
    assert.equal(filter._id.$in.length,2);
    assert(filter._id.$in.includes(stored._id));
    return {toArray:async()=>[{_id:stored._id}]};
  }}));
  const f=fixture({store,clock:at-1000,detail:{data:[
    msg,msg,{...msg,id:'out',from:clinic,to:{data:[party]}},
    {...msg,id:'old',created_time:new Date(at-2000).toISOString()},
    {...msg,id:'pending',created_time:new Date(at+1000).toISOString()},
    {...msg,id:'alien',from:{id:'444'}}
  ],paging:page}});
  const path='/delivery-check';
  assert.equal((await f.request(path)).status,409);
  assert.equal(await f.login(),'connected');f.tick(3000);
  assert.equal((await f.request(path,{},'POST')).status,405);
  const {body,status}=await f.request(path);
  assert.equal(status,200);assert.equal(reads,1);
  assert.deepEqual(body,{since:new Date(at-1000),checkedAt:new Date(at+2000),legacy:false,
    threads:1,incoming:2,outgoing:1,stored:1,latestStored:false,latestAt:new Date(at+1000),skipped:2,limited:true});
  assert.equal(f.writes.length,1);
  assert(!f.calls.slice(-2).some(([u])=>/message|username/.test(u.searchParams.get('fields'))));
});
test('past, outgoing, provider and storage failures do not signal missing delivery',async()=>{
  const clock=Date.parse(updated_time);
  const list={data:[conv]};
  for(const [opts,status] of [
    [{clock:clock+1000},200],
    [{detail:{data:[{...msg,from:clinic,to:{data:[party]}}]}},200],
    [{detail:{error:{code:10}}},403],
    [{detail:{error:{code:190}}},409],
    [{store:{storedKeys:async()=>{throw Error()}}},502]
  ]){
    const f=fixture({clock,list,...opts});
    assert.equal(await f.login(),'connected');
    const r=await f.request('/delivery-check');assert.equal(r.status,status);
    if(status===200){
      assert.equal(r.body.incoming,0);assert.equal(r.body.latestStored,null);
      assert.equal(r.body.outgoing,opts.detail?1:0);
    }else assert.equal(r.body.incoming,undefined);
  }
});
test('app check uses only the fixed app, emits an enum and never creates a clinic connection',async()=>{
  const path='/oauth/app-check',headers={origin,'x-clinic-login':'check'};
  for(const [opts,outcome] of [
    [{},'verified'],[{appResult:{id:'444'}},'inconclusive'],[{httpFailure:190},'rejected_unexpected_format'],
    [{httpFailure:4},'inconclusive'],[{httpFailure:10},'inconclusive']
  ]){
    const f=fixture(opts);
    assert.equal((await f.request(path)).status,405);
    assert.equal((await f.request(path,{},'POST')).status,403);
    assert.equal((await f.request(path,{...headers,origin:'https://example.invalid'},'POST')).status,403);
    assert.deepEqual((await f.request(path,headers,'POST')).body,{appAuth:outcome});
    assert.equal((await f.request(path,headers,'POST')).status,429);
    assert.equal(f.calls.length,1);
    const [[url,request]]=f.calls;
    assert.equal(url.href,'https://graph.facebook.com/v27.0/'+app+'?fields=id');
    assert.equal(request.redirect,'error');
    assert.equal(request.headers.Authorization,'Bearer '+app+'|testing-only');
    assert.equal(f.writes.length,0);
    assert.equal((await f.request('/oauth/status')).body.lastLogin,null);
  }
});
test('input hints require explicit app rejection, never try an alternate credential',async()=>{
  const a='a'.repeat(32), b='b'.repeat(32);
  for(const [testInput,appAuth] of [[app,'rejected_identifier'],[a,'rejected'],[a+a,'rejected_repeated'],
    [a+b,'rejected_possible_append'],['*****'+b,'rejected_mask'],['test.invalid','rejected_unexpected_format']]){
    const f=fixture({testInput,httpFailure:190});
    const res=await f.request('/oauth/app-check',{origin,'x-clinic-login':'check'},'POST');
    assert.deepEqual(res.body,{appAuth});
    assert.equal(f.calls.length,1);
    assert.equal(f.calls[0][1].headers.Authorization,'Bearer '+app+'|'+testInput);
    assert.equal(f.writes.length,0);
  }
});
test('login diagnostics only report a validated attempt and its failure stage',async()=>{
  for(const [opts,stage] of [
    [{exchange:{error:{code:100,message:'hidden'}}},'exchange'],[{grant:{is_valid:false}},'grant'],
    [{grant:{scopes:[]}},'permissions'],[{business:'444'},'business'],[{accounts:[]},'account'],
    [{dbFail:true},'storage'],[{},'connected']
  ]){
    const f=fixture(opts);
    const result=await f.login();
    assert.deepEqual((await f.request('/oauth/status')).body,{lastLogin:{stage,result}});
    assert.equal(f.writes.length,stage==='connected'?1:0);
  }
});

test('state is time-limited, browser-bound, one-use and cannot be started cross-origin',async()=>{
  const f=fixture();
  assert.equal((await f.request('/oauth/start',{},'POST')).status,403);
  assert.equal((await f.request('/history')).body.error,'login_required');
  const {cb,cookie}=await f.start();
  assert.equal((await f.request(cb)).status,400);
  assert.equal(f.calls.length,0);
  assert.match((await f.request(cb,{cookie})).location,/#history=connected$/);
  assert.equal((await f.request(cb,{cookie})).status,400);
  const b=await f.start(); f.tick(610000);
  assert.equal((await f.request(b.cb,{cookie:b.cookie})).status,400);
  assert.equal(f.writes.length,1);
  assert(!JSON.stringify(f.writes).includes('private-token-fixture'));
});
test('only the verified clinic, app and existing scopes may connect',async()=>{
  for(const [opts,reason] of [
    [{grant:{app_id:'777'}},'wrong_app'],[{business:'666'},'wrong_business'],
    [{accounts:[clinic,party]},'wrong_account'],[{accounts:[{...clinic,username:'unrelated'}]},'wrong_account'],
    [{grant:{scopes:['instagram_basic']}},'permission_denied'],
    [{grant:{scopes:[...scopes,'other_permission']}},'permission_denied']
  ]){const f=fixture(opts);assert.equal(await f.login(),reason);assert.equal(f.writes.length,0)}
});
test('only read-only, account-bound calls, opaque paging, no content writes',async()=>{
  const f=fixture();assert.equal(await f.login(),'connected');
  const list=(await f.request('/history')).body;
  assert.equal(list.items.length,1);assert.equal(list.skipped,1);assert.equal(list.items[0].username,'sample');
  assert(!/ig\/thread|internalcursor|private-token-fixture|access_token/.test(JSON.stringify(list)));
  const headers={'x-clinic-thread':list.items[0].thread};
  const rows=(await f.request('/history',headers)).body;
  assert.deepEqual(rows.items.map(m=>m.direction),['in','out']);assert.equal(rows.skipped,2);
  assert.equal((await f.request('/history',{...headers,'x-clinic-page':list.next})).status,400);
  assert.equal((await f.request('/history',{'x-clinic-thread':'other'})).status,400);
  await f.request('/history',{...headers,'x-clinic-page':rows.next});
  assert.equal(f.calls.at(-1)[0].searchParams.get('after'),'internalcursor');
  assert.equal((await f.request('/subscription')).body.messages,true);
  assert.equal((await f.request('/history',{},'POST')).status,405);
  assert(f.calls.every(([url,o])=>url.origin==='https://graph.facebook.com'&&o.method==='GET'&&o.redirect==='error'));
  assert.equal(f.writes.length,1);assert(!JSON.stringify(f.writes).includes(msg.message));
  f.tick(1800001);assert.equal((await f.request('/history',headers)).status,400);
});
test('a valid empty page differs from missing permission, invalid credentials and schema failure',async()=>{
  for(const [list,expected] of [[{data:[]},200],[{error:{code:10}},403],[{error:{code:190}},409],[{},502]]){
    const f=fixture({list});await f.login();assert.equal((await f.request('/history')).status,expected);
  }
});

test('the short-lived directory returns navigation only, and the sealed reference still requires a fresh read',async()=>{
  const state={mask:async()=>{},forget:async()=>{},removed:async()=>[],flags:async()=>new Map()};
  const f=fixture({store:{state},list:{data:[{...conv,messages:{data:[msg]}}]},detail:{data:[msg]}});
  await f.login();
  const index=()=>f.request('/inbox',{'x-clinic-index':'1'});
  const full=await f.request('/inbox');
  assert.equal(full.status,200);const count=f.calls.length;
  const fast=(await index()).body;
  assert.equal(fast.items.length,1);
  assert.equal(fast.items[0].unanswered,null);assert.equal(fast.items[0].unread,null);
  assert.equal(f.calls.length,count);assert(!JSON.stringify(fast).includes(msg.message));
  const fresh=await f.request('/inbox',{'x-clinic-thread':fast.items[0].thread});
  assert.equal(fresh.body.items[0].body,msg.message);assert.equal(f.calls.length,count+1);
  f.tick(121000);await index();assert.equal(f.calls.length,count+2);
});

test('one provider limit suspends all Graph reads while local status is available, then recovers',async()=>{
  const opts={store:{state:{revision:async()=>'local'}}},f=fixture(opts);
  assert.equal(await f.login(),'connected');
  opts.httpFailure=4;
  const before=f.calls.length,limited=await f.request('/history');
  assert.equal(limited.status,429);
  assert.equal(limited.body.coverage.mode,'cooldown');
  assert(Number.isFinite(Date.parse(limited.body.coverage.retryAt)));
  delete opts.httpFailure;
  assert.equal((await f.request('/inbox/revision')).body.coverage.mode,'cooldown');
  for(let i=0;i<4;i++)assert.equal((await f.request('/history')).status,429);
  assert.equal(f.calls.length,before+1);
  f.tick(61000);
  assert.equal((await f.request('/history')).status,200);
  assert.equal(f.calls.length,before+2);
});
