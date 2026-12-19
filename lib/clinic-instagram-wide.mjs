import {createHash} from 'node:crypto';
import {classifyWide} from './clinic-instagram-classifier.mjs';
import {classifyInfo} from './clinic-instagram-info.mjs';
import catalog from './clinic-instagram-wide-rules.mjs';
import {answers,question} from './clinic-instagram-questions.mjs';
import {optedOut} from './clinic-instagram-inbox.mjs';

export const templateWindowMs=15*60*1000;
const slug='lofi-esthetic-dentistry';
const key=s=>createHash('sha256').update(s).digest('hex');
const second=t=>Math.floor(+t/1000);
const iso=t=>new Date(t).toISOString();
const concerns='What are your dental concerns?';
export const infoText=text=>typeof text==='string'&&text.length<=256&&
  text.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase()==='hello, can i get more info on this?';
const byId=new Map(catalog.rules.map(r=>[r.id,r]));
const hasMedia=m=>m.attachments!=null&&(!Array.isArray(m.attachments.data)||
  m.attachments.data.length||m.attachments.paging?.next);
function verified(m,s){
  return s&&s.userTextVerified===true&&!s.unsent&&s.types?.length===0&&
    s.body===m.body.trim()&&second(m.at)===second(s.at)&&!optedOut(s.body)&&
    !s.clinicConflict&&!s.treatmentConflict&&s.clinicIdentified!==false&&
    (s.clinicSlug==null||s.clinicSlug===slug)&&(s.videoClinic==null||s.videoClinic==='lofi')&&
    !s.individualQuote&&s.agreedPrice==null&&s.existingQuote==null;
}

// Reconstruct each completed turn. A human message, an unexplained quote or
// a different prior answer is not proof that all earlier issues were resolved.
function turn(batch,signed,previousIntent,firstReply,reject=()=>null,pricePrompt=false){
  const topics=new Set(batch.map(m=>signed.get(m.key)).filter(s=>s.adTopicVerified===true).map(s=>s.adTopic));
  if(topics.size>1)return reject('ambiguous');
  const last=batch.at(-1);
  const fields={inbox:'lofi',account:'lofi_esthetic_dentistry',clinicSlug:slug,
    wideCandidate:true,templateId:'wide',historyClear:true,firstContact:firstReply,firstReply,
    followupVerified:!firstReply,previousIntent,...(pricePrompt&&previousIntent==='price'?{priceFollowupVerified:true}:{}),contactAllowed:true,userTextVerified:true,
    ...(topics.size?{adTopicVerified:true,adTopic:[...topics][0]}:{}),
    inboundTexts:batch.map(m=>m.body),inboundIds:batch.map(m=>m.key),text:last.body,
    receivedAt:iso(last.at),expiresAt:iso(+batch[0].at+templateWindowMs)};
  let result=classifyWide(fields,catalog);
  // A generic insured checkup reply can be followed by a treatment name
  // or by a question about insurance. Only the former uses the price context.
  if(!result.ok&&pricePrompt){
    const followup={...fields,previousIntent:'price',priceFollowupVerified:true};
    const trial=classifyWide(followup,catalog);
    if(trial.ok){Object.assign(fields,followup);result=trial}
  }
  if(!result.ok)return reject(['unmatched','parts'].includes(result.reason)?'no_match':
    result.reason==='repeated'?'prior':result.reason==='inbounds'?'unsupported':'ambiguous');
  if(!result.intentIds.length||
    result.intentIds.some(id=>!byId.has(id)))return null;
  const {intentIds,reply}=result;
  if(reply.split(concerns).length!==(firstReply?2:1)||firstReply&&!reply.endsWith(concerns))return null;
  const offAllowed=firstReply&&intentIds.length===1&&Object.hasOwn(answers,intentIds[0])&&result.offAllowed===true;
  return {fields,reply,intentIds,offAllowed};
}

