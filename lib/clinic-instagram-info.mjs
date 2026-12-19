// Lofi Instagram only. Server establishes that no other user content is hidden.
// An unidentified post supplies neither a treatment nor a price.
export function classifyInfo(e){
 const reject={ok:false,reason:'info_guard'}
 if(e?.inbox!=='lofi'||e.account!=='lofi_esthetic_dentistry'||e.infoOnlyVerified!==true||
   e.firstReply!==true||e.firstContact!==true||e.historyClear!==true||e.userTextVerified!==true||
   e.direction!=='inbound'||e.externalChecked!==true||e.unanswered!==true||e.contactAllowed!==true||
   e.needsOriginal!==false||e.sendStatus!=='none'||e.adTopicVerified===true||
   ![undefined,null,'unknown','none'].includes(e.adTopic)||e.previousIntent||
   e.clinicSlug!=null&&e.clinicSlug!=='lofi-esthetic-dentistry'||
   e.agreedPrice!=null||e.existingQuote!=null||e.attachments?.length||e.attachmentTypes?.length||
   ['echo','isEcho','adCard','isAdCard','reaction','isReaction','cancelled','deleted','unsent','unsupported',
   'hasAttachment','attachment','unresolved','needsApproval','approvalPending','sendUnknown','ownerReplied',
   'alreadyAnswered','crossChannelAnswered','refused','excluded','clinicConflict','treatmentConflict',
   'individualQuote','medicalJudgment','ownerActive','draftPresent','hasDraft','ownerHandling','ownerOnly',
   'draft','duplicateOrPending','instantPending','compound','hasLater','changed','followup','unavailable'].some(k=>e[k]))return reject
 const texts=e.inboundTexts
 if(!Array.isArray(texts)||!texts.length||!texts.every(s=>typeof s==='string'&&s.length<=256&&
     s.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase()==='hello, can i get more info on this?'))return reject
 return {ok:true,offAllowed:false,intentIds:['lofi_info'],reply:'Yes, I can share more details.\n\nWhat are your dental concerns?'}
}
