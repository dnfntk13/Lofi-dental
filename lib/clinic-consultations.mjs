import { createHash } from 'node:crypto';

const str = x => String(x ?? '').trim();
const address = x => str(x).toLowerCase();
const date = x => Number.isFinite(Date.parse(x)) ? new Date(x).toISOString() : '';
const key = (channel, email) => createHash('sha256').update(channel+'\0'+email).digest('hex');
const lower = x => str(x).normalize('NFKC').toLowerCase();
const byDate = (a,b) => a.at.localeCompare(b.at);
const topic = subject => lower(subject).replace(/^(?:(?:re|fw|fwd|답장)\s*:\s*)+/i,'');

export function conversationState(messages, channel) {
  if (!messages.length || messages.some(x => !x.at || x.direction==='unknown')) return 'unknown';
  const actionable = messages.filter(m => m.direction!=='auto' && m.direction!=='booking');
  const last = actionable.at(-1);
  if (!last) return messages.some(x=>x.direction==='booking')?'booking':'auto';
  if (actionable.some(x=>x.at===last.at && x.direction!==last.direction)) return 'unknown';
  const incoming = actionable.findLast(x=>x.direction==='in');
  if (actionable.some(m=>m.direction==='out' && m.state==='unknown')) return 'unknown';
  if (last.state==='failed') return 'failed';
  if (last.direction==='in') return 'unanswered';
  if (!incoming) return 'outbound';
  if (channel==='email') {
    // A sent copy on another subject is not proof of a reply.
    const answered = new Set();
    for (const m of actionable.toReversed()) {
      if (m.direction==='out' && m.state==='sent') answered.add(topic(m.subject));
      if (m.direction==='in' && (!topic(m.subject) || !answered.has(topic(m.subject)))) return 'unknown';
    }
  }
  return 'answered';
}

function storedMessage(m) {
  const direction = ({'customer-reply':'in','admin-reply':'out','auto-reply':'auto',reservation:'booking'})[m.type] || 'unknown';
  const state = direction==='out' || direction==='auto'
    ? m.deliveryStatus==='failed' ? 'failed'
    : m.deliveryStatus==='sent' || (!m.deliveryStatus && m.mailbox && !/^inbox$/i.test(m.mailbox) && m.sentAt) ? 'sent' : 'unknown'
    : '';
  return {direction,state,at:date(m.receivedAt || m.sentAt || m.createdAt),
    text:str(m.content || m.concerns),subject:str(m.subject),
    files:Array.isArray(m.attachments)?m.attachments.length:Number(m.fileCount)||0,
    slot:direction==='booking'?[m.date,m.time].filter(Boolean).join(' '):''};
}

// No name/phone merges. Web chat aliases, patient email and originals have different namespaces.
export function indexConsultations(threads, records, channelOf) {
  const groups=new Map(), names=new Map(), bookings=new Map();
  for (const record of records) {
    const email=address(record.email);
    if (!email) continue;
    if (!names.has(email) && str(record.name)) names.set(email,str(record.name));
    if (record.source==='consult-chat' || record.chatSessionId ||
        record.measurement?.event==='booking_request' || (!record.source && record.confirmedSlot)) {
      bookings.set(record.id,record);
    }
  }
  function entry(channel,email) {
    const id=key(channel,email);
    if (!groups.has(id)) groups.set(id,{id,channel,email,name:names.get(email)||'',messages:[],seen:new Set()});
    return groups.get(id);
  }
  const found=new Set();
  for (const thread of threads) {
    const email=address(thread.email);
    if (!email) continue;
    for (const m of thread.messages || []) {
      const booking=m.type==='reservation';
      if (booking && (!bookings.has(m.id) || address(bookings.get(m.id).email)!==email ||
          bookings.get(m.id).source==='consult-chat')) continue;
      const channel=booking?'web':channelOf(m);
      if (!['web','email'].includes(channel) || (!booking && ['schedule','dentweb','admin-ai'].includes(m.source))) continue;
      const group=entry(channel,email);
      const identity=booking?'booking:'+m.id:m.messageId?'id:'+m.messageId:'';
      if (identity && group.seen.has(identity)) continue;
      if (identity) group.seen.add(identity);
      if (booking) found.add(m.id);
      if (str(m.displayName)) group.name=str(m.displayName);
      group.messages.push(storedMessage(m));
    }
  }
  for (const r of bookings.values()) {
    if (found.has(r.id)) continue;
    const group=entry('web',address(r.email));
    if (r.source==='consult-chat'||r.chatSessionId) {
      // Inbox has a last-content snapshot only. Never manufacture a reply or a transcript.
      if (!group.messages.some(m=>m.direction==='in')) {
        group.messages.push(storedMessage({...r, type:'snapshot',receivedAt:r.updatedAt||r.createdAt}));
      }
    } else group.messages.push(storedMessage({...r,type:'reservation'}));
  }
  const rows=[];
  for (const group of groups.values()) {
    const {id,name,email,channel,messages}=group;
    messages.sort(byDate);
    const last=messages.at(-1);
    group.canReply=messages.some(m=>m.direction==='in') &&
      (channel==='web' ? email.endsWith('@chat.lofi.internal') : !email.endsWith('.lofi.internal'));
    group.status=conversationState(messages,channel);
    rows.push({id,name,email,channel,at:last.at,status:group.status,count:messages.length,
      preview:(last.text||last.subject||last.slot||(last.files?'첨부파일':'내용 미확인')).slice(0,160),
      direction:last.direction});
    delete group.seen;
  }
  return {groups,rows:rows.sort((a,b)=>byDate(b,a)||a.id.localeCompare(b.id))};
}

