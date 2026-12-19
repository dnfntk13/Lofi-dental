// Shared PC/CRM. Pure classification, never a delivery permission.
const reject=reason=>({ok:false,reason})
const fix={u:'you',ur:'your',r:'are',pls:'please',plz:'please',locaton:'location',loaction:'location',adress:'address',locatd:'located',loacted:'located',whitning:'whitening',veneerss:'veneers',implnat:'implant',prcie:'price',appoinment:'appointment',apointment:'appointment',teath:'teeth'}
const norm=s=>s.normalize('NFKC').toLowerCase().replace(/’/gu,"'").replace(/\b[a-z]+\b/g,x=>Object.hasOwn(fix,x)?fix[x]:x).replace(/\bcheck[- ]up\b/g,'checkup').replace(/\s+/gu,' ').trim()
const tidy=s=>norm(s).replace(/^[, !?.]+|[ !?.,;]+$/gu,'').replace(/^(?:(?:hello|hey|hi|good (?:morning|afternoon|evening)|please)\b[ !?,.]+)+/u,'').replace(/[, ]+(?:please|thank you|thanks)$/u,'').trim()
const extras={
 location:['where are you','where is your location','where is the clinic','can i get your address','where are you based','where are u located','where is your dental clinic','your address','address','location','clinic address','where is your clinic located','what is your address','can you send the location','naver map link','where are you located in seoul'],
 booking:['how do i make an appointment','how can i make an appointment','how can i book a visit','can i get the booking link','booking link','how to book','how do i book','how can i book','how can i book an appointment','can you send me a booking link','how to make an appointment'],
 hours:['what are your opening hours','what are your clinic hours','clinic hours','hours','opening hours','business hours','what are your hours','when are you open','what are your business hours','what are your working hours'],
 checkup:['cleaning price','checkup cost','scaling price','price for cleaning','price of checkup and cleaning','how much is cleaning','how much is scaling'],
 uninsured:['without nhis','i have no insurance','how much without insurance','how much for a checkup and cleaning without insurance']
}
const classes={implant:'(?:dental )?implants?',veneer:'(?:porcelain )?veneers?',whitening:'(?:teeth )?(?:whitening|bleaching)',rosetta:'rosetta (?:porcelain )?veneers?'}
const price=Object.entries(classes).map(([id,item])=>[id,new RegExp('^(?:(?:how much (?:is|are|for)|(?:cost|price) (?:of|for)) (?:a |an )?'+item+'|how much (?:do|does) (?:a |an )?'+item+' cost|'+item+' (?:prices?|costs?))$')])
const conflict=['echo','isEcho','adCard','isAdCard','reaction','isReaction','cancelled','deleted','unsent','unsupported','hasAttachment','needsOriginal','unresolved','needsApproval','approvalPending','sendUnknown','ownerReplied','alreadyAnswered','crossChannelAnswered','refused','excluded','clinicConflict','treatmentConflict','individualQuote','medicalJudgment','ownerActive','draftPresent','hasDraft']
export function classifyWide(e,catalog){
 const cc=e?.inbox==='concourse', first=e?.firstReply, texts=e?.inboundTexts
 if(!e||!cc&&e.inbox!=='lofi'||catalog?.version!==1||!Array.isArray(catalog.rules))return reject('catalog')
 if(typeof first!=='boolean'||first!==e.firstContact||e.historyClear!==true||!first&&e.followupVerified!==true)return reject('history')
 if(conflict.some(k=>e[k])||e.agreedPrice!=null||e.existingQuote!=null||e.attachments?.length||e.attachmentTypes?.length||
   e.sendStatus!=null&&e.sendStatus!=='none'||e.contactAllowed===false||e.unanswered===false||e.direction!=null&&e.direction!=='inbound')return reject('restricted')
 if(!Array.isArray(texts)||!texts.length||texts.some(s=>typeof s!=='string'||!s.trim()||s.length>256))return reject('inbounds')
 const video=e.lofiVideoVerified===true&&e.videoClinic==='lofi'&&['existing','new'].includes(e.videoCohort)
 if(e.clinicSlug!=null&&e.clinicSlug!=='lofi-esthetic-dentistry'||e.videoClinic!=null&&e.videoClinic!=='lofi'||
    cc&&(e.videoCohort!=null||e.videoClinic!=null||e.lofiVideoVerified===true)&&!video)return reject('clinic')
 const prefix=cc?'cc_lofi_':'lofi_',rules=catalog.rules.filter(r=>r.inbox===e.inbox&&r.enabled!==false)
 const lookup=new Map()
 for(const rule of rules)for(const q of rule.questions)lookup.set(tidy(q),rule.id)
 for(const [id,qs] of Object.entries(extras))for(const q of qs)lookup.set(tidy(q),prefix+id)
 function identify(q){
  if(!first&&e.previousIntent==='price'&&e.priceFollowupVerified===true){
   for(const [id,item] of Object.entries(classes))if(new RegExp('^'+item+'$').test(q))return prefix+id
  }
  let k=lookup.get(q)
  if(k==='cc_price'||k==='cc_lofi_price')return video?'cc_lofi_price':e.lofiVideoVerified===false?'cc_price':null
  if(k)return k
  for(const [id,item] of Object.entries(classes))if(new RegExp('^(?:how much (?:would |does |do )?(?:a |an )?'+item+' (?:cost|be)|how much (?:a |an )?'+item+'|(?:what is|what\'s|can i know) the (?:price|cost) (?:for|of) (?:a |an )?'+item+'|'+item+' pricing)$').test(q))return prefix+id
  for(const [kind,re] of price)if(re.test(q))return prefix+kind
  return null
 }
 const parts=[]
 for(const raw of texts){
  const line=tidy(raw)
  const clean=!first&&e.previousIntent==='checkup'&&/^and without (?:insurance|nhis)$/.test(line)?line.slice(4):line
  if(/^(hi|hello|hey|good morning|good afternoon|good evening)$/.test(clean)&&!parts.length)continue
  for(const clause of clean.split(/[!?;,]+|\.(?:\s+|$)/u)){
   if(!clause.trim())continue
   const full=tidy(clause)
   for(const x of identify(full)?[full]:full.split(/\s+(?:and also|and|also|plus)\s+|\s*[&+]\s*/u)){
    const q=tidy(x),id=identify(q)
    if(!id)return reject('unmatched')
    parts.push({q,id})
   }
  }
 }
 if(!parts.length)return reject('parts')
 const named=parts.some(p=>/\blofi esthetic dentistry\b/.test(p.q))
 const linked=video||named||(!first&&e.clinicSlug==='lofi-esthetic-dentistry')
 const ids=[]
 for(let {q,id} of parts){
  if(cc&&!linked&&id!=='cc_price'&&!(id==='cc_lofi_location'&&parts.every(p=>p.id===id)))return reject('clinic')
  if(id==='cc_dental'&&(parts.length!==1||first||e.previousIntent!=='location'))return reject('followup')
  if(id===prefix+'uninsured'&&!/checkup/.test(q)&&(first||e.previousIntent!=='checkup'))return reject('insurance')
  if(id===prefix+'cost'&&!(e.adTopicVerified===true&&['none','general'].includes(e.adTopic)))return reject('topic')
  if(id===prefix+'meta'){
   if(e.adTopicVerified!==true||!['whitening','general'].includes(e.adTopic))return reject('topic')
   if(e.adTopic==='whitening')id=prefix+'whitening'
  }
  if(!ids.includes(id))ids.push(id)
 }
 const kinds=ids.map(k=>k.split('_').at(-1))
 if(ids.length>1&&(kinds.some(k=>['price','meta','cost','bite','dental'].includes(k))||
    kinds.includes('rosetta')&&kinds.includes('veneer')||kinds.includes('uninsured')&&kinds.includes('checkup')))return reject('conflict')
 if(!first&&kinds.some(k=>k===e.previousIntent))return reject('repeated')
 const bodies=ids.map(id=>rules.find(r=>r.id===id)?.reply)
 if(bodies.some(s=>typeof s!=='string'||!s.trim()||s.includes('What are your dental concerns?')))return reject('catalog')
 const reply=bodies.join('\n\n')+(first?(ids[0]==='cc_price'?' ':'\n\n')+'What are your dental concerns?':'')
 const offAllowed=first&&texts.length===1&&parts.length===1&&['price','implant','whitening','veneer','location','bite','cost','meta'].includes(kinds[0])&&(!cc||video||['cc_price','cc_lofi_location'].includes(ids[0]))
 return {ok:true,intentIds:ids,reply,offAllowed}
}
