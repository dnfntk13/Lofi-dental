import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { clinicHistory, requestHints } from './clinic-instagram-history.mjs';
import { cancellations, inboxState } from './clinic-instagram-inbox.mjs';

const handle = 'lofi_esthetic_dentistry';
const callback = '/api/instagram/crm/webhook';
const api = '/api/admin/instagram-crm';
const hash = value => createHash('sha256').update(value).digest('hex');
// Pin the verified pair, so a different account cannot be selected by editing a setting.
const identityHash = 'd2f2bba3b75912380098b2ca276e775393530cf3574bae6e452ea4c0ee77eca5';
const pageSize = 40;
const stringId = x => typeof x === 'string' && /^\d{1,32}$/.test(x);
const attachments = new Set(['image', 'video', 'audio', 'file', 'share', 'story_mention', 'reel']);

// A blank Graph message alone is never a post. Retain only the narrow
// classification from the authenticated event, not the shared permalink.
function sharedPostOnly(event){
  const m=event.message,a=m.attachments;
  if(m.text||m.is_system||m.is_ad||m.ad_card||m.template||m.sticker_id||m.reaction||
    m.quick_reply||m.reply_to||!Array.isArray(a)||a.length!==1)return false;
  const item=a[0],url=item?.payload?.url;
  return ['share','reel','ig_reel','ig_post'].includes(item?.type)&&
    typeof url==='string'&&/^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel)\/[A-Za-z0-9_-]{1,64}\/?(?:\?[^#\s]*)?$/.test(url);
}

// Only classify attributable context. An absent referral is not evidence of a general ad.
export function verifiedSource(event){
  const m=event.message;
  if(!m||typeof m.text!=='string'||!m.text.trim()||m.is_self||m.is_echo||m.is_deleted||m.is_unsupported||
    event.reaction||event.postback||event.read||event.delivery||event.message_edit||event.is_echo||
    m.is_system||m.reaction||m.reply_to||m.quick_reply||m.ad_card||m.is_ad||m.template||m.sticker_id||
    m.attachments!=null&&(!Array.isArray(m.attachments)||m.attachments.length))return {};
  // The one approved campaign was matched to the clinic's DgHvselABOn creative.
  // Never infer its topic from a caption, a user-supplied link or an arbitrary ad.
  const ref=event.referral||m.referral;
  const source={userTextVerified:true};
  if(ref?.source==='ADS'&&!(event.referral&&m.referral)&&stringId(ref.ad_id)&&
     hash(ref.ad_id)==='35e010f23fd9ba16081d0c10660e3be5aaa9c4c79e48f7830593bcf35e816728'){
    const links=[ref.source_url,ref.ads_context_data?.post_url].filter(Boolean);
    if(links.every(link=>typeof link==='string'&&/^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel)\/DgHvselABOn\/?(?:\?[^#]*)?$/.test(link))){
      source.adTopicVerified=true;source.adTopic='whitening';
    }
  }
  return source;
}
// A signed, explicit system marker with no user content. Referrals alone
// cannot distinguish an ad from a user's question about the ad.
export function systemHints(payload,account){
  const rows=[];
  if(payload?.object!=='instagram'||!Array.isArray(payload.entry))return rows;
  for(const entry of payload.entry){
    if(entry?.id!==account||!Array.isArray(entry.messaging))continue;
    for(const e of entry.messaging){
      const m=e?.message,from=e?.sender?.id,ref=e?.referral||m?.referral;
      if(!stringId(from)||from===account||e.recipient?.id!==account||!m||
         typeof m.mid!=='string'||!m.mid.trim()||m.mid.length>1024||
         !Number.isSafeInteger(e.timestamp)||e.timestamp<=0||e.timestamp>8640000000000000||
         m.text||m.attachments||m.is_echo||m.is_self||m.is_deleted||m.is_unsupported||
         m.sticker_id||m.quick_reply||m.reply_to||m.reaction||e.is_echo||e.reaction||
         e.postback||e.read||e.delivery||e.message_edit)continue;
      const ad=(m.ad_card===true||m.is_ad===true)&&ref?.source==='ADS'&&stringId(ref.ad_id);
      if(!ad&&m.is_system!==true)continue;
      rows.push({peer:hash(account+':'+from),key:hash(account+':'+m.mid),at:new Date(e.timestamp)});
    }
  }
  return rows;
}
export function inbound(payload, account, onSender) {
  if (payload?.object !== 'instagram' || !Array.isArray(payload.entry)) return [];
  const rows = [];
  for (const entry of payload.entry) {
    if (entry?.id !== account) continue;
    const direct = Array.isArray(entry.messaging) ? entry.messaging : [];
    const changes = Array.isArray(entry.changes) ? entry.changes.filter(c => c?.field === 'messages').map(c => c.value) : [];
    for (const event of [...direct, ...changes]) {
      const sender = event?.sender?.id;
      const msg = event?.message;
      if (!stringId(sender) || sender === account || event?.recipient?.id !== account ||
          !msg || event.is_echo || event.reaction || event.message_edit || event.read || event.delivery || event.postback || msg.is_echo || msg.is_self || msg.is_deleted || msg.is_unsupported ||
          typeof msg.mid !== 'string' || !msg.mid.trim() || msg.mid.length > 1024) continue;
      const timestamp = event.timestamp;
      if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > 8640000000000000) continue;
      const body = typeof msg.text === 'string' ? msg.text.trim() : '';
      const types = Array.isArray(msg.attachments) ? msg.attachments.map(item =>
        attachments.has(item?.type) ? item.type : item?.type==='ig_reel'?'reel':item?.type==='ig_post'?'share':'other').slice(0, 20) : [];
      if (!body && !types.length) continue;
      const inboundVerified=direct.includes(event)&&!msg.is_system&&!msg.is_ad&&!msg.ad_card&&
        !msg.template&&!msg.reaction&&!msg.sticker_id&&!msg.quick_reply&&!event.referral&&!msg.referral&&
        types.length>0&&types.every(type=>['image','video','audio','file'].includes(type));
      // Never retain media URLs, raw payloads, profile metadata, or user IDs.
      const row = { _id: hash(account + ':' + msg.mid), account, thread: hash(account + ':' + sender),
        at: new Date(timestamp), body, types, ...(inboundVerified?{inboundVerified:true}:{}),
        ...(direct.includes(event)&&sharedPostOnly(event)?{sharedPostVerified:true}:{}),
        ...(direct.includes(event) ? verifiedSource(event) : {}) };
      rows.push(row);
      onSender?.(row,sender);
    }
  }
  return rows;
}

// Signed hints identify *what must be checked*, not a new inbound or a
// delivery receipt. No native reply text, profile or media URL is archived.
export function nativeHints(payload,account){
  const hints=[];
  if(payload?.object!=='instagram'||!Array.isArray(payload.entry))return hints;
  for(const entry of payload.entry){
    if(entry?.id!==account)continue;
    const changes=Array.isArray(entry.changes)?entry.changes.filter(c=>
      ['messages','message_edit','message_edits'].includes(c?.field)).map(c=>c.value):[];
    for(const e of [...(Array.isArray(entry.messaging)?entry.messaging:[]),...changes]){
      const from=e?.sender?.id,to=e?.recipient?.id;
      if(!stringId(from)||!stringId(to)||(from===account)===(to===account))continue;
      const out=from===account,edit=e.message_edit,mid=edit?.mid||e.message?.mid;
      if((!edit&&!out)||e.message?.is_deleted||e.read||e.delivery||e.reaction||
        typeof mid!=='string'||!mid.trim()||mid.length>1024)continue;
      const peer=hash(account+':'+(out?to:from)),key=hash(account+':'+mid);
      hints.push({peer,key,direction:out?'out':'in',edit:!!edit});
    }
  }
  return hints;
}

export function clinicStore(collection, metadata) {
  let indexed;
  const state=metadata&&inboxState(metadata,collection);
  return {
    state,
    async receive(rows) {
      const db = await collection();
      indexed ??= db.createIndex({ account: 1, thread: 1, at: -1, _id: -1 })
        .catch(error => { indexed = null; throw error; });
      await indexed;
      let unique = [...new Map(rows.map(r => [r._id, r])).values()];
      if(state){
        const candidates=unique.map(r=>({peer:r.thread,key:r._id,direction:'in'}));
        await state.mask(unique[0].account,candidates);
        unique=unique.filter((_,i)=>!candidates[i].unsent);
        if(!unique.length)return;
        await state.noteInbound(unique[0].account,unique);
      }
      try {
        await db.bulkWrite(unique.map(row => ({ updateOne: { filter: { _id: row._id, account: row.account },
          update: { $setOnInsert: row }, upsert: true } })), { ordered: false });
      } catch (error) {
        // Concurrent deliveries can race on the unique message ID. Acknowledge
        // only after every row in this account's batch is demonstrably present.
        if (error.code !== 11000 || error.writeErrors?.some(e => e.code !== 11000) ||
            error.writeConcernError || !unique.length) throw error;
        const present = await db.countDocuments({ account: unique[0].account, _id: { $in: unique.map(r => r._id) } });
        if (present !== unique.length) throw error;
      }
      if(state){
        const check=unique.map(r=>({peer:r.thread,key:r._id,direction:'in'}));
        await state.mask(unique[0].account,check);
        await state.forget(unique[0].account,check.filter(r=>r.unsent));
      }
    },
    async storedKeys(account, keys) {
      const db = await collection();
      const rows = await db.find({account, _id: {$in: keys}},
        {projection: {_id: 1}, maxTimeMS: 4000}).toArray();
      return new Set(rows.map(row => row._id));
    },
    async list(account, thread, cursor) {
      const db = await collection();
      const match = thread ? { account, thread } : { account };
      const pipeline = [{ $match: match }, { $sort: { at: -1, _id: -1 } }];
      if (!thread) pipeline.push(
        { $group: { _id: '$thread', last: { $first: '$$ROOT' }, total: { $sum: 1 } } },
        { $replaceRoot: { newRoot: { $mergeObjects: ['$last', { total: '$total' }] } } });
      if (cursor) pipeline.push({ $match: { $or: [
        { at: { $lt: cursor.at } }, { at: cursor.at, _id: { $lt: cursor.id } }
      ] } });
      pipeline.push({ $sort: { at: -1, _id: -1 } }, { $limit: pageSize + 1 },
        { $project: { thread: 1, at: 1, body: { $cond: ['$edited','',thread ? '$body' : { $substrCP: ['$body', 0, 120] }] }, types: 1, total: 1, unsent:1 } });
      const rows=await db.aggregate(pipeline, { maxTimeMS: 6000 }).toArray();
      if(state)await state.mask(account,rows.map(r=>Object.assign(r,{peer:r.thread,key:r._id,direction:'in'})));
      return rows;
    }
  };
}

// Only aggregate verification outcomes survive a request, in this process.
// Never record headers, payloads, hashes, identifiers, credentials or errors.
export function signatureCheck(secret, readRaw) {
  const counts = { missing: 0, malformed: 0, readFailed: 0, invalidBytes: 0,
    lengthMismatch: 0, encoded: 0, mismatch: 0, verified: 0 };
  return {
    snapshot: () => ({ ...counts }),
    async check(request) {
      const signature = request.headers['x-hub-signature-256'];
      if (signature === undefined) { counts.missing++; return null; }
      if (typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/.test(signature)) {
        counts.malformed++;
        return null;
      }
      let raw;
      try { raw = await readRaw(request); }
      catch (error) { counts.readFailed++; throw error; }
      if (!Buffer.isBuffer(raw)) { counts.invalidBytes++; return null; }
      const length = request.headers['content-length'];
      if (length !== undefined && Number(length) !== raw.length) {
        counts.lengthMismatch++;
        return null;
      }
      const encoding = request.headers['content-encoding'];
      if (encoding && encoding !== 'identity') counts.encoded++;
      const expected = createHmac('sha256', secret).update(raw).digest();
      if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))) {
        counts.mismatch++;
        return null;
      }
      counts.verified++;
      return raw;
    }
  };
}

