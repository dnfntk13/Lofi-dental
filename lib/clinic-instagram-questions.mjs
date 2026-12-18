// Public, fixed clinic replies. No user data or cross-account templates.
export const answers={
  lofi_location: {
    questions:[
      "Where are you located?",
      "Where is your clinic?",
      "Where are your location",
      "Where is your clinic located?",
      "Where are you located",
      "Where are your location?",
      "What is your address?",
      "Where is lofi esthetic dentistry located?",
      "Where is lofi esthetic dentistry?"
    ],
    reply:"lofi esthetic dentistry is on the 3rd floor at 49 Apgujeong-ro 28-gil, Gangnam-gu, Seoul.\n\nNaver Map: https://naver.me/GlRG56vU"
  },
  lofi_implant: {
    questions:[
      "How much does dental implant cost?",
      "How much does a dental implant cost?",
      "How much is a dental implant?",
      "How much do dental implants cost?",
      "How much does an implant cost?",
      "How much is an implant?",
      "How much are dental implants?"
    ],
    reply:"Dental implants are 700,000 won per tooth."
  },
  lofi_whitening: {
    questions:[
      "How much is whitening?",
      "How much is teeth whitening?",
      "How much does teeth whitening cost?",
      "How much does whitening cost?"
    ],
    reply:"Whitening is 120,000 won per 15-minute cycle. Most people have 2–4 cycles, and these can be done in one visit."
  },
  lofi_cost: {
    questions:[
      "How much does it cost?"
    ],
    reply:"What are your dental concerns? Checkup and cleaning are 26,000 won with insurance."
  },
  lofi_veneer: {
    questions:[
      "How much does veneer cost?",
      "How much does veneers cost?",
      "How much do veneers cost?",
      "How much does porcelain veneers cost?",
      "How much do porcelain veneers cost?"
    ],
    reply:"Veneers cost 200,000–500,000 won per tooth."
  },
  lofi_bite: {
    questions:[
      "How many fillings affect my bite?"
    ],
    reply:"Hello, checkup and cleaning are 26000 won, would you like to come in for a consultation?"
  },
  lofi_meta: {
    questions:[
      "Hello, can I get more info on this?",
      "Can I get more info on this?"
    ],
    reply:"A checkup and cleaning are 26,000 won with Korean National Health Insurance. What are your dental concerns?"
  }
};

const normalize=s=>s.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
const index=new Map();
for(const [id,row] of Object.entries(answers)){
  for(const q of row.questions){
    if(index.has(normalize(q)))throw Error('ambiguous template');
    index.set(normalize(q),id);
  }
}
// Keep the approved base templates intact. Only the first-contact path uses this copy.
const concerns='What are your dental concerns?';
function firstReply(id){
  const body=answers[id].reply;
  if(body.endsWith(concerns))return body;
  const answer=body.startsWith(concerns)?body.slice(concerns.length).trimStart():body;
  return answer+'\n\n'+concerns;
}
export function question(text,source){
  if(typeof text!=='string'||text.length>256)return null;
  const q=normalize(text);
  let id=index.get(q);
  if(!id)return null;
  const topic=source?.adTopicVerified===true?source.adTopic:null;
  if(id==='lofi_veneer'&&(source?.clinicConflict||source?.treatmentConflict||
    source?.clinicIdentified===false||source?.clinicSlug!=null&&source.clinicSlug!=='lofi-esthetic-dentistry'||
    source?.videoClinic!=null&&source.videoClinic!=='lofi'||source?.individualQuote||
    source?.agreedPrice!=null||source?.existingQuote!=null))return null;
  if(id==='lofi_meta'){
    if(topic==='whitening')id='lofi_whitening';
    else if(topic!=='general')return null;
  }
  if(q==='how much does it cost?'&&!['none','general'].includes(topic))return null;
  return {id,reply:firstReply(id)};
}
export const recognized=text=>typeof text==='string'&&text.length<=256&&index.has(normalize(text));