export function consultPage(index,{channel,query='',filter='',id='',offset=0}) {
  if (id) {
    const g=index.groups.get(id);
    return g?.channel===channel ? g : null;
  }
  const q=lower(query);
  const list=index.rows.filter(r=>r.channel===channel && (!filter||r.status===filter) &&
    (!q || lower(r.name+' '+r.email).includes(q)||index.groups.get(r.id).messages
      .some(m=>lower(m.subject+' '+m.text+' '+m.slot).includes(q))));
  const items=list.slice(offset,offset+40);
  return {items,total:list.length,next:offset+items.length<list.length?offset+items.length:null};
}

export function clinicConsultations({loadIndex,mailbox,challenge}) {
  let cached,loading,until=0;
  const current=async fresh=>{
    if (!fresh && cached && Date.now()<until) return cached;
    if (!loading) loading=loadIndex().then(index=>{
      cached=index;until=Date.now()+15000;return index;
    }).finally(()=>{loading=null});
    return loading;
  };
  return async function(req,res,url,admin) {
    if (url.pathname!=='/api/admin/consultations') return false;
    if (!admin) {challenge(res);return true}
    function send(code,value) {
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store',
        'X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'});
      res.end(JSON.stringify(value));
      return true;
    }
    if (req.method!=='GET') return send(405,{error:'read_only'});
    const channel=url.searchParams.get('channel'),id=url.searchParams.get('id')||'';
    const filter=url.searchParams.get('filter')||'',offset=Number(url.searchParams.get('offset')||0);
    let query;
    try {query=decodeURIComponent(req.headers['x-clinic-search']||'').trim()} catch {return send(400,{error:'query'})}
    if (!['web','email','gmail'].includes(channel) || !Number.isSafeInteger(offset) || offset<0 ||
      query.length>160 || /[\x00-\x1f\x7f]/.test(query) ||
      (id && !(channel==='gmail'?/^\d{1,20}$/:/^[a-f0-9]{64}$/).test(id)) ||
      !['','unanswered','answered','failed','unknown','auto','outbound','booking','in','out'].includes(filter))
      return send(400,{error:'invalid'});
    try {
      const options={channel,id,filter,offset,query};
      const data=channel==='gmail'?await mailbox(options):
        consultPage(await current(!!id||url.searchParams.has('fresh')),options);
      if (!data) return send(404,{error:'unavailable'});
      return send(200,{...data,channel,checkedAt:new Date().toISOString()});
    } catch(error) {
      const code=['mailbox_unconfigured','mailbox_busy','mailbox_timeout','mailbox_folder','mailbox_incomplete',
        'mailbox_auth','mailbox_tls','mailbox_connect','mailbox_getBoxes','mailbox_openBox','mailbox_search','mailbox_fetch','mailbox_parse'].includes(error.message)?error.message:'unavailable';
      return send(503,{error:code});
    }
  };
}