export function createClinicInstagram({ env, store, storageReady, readRaw, connection }) {
  const { LOFI_IG_ACCOUNT_ID: account, LOFI_IG_USERNAME: username,
    LOFI_IG_APP_SECRET: secret, LOFI_IG_VERIFY_TOKEN: token } = env;
  const accountOK = stringId(account) && username === handle && hash('@' + username + ':' + account) === identityHash;
  const canVerify = accountOK && !!token?.trim() && storageReady;
  const configured = canVerify && !!secret?.trim() && secret !== token;
  const verifier = signatureCheck(secret, readRaw);
  const hints = configured && requestHints(account,secret,token);
  const handleHistory = configured && connection && clinicHistory({
    account, handle, secret, verifyToken:token, hints, collection:connection, store, readRaw,
    config:'1165087869243191',pcVerifier:env.LOFI_IG_PC_TOKEN_SHA256
  });
  return async function handleRequest(request, response, url, authorized) {
    const path = url.pathname;
    const pc=path.startsWith('/api/instagram-pc/');
    if (!pc && path !== callback && path !== api && !path.startsWith(api + '/')) return false;
    const reply = (status, data) => {
      const plain = typeof data === 'string';
      response.writeHead(status, {
        'Content-Type': (plain ? 'text/plain' : 'application/json') + '; charset=utf-8',
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow', 'Vary': 'Cookie, Authorization'
      });
      response.end(plain ? data : JSON.stringify(data));
      return true;
    };
    try {
      const q = url.searchParams;
      if (path === callback) {
        if (request.method === 'GET') {
          const challenge = q.get('hub.challenge');
          if (!canVerify || q.get('hub.mode') !== 'subscribe' || !challenge ||
              !timingSafeEqual(Buffer.from(hash(q.get('hub.verify_token') || '')), Buffer.from(hash(token))))
            return reply(403, 'Forbidden');
          return reply(200, challenge);
        }
        if (request.method !== 'POST') return reply(405, 'Method not allowed');
        if (!configured) return reply(503, 'Receiver not configured');
        const raw = await verifier.check(request);
        if (!raw) return reply(403, 'Forbidden');
        let payload;
        try { payload = JSON.parse(raw.toString('utf8')); } catch { return reply(400, 'Invalid JSON'); }
        const system=systemHints(payload,account);
        if(system.length)await store.state?.noteSystem?.(account,system);
        const cancelled=cancellations(payload,account);
        if(store.state)await store.state.forget(account,cancelled);
        const native=nativeHints(payload,account);
        if(native.length)await store.state?.noteNative?.(account,native,hash(raw));
        const arrivals = [];
        const rows = inbound(payload, account, (row,sender)=>arrivals.push([row,sender]));
        if (rows.length) {
          await store.receive(rows);
          for(const [row,sender] of arrivals)hints.remember(row.thread,row._id,sender,row.at);
        }
        if(store.state&&(native.length||payload?.object==='instagram'&&Array.isArray(payload.entry)&&payload.entry.some(entry=>
          entry?.id===account&&(Array.isArray(entry.messaging)&&entry.messaging.some(e=>e?.message?.mid)||
            Array.isArray(entry.changes)&&entry.changes.some(c=>c?.field==='messages'))))){
          const peers=[...new Set([...native,...cancelled].map(e=>e.peer).concat(rows.map(r=>r.thread)))];
          await store.state.signal(account,hash(raw),peers);
        }
        return reply(200, 'OK');
      }
      if(pc)return handleHistory?await handleHistory(request,response,url,reply):reply(503,{success:false,error:'configuration'});
      if (!authorized) return reply(401, { error: 'unauthorized' });
      if (path === api+'/inbox' || path.startsWith(api+'/inbox/') || path === api+'/history' || path === api+'/delivery-check' || path === api+'/subscription' || path.startsWith(api+'/oauth/')) {
        if (!handleHistory) return reply(503, { error:'configuration' });
        return await handleHistory(request, response, url, reply);
      }
      if (request.method !== 'GET') return reply(405, { error: 'read_only' });
      if (path === api+'/signature-status') return reply(200, { configured, counts:verifier.snapshot() });
      const thread = path === api ? null : path.slice(api.length + 1);
      if (thread !== null && !/^[a-f0-9]{64}$/.test(thread)) return reply(404, { error: 'not_found' });
      if (!accountOK || !storageReady) return reply(503, { error: 'configuration' });
      let cursor;
      if (q.has('before')) {
        const m = /^(\d{1,16})\.([a-f0-9]{64})$/.exec(q.get('before'));
        if (!m || !Number.isFinite(new Date(Number(m[1])).getTime())) return reply(400, { error: 'invalid_page' });
        cursor = { at: new Date(Number(m[1])), id: m[2] };
      }
      const rows = await store.list(account, thread, cursor);
      const last = rows[pageSize - 1];
      const next = rows.length > pageSize ? last.at.getTime() + '.' + last._id : null;
      return reply(200, { handle, configured, next, items: rows.slice(0, pageSize).map(
        ({ _id:key,thread, at, body, types, total,unsent }) => ({ key,thread, at, body, types, total,unsent })) });
    } catch (error) {
      if (error?.message === 'Payload too large') return reply(413, 'Payload too large');
      return reply(503, { error: 'unavailable' });
    }
  };
}
