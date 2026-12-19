import {createHash,timingSafeEqual} from 'node:crypto';
import {question,recognized} from './clinic-instagram-questions.mjs';
import {widePlan,matchesWide,templateWindowMs,infoText} from './clinic-instagram-wide.mjs';
import {z} from 'zod';
import {stripLinks} from './clinic-instagram-media.mjs';
import {headFingerprint,missingNative,peerKey,parseMessages,who,threadSchema,pageSchema,summary,simultaneous,sendVerifiedReply} from './clinic-instagram-inbox.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const iso=t=>new Date(t).toISOString();
const stamp=t=>Math.floor(+t/1000)*1000;
const second=1000,minute=60000,day=86400000;
const fields='id,created_time,from,to,message,is_unsupported';
const pair='id,updated_time,participants{id,username}';
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const sealed=z.string().regex(/^[\w-]{40,4096}$/);
const policy={
  extended:z.literal(true),firstQuestion:z.literal(true),
  templateId:z.string().regex(/^lofi_[a-z]+$/),activatedAt:z.string().datetime({offset:true}),mode:z.enum(['OFF','ON'])
};
const widePolicy={...policy,wide:z.literal(true),templateId:z.literal('wide'),firstQuestion:z.boolean(),
  intentIds:z.array(z.string().regex(/^lofi_[a-z]+$/)).min(1),
  inboundIds:z.array(hex).min(1),replyHash:hex,infoOnlyVerified:z.literal(true).optional()};
const contract=shape=>z.union([z.object({...shape,...policy}).strict(),z.object({...shape,...widePolicy}).strict()]);
const claim=contract({messageId:hex,threadId:hex,version:hex,reviewRef:sealed.optional()});
const context=z.object({threadId:hex,messageId:hex,version:hex,reviewRef:sealed}).strict();
const complete=contract({messageId:hex,claimToken:sealed,action:z.enum(['reply','skip'])});
const policyKey=input=>hash(JSON.stringify([input.templateId,input.activatedAt,input.mode,input.firstQuestion,
  ...(input.wide?[input.intentIds,input.inboundIds,input.replyHash]:[]),...(input.infoOnlyVerified?[true]:[])]));
