import {createHash,timingSafeEqual} from 'node:crypto';
import {question,recognized,legacy} from './clinic-instagram-questions.mjs';
import {z} from 'zod';
import {peerKey,parseMessages,who,threadSchema,pageSchema,summary,sendVerifiedReply} from './clinic-instagram-inbox.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const iso=t=>new Date(t).toISOString();
const stamp=t=>Math.floor(+t/1000)*1000;
const second=1000,minute=60000,day=86400000;
const fields='id,created_time,from,to,message,is_unsupported';
const pair='id,updated_time,participants{id,username}';
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const sealed=z.string().regex(/^[\w-]{40,4096}$/);
const policy={
  templateId:z.string().regex(/^lofi_[a-z]+$/),activatedAt:z.string().datetime({offset:true}),mode:z.enum(['OFF','ON'])
};
const contract=shape=>z.union([z.object({...shape,...policy}).strict(),z.object(shape).strict()]);
const claim=contract({messageId:hex,threadId:hex,version:hex,reviewRef:sealed.optional()});
const complete=contract({messageId:hex,claimToken:sealed,action:z.enum(['reply','skip'])});
const policyKey=input=>input.mode?hash(JSON.stringify([input.templateId,input.activatedAt,input.mode])):'legacy';
function approved(input,e){
  if(!input.mode)return legacy(e.text);
  return input.templateId===e.templateId&&Date.parse(e.receivedAt)>Date.parse(input.activatedAt);
}
const profile=z.object({id:z.string(),username:z.string(),name:z.string().trim().max(200).nullish()});
function attached(row){
  const a=row.messages?.data[0]?.attachments;
  return a!=null&&(!Array.isArray(a.data)||a.data.length>0||!!a.paging?.next);
}
const bad=()=>{throw Object.assign(Error('invalid'),{pcInvalid:true})};
const inWindow=t=>(t+9*3600000)%day>=9*3600000;
const keyFor=(peer,key,kind,parts)=>hash(JSON.stringify([peer,key,kind,...parts]));
const scope={inbox:'lofi',account:'lofi_esthetic_dentistry'};
const response=(status,verified=false)=>({status,verified});

