import {createHash,randomUUID} from 'node:crypto';
import {stripLinks,decorate,download,hearts,mediaBody,react,upload} from './clinic-instagram-media.mjs';
import {z} from 'zod';

const hash=v=>createHash('sha256').update(v).digest('hex');
export const peerKey=(account,peer)=>hash(account+':'+peer);
const marker=(peer,dir,key)=>'unsent:'+peer+':'+dir+':'+key;
const statusId=peer=>'conversation:'+peer;
const day=86400000;
const num=z.string().regex(/^\d{1,32}$/);
const mid=z.string().regex(/^[a-zA-Z0-9_+=:/-]{1,1024}$/);
const keySchema=z.string().regex(/^[a-f0-9]{64}$/);
const normal=s=>s.normalize('NFKC').trim().replace(/\s+/gu,' ');
const refusal=/(?:\b(?:stop|quit)\s+(?:(?:all|the)\s+)?(?:messag(?:es|ing)|contact(?:ing)?|text(?:s|ing))\b|\b(?:don['’]t|do not|never|please stop)\s+(?:contact|message|text|dm)\s+(?:me|us)\b|\b(?:unsubscribe|opt[ -]out)\b|^\s*stop[.!\s]*$|수신\s*(?:거부|차단)|(?:연락|메시지|문자)(?:을|를)?\s*(?:하지\s*마|하지\s*말|그만|중단|보내지\s*마|보내지\s*말|받지\s*않))/iu;
export const optedOut=s=>!!s&&refusal.test(normal(s));

export function cancellations(payload,account) {
  const events=[];
  if(payload?.object!=='instagram'||!Array.isArray(payload.entry))return events;
  for(const entry of payload.entry){
    if(entry?.id!==account)continue;
    const changes=Array.isArray(entry.changes)?entry.changes.filter(c=>c?.field==='messages').map(c=>c.value):[];
    for(const ev of [...(Array.isArray(entry.messaging)?entry.messaging:[]),...changes]){
      const from=ev?.sender?.id,to=ev?.recipient?.id,msg=ev?.message;
      if(msg?.is_deleted!==true||!mid.safeParse(msg.mid).success||!num.safeParse(from).success||
        !num.safeParse(to).success||(from===account)===(to===account))continue;
      events.push({peer:peerKey(account,from===account?to:from),direction:from===account?'out':'in',
        key:hash(account+':'+msg.mid)});
    }
  }
  return events;
}

// Only pseudonymous pairs, read markers and delivery receipts. Never archive Graph conversations.
export function inboxState(state,source){
  const signalId=account=>'pc:revision:'+account;
  let notify;
  const onChange=fn=>{notify=fn};
  async function signal(account,revision,peers){
    await state().updateOne({_id:signalId(account),account},{$set:{revision}},{upsert:true});
    notify?.(revision,peers);
  }
  async function revision(account){
    const row=await state().findOne({_id:signalId(account),account},{projection:{revision:1}});
    return row?.revision||hash('start:'+account);
  }
  async function noteSystem(account,events){
    for(const {peer,key,at} of events)
      await state().updateOne({_id:'system:'+peer+':'+key,account},
        {$setOnInsert:{peer,key,systemAt:at}},{upsert:true});
  }
  async function noteNative(account,events,revision){
    for(const {peer,key,direction,edit} of events){
      // Keep only the latest native signal per message, never the provider payload.
      const _id='native:'+peer+':'+direction+':'+key;
      await state().updateOne({_id,account},[{$set:{peer,key,direction,edit,
        nativeAt:{$cond:[{$eq:['$revision',revision]},'$nativeAt','$$NOW']},revision}}],{upsert:true});
      if(direction==='out'){
        await state().updateOne({_id:statusId(peer),account},
          {$set:{peer,nativeReply:key},$currentDate:{nativeReplyAt:true}},{upsert:true});
      }
      if(edit&&direction==='in'){
        await (await source()).updateOne({_id:key,account,thread:peer,unsent:{$ne:true}},
          {$set:{edited:true,userTextVerified:false,inboundVerified:false}});
      }
    }
  }
  async function recent(account,start,end){
    const range={$gte:new Date(start),$lte:new Date(end)};
    return state().find({account,$or:[{removedAt:range},{lastSigned:range},{attemptAt:range},{nativeAt:range}]},
      {projection:{_id:0,peer:1,nativeAt:1,edit:1,removedAt:1,direction:1,key:1,lastSigned:1,attemptAt:1,pending:1,receipt:1},maxTimeMS:2500})
      .limit(101).toArray();
  }
  async function original(account,peer,limit=2){
    return (await source()).find({account,thread:peer},{projection:{_id:1,body:1,types:1,unsent:1,at:1,userTextVerified:1,adTopic:1,adTopicVerified:1,
      sharedPostVerified:1,edited:1,clinicConflict:1,treatmentConflict:1,clinicIdentified:1,clinicSlug:1,videoClinic:1,
      individualQuote:1,agreedPrice:1,existingQuote:1},maxTimeMS:2500})
      .limit(limit).toArray();
  }
  // Bound the comparison to signed arrivals for this peer from the target second.
  async function contextArrivals(account,peer,from){
    return (await source()).find({account,thread:peer,at:{$gte:new Date(from)},unsent:{$ne:true}},
      {projection:{_id:1,at:1,body:1,types:1,userTextVerified:1},maxTimeMS:2500})
      .sort({at:-1,_id:-1}).limit(21).toArray();
  }
  async function signedSince(account,start,end){
    return (await source()).find({account,at:{$gte:new Date(start),$lte:new Date(end)},unsent:{$ne:true}},
      {projection:{_id:1,thread:1,at:1,userTextVerified:1,inboundVerified:1,edited:1},maxTimeMS:2500}).limit(101).toArray();
  }
  async function consume(account,id){
    const result=await state().updateOne({_id:'pc:used:'+id,account},
      {$setOnInsert:{usedAt:new Date()}},{upsert:true});
    return result.upsertedCount===1;
  }
  const rows=(account,ids)=>state().find({account,_id:{$in:ids}},{maxTimeMS:4000}).toArray();
  async function forget(account,events){
    if(!events.length)return;
    for(const {peer,direction,key} of events){
      await state().updateOne({_id:marker(peer,direction,key),account},
        {$setOnInsert:{peer,direction,key,removedAt:new Date()}},{upsert:true});
      if(direction==='out')await state().updateOne({_id:statusId(peer),account,nativeReply:key},
        {$unset:{nativeReply:1,nativeReplyAt:1}});
      if(direction==='in')await (await source()).updateOne({_id:key,account,thread:peer},
        {$set:{unsent:true,body:'',types:[]}});
    }
  }
  async function mask(account,items,checkSystem=false){
    if(!items.length)return;
    const ids=items.map(m=>marker(m.peer,m.direction,m.key));
    if(checkSystem)for(const m of items)if(m.direction==='in'&&!m.body&&!m.unsupported)ids.push('system:'+m.peer+':'+m.key);
    const gone=new Map((await rows(account,ids)).map(x=>[x._id,x]));
    items.forEach((m,i)=>{
      if(m.unsent||gone.has(ids[i])){m.unsent=true;m.body='';m.types=[]}
      else if(checkSystem&&m.direction==='in'&&!m.body&&!m.unsupported&&
        Math.floor(+gone.get('system:'+m.peer+':'+m.key)?.systemAt/1000)===Math.floor(+m.at/1000))
        m.systemVerified=true;
    });
  }
  async function flags(account,peers){
    const list=await rows(account,peers.map(statusId));
    return new Map(list.map(row=>[row.peer,row]));
  }
  async function noteInbound(account,items){
    for(const r of items){
      const update={$max:{lastSigned:r.at},$setOnInsert:{peer:r.thread}};
      if(optedOut(r.body))update.$set={blocked:true};
      await state().updateOne({_id:statusId(r.thread),account},update,{upsert:true});
    }
  }
  async function mark(account,peer,row){
    await state().updateOne({_id:statusId(peer),account},{$setOnInsert:{peer},$addToSet:{seen:row.key}},{upsert:true});
  }
  // Record only the temporary exclusion, never the contents of an admin draft.
  async function hold(account,peer,at){
    await state().updateOne({_id:statusId(peer),account},
      {$setOnInsert:{peer},$max:{manualUntil:new Date(at+90000)}},{upsert:true});
  }
  async function reserve(account,peer,at,fingerprint,latest,firstOnly=false,guard,incomingKey){
    const db=state(),filter={_id:statusId(peer),account};
    await db.updateOne(filter,{$setOnInsert:{peer}},{upsert:true});
    const id=randomUUID();
    const held=await db.updateOne({...filter,blocked:{$ne:true},pending:{$exists:false},sent:{$ne:fingerprint},
      ...(firstOnly&&!guard?{...(incomingKey?{seen:{$ne:incomingKey}}:{}),nativeReply:{$exists:false},receipt:{$exists:false},attemptAt:{$exists:false}}:{}),
      ...(firstOnly?{$and:[{$or:[{manualUntil:{$exists:false}},{manualUntil:{$lte:new Date(at)}}]}]}:{}),
      ...(guard?{
        lastSigned:guard.lastSigned,seen:{$nin:guard.ids},
        nativeReply:guard.nativeReply??{$exists:false},
        'receipt.key':guard.receipt??{$exists:false},
        attemptAt:guard.attemptAt??{$exists:false}
      }:{}),
      $or:[{lastSigned:{$exists:false}},{lastSigned:{$lt:new Date(Math.floor(+latest/1000)*1000+1000)}}]},
      {$set:{pending:id,attemptAt:new Date(at)}});
    if(!held.modifiedCount)return null;
    return async receipt=>{
      const update={$unset:{pending:1}};
      if(receipt)Object.assign(update,{$addToSet:{sent:fingerprint},$set:{receipt}});
      const result=await db.updateOne({...filter,pending:id},update);
      if(!result.modifiedCount)throw Error('receipt');
    };
  }
  async function localCheck(account,peer){
    const db=await source();
    const latest=await db.findOne({account,thread:peer,unsent:{$ne:true}},{sort:{at:-1},projection:{_id:1,at:1}});
    const blocked=await db.findOne({account,thread:peer,body:{$regex:refusal.source,$options:'i'}},{projection:{_id:1}});
    return {latest,blocked:!!blocked};
  }
  async function removed(account,peers){
    return state().find({account,peer:{$in:peers},removedAt:{$exists:true}},
      {projection:{_id:0,peer:1,direction:1,key:1,removedAt:1},maxTimeMS:4000}).toArray();
  }
  // Reaction locks are separate from reply receipts, PC revisions and unanswered state.
  async function lockReaction(account,key,at){
    const id='reaction:'+key,lock=randomUUID();
    const db=state();
    await db.updateOne({_id:id,account},{$setOnInsert:{createdAt:new Date(at)}},{upsert:true});
    const result=await db.updateOne({_id:id,account,$or:[{lock:{$exists:false}},{until:{$lt:new Date(at)}}]},
      {$set:{lock,until:new Date(at+60000)}});
    if(!result.modifiedCount)return null;
    return ()=>db.updateOne({_id:id,account,lock},{$unset:{lock:1,until:1}});
  }
  return {hold,onChange,noteSystem,noteNative,lockReaction,forget,mask,flags,noteInbound,mark,reserve,localCheck,removed,signal,revision,recent,original,contextArrivals,signedSince,consume};
}

const person=z.object({id:num,username:z.string().regex(/^[\w.]{1,30}$/).optional()});
const paging=z.object({next:z.string().optional(),cursors:z.object({after:z.string().min(1).max(2048).optional()}).optional()}).optional();
const pair=z.object({data:z.array(person).max(30),paging});
const date=z.string().transform(v=>new Date(v)).pipe(z.date());
const messageSchema=z.object({id:mid,created_time:date,from:person.optional(),to:pair.optional(),
  attachments:z.unknown().optional(),reactions:z.unknown().optional(),
  message:z.string().max(30000).nullish(),is_deleted:z.boolean().optional(),is_unsupported:z.boolean().optional()});
const messages=z.object({data:z.array(messageSchema).max(25),paging});
const threadSchema=z.object({id:mid,updated_time:date,participants:pair.optional(),messages:messages.optional()});
const pageSchema=z.object({data:z.array(threadSchema).max(25),paging});
export {threadSchema,pageSchema,parseMessages,who,summary};
const fields='id,created_time,from,to,message,is_unsupported';
const view=z.object({latest:keySchema,inbound:keySchema,version:keySchema}).strict();
const replySchema=view.extend({body:z.string().min(1),submissionId:z.string().uuid().optional()}).strict();
const fail=(error,status=409)=>{throw Object.assign(Error(error),{status,inboxError:error})};
const who=(row,account)=>{
  const ps=row.participants;
  if(ps?.data.length!==2||ps.paging?.next||ps.data.filter(p=>p.id===account).length!==1)return null;
  return ps.data.find(p=>p.id!==account);
};
const newest=(a,b)=>b.at-a.at;
function parseMessages(account,peer,raw){
  const items=[],seen=new Set();
  let skipped=0;
  for(const m of raw.data){
    const a=m.from?.id,b=m.to?.data.length===1&&!m.to.paging?.next?m.to.data[0].id:null;
    if(!((a===account&&b===peer)||(a===peer&&b===account))||seen.has(m.id)){skipped++;continue}
    seen.add(m.id);
    items.push({peer:peerKey(account,peer),key:hash(account+':'+m.id),direction:a===account?'out':'in',
      at:m.created_time,body:m.message||'',types:[],unsent:m.is_deleted===true,unsupported:m.is_unsupported===true});
  }
  return {items:items.sort(newest),skipped};
}
// Graph can round several arrivals to one timestamp. Prefer readable text for
// display only. A key is never evidence of the order of a reply and a request.
export function simultaneous(active,m,more=false){
  if(!m||m.unsent)return null;
  const group=active.filter(x=>+x.at===+m.at);
  if(group.length<2)return null;
  const ambiguous=group.some(x=>x.direction!==m.direction)||(more&&+active.at(-1).at===+m.at);
  const text=x=>!x.unsupported&&!!x.body?.trim();
  const primary=group.reduce((a,b)=>text(a)!==text(b)?(text(a)?a:b):a.key<b.key?a:b);
  return {ambiguous,primary,keys:group.map(x=>x.key).sort()};
}
export function missingNative(items,flags,more){
  if(!flags?.nativeReply||items.some(m=>m.direction==='out'&&m.key===flags.nativeReply))return false;
  // A truncated history can omit a much older reply. A newly signalled one
  // must be visible before the latest inbound can be considered unanswered.
  return !more||!items.length||!flags.nativeReplyAt||flags.nativeReplyAt>=items.at(-1).at;
}
function summary(items,flags,now,unsafe=false,manual=false,more=false){
  unsafe ||= missingNative(items,flags,more);
  const active=items.filter(m=>!m.unsent),last=active[0],incoming=active.find(m=>m.direction==='in');
  const blocked=flags?.blocked||active.some(m=>m.direction==='in'&&optedOut(m.body));
  const until=incoming?+incoming.at+day:0;
  const group=simultaneous(active,last,more);
  const tie=group?.ambiguous;
  const together=group&&!tie&&last.direction==='in'?group.keys:undefined;
  const reason=flags?.pending?'unknown':blocked?'blocked':unsafe||!last||!incoming||+incoming.at>now||
    (!manual&&(tie||incoming.unsupported||!incoming.body.trim()))?'unverified':now>=until?'expired':'';
  const reviewRequired=!!(unsafe||tie||!last||together&&flags?.pending);
  return {reviewRequired,unanswered:reviewRequired?null:last.direction==='in',
    ...(together?{simultaneousInbound:together,previewKey:group.primary.key}:{}),
    unread:reviewRequired?null:!!incoming&&!flags?.seen?.includes(incoming.key),
    until,reason,latest:last?.key,inbound:incoming?.key,version:hash(JSON.stringify(items))};
}

// Meta does not identify a Requests folder in these responses. Only label
// an intact, inbound-only conversation with no older page or prior reply.
function firstInquiry(items,flags,skipped,page){
  return !!page&&!page.paging?.next&&!skipped&&!flags?.nativeReply&&!flags?.receipt&&!flags?.pending&&
    items.length>0&&items.length<20&&items.every(m=>m.direction==='in'&&!m.unsent&&!m.unsupported);
}

function preview(items,flags,now,skipped,page){
  const state=summary(items,flags,now,!!skipped,false,!!page?.paging?.next);
  const m=state.previewKey?items.find(x=>x.key===state.previewKey):items[0];
  return {...state,
    firstInquiry:firstInquiry(items,flags,skipped,page),inquirySize:items.length,
    preview:m&&{key:m.key,direction:m.direction,body:m.body.slice(0,150),unsent:m.unsent,at:m.at}};
}

export async function sendVerifiedReply({db,account,peer,recipient,body,incoming,items,until,now,fetchMeta,graph,token,firstOnly=false,guard,checkReceipt,submissionId,file}){
  const fingerprint=firstOnly?hash(peer+':'+incoming.key+':'+normal(body)):
    hash('manual:'+peer+':'+submissionId);
  const finish=await db.reserve(account,peer,now(),fingerprint,incoming.at,firstOnly,guard,incoming.key);
  if(!finish)fail('reserved');
  if(now()>=until){await finish(null);fail('expired')}
  let response,data;
  try{
    response=await fetchMeta(graph+'/'+account+'/messages',{method:'POST',redirect:'error',signal:AbortSignal.timeout(firstOnly?5500:file?40000:9000),
      headers:{...(!file?{'Content-Type':'application/json'}:{}),Authorization:'Bearer '+token},
      body:file?mediaBody(recipient,file):JSON.stringify({recipient:{id:recipient},messaging_type:'RESPONSE',message:{text:body}})});
    data=await response.json();
  }catch{fail('unknown')}
  if(!response.ok&&[400,401,403,404,429].includes(response.status)&&Number.isInteger(data?.error?.code)&&!data.error.is_transient){
    await finish(null);
    const code=data.error.code,subcode=data.error.error_subcode;
    throw Object.assign(Error('rejected'),{inboxError:'rejected',status:409,code,
      ...(Number.isSafeInteger(subcode)?{subcode}:{})});
  }
  if(!response.ok||data?.recipient_id!==recipient||!mid.safeParse(data?.message_id).success)fail('unknown');
  const key=hash(account+':'+data.message_id);
  if(items.some(m=>m.key===key))fail('unknown');
  if(checkReceipt&&!await checkReceipt(key))fail('unknown');
  try{await finish({key,at:new Date(now())});await db.signal?.(account,key,[peer])}catch{fail('unknown')}
  return key;
}

export function headFingerprint(row){
  return hash(JSON.stringify([row.updated_time,row.messages?.data?.map(m=>[m.id,m.message,m.is_deleted,m.is_unsupported])]));
}
export function createInbox({snapshots,account,box,read,credential,now,store,fetchMeta,graph,readRaw,origin,hints}){
  const db=store.state;
  // Bound fallback lookups across tabs. No messages, user IDs or tokens in the budget.
  const checks=new Map();
  let retryAt=0;
  const lookups=new Map();
  function budget(peer,pool=checks){
    const at=now();
    for(const [key,until] of pool)if(at>=until)pool.delete(key);
    if(at<retryAt||pool.size>=6)fail('check_limit',429);
    if(pool.has(peer))fail('checked_recently',429);
    pool.set(peer,at+60000);
  }
  async function run(route,req,reply,res){
    const attaching=route==='/inbox/attach',reacting=route==='/inbox/react';
    const writing=attaching||reacting||route==='/inbox/composing'||route==='/inbox/read'||route==='/inbox/send';
    if(req.method!==(writing?'POST':'GET'))fail('method',405);
    if(writing&&(req.headers.origin!==origin||req.headers['x-clinic-action']!=='manual'||
      !(attaching?/^application\/octet-stream$/i:/^application\/json(?:;|$)/i).test(req.headers['content-type']||'')))fail('bad_origin',403);
    if(route==='/inbox/revision'){
      const revision=await db.revision(account);
      return reply(200,{revision,coverage:snapshots?.coverage(revision).coverage});
    }
    if(route==='/inbox/removed'){
      const ids=String(req.headers['x-clinic-peers']||'').split(',');
      if(!ids.length||ids.length>100||ids.some(k=>!keySchema.safeParse(k).success))fail('invalid',400);
      return reply(200,{items:await db.removed(account,ids)});
    }
    const {token}=await credential();
    const stored=snapshots&&!writing&&req.headers['x-clinic-stored']==='1';
    let storedAt=null;
    const revision=stored?await db.revision(account):null;
    if(!stored&&!writing&&route==='/inbox'&&!req.headers['x-clinic-thread']&&!req.headers['x-clinic-index'])snapshots?.invalidate();
    if(stored)snapshots.sync(revision);
    async function display(id,peer,load){
      if(!stored)return load();
      const row=await snapshots.display(hash(token)+':'+id,peer,load);
      if(await db.revision(account)!==revision)fail('changed');
      storedAt=row.storedAt;
      return row.value;
    }
    const seal=(type,value)=>box.seal('inbox:'+type+hash(token),{...value,exp:now()+1800000});
    const open=(type,ref)=>{
      const data=box.open('inbox:'+type+hash(token),ref);
      if(data.exp<=now())fail('expired_link',400);
      return data;
    };
    const ref=req.headers['x-clinic-thread'],thread=ref?open('peer',ref):null;
    const kind=thread?'detail:'+thread.id:'list';
    const cursor=req.headers['x-clinic-page'],after=cursor?open(kind,cursor).after:null;
    function paginate(page){
      const value=page.paging?.next&&page.paging?.cursors?.after;
      const next=value&&value!==after?seal(kind,{after:value}):null;
      return {next,limited:!!page.paging?.next&&!next};
    }
    const get=(path,args,schema)=>read('/'+encodeURIComponent(path),args,token,schema);
    async function cleanse(items){
      await db.forget(account,items.filter(m=>m.unsent));
      await db.mask(account,items);
    }
    if(route==='/inbox/resolve'){
      const peer=req.headers['x-clinic-peer'];
      if(thread||cursor||!keySchema.safeParse(peer).success)fail('invalid',400);
      const {latest}=await db.localCheck(account,peer);
      if(!latest)fail('unverified');
      budget(peer,lookups);
      const sender=hints?.lookup(peer,latest._id);
      const query={platform:'instagram',fields:'id,updated_time,participants{id,username}',limit:'20'};
      // A signed sender can locate a conversation, never authorize a send.
      // For earlier arrivals only opaque hashes remain. Walk a bounded metadata window.
      let afterId;
      for(let i=0;i<(sender?1:3);i++){
        const result=await read('/'+account+'/conversations',{...query,...(sender?{user_id:sender}:{}),
          ...(afterId?{after:afterId}:{})},token,pageSchema,4500);
        const matches=result.data.filter(row=>{
          const other=who(row,account);
          return other&&peerKey(account,other.id)===peer;
        });
        if(matches.length>1)fail('unverified');
        if(matches.length){
          const row=matches[0],other=who(row,account);
          return reply(200,{peer,at:row.updated_time,username:other.username,
            thread:seal('peer',{id:row.id,other:other.id}),reviewRequired:true,unread:null,unanswered:null});
        }
        const next=result.paging?.next&&result.paging?.cursors?.after;
        if(!next||afterId===next)break;
        afterId=next;
      }
      fail('not_listed');
    }
    if(route==='/inbox'&&!thread){
      // First screen only. Never offer a cursor for this shorter, provisional page.
      const index=req.headers['x-clinic-index']==='1';
      if(index&&after)fail('invalid',400);
      const args={platform:'instagram',fields:'id,updated_time,participants{id,username}',limit:index?'6':'20',...(after?{after}:{})};
      let page,previews=!index;
      if(index)page=await read('/'+account+'/conversations',args,token,pageSchema);
      else try{
        page=await display('list:'+(after||''),null,async()=>stripLinks(await read('/'+account+'/conversations',
          {...args,fields:args.fields+',messages.limit(4){'+fields+'}'},token,pageSchema,11000)));
      }
      catch(e){
        if(e.reason!=='provider_error')throw e;
        previews=false;page=await read('/'+account+'/conversations',args,token,pageSchema);
      }
      const items=[],seen=new Set();
      let skipped=0;
      for(const row of page.data){
        const other=who(row,account);
        if(!other){skipped++;continue}
        const peer=peerKey(account,other.id);
        if(seen.has(peer))continue;
        seen.add(peer);
        const parsed=parseMessages(account,other.id,row.messages||{data:[]});
        if(!index&&previews&&!storedAt)snapshots?.observe(peer,headFingerprint(row),stored);
        items.push({peer,username:other.username,thread:seal('peer',{id:row.id,other:other.id}),at:row.updated_time,history:row.messages,...parsed});
      }
      await cleanse(items.flatMap(t=>t.items));
      const state=await db.flags(account,items.map(t=>t.peer));
      for(const t of items){
        Object.assign(t,preview(t.items,state.get(t.peer),now(),t.skipped,t.history));
        delete t.items;delete t.history;
      }
      return reply(200,{items,skipped,previews,index,storedAt,reviewCount:items.filter(t=>t.reviewRequired).length,
        ...(index?{next:null,limited:true}:paginate(page))});
    }
    if(!thread)fail('invalid',400);
    const peer=peerKey(account,thread.other);
    if(route==='/inbox/composing'){
      try{z.object({}).strict().parse(JSON.parse((await readRaw(req)).toString()))}catch{fail('invalid',400)}
      await db.hold(account,peer,now());
      return reply(200,{held:true});
    }
    if((writing&&route!=='/inbox/read')||(!stored&&route==='/inbox'&&!after))snapshots?.invalidate(peer);
    const resolveRef=(purpose,value)=>{
      const ref=open(purpose,value);
      if(ref.id!==thread.id||ref.other!==thread.other||!mid.safeParse(ref.mid).success)fail('changed');
      return ref;
    };
    async function original(ref,extra){
      const raw=await get(ref.mid,{fields:fields+','+extra},messageSchema);
      const {items}=parseMessages(account,thread.other,{data:[raw]});
      await cleanse(items);
      if(raw.id!==ref.mid||!items.length||items[0].unsent)fail('changed');
      return {raw,item:items[0]};
    }
    if(route==='/inbox/media'){
      const ref=resolveRef('media',req.headers['x-clinic-media']);
      const {raw,item}=await original(ref,'attachments');
      const file=await download(raw,ref,fetchMeta);
      await db.mask(account,[item]);
      if(item.unsent)fail('changed');
      res.writeHead(200,{'Content-Type':file.type,'Content-Length':file.bytes.length,
        'Content-Disposition':'attachment; filename="attachment.'+file.ext+'"',
        'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
        'Cross-Origin-Resource-Policy':'same-origin','Content-Security-Policy':"default-src 'none'; sandbox"});
      res.end(file.bytes);
      return true;
    }
    if(route==='/inbox/preview'){
      if(cursor)fail('invalid',400);
      budget(peer);
      // The preview path never opens a chat or changes its read receipt.
      let row;
      try{
        row=await get(thread.id,{fields:'id,updated_time,participants{id},messages.limit(4){'+fields+'}'},threadSchema);
      }catch(e){
        if(e.reason==='rate_limit')retryAt=now()+60000;
        throw e;
      }
      if(row.id!==thread.id||who(row,account)?.id!==thread.other||!row.messages)fail('unverified');
      const {items,skipped}=parseMessages(account,thread.other,row.messages);
      await cleanse(items);
      const flags=(await db.flags(account,[peer])).get(peer);
      const {reviewRequired,unread,unanswered,preview:snippet,firstInquiry:initial,inquirySize,simultaneousInbound}=
        preview(items,flags,now(),skipped,row.messages);
      return reply(200,{peer,at:row.updated_time,reviewRequired,unread,unanswered,preview:snippet,firstInquiry:initial,inquirySize,simultaneousInbound});
    }
    if(route==='/inbox'||writing){
      let parsed,page,file,mediaEnabled=true,reactionsEnabled=true;
      if(attaching)file=await upload(req);
      if(writing){
        if(cursor)fail('invalid',400);
        let detail;
        try{
          detail=await get(thread.id,{fields:'id,updated_time,participants{id},messages.limit(20){'+fields+'}'},threadSchema);
        }catch(e){
          if(e.reason!=='provider_error')throw e;
          // A nested preview can fail even when the official messages edge works.
          detail=await get(thread.id,{fields:'id,updated_time,participants{id}'},threadSchema);
        }
        if(detail.id!==thread.id||who(detail,account)?.id!==thread.other)fail('unverified');
        page=detail.messages||await read('/'+encodeURIComponent(thread.id)+'/messages',{fields,limit:'20'},token,messages);
      }else{
        const load=extra=>display('detail:'+thread.id+':'+peer+':'+(after||'')+':'+extra,peer,
          async()=>stripLinks(await read('/'+encodeURIComponent(thread.id)+'/messages',
            {fields:fields+extra,limit:'20',...(after?{after}:{})},token,messages)));
        try{page=await load(',attachments,reactions')}
        catch(e){
          if(!['provider_error','permission_denied'].includes(e.reason))throw e;
          reactionsEnabled=false;
          try{page=await load(',attachments')}
          catch(second){
            if(!['provider_error','permission_denied'].includes(second.reason))throw second;
            mediaEnabled=false;
            try{page=await load(',reactions');reactionsEnabled=true}
            catch(last){
              if(!['provider_error','permission_denied'].includes(last.reason))throw last;
              page=await load('');
            }
          }
        }
      }
      parsed=parseMessages(account,thread.other,page);
      const {items,skipped}=parsed;
      await cleanse(items);
      const flags=(await db.flags(account,[peer])).get(peer);
      // Human replies can follow verified attachments and same-second messages.
      // Keep the stricter PC eligibility and read/unanswered classification separate.
      const state=summary(items,flags,now(),!!skipped,true,!!page.paging?.next);
      if(!writing){
        // Keep expiring references and changing reactions out of reply/read version hashes.
        decorate(items,page.data,{account,seal,thread,attachments:mediaEnabled,reactions:reactionsEnabled});
        return reply(200,{...parsed,...state,storedAt,firstInquiry:!after&&firstInquiry(items,flags,skipped,page),mediaEnabled,reactionsEnabled,...paginate(page),
          removed:after?[]:await db.removed(account,[peer])});
      }
      if(reacting){
        let input;
        try{input=z.object({ref:z.string(),liked:z.boolean()}).strict().parse(JSON.parse((await readRaw(req)).toString()))}
        catch{fail('invalid',400)}
        const ref=resolveRef('reaction',input.ref);
        const key=hash(account+':'+ref.mid);
        if(items.some(m=>m.key===key&&m.unsent))fail('changed');
        if(skipped||state.reason)fail(state.reason||'unverified');
        const unlock=await db.lockReaction(account,key,now());
        if(!unlock)fail('reaction_busy');
        try{
          const check=async()=>{
            const {raw,item}=await original(ref,'reactions');
            if(item.direction!=='in'||item.key!==key)fail('changed');
            return hearts(raw,account,thread.other).liked;
          };
          const current=await check();
          if(current===input.liked)return reply(200,{verified:true,liked:current});
          if((await db.localCheck(account,peer)).blocked)fail('blocked');
          if(now()>=state.until)fail('expired');
          await react({account,graph,other:thread.other,mid:ref.mid,token,fetchMeta,liked:input.liked});
          let matched=false;
          try{matched=await check()===input.liked}catch{}
          if(!matched)fail('reaction_unknown');
          return reply(200,{verified:true,liked:input.liked});
        }finally{await unlock()}
      }
      const reading=route==='/inbox/read';
      let input;
      try{input=attaching?view.extend({submissionId:z.string().uuid()}).strict().parse(JSON.parse(req.headers['x-clinic-view'])):
        (reading?view:replySchema).parse(JSON.parse((await readRaw(req)).toString('utf8')))}
      catch(e){
        if(e.message==='Payload too large')fail('payload_too_large',413);
        fail('invalid',400);
      }
      if(skipped||state.latest!==input.latest||state.inbound!==input.inbound||state.version!==input.version)fail('changed');
      const incoming=items.find(m=>m.key===state.inbound);
      if(reading){
        await db.mark(account,peer,incoming);
        return reply(200,{read:true});
      }
      if(state.reason)fail(state.reason);
      const local=await db.localCheck(account,peer);
      if(local.blocked)fail('blocked');
      if(local.latest&&Math.floor(+local.latest.at/1000)>=Math.floor(+incoming.at/1000)&&
        !items.some(m=>m.direction==='in'&&!m.unsent&&m.key===local.latest._id))fail('changed');
      // Older tabs lack an action UUID. Scope their replay protection to one snapshot.
      const submissionId=input.submissionId??hash(JSON.stringify([input.version,input.body]));
      const key=await sendVerifiedReply({db,account,peer,recipient:thread.other,body:input.body,incoming,items,
        until:state.until,now,fetchMeta,graph,token,submissionId,file});
      return reply(200,{sent:true,key});
    }
    fail('not_found',404);
  }
  return async(route,req,reply,res)=>{
    try{return await run(route,req,reply,res)}
    catch(e){
      if(e.inboxError)return reply(e.status,{error:e.inboxError,
        ...(e.inboxError==='rejected'?{code:e.code,subcode:e.subcode}:{})});
      throw e;
    }
  };
}