// The PC supplies the later of the template and first-question activation times.
const veneerStart=Date.parse('2026-12-17T23:55:08.495Z');
function approved(input,e,plan){
  if(input.wide)return matchesWide(input,plan);
  const activation=Date.parse(input.activatedAt);
  return input.templateId===e.templateId&&Date.parse(e.receivedAt)>activation&&
    (e.templateId!=='lofi_veneer'||activation>=veneerStart);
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

// Explain the existing decision only. Never use diagnostics as authorization
// or as part of the version that wakes a PC review.
function templateReason(t,f,m,e,at){
  if(e.refused||f?.blocked||f?.manualUntil>at)return 'contact';
  if(e.kind==='resolved'||f?.pending)return 'prior';
  if(e.sameTimeGroup||t.items.some(x=>x!==m&&stamp(x.at)===stamp(m.at)))return 'ambiguous';
  if(t.items[0]!==m)return 'not_latest';
  if(!t.other.username)return 'profile';
  if(!e.externalChecked||m.at>at||t.skipped)return 'unverified';
  if(e.needsOriginal||m.unsupported||attached(t.row))return 'unsupported';
  if(at-m.at>=templateWindowMs)return 'expired';
  if(!inWindow(at))return 'outside_hours';
  if(t.row.messages?.paging?.next)return 'history';
  if(t.items.length===1&&(f?.nativeReply||f?.attemptAt||f?.receipt))return 'prior';
  if(stamp(t.row.updated_time)!==stamp(m.at))return 'unverified';
  return 'coverage';
}
const diagnostic=e=>reason=>{e.templateReason=reason;return null};

// No raw identifiers, page payloads or credentials are kept in the worker metadata.
export function createClinicPC({snapshots,account,handle,box,read,credential,now,store,fetchMeta,graph,readRaw,pcVerifier}){
  const db=store?.state;
  const candidates=new Map();
  // Process-local counters, never message IDs, handles, bodies or tokens.
  const startedAt=iso(now());
  const infoStart=Date.parse(startedAt);
  let totals;
  // One process and KST day only. The table never leaves this worker.
  const counted=new Set();
  const countOnce=(stage,id)=>{
    const k=hash(stage+':'+id);
    if(counted.has(k))return false;
    if(counted.size>=50000){totals.uniqueLimited=true;return false}
    counted.add(k);return true;
  };
  function metrics(){
    const date=iso(now()+9*3600000).slice(0,10);
    if(totals?.date!==date){
      counted.clear();
      totals={date,startedAt,observations:0,candidates:0,uniqueIncoming:0,uniqueCandidates:0,
        firstReasons:{},reasons:{},gaps:{},coverageReasons:{},isolatedCandidates:0,
      elapsedMs:0,expired:0,claims:0,attempts:0,verified:0,unknown:0,rejected:0};
    }
    return totals;
  }
  const inc=(counts,k)=>{counts[k]=(counts[k]||0)+1};
  const configured=handle===scope.account&&db&&/^[a-f0-9]{64}$/.test(pcVerifier||'');
  return async function pc(req,url,reply){
    const route=url.pathname.slice('/api/instagram-pc/'.length);
    const error=(status,reason)=>reply(status,{success:false,error:reason});
    const ok=data=>reply(200,{success:true,data});
    const auth=/^Bearer ([\w-]{64})$/.exec(req.headers.authorization||'');
    if(!configured||!auth||!timingSafeEqual(Buffer.from(hash(auth[1])),Buffer.from(pcVerifier)))
      return error(401,'unauthorized');
    const post=['claim','complete','context','reply'].includes(route);
    if(!post&&route!=='status'&&route!=='changes')return error(404,'not_found');
    if(req.method!==(post?'POST':'GET'))return error(405,'method');
    if(req.headers.origin||req.headers['sec-fetch-site']||req.headers.cookie)return error(403,'pc_only');
    // Browser drafts and direct owner input cannot be ruled out by this worker.
    // No client-supplied mode or approval flag can authorize free-form replies.
    if(route==='reply')return error(409,'reply_disabled');
    const start=now(),base={...scope,serverTime:iso(start),contextEnabled:true,replyEnabled:false,sameTimeInboundEnabled:true,
      templateReasonEnabled:true,contextEvidenceEnabled:true,extendedTemplatesEnabled:true,templateWindowMs,isolatedCoverageEnabled:true,
      infoOnlyEnabled:true,infoOnlyStartedAt:startedAt};
    let sending=false,reconciling=false,revision;
    try{
      if(route==='status'){
        let connected=true;
        try{await credential()}catch(e){if(e.reason!=='login_required')throw e;connected=false}
        revision=await db.revision(account);
        const status=snapshots?.coverage(revision);
        const enabled=connected&&status?.coverage.mode!=='cooldown';
        return ok({...base,...status,templateMetrics:metrics(),connected,contextEnabled:enabled,enabled,templateEnabled:enabled,firstQuestionEnabled:enabled,wideEnabled:enabled,revision});
      }
      const {token}=await credential();
      snapshots?.check();
      const domain='pc:'+hash(token)+':';
      const seal=(purpose,values,exp)=>box.seal(domain+purpose,{...values,exp});
      const open=(purpose,text)=>{
        let row;
        try{row=box.open(domain+purpose,text)}catch{bad()}
        if(!row||!(row.exp>now()))bad();
        return row;
      };
      const refs=(ref,key,version)=>seal('review',{...ref,key,version},start+7*day);
      const detail=async(ref,strict=false,ms=5000)=>{
        const extra=strict?',attachments{id}':'';
        const row=await read('/'+encodeURIComponent(ref.id),{fields:pair+',messages.limit(20){'+fields+extra+'}'},token,threadSchema,ms);
        if(row.id!==ref.id||who(row,account)?.id!==ref.other||!row.messages)bad();
        return row;
      };
      async function applyMasks(items){
        await db.forget(account,items.filter(m=>m.unsent));
        await db.mask(account,items,true);
      }
      async function separate(t,allowPost=false){
        t.system=[];
        t.items=t.items.filter(m=>{
          if(!m.systemVerified||m.unsent||m.unsupported||m.body||
            t.row.messages.data.some(raw=>hash(account+':'+raw.id)===m.key&&raw.attachments!=null))return true;
          t.system.push(m);return false;
        });
        // Only this exact first inquiry may follow a single signed, content-free
        // Instagram post. Keep the actual shared item in the administrator inbox.
        const [head,post]=t.items;
        if(!allowPost||t.skipped||t.system.length||t.items.length!==2||t.row.messages.paging?.next||
          !infoText(head.body)||head.direction!=='in'||head.unsent||head.unsupported||
          post.direction!=='in'||post.unsent||post.unsupported||post.body||
          +post.at<=infoStart||+post.at>=+head.at||head.at>now()||now()-post.at>=templateWindowMs||
          t.row.messages.data.some(m=>m.attachments!=null&&(!Array.isArray(m.attachments.data)||
            m.attachments.data.length||m.attachments.paging?.next)))return t;
        // If local post proof is unavailable, leave the blank row visible
        // for review and keep the rest of the page intact.
        const rows=await db.original(account,t.peer,3).catch(()=>[]);
        const card=rows.find(m=>m._id===post.key),source=rows.find(m=>m._id===head.key);
        if(rows.length!==2||!card?.sharedPostVerified||card.body!==''||card.edited||card.unsent||
           card.types?.length!==1||!['share','reel'].includes(card.types[0])||
           stamp(card.at)!==stamp(post.at)||!source?.userTextVerified||source.edited||source.unsent||
           source.body!==head.body.trim()||stamp(source.at)!==stamp(head.at)||source.types?.length!==0||
           !(+card.at<+source.at))return t;
        t.postOriginal=[source];
        t.system.push(t.items.pop());
        return t;
      }
      async function prepare(row,batch=false){
        const other=who(row,account);
        if(!other)return null;
        const ref={id:row.id,other:other.id},peer=peerKey(account,other.id);
        const {items,skipped}=parseMessages(account,other.id,row.messages||{data:[]});
        if(!batch)await applyMasks(items);
        const t={row,other,ref,peer,items,skipped};
        return batch?t:separate(t,true);
      }
      async function eligible(t,flags,reject=()=>null){
        const {row,other,peer,items,skipped}=t,m=items[0];
        if(skipped||flags?.seen?.includes(m?.key)||items.length!==1||row.messages?.paging?.next||!other.username||
          m.direction!=='in'||m.unsent||m.unsupported||!recognized(m.body)||m.at>now()||
          now()-m.at>=templateWindowMs||stamp(row.updated_time)!==stamp(m.at)||flags?.pending||
          flags?.manualUntil>now()||flags?.blocked||flags?.nativeReply||flags?.attemptAt||flags?.receipt||!inWindow(now()))return null;
        if(attached(row))return reject('unsupported');
        const original=t.postOriginal||await db.original(account,peer);
        if(original.length!==1||original[0].userTextVerified!==true||original[0]._id!==m.key||original[0].unsent||original[0].types?.length!==0||
          original[0].body!==m.body.trim()||stamp(original[0].at)!==stamp(m.at)||
          (await db.removed(account,[peer])).length)return reject('unverified');
        const src=original[0];
        if(src.clinicConflict||src.treatmentConflict||src.clinicIdentified===false||
           src.clinicSlug!=null&&src.clinicSlug!=='lofi-esthetic-dentistry'||
           src.videoClinic!=null&&src.videoClinic!=='lofi'||src.individualQuote||
           src.agreedPrice!=null||src.existingQuote!=null||src.at>now()||
           flags?.lastSigned&&+flags.lastSigned!==+src.at)return reject('unverified');
        const choice=question(m.body,src);
        if(!choice){
          if(infoText(m.body))t.infoOriginal=original;
          return reject('ambiguous');
        }
        const person=await read('/'+encodeURIComponent(other.id),{fields:'id,username,name'},token,profile,3200);
        if(!person.name||person.id!==other.id||person.username!==other.username||/\p{Script=Hangul}/u.test(person.name.normalize('NFKC')))return reject('profile');
        return {displayName:person.name,firstContact:true,contactAllowed:true,text:m.body,templateId:choice.id,userTextVerified:true,
          ...(original[0].adTopicVerified?{adTopicVerified:true,adTopic:original[0].adTopic}:{}),
          checkedAt:iso(now()),expiresAt:iso(+m.at+templateWindowMs)};
      }
      async function expandedCandidate(t,flags,reject=()=>null){
        if(!inWindow(now()))return null;
        const plan=await widePlan(t,flags,{db,account,at:now(),infoStart,reject});
        if(!plan)return null;
        const person=await read('/'+encodeURIComponent(t.other.id),{fields:'id,username,name'},token,profile,3200);
        if(!person.name||person.id!==t.other.id||person.username!==t.other.username||
           /\p{Script=Hangul}/u.test(person.name.normalize('NFKC'))||
           !inWindow(now())||now()>=Date.parse(plan.fields.expiresAt))return reject(!inWindow(now())?'outside_hours':
             now()>=Date.parse(plan.fields.expiresAt)?'expired':'profile');
        return {plan,fields:{...plan.fields,displayName:person.name,checkedAt:iso(now()),
          replyHash:hash(plan.reply),intentIds:plan.intentIds}};
      }
      function event(t,flags,m,asOf){
        const {peer,other,ref,items,skipped,row}=t;
        const s=summary(items,flags,now(),!!skipped);
        const key=m?.key||hash(peer+':missing:'+iso(row.updated_time));
        const active=items.filter(x=>!x.unsent);
        const outgoing=m?.direction==='in'&&active.find(x=>x.direction==='out'&&x.at>m.at);
        const group=simultaneous(active,m,!!row.messages?.paging?.next);
        const tie=group&&!outgoing&&(group.ambiguous||flags?.pending);
        const bundled=group&&!group.ambiguous&&!skipped&&!flags?.pending&&m.direction==='in';
        const unsafe=!m||!!skipped||!!tie||!other.username||m.at>now()+second||
          missingNative(items,flags,!!row.messages?.paging?.next);
        const unverified=!!(unsafe||m?.unsupported||!m?.body?.trim());
        const kind=m?.unsent?'cancelled':unsafe?'unknown':m.direction==='out'?'outbound':
          outgoing?'resolved':m.at<asOf?'unanswered':'inbound';
        const needsOriginal=kind!=='cancelled'&&(unverified||!!(bundled&&!outgoing)||!!outgoing?.unsupported||!!outgoing&&!outgoing.body.trim());
        const sendStatus=flags?.pending?'unknown':kind==='resolved'||kind==='outbound'?'sent':'none';
        const version=keyFor(peer,key,kind==='unanswered'?'inbound':kind,[m?.body,m?.unsupported,outgoing?.key,
          outgoing?.body,needsOriginal,sendStatus,!!flags?.blocked,other.username]);
        return {...scope,id:key,messageId:key,threadId:peer,version,kind,
          ...(bundled?{sameTimeGroup:hash(peer+':in:'+iso(m.at)),sameTimePrimary:group.primary.key===key}:{}),
          at:iso(m?.at||row.updated_time),
          receivedAt:iso(m?.at||row.updated_time),username:other.username,
          direction:m?(m.direction==='out'?'outbound':'inbound'):undefined,
          unanswered:kind==='unknown'?null:kind==='inbound'||kind==='unanswered',
          externalChecked:!unsafe,needsOriginal,unsupported:!!m?.unsupported,refused:s.reason==='blocked'||!!flags?.blocked,
          sendStatus,reviewRef:refs(ref,key,version)};
      }
      async function readContext(input){
        const ref=open('review',input.reviewRef);
        const {threadId:peer,messageId:key}=input;
        if(ref.key!==key||peerKey(account,ref.other)!==peer||ref.version&&ref.version!==input.version)bad();

        // One sealed conversation, no list scan, read receipt, pickup or write.
        const row=await detail(ref,true,11000);
        const t=await prepare(row,true);
        if(!t||t.peer!==peer)bad();
        const {items,other,skipped}=t;
        const index=items.findIndex(m=>m.key===key),target=items[index];
        const snapshot={...base,threadId:peer,messageId:key,clinicSlug:'lofi-esthetic-dentistry',
          profileVerified:false,priorOutboundVerified:false,currentTextVerified:false,draftPresent:null,ownerActive:null,history:[],text:null,displayName:null,contextId:null};
        if(!target){
          // Absence from the Graph window alone is not an unsend.
          const probes=['in','out'].map(direction=>({peer,direction,key}));
          await db.mask(account,probes);
          const gone=probes.some(m=>m.unsent);
          return ok({...snapshot,version:input.version,checkedAt:iso(now()),receivedAt:null,
            complete:false,externalChecked:false,checkReason:'target_missing',cancelled:gone||null,changed:gone||null,
            contactAllowed:null,needsOriginal:!gone,unanswered:gone?false:null,sendStatus:'unknown'});
        }
        const [person,local,signed]=await Promise.all([
          other.username?read('/'+encodeURIComponent(other.id),{fields:'id,username,name'},token,profile,3200)
            .catch(()=>null):null,
          db.localCheck(account,peer),db.contextArrivals(account,peer,stamp(target.at))
        ]);
        snapshots?.check();
        if(person&&(person.id!==other.id||person.username!==other.username))bad();
        const [flags]=await Promise.all([db.flags(account,[peer]),db.mask(account,items)]);
        const f=flags.get(peer),e=event(t,f,target,start);
        // Legacy references lack the issued version. Never use a stale one to disclose a new body.
        if(!ref.version&&e.version!==input.version&&!target.unsent)return error(409,'changed');
        const changed=e.version!==input.version;
        const media=new Set(row.messages.data.filter(m=>m.attachments!=null&&
          (!Array.isArray(m.attachments.data)||m.attachments.data.length||m.attachments.paging?.next))
          .map(m=>hash(account+':'+m.id)));
        const visible=items.filter(m=>!m.unsent);
        const inbound=visible.filter(m=>m.direction==='in');
        const matches=r=>inbound.find(m=>m.key===r._id&&stamp(m.at)===stamp(r.at));
        const missingReceipt=f?.receipt&&stamp(f.receipt.at)>=stamp(target.at)&&
          !visible.some(m=>m.direction==='out'&&m.key===f.receipt.key);
        const gap=missingReceipt||signed.some(r=>matches(r)?.body.trim()!==r.body)||
          local.latest&&stamp(local.latest.at)>=stamp(target.at)&&!matches(local.latest)||
          f?.lastSigned&&stamp(f.lastSigned)>stamp(row.updated_time);
        const witness=signed.find(r=>r._id===key);
        const signedText=!!(witness&&matches(witness)&&witness.userTextVerified===true&&
          witness.types?.length===0&&target.body.trim()===witness.body&&!target.unsupported&&!media.has(key));
        // A signed, identical inbound can precede the conversation update by one
        // second. Do not change template eligibility or any send-time checks.
        const rounded=items[0]===target&&target.direction==='in'&&signedText&&!changed&&!gap&&
          !f?.pending&&!target.unsent&&stamp(row.updated_time)===stamp(target.at)+second&&
          +row.updated_time<=now()+second&&+witness.at<=now();
        const stale=!items.length||(!rounded&&stamp(items[0].at)!==stamp(row.updated_time))||items[0].at>now()+second;
        const tied=visible.some((m,i)=>i>0&&+m.at===+visible[i-1].at);
        // A bundle can have a known direction without a provable message order.
        const checked=!!(e.externalChecked&&!gap&&!stale&&!skipped&&(!tied||e.sameTimeGroup));
        const later=items.slice(0,index).filter(m=>!m.unsent);
        const earlier=items.slice(index+1).filter(m=>!m.unsent);
        const history=[...later.slice(0,3),...earlier.slice(0,5)].reverse();
        const omitted=later.length>3||earlier.length>5||!!row.messages.paging?.next||items.length>=20;
        const unsupported=m=>m.unsupported||media.has(m.key)||!m.body.trim()||m.body.length>2000;
        const needsOriginal=!target.unsent&&(!checked||tied||e.needsOriginal||unsupported(target)||
          history.some(unsupported)||target.direction==='in'&&!signedText);
        const verified=!!(checked&&!needsOriginal&&!changed&&!f?.pending&&!target.unsent&&person?.name);
        const complete=verified&&!omitted;
        const sendStatus=f?.pending||missingReceipt||!checked?'unknown':e.sendStatus;
        // Failure to reconcile an inbound is not evidence of a delivery attempt.
        // Preserve the unknown send gate. Supply a separate, non-identifying reason.
        const checkReason=f?.pending?'send_pending':missingReceipt?'receipt_missing':
          skipped?'skipped':!e.externalChecked?'unverified_event':gap?'signed_gap':
          stale?'timestamp_mismatch':tied&&!e.sameTimeGroup?'ambiguous_order':'checked';
        const checkedAt=iso(now());
        const result={...snapshot,version:e.version,changed,checkedAt,receivedAt:e.receivedAt,
          ...(e.sameTimeGroup?{sameTimeGroup:e.sameTimeGroup,sameTimePrimary:e.sameTimePrimary}:{}),
          username:other.username||null,displayName:person?.name||null,direction:e.direction,
          externalChecked:checked,checkReason,unanswered:target.unsent?false:checked&&!f?.pending?e.unanswered:null,
          sendStatus,contactAllowed:local.blocked||e.refused?false:checked&&person?.name?true:null,
          needsOriginal,complete,cancelled:target.unsent,userTextVerified:signedText,
          latest:!e.sameTimeGroup&&items[0]===target,hasLater:later.some(m=>m.at>target.at),historyLimited:omitted,
          attachment:!target.unsent&&media.has(key)};
        if(target.unsent)return ok(result);
        result.profileVerified=!!(result.latest&&target.direction==='in'&&checked&&!changed&&!tied&&
          person?.name&&person.id===other.id&&person.username===other.username&&other.username&&
          target.at<=now()&&(!items[1]||stamp(items[1].at)<stamp(target.at)));
        // Only the official current text is returned, never a signed or cached fallback.
        result.text=target.unsupported||target.body.length>2000?null:target.body||null;
        result.history=history.map(m=>({direction:m.direction==='in'?'inbound':'outbound',
          at:iso(m.at),text:m.unsupported||m.body.length>2000?null:m.body||null,attachment:media.has(m.key)}));
        // Manual review only. The prior outbound must delimit a single new inbound.
        // Never issue a context capability or relax complete for a truncated history.
        if(verified&&omitted&&result.latest&&earlier[0]?.direction==='out'&&
          e.unanswered===true&&result.contactAllowed&&sendStatus==='none'&&
          ref.version===e.version&&signedText&&signed.length===1&&
          local.latest?._id===key&&+local.latest.at===+witness.at&&+f?.lastSigned===+witness.at&&
          target.at<=now()&&witness.at<=now()&&
          !items.some(m=>m.unsent||unsupported(m))){
          // A previous attempt is clear only if its receipt is visible and predates this turn.
          const priorReceipt=f.receipt&&stamp(f.receipt.at)<stamp(target.at)&&
            earlier.some(m=>m.direction==='out'&&m.key===f.receipt.key);
          result.currentTextVerified=(!f.attemptAt&&!f.receipt)||
            !!(priorReceipt&&f.attemptAt&&+f.attemptAt<=+f.receipt.at);
        }
        // Attest only the immediate, unambiguous boundary between two turns.
        // This proof does not make limited history complete or open a send route.
        const prior=items[1];
        const boundaryVerified=signedText&&signed.length===1&&ref.version===e.version&&
          local.latest?._id===key&&+local.latest.at===+witness.at&&+f?.lastSigned===+witness.at&&
          +target.at<=now()&&+witness.at<=now()&&prior?.direction==='out'&&!prior.unsent&&!unsupported(prior)&&
          stamp(prior.at)<stamp(target.at)&&(!items[2]||stamp(items[2].at)<stamp(prior.at))&&
          (!f.nativeReply||f.nativeReply===prior.key)&&
          ((!f.attemptAt&&!f.receipt)||(f.attemptAt&&f.receipt?.key===prior.key&&
           +f.attemptAt<=+f.receipt.at&&stamp(f.receipt.at)<stamp(target.at)));

        // The official reply strictly separates the current inbound from every
        // tied row. Only attest this pair, without asserting an order for the
        // older rows or making the conversation eligible for a send.
        if(checkReason==='ambiguous_order'&&result.latest&&boundaryVerified&&
          target.direction==='in'&&!changed&&!e.needsOriginal&&e.unanswered===true&&e.sendStatus==='none'&&
          !local.blocked&&!e.refused&&!f.blocked&&!f.pending&&!(f.manualUntil>now())&&
          person?.name?.trim()&&other.username&&person.id===other.id&&person.username===other.username&&
          !items.some(m=>m.unsent||unsupported(m))&&
          (!f.attemptAt||stamp(f.attemptAt)<=stamp(prior.at))){
          Object.assign(result,{priorTieIsolated:true,checkReason:'prior_tie_isolated',
            history:result.history.slice(-1),historyLimited:true,complete:false,contextId:null,
            currentTextVerified:true,profileVerified:true,externalChecked:true,unanswered:true,
            contactAllowed:true,needsOriginal:false,sendStatus:'none'});
        }
        if((complete||result.currentTextVerified)&&result.profileVerified&&result.contactAllowed&&
          result.unanswered&&result.sendStatus==='none'&&boundaryVerified){
          result.priorOutboundVerified=true;
          result.priorOutboundAt=iso(prior.at);
          result.priorOutboundHash=hash(prior.body);
        }
        if(complete&&result.latest&&e.unanswered&&result.contactAllowed)result.contextId=seal('context',{peer,key,version:e.version,checkedAt,
          digest:hash(JSON.stringify(items))},start+2*minute);
        return ok(result);
      }
      async function validate(ref,input){
        const t=await prepare(await detail(ref,true));
        if(!t||t.peer!==input.threadId||(!input.wide&&t.items.length!==1)||t.items[0]?.key!==input.messageId)return null;
        const flags=(await db.flags(account,[t.peer])).get(t.peer);
        const e=event(t,flags,t.items[0],0);
        if(e.version!==input.version||!e.unanswered||e.needsOriginal||e.refused||e.sendStatus!=='none')return null;
        if(input.wide){
          const expanded=await expandedCandidate(t,flags);
          if(!expanded||ref.bundle!==expanded.plan.digest||ref.version!==e.version)return null;
          return {t,e:{...e,...expanded.fields},plan:expanded.plan};
        }
        const candidate=await eligible(t,flags);
        return candidate?{t,e:{...e,...candidate}}:null;
      }
      if(post){
        if(url.search||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||
          Number(req.headers['content-length'])>10000)bad();
        let input;
        try{
          const bytes=await readRaw(req);
          if(bytes.length>10000)bad();
          input=({claim,complete,context})[route].parse(JSON.parse(bytes.toString('utf8')));
        }
        catch{bad()}
        if(route==='context')return await readContext(input);
        if(route==='claim'){
          const refText=input.reviewRef||candidates.get(input.messageId)?.ref;
          if(!refText)return ok(null);
          const ref=open('review',refText);
          if(ref.key!==input.messageId||!ref.candidate||ref.version!==input.version)return ok(null);
          const checked=await validate(ref,input);
          if(!checked||!approved(input,checked.e,checked.plan))return ok(null);
          const {e}=checked,exp=Math.min(now()+45000,Date.parse(e.expiresAt),now()+day-(now()+9*3600000)%day);
          const claimToken=seal('claim',{id:ref.id,other:ref.other,messageId:e.id,threadId:e.threadId,
            version:e.version,profile:hash(e.displayName),template:e.templateId,policy:policyKey(input),
            ...(input.wide?{wide:true,bundle:checked.plan.digest}:{})},exp);
          metrics().claims++;
        return ok({...e,threadVerified:true,claimToken,expiresAt:iso(exp)});
        }
        const ref=open('claim',input.claimToken);
        if(ref.messageId!==input.messageId||ref.policy!==policyKey(input))bad();
        if(!await db.consume(account,input.messageId))return ok(response('unknown'));
        if(input.action==='skip')return ok(response('skipped'));
        const checked=await validate(ref,ref);
        if(!checked||!approved(input,checked.e,checked.plan)||checked.e.templateId!==ref.template||hash(checked.e.displayName)!==ref.profile)
          return ok(response('skipped'));
        const {t,e}=checked;
        const latest=await prepare(await detail(ref,true,3700));
        const incoming=latest?.items[0];
        if(!latest||latest.skipped||(!input.wide&&latest.items.length!==1)||latest.row.messages.paging?.next||attached(latest.row)||
          latest.other.username!==e.username||incoming.unsent||incoming.unsupported||incoming.direction!=='in'||
          incoming.key!==e.id||incoming.body!==e.text||iso(incoming.at)!==e.receivedAt||
          stamp(latest.row.updated_time)!==stamp(incoming.at)||!inWindow(now())||now()>=ref.exp)return ok(response('skipped'));
        let final;
        if(input.wide){
          const flags=(await db.flags(account,[t.peer])).get(t.peer);
          final=await widePlan(latest,flags,{db,account,at:now(),infoStart});
          if(!matchesWide(input,final)||final.digest!==ref.bundle||now()>=ref.exp||!inWindow(now()))
            return ok(response('skipped'));
        }
        const body=final?.reply??question(e.text,e).reply,attempt=now();
        sending=true;
        await sendVerifiedReply({db,account,peer:t.peer,recipient:t.other.id,body,incoming,
          items:latest.items,until:ref.exp,now,fetchMeta:(...args)=>{metrics().attempts++;return fetchMeta(...args)},graph,token,firstOnly:true,guard:final?.guard,
          checkReceipt:async key=>{
            const verified=await prepare(await detail(ref,false,5000));
            const receipt=verified?.items.find(m=>m.key===key);
            return !!receipt&&!verified.skipped&&!receipt.unsent&&!receipt.unsupported&&receipt.direction==='out'&&
              receipt.body===body&&receipt.at>=stamp(attempt)&&receipt.at<=now()+second;
          }});
        metrics().verified++;
        return ok(response('sent',true));
      }

      const q=url.searchParams,review=req.headers['x-clinic-review'];
      if([...q.keys()].some(k=>!['cursor','since'].includes(k)||q.getAll(k).length!==1))bad();
      const since=q.has('since')?Date.parse(q.get('since')):0;
      if(!Number.isFinite(since)||since<0||since>start||q.has('since')&&!/T.*(?:Z|[+-]\d\d:\d\d)$/.test(q.get('since')))bad();
      const cursor=q.has('cursor')?open('cursor',q.get('cursor')):null;
      if(cursor&&cursor.since!==since||review&&url.search)bad();
      reconciling=!!since&&!review;
      if(reconciling&&snapshots){
        revision=await db.revision(account);
        snapshots.sync(revision);
      }
      const gaps=new Set(),events=[],isolated=new Set(),signedProof=new Map();
      const localGap=(reason,peer)=>{
        if(!peer)gaps.add('participants');
        else isolated.add(peer);
        gaps.add(reason);
      };
      let page,target;
      if(review){
        target=open('review',review);
        // A 20-message review can take longer than the pre-send check. Never
        // treat a slow or unavailable review as an empty conversation.
        page={data:[await detail(target,false,11000)]};
      }else{
        const params={platform:'instagram',limit:'20',...(cursor?{after:cursor.after}:{})};
        const path='/'+account+'/conversations';
        // A heavy nested page can fail even when a compact preview works.
        // Spend the same fallback request on actual messages, never treating
        // an unavailable preview as an empty inbox. Expand busy peers below.
        const compact=pair+',messages.limit(4){'+fields+'}';
        const liveHead=since&&!cursor;
        const preview=liveHead?pair+',messages.limit(8){'+fields+'}':compact;
        try{
          page=await read(path,{...params,fields:preview},token,pageSchema,liveHead?8300:10300);
        }catch(e){
          if(e.reason!=='provider_error')throw e;
          page=await read(path,{...params,fields:liveHead?compact:pair},token,pageSchema,5800);
          if(!liveHead&&page.data.some(row=>row.updated_time>=stamp(since)))gaps.add('missing_previews');
        }
        if(liveHead&&page.data.length&&page.data.every(row=>!row.messages)&&
          page.data.some(row=>row.updated_time>=stamp(since)))gaps.add('missing_previews');
      }
      if(snapshots&&!review){
        for(const row of page.data){
          const other=who(row,account);
          if(other&&row.messages)snapshots.observe(peerKey(account,other.id),headFingerprint(row));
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
        if(!review&&since&&participant&&row.messages?.paging?.next&&row.messages.data.length<20&&
          (row.messages.data.at(-1)?.created_time>=floor||row.updated_time>=start-templateWindowMs)&&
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
        await separate(t,!!since&&!review&&!cursor&&!hasMore);
        const f=flags.get(t.peer);
        if(seen.has(t.peer)){gaps.add('duplicate_thread');continue}
        seen.add(t.peer);
        if(t.skipped)gaps.add('skipped');
        for(const m of t.system)events.push({...scope,id:m.key,messageId:m.key,threadId:t.peer,
          kind:'system',direction:'system',version:keyFor(t.peer,m.key,'system',[]),
          systemVerified:true,at:iso(m.at),receivedAt:iso(m.at),unanswered:false,sendStatus:'none',templateId:null});
        if(!t.items.length&&!t.system.length)localGap('no_messages',t.peer);
        if(!target&&t.row.messages?.paging?.next&&since&&t.items.at(-1)?.at>=floor)
          localGap('message_window',t.peer);
        const rows=t.items.length||t.system.length?t.items:[null];
        for(const m of rows){
          if(!target&&m&&m!==t.items[0]&&m.at<floor&&m.direction!=='in'&&!m.unsent)continue;
          const e=event(t,f,m,start);
          if(m?.direction==='in'&&!m.unsent&&!target)
            e.templateReason=templateReason(t,f,m,e,start);
          events.push(e);
        }
        if(target&&!t.items.some(m=>m.key===target.key)){
          const revoked=(await db.removed(account,[t.peer])).find(x=>x.key===target.key);
          if(revoked)events.push(deleted(revoked));else localGap('original_unconfirmed',t.peer);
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
        for(const r of signed||[])if(!r.edited&&(r.userTextVerified===true||r.inboundVerified===true))
          signedProof.set(r._id,r);
        // A later outgoing message does not prove that all earlier inbounds
        // were collected. Match signed arrivals by both thread and message.
        for(const r of signed||[]){
          if(hasMore&&stamp(r.at)<=min)continue;
          const matches=events.filter(e=>e.id===r._id);
          if(matches.some(e=>e.threadId===r.thread&&e.direction==='inbound'))continue;
          // A signed arrival strictly older than a truncated preview is still
          // missing. Its scope is known only for one matching participant pair.
          const peers=threads.filter(t=>t.peer===r.thread);
          const t=peers[0],oldest=t?.items.at(-1);
          const scoped=!cursor&&!hasMore&&!matches.length&&peers.length===1&&!t.skipped&&
            hex.safeParse(r.thread).success&&hex.safeParse(r._id).success;
          // An explicit empty result can also have signed arrivals. Keep that
          // peer unresolved. Require its last signed timestamp in this batch
          // and in the local state, and a provider update covering it.
          const latest=flags.get(r.thread)?.lastSigned;
          if(scoped&&t.row.messages?.data.length===0&&!t.row.messages.paging?.next&&
             latest&&r.at<=latest&&stamp(latest)<=+t.row.updated_time&&
             signed.some(s=>s.thread===r.thread&&+s.at===+latest)){
            localGap('no_messages',r.thread);
          }else if(scoped&&t.row.messages?.paging?.next&&oldest&&stamp(r.at)<stamp(oldest.at)&&
             t.row.updated_time>=t.items[0].at){
            localGap('message_window',r.thread);
          }else gaps.add('signed_unconfirmed');
        }
        for(const r of recent){
          if(r.nativeAt){
            // A missing echo/edit is a collection gap, never proof of no reply.
            const visible=threads.find(t=>t.peer===r.peer)?.items.some(m=>m.key===r.key&&m.direction===r.direction);
            if(!visible&&!events.some(e=>e.threadId===r.peer&&e.id===r.key&&
                (e.kind==='cancelled'||e.direction===(r.direction==='out'?'outbound':'inbound')))&&
               !recent.some(x=>x.removedAt&&x.key===r.key&&x.peer===r.peer&&x.direction===r.direction))
              localGap('native_unconfirmed',r.peer);
            continue;
          }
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
      if(reconciling&&snapshots){
        snapshots.check();
        if(revision!==await db.revision(account))gaps.add('changed_during_read');
        if(!hasMore||gaps.size)snapshots.finish(revision,start,!gaps.size&&!hasMore);
        if(!cursor&&!gaps.size&&page.data.every(r=>r.messages)){
          snapshots.publish(hash(token)+':list:',stripLinks(page),start);
        }
      }
      // Wait for all coverage checks, including native edits and cancellations.
      // Partial is never converted to complete. Only disjoint, verified peers
      // can be considered. Paging and unknown scope fail closed.
      const partial=gaps.size>0;
      const localOnly=[...gaps].every(g=>['no_messages','message_window','native_unconfirmed','original_unconfirmed'].includes(g));
      const allow=!review&&!cursor&&!hasMore&&localOnly;
      const heads=new Map(threads.map(t=>[t.peer,t]));
      const members=new Map();
      for(const e of events){
        if(!members.has(e.threadId))members.set(e.threadId,new Map());
        members.get(e.threadId).set(e.id,e);
      }
      for(const e of events){
        if(!e.templateReason)continue;
        const t=heads.get(e.threadId),m=t?.items[0];
        if(!allow||isolated.has(e.threadId)||since&&m?.at<floor){
          e.coverageBlocked=true;
          continue;
        }
        const proof=signedProof.get(e.id),f=flags.get(e.threadId);
        // Only a signed, unique latest arrival can wake a verification-only handoff.
        if(e.needsOriginal&&m&&m.key===e.id&&e.unanswered&&e.externalChecked&&
           e.direction==='inbound'&&e.sendStatus==='none'&&!e.refused&&
           proof?.thread===e.threadId&&stamp(proof.at)===stamp(m.at)&&proof.at<=start&&
           +f?.lastSigned===+proof.at&&!f.pending&&!f.attemptAt&&!f.receipt&&!f.nativeReply&&
           !(f.manualUntil>now())&&!f.seen?.includes(e.id)&&!t.skipped&&!e.sameTimeGroup&&
           stamp(t.row.updated_time)===stamp(m.at)&&m.at<=start&&
           t.items.every(x=>x===m||stamp(x.at)<stamp(m.at))&&
           !t.items.some(x=>x.unsent)&&!t.row.messages.paging?.next){
          Object.assign(e,{kind:'unknown',inboundVerified:true,threadVerified:true,
            templateId:null,checkedAt:iso(now())});
          continue;
        }
        if(!m||m.key!==e.id||!e.externalChecked||!e.unanswered||e.needsOriginal||
           e.refused||e.sendStatus!=='none'||!inWindow(now())||now()-start>=13500||
           now()-m.at>=templateWindowMs||m.at>now())continue;
        const exact=t.items.length===1&&recognized(m.body);
        if(!exact&&!since)continue;
        let fields,plan;
        try{
          if(exact)fields=await eligible(t,f,diagnostic(e));
          if(!exact||(!fields&&since&&e.templateReason==='ambiguous'&&infoText(m.body)&&+m.at>infoStart))
            ({fields,plan}=await expandedCandidate(t,f,diagnostic(e))||{});
        }catch(err){
          if(err.reason==='rate_limit')throw err;
          e.templateReason='unverified';continue;
        }
        if(fields&&Date.parse(fields.expiresAt)<=now()){e.templateReason='expired';continue}
        if(!fields){
          if(e.templateReason==='coverage')e.templateReason='unverified';
          continue;
        }
        const group=(fields.inboundIds||[e.id]).map(id=>members.get(t.peer).get(id));
        if(group.some(row=>!row||row.direction!=='inbound'||!row.externalChecked||
            row.refused||row.sendStatus!=='none'||row.needsOriginal||!row.unanswered)){
          e.templateReason='unverified';continue;
        }
        const ref=refs({...t.ref,candidate:true,...(plan?{bundle:plan.digest}:{})},e.id,e.version);
        for(const row of group)row.threadVerified=true;
        Object.assign(e,fields,{reviewRef:ref,templateReason:'candidate'});
        if(candidates.size<100)candidates.set(e.id,{ref,exp:Date.parse(e.expiresAt)});
      }
      if(since&&!review){
        const stats=metrics();
        for(const reason of gaps)inc(stats.gaps,reason);
        for(const e of events){
          if(!e.templateReason||Date.parse(e.receivedAt)<floor)continue;
          stats.observations++;
          if(countOnce('in',e.id)){
            stats.uniqueIncoming++;inc(stats.firstReasons,e.templateReason);
          }
          if(e.templateId&&countOnce('candidate',e.id)){
            stats.uniqueCandidates++;
            if(partial)stats.isolatedCandidates++;
          }
          // Count observations separately from distinct candidate messages.
          if(e.templateReason==='coverage')inc(stats.coverageReasons,
            !localOnly?'shared_gap':cursor||hasMore?'paging':isolated.has(e.threadId)?'peer_gap':
            now()-start>=13500?'read_budget':'other');
          inc(stats.reasons,e.templateReason);
          const age=Math.max(0,now()-Date.parse(e.receivedAt));
          stats.elapsedMs+=age;
          if(age>=templateWindowMs)stats.expired++;
          if(e.templateId)stats.candidates++;
        }
      }
      return ok({...base,templateEnabled:true,firstQuestionEnabled:true,wideEnabled:true,scope:'official_crm',nativeCoverage:false,gaps:[...gaps],
        partial,complete:!hasMore&&!partial,hasMore,nextCursor,events});
    }catch(e){
      if(sending){
        const skipped=['reserved','expired','rejected'].includes(e.inboxError);
        if(e.inboxError==='rejected')metrics().rejected++;
        if(!skipped)metrics().unknown++;
        return ok(response(skipped?'skipped':'unknown'));
      }
      if(reconciling&&snapshots)snapshots.finish(revision,start,false);
      if(e.reason==='rate_limit')return reply(429,{success:false,error:'rate_limit',coverage:snapshots?.coverage(revision).coverage});
      if(e.pcInvalid||e.reason==='expired_link')return error(400,'invalid_request');
      return error(503,'unavailable');
    }
  };
}