// No raw identifiers, page payloads or credentials are kept in the worker metadata.
export function createClinicPC({account,handle,box,read,credential,now,store,fetchMeta,graph,readRaw,pcVerifier}){
  const db=store?.state;
  const candidates=new Map();
  const configured=handle===scope.account&&db&&/^[a-f0-9]{64}$/.test(pcVerifier||'');
  return async function pc(req,url,reply){
    const route=url.pathname.slice('/api/instagram-pc/'.length);
    const error=(status,reason)=>reply(status,{success:false,error:reason});
    const ok=data=>reply(200,{success:true,data});
    const auth=/^Bearer ([\w-]{64})$/.exec(req.headers.authorization||'');
    if(!configured||!auth||!timingSafeEqual(Buffer.from(hash(auth[1])),Buffer.from(pcVerifier)))
      return error(401,'unauthorized');
    const write=route==='claim'||route==='complete';
    if(!write&&route!=='status'&&route!=='changes')return error(404,'not_found');
    if(req.method!==(write?'POST':'GET'))return error(405,'method');
    if(req.headers.origin||req.headers['sec-fetch-site']||req.headers.cookie)return error(403,'pc_only');
    const start=now(),base={...scope,serverTime:iso(start)};
    let sending=false;
    try{
      if(route==='status'){
        let connected=true;
        try{await credential()}catch(e){if(e.reason!=='login_required')throw e;connected=false}
        return ok({...base,connected,enabled:connected,templateEnabled:connected,revision:await db.revision(account)});
      }
      const {token}=await credential();
      const domain='pc:'+hash(token)+':';
      const seal=(purpose,values,exp)=>box.seal(domain+purpose,{...values,exp});
      const open=(purpose,text)=>{
        let row;
        try{row=box.open(domain+purpose,text)}catch{bad()}
        if(!row||!(row.exp>now()))bad();
        return row;
      };
      const refs=(ref,key)=>seal('review',{...ref,key},start+7*day);
      const detail=async(ref,strict=false,ms=5000)=>{
        const extra=strict?',attachments{id}':'';
        const row=await read('/'+encodeURIComponent(ref.id),{fields:pair+',messages.limit(20){'+fields+extra+'}'},token,threadSchema,ms);
        if(row.id!==ref.id||who(row,account)?.id!==ref.other||!row.messages)bad();
        return row;
      };
      async function applyMasks(items){
        await db.forget(account,items.filter(m=>m.unsent));
        await db.mask(account,items);
      }
      async function prepare(row,batch=false){
        const other=who(row,account);
        if(!other)return null;
        const ref={id:row.id,other:other.id},peer=peerKey(account,other.id);
        const {items,skipped}=parseMessages(account,other.id,row.messages||{data:[]});
        if(!batch)await applyMasks(items);
        return {row,other,ref,peer,items,skipped};
      }
      async function eligible(t,flags){
        const {row,other,peer,items,skipped}=t,m=items[0];
        if(skipped||items.length!==1||row.messages?.paging?.next||!other.username||
          m.direction!=='in'||m.unsent||m.unsupported||!recognized(m.body)||m.at>now()||
          now()-m.at>=5*minute||stamp(row.updated_time)!==stamp(m.at)||flags?.pending||
          flags?.blocked||flags?.attemptAt||flags?.receipt||!inWindow(now()))return null;
        if(attached(row))return null;
        const original=await db.original(account,peer);
        if(original.length!==1||original[0].userTextVerified!==true||original[0]._id!==m.key||original[0].unsent||original[0].types?.length!==0||
          original[0].body!==m.body.trim()||stamp(original[0].at)!==stamp(m.at)||
          (await db.removed(account,[peer])).length)return null;
        const choice=question(m.body,original[0]);
        if(!choice)return null;
        const person=await read('/'+encodeURIComponent(other.id),{fields:'id,username,name'},token,profile,3200);
        if(!person.name||person.id!==other.id||person.username!==other.username||/\p{Script=Hangul}/u.test(person.name.normalize('NFKC')))return null;
        return {displayName:person.name,firstContact:true,contactAllowed:true,text:m.body,templateId:choice.id,userTextVerified:true,
          ...(original[0].adTopicVerified?{adTopicVerified:true,adTopic:original[0].adTopic}:{}),
          checkedAt:iso(now()),expiresAt:iso(+m.at+5*minute)};
      }
      function event(t,flags,m,asOf){
        const {peer,other,ref,items,skipped,row}=t;
        const s=summary(items,flags,now(),!!skipped);
        const key=m?.key||hash(peer+':missing:'+iso(row.updated_time));
        const active=items.filter(x=>!x.unsent);
        const outgoing=m?.direction==='in'&&active.find(x=>x.direction==='out'&&x.at>m.at);
        const tie=m&&active.some(x=>x!==m&&+x.at===+m.at);
        const unsafe=!m||!!skipped||!!tie||!other.username||m.at>now()+second;
        const unverified=!!(unsafe||m?.unsupported||!m?.body?.trim());
        const kind=m?.unsent?'cancelled':unsafe?'unknown':m.direction==='out'?'outbound':
          outgoing?'resolved':m.at<asOf?'unanswered':'inbound';
        const needsOriginal=kind!=='cancelled'&&(unverified||!!outgoing?.unsupported||!!outgoing&&!outgoing.body.trim());
        const sendStatus=flags?.pending?'unknown':kind==='resolved'||kind==='outbound'?'sent':'none';
        const version=keyFor(peer,key,kind==='unanswered'?'inbound':kind,[m?.body,m?.unsupported,outgoing?.key,
          outgoing?.body,needsOriginal,sendStatus,!!flags?.blocked,other.username]);
        return {...scope,id:key,messageId:key,threadId:peer,version,kind,at:iso(m?.at||row.updated_time),
          receivedAt:iso(m?.at||row.updated_time),username:other.username,
          direction:m?(m.direction==='out'?'outbound':'inbound'):undefined,
          unanswered:kind==='unknown'?null:kind==='inbound'||kind==='unanswered',
          externalChecked:!unsafe,needsOriginal,unsupported:!!m?.unsupported,refused:s.reason==='blocked'||!!flags?.blocked,
          sendStatus,reviewRef:refs(ref,key)};
      }
      async function validate(ref,input){
        const t=await prepare(await detail(ref,true));
        if(!t||t.peer!==input.threadId||t.items.length!==1||t.items[0].key!==input.messageId)return null;
        const flags=(await db.flags(account,[t.peer])).get(t.peer);
        const e=event(t,flags,t.items[0],0);
        if(e.version!==input.version||!e.unanswered||e.needsOriginal||e.refused||e.sendStatus!=='none')return null;
        const candidate=await eligible(t,flags);
        return candidate?{t,e:{...e,...candidate}}:null;
      }
      if(write){
        if(url.search||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||
          Number(req.headers['content-length'])>10000)bad();
        let input;
        try{input=(route==='claim'?claim:complete).parse(JSON.parse((await readRaw(req)).toString('utf8')))}
        catch{bad()}
        if(route==='claim'){
          const refText=input.reviewRef||candidates.get(input.messageId)?.ref;
          if(!refText)return ok(null);
          const ref=open('review',refText);
          if(ref.key!==input.messageId)return ok(null);
          const checked=await validate(ref,input);
          if(!checked||!approved(input,checked.e))return ok(null);
          const {e}=checked,exp=Math.min(now()+45000,Date.parse(e.expiresAt));
          const claimToken=seal('claim',{id:ref.id,other:ref.other,messageId:e.id,threadId:e.threadId,
            version:e.version,profile:hash(e.displayName),template:e.templateId,policy:policyKey(input)},exp);
          return ok({...e,claimToken,expiresAt:iso(exp)});
        }
        const ref=open('claim',input.claimToken);
        if(ref.messageId!==input.messageId||ref.policy!==policyKey(input))bad();
        if(!await db.consume(account,input.messageId))return ok(response('unknown'));
        if(input.action==='skip')return ok(response('skipped'));
        const checked=await validate(ref,ref);
        if(!checked||!approved(input,checked.e)||checked.e.templateId!==ref.template||hash(checked.e.displayName)!==ref.profile)
          return ok(response('skipped'));
        const {t,e}=checked;
        const latest=await prepare(await detail(ref,true,3700));
        const incoming=latest?.items[0];
        if(!latest||latest.skipped||latest.items.length!==1||latest.row.messages.paging?.next||attached(latest.row)||
          latest.other.username!==e.username||incoming.unsent||incoming.unsupported||incoming.direction!=='in'||
          incoming.key!==e.id||incoming.body!==e.text||iso(incoming.at)!==e.receivedAt||
          stamp(latest.row.updated_time)!==stamp(incoming.at)||!inWindow(now())||now()>=ref.exp)return ok(response('skipped'));
        const body=question(e.text,e).reply,attempt=now();
        sending=true;
        await sendVerifiedReply({db,account,peer:t.peer,recipient:t.other.id,body,incoming,
          items:latest.items,until:ref.exp,now,fetchMeta,graph,token,firstOnly:true,
          checkReceipt:async key=>{
            const verified=await prepare(await detail(ref,false,5000));
            const receipt=verified?.items.find(m=>m.key===key);
            return !!receipt&&!verified.skipped&&!receipt.unsent&&!receipt.unsupported&&receipt.direction==='out'&&
              receipt.body===body&&receipt.at>=stamp(attempt)&&receipt.at<=now()+second;
          }});
        return ok(response('sent',true));
      }

      const q=url.searchParams,review=req.headers['x-clinic-review'];
      if([...q.keys()].some(k=>!['cursor','since'].includes(k)||q.getAll(k).length!==1))bad();
      const since=q.has('since')?Date.parse(q.get('since')):0;
      if(!Number.isFinite(since)||since<0||since>start||q.has('since')&&!/T.*(?:Z|[+-]\d\d:\d\d)$/.test(q.get('since')))bad();
      const cursor=q.has('cursor')?open('cursor',q.get('cursor')):null;
      if(cursor&&cursor.since!==since||review&&url.search)bad();
      const gaps=new Set(),events=[];
      let page,target;
      if(review){
        target=open('review',review);
        // A 20-message review can take longer than the pre-send check. Never
        // treat a slow or unavailable review as an empty conversation.
        page={data:[await detail(target,false,11000)]};
      }else{
        const params={platform:'instagram',limit:'20',...(cursor?{after:cursor.after}:{})};
        const path='/'+account+'/conversations';
        try{
          page=await read(path,{...params,fields:pair+',messages.limit(4){'+fields+'}'},token,pageSchema,10300);
        }catch(e){
          if(e.reason!=='provider_error')throw e;
          page=await read(path,{...params,fields:pair},token,pageSchema,5800);
          if(page.data.some(row=>row.updated_time>=stamp(since)))gaps.add('missing_previews');
        }
      }
      const floor=stamp(since),window=page.data.filter(row=>row.updated_time>=floor);
      if(page.data.some((r,i)=>i&&r.updated_time>page.data[i-1].updated_time))gaps.add('order');
      const last=page.data.at(-1)?.updated_time;
      const more=!review&&page.paging?.next&&(!last||last>=floor);
      const after=more&&page.paging?.cursors?.after;
      const hasMore=!!(more&&last&&after&&after!==cursor?.after);
      if(more&&!hasMore)gaps.add('cursor');
      const nextCursor=hasMore?seal('cursor',{after,since,upper:+last},start+day):'';
      const threads=[];
      let expanded=0;
      for(let row of window){
        const participant=who(row,account);
        if(!review&&since&&participant&&row.messages?.paging?.next&&row.messages.data.at(-1)?.created_time>=floor&&
          expanded<2&&now()-start<11500){
          expanded++;
          row=await detail({id:row.id,other:participant.id},false,3800).catch(()=>row);
        }
        const t=await prepare(row,true);
        if(!t){gaps.add('participants');continue}
        threads.push(t);
      }
      const [,flags]=await Promise.all([applyMasks(threads.flatMap(t=>t.items)),db.flags(account,threads.map(t=>t.peer))]);
      const seen=new Set();
      for(const [key,c] of candidates)if(c.exp<=now())candidates.delete(key);
      for(const t of threads){
        const f=flags.get(t.peer);
        if(seen.has(t.peer)){gaps.add('duplicate_thread');continue}
        seen.add(t.peer);
        if(t.skipped)gaps.add('skipped');
        if(!t.items.length)gaps.add('no_messages');
        if(!target&&t.row.messages?.paging?.next&&since&&t.items.at(-1)?.at>=floor)
          gaps.add('message_window');
        const rows=t.items.length?t.items:[null];
        for(const m of rows){
          if(!target&&m&&m!==t.items[0]&&m.at<floor&&m.direction!=='in'&&!m.unsent)continue;
          const e=event(t,f,m,start);
          if(m&&t.items.length===1&&e.externalChecked&&e.unanswered&&!e.needsOriginal&&
            !e.refused&&e.sendStatus==='none'&&recognized(m.body)&&m.at>=start-5*minute&&
            now()-start<13500&&!target&&!cursor&&!gaps.size){
            const candidate=await eligible(t,f).catch(()=>null);
            if(candidate){
              Object.assign(e,candidate);
              if(candidates.size<100)candidates.set(e.id,{ref:e.reviewRef,exp:+m.at+5*minute});
            }
          }
          events.push(e);
        }
        if(target&&!t.items.some(m=>m.key===target.key)){
          const revoked=(await db.removed(account,[t.peer])).find(x=>x.key===target.key);
          if(revoked)events.push(deleted(revoked));else gaps.add('original_unconfirmed');
        }
      }
      function deleted(r){
        return {...scope,id:r.key,messageId:r.key,threadId:r.peer,kind:'cancelled',
          version:keyFor(r.peer,r.key,'cancelled',[]),direction:r.direction==='in'?'inbound':'outbound',
          at:iso(r.removedAt),receivedAt:iso(r.removedAt),unanswered:false,needsOriginal:false,
          externalChecked:true,sendStatus:'none'};
      }
      if(!review){
        const min=hasMore?Math.max(floor,+last):floor,upper=cursor?.upper??start;
        const [recent,signed]=await Promise.all([db.recent(account,min,upper),
          since&&!cursor?db.signedSince(account,min,upper):null]);
        if(recent.length>100||signed?.length>100)gaps.add('signed_limit');
        // A later outgoing message does not prove that all earlier inbounds
        // were collected. Match signed arrivals by both thread and message.
        if(signed?.some(r=>(!hasMore||stamp(r.at)>min)&&
          !events.some(e=>e.threadId===r.thread&&e.id===r._id&&e.direction==='inbound')))
          gaps.add('signed_unconfirmed');
        for(const r of recent){
          if(r.removedAt){
            if(!events.some(e=>e.threadId===r.peer&&e.id===r.key))events.push(deleted(r));
            continue;
          }
          const t=threads.find(x=>x.peer===r.peer);
          const latest=t?.items[0];
          if(!signed&&r.lastSigned>=min&&r.lastSigned<=upper&&(!hasMore||stamp(r.lastSigned)>min)&&
            (!latest||stamp(r.lastSigned)>+latest.at)&&!r.pending){
            // An older inbound can belong to a thread returned on a newer page.
            if(!cursor||t)gaps.add('signed_unconfirmed');
          }
          if(r.pending&&!events.some(e=>e.threadId===r.peer&&e.sendStatus==='unknown')){
            const id=hash(r.peer+':pending:'+iso(r.attemptAt));
            events.push({...scope,id,messageId:id,threadId:r.peer,version:id,kind:'unknown',
              at:iso(r.attemptAt),receivedAt:iso(r.attemptAt),unanswered:null,sendStatus:'unknown',
              needsOriginal:true,externalChecked:false});
          }
        }
      }
      const partial=gaps.size>0;
      return ok({...base,templateEnabled:true,scope:'official_crm',nativeCoverage:false,gaps:[...gaps],
        partial,complete:!hasMore&&!partial,hasMore,nextCursor,events});
    }catch(e){
      if(sending)return ok(response(['reserved','expired','rejected'].includes(e.inboxError)?'skipped':'unknown'));
      if(e.pcInvalid||e.reason==='expired_link')return error(400,'invalid_request');
      if(e.reason==='rate_limit')return error(429,'rate_limit');
      return error(503,'unavailable');
    }
  };
}
