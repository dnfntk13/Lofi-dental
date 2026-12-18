import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import {clinicSnapshots} from './clinic-instagram-snapshots.mjs';
import { z } from 'zod';
import {createInbox,peerKey,who} from './clinic-instagram-inbox.mjs';
import {createClinicPC} from './clinic-instagram-pc.mjs';

const graph = 'https://graph.facebook.com/v27.0';
const origin = 'https://lofiesthetic.com';
const root = '/api/admin/instagram-crm';
const callback = origin + root + '/oauth/callback';
const home = origin + '/admin/instagram-crm';
const app = '1140170092183593';
const business = '9f6cf58024244f27a0519beea5872530511bc796f47be9296a42ff9fce7f60d2';
const scopes = ['instagram_basic', 'instagram_manage_messages'];
const digest = v => createHash('sha256').update(v).digest('hex');
const numeric = z.string().regex(/^\d{1,32}$/);
const id = z.string().regex(/^[A-Za-z0-9_+=:/-]{1,512}$/);
const time = z.string().max(64).transform(t=>new Date(t)).pipe(z.date());
const person = z.object({id:numeric,username:z.string().regex(/^[\w.]{1,30}$/).optional()});
const people = z.object({data:z.array(person).max(30)});
const paging = z.object({next:z.string().optional(),cursors:z.object({after:z.string().min(1).max(2048).optional()}).optional()}).optional();
const threads = z.object({data:z.array(z.object({id,updated_time:time,participants:people.optional()})).max(25),paging});
const messages = z.object({data:z.array(z.object({id,created_time:time,from:person.optional(),to:people.optional(),is_deleted:z.boolean().optional(),message:z.string().max(30000).nullish()})).max(20),paging});
const grant = z.object({data:z.object({is_valid:z.boolean(),app_id:numeric,scopes:z.array(z.string()),expires_at:z.number().int().optional(),data_access_expires_at:z.number().int().optional()})});
const denied = (reason,status=403) => { throw Object.assign(new Error(reason),{reason,status}); };
const invalid = () => denied('expired_link',400);

// Authenticate the record type and the exact clinic connection. A page reference
// cannot be reused as a token, a thread reference or a cursor for another thread.
function vault(secret, salt, context) {
  const key = hkdfSync('sha256', secret, salt, 'lofi-ig-v1', 32);
  const aad = kind => Buffer.from(JSON.stringify([context,kind]));
  return {
    seal(kind,value) {
      const iv=randomBytes(12), c=createCipheriv('aes-256-gcm',key,iv);
      c.setAAD(aad(kind));
      const ciphertext=Buffer.concat([c.update(JSON.stringify(value)),c.final()]);
      return Buffer.concat([iv,c.getAuthTag(),ciphertext]).toString('base64url');
    },
    open(kind,value) {
      if(typeof value!=='string'||value.length>8192||!/^[\w-]+$/.test(value)) invalid();
      try {
        const b=Buffer.from(value,'base64url');
        if(b.toString('base64url')!==value) invalid();
        const c=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
        c.setAAD(aad(kind));
        c.setAuthTag(b.subarray(12,28));
        return JSON.parse(Buffer.concat([c.update(b.subarray(28)),c.final()]).toString());
      } catch { invalid(); }
    }
  };
}

// Temporary sender lookup for signed arrivals while the conversation list catches up.
// Only a sealed reference lives in RAM. No raw sender or message ID in the database.
export function requestHints(account,secret,salt,now=Date.now){
  const box=vault(secret,salt,['received',account]), recent=new Map();
  return {
    remember(peer,key,sender,at){
      const expires=+at+86400000;
      if(+at>now()+60000||expires<=now()||peerKey(account,sender)!==peer)return;
      for(const [id,r] of recent)if(r.expires<=now())recent.delete(id);
      if(recent.get(peer)?.expires>expires)return;
      recent.delete(peer);
      recent.set(peer,{key,expires,ref:box.seal(peer,{sender})});
      if(recent.size>256)recent.delete(recent.keys().next().value);
    },
    lookup(peer,key){
      const r=recent.get(peer);
      if(!r||r.key!==key||r.expires<=now())return null;
      return box.open(peer,r.ref).sender;
    }
  };
}