export async function widePlan(t,f,{db,account,at,infoStart=Infinity,reject=()=>null}){
  const {items,row,peer,other}=t,head=items[0];
  if(!head||head.direction!=='in'||!other.username||t.skipped)return reject('unverified');
  if(row.messages.paging?.next)return reject('history');
  if(f?.blocked||f?.manualUntil>at)return reject('contact');
  if(!f?.lastSigned||f.pending||second(row.updated_time)!==second(head.at)||head.at>at)return reject('unverified');
  if(at-head.at>=templateWindowMs)return reject('expired');
  if(row.messages.data.some(hasMedia)||items.some(m=>m.unsent||m.unsupported||!m.body.trim()||
      m.body.length>1500))return reject('unsupported');
  if(items.some((m,i)=>i&&second(items[i-1].at)<=second(m.at)))return reject('ambiguous');
  const cutoff=items.findIndex(m=>m.direction==='out');
  const recent=items.slice(0,cutoff<0?items.length:cutoff);
  if(recent.some(m=>f.seen?.includes(m.key)))return reject('contact');
  if(recent.some(m=>at-m.at>=templateWindowMs))return reject('expired');
  const previous=items[cutoff];
  if(f.nativeReply&&f.nativeReply!==previous?.key||f.receipt&&f.receipt.key!==previous?.key||
     f.attemptAt&&(!f.receipt||+f.attemptAt>+f.receipt.at)||
     f.receipt&&second(f.receipt.at)>=second(recent.at(-1).at))return reject('prior');
  const [rows,gone]=await Promise.all([t.postOriginal||t.infoOriginal||db.original(account,peer,items.length+1),db.removed(account,[peer])]);
  const signed=new Map(rows.map(s=>[s._id,s]));
  const inbound=items.filter(m=>m.direction==='in');
  if(gone.length||rows.length!==inbound.length||signed.size!==rows.length||
    inbound.some(m=>!verified(m,signed.get(m.key)))||
    +signed.get(head.key).at!==+f.lastSigned||+f.lastSigned>at)return reject('unverified');
  const answered=new Set();
  let batch=[],prior,first=true,pricePrompt=false;
  for(const m of [...items].reverse()){
    if(m.direction==='in'){
      batch.push(m);continue;
    }
    if(!batch.length)return reject('history');
    const old=first&&batch.length===1&&question(batch[0].body,signed.get(batch[0].key));
    const match=old&&m.body===old.reply?{reply:old.reply,intentIds:[old.id]}:
      turn(batch,signed,prior,first,()=>null,pricePrompt);
    // Require a price request and an exact clarification by the clinic.
    const asksPrice=batch.length===1&&/^(?:how much(?: does it cost)?|(?:what(?:'s| is) the )?(?:price|cost)|can i (?:check|know) the price)[?!. ]*$/i.test(batch[0].body.trim());
    if(first&&asksPrice&&m.body===concerns){
      prior='price';pricePrompt=true;first=false;batch=[];continue;
    }
    if(!match||match.reply!==m.body)return reject('history');
    for(const id of match.intentIds)answered.add(id);
    prior=match.intentIds.at(-1).slice('lofi_'.length);
    // The complete turn already matched the approved generic price intent
    // and the exact clinic reply. Its greeting may have been a separate DM.
    pricePrompt=match.intentIds.length===1&&prior==='cost'&&
      (asksPrice||first&&m.body===byId.get('lofi_cost').reply+'\n\n'+concerns);
    if(['meta','cost'].includes(prior))prior='checkup';
    first=false;batch=[];
  }
  let plan;
  if(first&&batch.every(m=>infoText(m.body)&&!signed.get(m.key).adTopicVerified)){
    if(batch.some(m=>{
      const src=signed.get(m.key);
      return +m.at<=infoStart||+src.at<=infoStart||src.edited||
        ![undefined,null,'unknown','none'].includes(src.adTopic);
    }))return reject('unverified');
    const fields={inbox:'lofi',account:'lofi_esthetic_dentistry',clinicSlug:slug,wideCandidate:true,
      templateId:'wide',infoOnlyVerified:true,historyClear:true,firstContact:true,firstReply:true,
      followupVerified:false,contactAllowed:true,userTextVerified:true,inboundTexts:batch.map(m=>m.body),inboundIds:batch.map(m=>m.key),
      text:head.body,receivedAt:iso(head.at),expiresAt:iso(+batch[0].at+templateWindowMs)};
    const info=classifyInfo({...fields,direction:'inbound',externalChecked:true,unanswered:true,
      needsOriginal:false,sendStatus:'none'});
    if(!info.ok)return reject('ambiguous');
    plan={fields,reply:info.reply,intentIds:info.intentIds,offAllowed:false};
  }else plan=turn(batch,signed,prior,first,reject,pricePrompt);
  if(!plan)return null;
  if(plan.intentIds.some(id=>answered.has(id)||
    ['lofi_cost','lofi_meta','lofi_checkup'].includes(id)&&
    ['lofi_cost','lofi_meta','lofi_checkup'].some(k=>answered.has(k))))return reject('prior');
  const digest=key(JSON.stringify([items.map(m=>[m.key,m.body,+m.at]),plan.fields,plan.intentIds,plan.reply,
    ...(plan.fields.infoOnlyVerified?[t.system.map(m=>[m.key,+m.at])]:[])]));
  // Compare the same state atomically at the existing send lock.
  const guard={ids:plan.fields.inboundIds,lastSigned:f.lastSigned,nativeReply:f.nativeReply,
    receipt:f.receipt?.key,attemptAt:f.attemptAt};
  return {...plan,guard,digest,earliest:+batch[0].at};
}

export function matchesWide(input,plan){
  if(!plan||!input.wide||input.firstQuestion!==plan.fields.firstReply||
    input.infoOnlyVerified!==plan.fields.infoOnlyVerified||
    input.mode!=='ON'&&!plan.offAllowed||!(Date.parse(input.activatedAt)<plan.earliest))return false;
  return JSON.stringify(input.inboundIds)===JSON.stringify(plan.fields.inboundIds)&&
    JSON.stringify(input.intentIds)===JSON.stringify(plan.intentIds)&&input.replyHash===key(plan.reply);
}