export function clinicHistory({account,handle,secret,verifyToken,collection,store,readRaw,config,pcVerifier,hints,fetchMeta=fetch,now=Date.now,businessHash=business}) {
  const snapshots=clinicSnapshots(now);
  store?.state?.onChange?.(snapshots.changed);
  const network=fetchMeta;
  fetchMeta=async(url,options)=>{
    if(!url.startsWith(graph+'/'))return network(url,options);
    snapshots.check();
    const res=await network(url,options);
    if(res.status===429)snapshots.limit(res.headers?.get('retry-after'));
    else if(options.method==='POST'&&!res.ok&&res.clone){
      const code=await res.clone().json().then(b=>b?.error?.code).catch(()=>null);
      if([4,17,32,613,80001,80004,80006].includes(code))snapshots.limit(res.headers?.get('retry-after'));
    }
    return res;
  };
  const pending = new Map();
  const cookie='__Host-lofi-ig-state';
  const binding=[app,config,account,handle,businessHash];
  const box=vault(secret,verifyToken,binding);
  const dbKey=digest(JSON.stringify(binding));
  // In-memory diagnostics only. Never retain provider payloads or credentials.
  let lastLogin=null, nextCheck=0;
  // Give a coarse input hint only after Meta rejects the unmodified credential.
  // Do not derive candidates, change verification, or return any material.
  function rejectedApp() {
    if(secret===app||secret===config||secret===account)return 'rejected_identifier';
    if(/\*{4,}/.test(secret))return 'rejected_mask';
    if(/^([0-9a-f]{32})\1$/i.test(secret))return 'rejected_repeated';
    if(/^[0-9a-f]{64}$/i.test(secret))return 'rejected_possible_append';
    if(!/^[0-9a-f]{32}$/i.test(secret))return 'rejected_unexpected_format';
    return 'rejected';
  }
  async function checkApp() {
    if(!/^[!-~]+$/.test(secret))return 'configuration';
    try {
      const response=await fetchMeta(graph+'/'+app+'?fields=id',{
        method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6500),
        headers:{Accept:'application/json',Authorization:'Bearer '+app+'|'+secret}
      });
      const body=await response.json();
      if(response.ok && !body?.error && body?.id===app)return 'verified';
      if([400,401,403].includes(response.status) && [101,190].includes(body?.error?.code))
        return rejectedApp();
      return 'inconclusive';
    }catch{return 'inconclusive'}
  }
  // Only short-lived account-scoped navigation metadata from verified reads.
  // No text, attachment, reaction or eligibility is cached here.
  const directory=new Map();
  function remember(row,token){
    const other=who(row,account);
    if(!other?.username)return;
    const peer=peerKey(account,other.id),expires=now()+120000;
    directory.delete(peer);
    directory.set(peer,{at:row.updated_time,peer,username:other.username,expires,binding:digest(token),
      thread:box.seal('inbox:peer'+digest(token),{id:row.id,other:other.id,exp:now()+1800000})});
    if(directory.size>80)directory.delete(directory.keys().next().value);
  }
  async function read(path,query,token,schema,timeout=6500) {
    let response,body;
    try {
      response=await fetchMeta(graph+path+'?'+new URLSearchParams(query),{
        method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(timeout),
        headers:{Accept:'application/json',...(token?{Authorization:'Bearer '+token}:{})}
      });
      body=await response.json();
    } catch(e) { if(e.reason==='rate_limit')throw e;snapshots.check();denied('provider_error',502); }
    const code=body?.error?.code;
    if(response.status===401 || code===190) denied('login_required',409);
    if(response.status===429||[4,17,32,613,80001,80004,80006].includes(code)){
      snapshots.limit(response.headers?.get('retry-after'));
      denied('rate_limit',429);
    }
    if(response.status===403 || [10,200].includes(code)) denied('permission_denied');
    const parsed=schema.safeParse(body);
    if(!response.ok||body?.error||!parsed.success) denied('provider_error',502);
    if(path==='/'+account+'/conversations'&&query.fields?.includes('participants{id,username}')){
      for(const row of parsed.data.data||[])remember(row,token);
    }
    return parsed.data;
  }

  async function authorize(code,startedAt,mark) {
    mark('exchange');
    const {access_token:token}=await read('/oauth/access_token',{
      client_id:app,client_secret:secret,redirect_uri:callback,code
    },null,z.object({access_token:z.string().min(1).max(4096)}));
    mark('grant');
    const {data:g}=await read('/debug_token',{input_token:token},app+'|'+secret,grant);
    if(!g.is_valid||g.app_id!==app) denied('wrong_app');
    mark('permissions');
    if(scopes.some(s=>!g.scopes.includes(s))||g.scopes.some(s=>![...scopes,'public_profile'].includes(s))) denied('permission_denied');
    const expiry=[g.expires_at,g.data_access_expires_at].filter(Boolean).map(t=>t*1000);
    if(expiry.some(t=>!Number.isSafeInteger(t)||t<=now())) denied('login_required',409);
    mark('business');
    const me=await read('/me',{fields:'client_business_id'},token,z.object({client_business_id:numeric}));
    if(digest('clinic-business:'+me.client_business_id)!==businessHash) denied('wrong_business');
    mark('account');
    const result=await read('/me/assigned_instagram_accounts',{fields:'id,username',limit:'3'},token,
      z.object({data:z.array(person),paging}));
    if(result.paging?.next||result.data.length!==1||result.data[0].id!==account||
      result.data[0].username?.toLowerCase()!==handle) denied('wrong_account');
    mark('storage');
    const encrypted=box.seal('credential',{token,connectedAt:now(),expires:expiry.length?Math.min(...expiry):null});
    await collection().updateOne({_id:dbKey,$or:[{startedAt:{$lte:startedAt}},{startedAt:{$exists:false}}]},
      {$set:{encrypted,startedAt}},{upsert:true});
  }

  async function credential() {
    const record=await collection().findOne({_id:dbKey},{projection:{encrypted:1,startedAt:1}});
    if(!record) denied('login_required',409);
    let access;
    try { access=box.open('credential',record.encrypted); } catch { denied('login_required',409); }
    if(!access.token||(access.expires&&access.expires<=now())) denied('login_required',409);
    return {...access,startedAt:record.startedAt};
  }

  async function history(req,token,metadataOnly=false) {
    const ref=req.headers['x-clinic-thread'],cursor=req.headers['x-clinic-page'];
    const scope=digest(token);
    const seal=(kind,data)=>box.seal(kind+scope,{...data,exp:now()+1800000});
    const open=(kind,value)=>{
      const data=box.open(kind+scope,value);
      if(data.exp<=now()) invalid();
      return data;
    };
    const thread=ref?open('thread',ref):null;
    const kind=thread?'page:'+thread.id:'list';
    const after=cursor?open(kind,cursor).after:undefined;
    const page=thread?
      await read('/'+encodeURIComponent(thread.id)+'/messages',{fields:metadataOnly?'id,created_time,from,to':'id,created_time,from,to,message',limit:'10',...(after?{after}:{})},token,messages):
      await read('/'+account+'/conversations',{platform:'instagram',fields:metadataOnly?'id,updated_time,participants{id}':'id,updated_time,participants{id,username}',limit:'20',...(after?{after}:{})},token,threads);
    const items=[], seen=new Set();
    let skipped=0;
    for(const row of page.data) {
      if(seen.has(row.id)) continue;
      seen.add(row.id);
      const key=digest(account+':'+row.id);
      if(!thread) {
        const ps=row.participants?.data;
        if((metadataOnly&&!ps)||(ps&&(ps.length!==2||ps.filter(p=>p.id===account).length!==1))){skipped++;continue;}
        const other=ps?.find(p=>p.id!==account);
        items.push({key,thread:seal('thread',{id:row.id,other:other?.id}),username:other?.username,at:row.updated_time});
      } else {
        const from=row.from?.id,to=row.to?.data.length===1?row.to.data[0].id:null;
        if(!from||!to||(from===account)===(to===account)||(thread.other&&thread.other!==(from===account?to:from))){skipped++;continue;}
        items.push({key,peer:peerKey(account,from===account?to:from),at:row.created_time,direction:from===account?'out':'in',unsent:row.is_deleted===true,body:row.is_deleted?'':row.message||'',types:[]});
      }
    }
    if(thread&&store?.state){
      await store.state.forget(account,items.filter(m=>m.unsent));
      await store.state.mask(account,items);
    }
    items.sort((a,b)=>b.at-a.at);
    const next=page.paging?.next&&page.paging.cursors?.after;
    const more=next&&next!==after?seal(kind,{after:next}):null;
    return {items,next:more,skipped,limited:!!page.paging?.next&&!more};
  }
  // On-demand, bounded comparison. No content, cursors or identifiers in the result.
  async function deliveryCheck() {
    const {token,connectedAt,startedAt}=await credential();
    // Legacy grants only recorded the start of the ten-minute login window.
    // Exclude that entire window rather than treating pre-consent events as missing.
    const since=connectedAt??(startedAt+600000);
    if(!Number.isSafeInteger(since)||since<=0||since>now()) denied('configuration',503);
    const list=await history({headers:{}},token,true);
    const recent=list.items.filter(row=>row.at.getTime()>=since);
    const candidates=recent.slice(0,5);
    const pages=await Promise.all(candidates.map(row=>
      history({headers:{'x-clinic-thread':row.thread}},token,true)));
    const received=new Map();
    let skipped=list.skipped, outgoing=0;
    let limited=!!(list.limited||list.next||recent.length>pages.length);
    for(const page of pages){
      skipped+=page.skipped;
      limited ||= !!(page.limited||page.next);
      for(const row of page.items){
        if(row.unsent||row.at.getTime()<since)continue;
        if(row.direction==='out'){outgoing++;continue;}
        received.set(row.key,row.at);
      }
    }
    const keys=[...received.keys()];
    const found=keys.length?await store.storedKeys(account,keys):new Set();
    const latestAt=keys.length?new Date(Math.max(...received.values())):null;
    // Meta timestamps may have only second precision. Don't pick an arbitrary winner.
    const latestStored=latestAt?keys.filter(k=>+received.get(k)===+latestAt).every(k=>found.has(k)):null;
    return {checkedAt:new Date(now()),since:new Date(since),legacy:connectedAt==null,
      threads:pages.length,limited,skipped,outgoing,incoming:keys.length,
      stored:keys.filter(k=>found.has(k)).length,
      latestAt,latestStored};
  }
  const inbox=store?.state&&createInbox({snapshots,account,box,read,credential,now,store,fetchMeta,graph,readRaw,origin,hints});
  const pc=createClinicPC({snapshots,account,handle,box,read,credential,now,store,fetchMeta,graph,readRaw,pcVerifier});
  const nonce=()=>randomBytes(32).toString('hex');
  const stateCookie=(value,age)=>cookie+'='+value+'; Max-Age='+age+'; Path=/; HttpOnly; Secure; SameSite=Lax';
  return async (req,res,url,reply)=>{
    if(url.pathname.startsWith('/api/instagram-pc/'))return pc(req,url,reply);
    const route=url.pathname.slice(root.length);
    const cb=route==='/oauth/callback';
    let stage='consent';
    const finish=result=>{
      lastLogin={stage:result==='connected'?'connected':stage,result};
      res.writeHead(303,{'Cache-Control':'no-store','Referrer-Policy':'no-referrer',
        'Set-Cookie':stateCookie('',0),Location:home+'#history='+result});
      res.end();
      return true;
    };
    try {
      if(route==='/inbox'&&req.method==='GET'&&req.headers['x-clinic-index']==='1'&&
        !req.headers['x-clinic-thread']&&!req.headers['x-clinic-page']&&inbox&&directory.size){
        const binding=digest((await credential()).token);
        for(const [id,row] of directory)if(row.expires<=now()||row.binding!==binding)directory.delete(id);
        if(directory.size){
          const items=[...directory.values()].sort((a,b)=>b.at-a.at).slice(0,20)
            .map(({peer,username,at,thread})=>({peer,username,at,thread,reviewRequired:true,unanswered:null,unread:null}));
          return reply(200,{items,index:true,provisional:true,previews:false,limited:true,next:null,skipped:0});
        }
      }
      if(route==='/inbox'&&req.method==='GET'&&req.headers['x-clinic-index']==='1'&&
          req.headers['x-clinic-stored']==='1'&&!req.headers['x-clinic-thread']&&!req.headers['x-clinic-page']){
        await credential();
        return reply(200,{items:[],index:true,provisional:true,previews:false,limited:true,next:null,skipped:0});
      }
      if(route==='/inbox'||route.startsWith('/inbox/')){
        if(!inbox)denied('configuration',503);
        return await inbox(route,req,reply,res);
      }
      if(route==='/oauth/app-check'){
        if(req.method!=='POST')return reply(405,{error:'method'});
        if(req.headers.origin!==origin||req.headers['x-clinic-login']!=='check')denied('bad_origin');
        if(now()<nextCheck)denied('rate_limit',429);
        nextCheck=now()+60000;
        return reply(200,{appAuth:await checkApp()});
      }
      if(route==='/oauth/start') {
        if(req.method!=='POST')return reply(405,{error:'method'});
        if(req.headers.origin!==origin||req.headers['x-clinic-login']!=='start')denied('bad_origin');
        if(!numeric.safeParse(config).success)denied('configuration',503);
        for(const [key,p] of pending)if(p.exp<=now())pending.delete(key);
        if(pending.size>=64)denied('rate_limit',429);
        const state=nonce(),browser=nonce();
        pending.set(state,{browser:digest(browser),startedAt:now(),exp:now()+600000});
        const params=new URLSearchParams({client_id:app,config_id:config,redirect_uri:callback,
          display:'popup',override_default_response_type:'true',response_type:'code',prompt:'login',state});
        res.setHeader('Set-Cookie',stateCookie(browser,600));
        return reply(200,{url:'https://www.facebook.com/dialog/oauth?'+params});
      }
      if(req.method!=='GET')return reply(405,{error:'read_only'});
      if(route==='/oauth/status')return reply(200,{lastLogin});
      if(cb){
        const q=url.searchParams,state=q.get('state'),p=pending.get(state);
        const browser=(req.headers.cookie||'').split(/;\s*/).find(v=>v.startsWith(cookie+'='))?.slice(cookie.length+1);
        if(!p||!browser||p.exp<=now()||p.browser!==digest(browser)||q.getAll('state').length!==1)
          return reply(400,{error:'login_expired'});
        pending.delete(state);
        const code=q.get('code');
        if(q.has('error')||!code||code.length>4096||q.getAll('code').length!==1)return finish('permission_denied');
        await authorize(code,p.startedAt,value=>{stage=value});
        return finish('connected');
      }
      if(route==='/history')return reply(200,await history(req,(await credential()).token));
      if(route==='/delivery-check')return reply(200,await deliveryCheck());
      if(route==='/subscription'){
        const {token}=await credential();
        const list=await read('/'+account+'/subscribed_apps',{},token,z.object({
          data:z.array(z.object({app_id:numeric.optional(),id:numeric.optional(),subscribed_fields:z.array(z.string())})),paging
        }));
        const own=list.data.find(row=>(row.app_id??row.id)===app);
        return reply(200,{messages:own?own.subscribed_fields.includes('messages'):list.paging?.next?null:false});
      }
      return reply(404,{error:'not_found'});
    }catch(e){
      const error=['wrong_business','wrong_app','wrong_account','permission_denied','login_required',
        'expired_link','configuration','rate_limit','bad_origin'].includes(e?.reason)&&Number.isInteger(e.status)?e.reason:'provider_error';
      if(cb)return finish(error);
      return reply(error==='provider_error'?502:e.status,{error,...(error==='rate_limit'?{coverage:snapshots.coverage().coverage}:{})});
    }
  };
}
