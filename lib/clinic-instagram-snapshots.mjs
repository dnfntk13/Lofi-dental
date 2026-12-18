import {createHash,createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {serialize,deserialize} from 'node:v8';

const hash=s=>createHash('sha256').update(s).digest('hex');
const minute=60000;
const limited=()=>{throw Object.assign(Error('rate_limit'),{reason:'rate_limit',status:429})};

// Only authenticated display reads may reuse a snapshot. No raw pages on disk,
// live media URLs, credentials, delivery decisions or request headers in storage.
export function clinicSnapshots(now=Date.now){
  const key=randomBytes(32),pages=new Map(),pending=new Map(),heads=new Map();
  let failedRevision,rev,epoch=0,until=0,failures=0,checked,checkedAt=0,retry=0;
  function pack(data){
    const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);
    const bytes=Buffer.concat([c.update(serialize(data)),c.final()]);
    return {iv,tag:c.getAuthTag(),bytes};
  }
  function unpack({iv,tag,bytes}){
    const d=createDecipheriv('aes-256-gcm',key,iv);
    d.setAuthTag(tag);
    return deserialize(Buffer.concat([d.update(bytes),d.final()]));
  }
  function invalidate(peer){
    epoch++;
    for(const [id,row] of pages)if(!peer||!row.peer||row.peer===peer)pages.delete(id);
  }
  function changed(revision,peers){
    if(revision===rev)return;
    if(!peers?.length)invalidate();
    else for(const peer of peers)invalidate(peer);
    rev=revision;
  }
  function sync(revision){
    if(rev!==revision){invalidate();rev=revision}
  }
  function observe(peer,fingerprint,preserveList=false){
    const old=heads.get(peer);
    if(old!==fingerprint){
      if(old||[...pages.values()].some(x=>x.peer===peer)){
        if(!preserveList)invalidate(peer);
        else for(const [id,row] of pages)if(row.peer===peer)pages.delete(id);
      }
      heads.set(peer,fingerprint);
      if(heads.size>100)heads.delete(heads.keys().next().value);
    }
  }
  function check(){if(now()<until)limited()}
  function limit(header){
    if(now()<until)return;
    const delay=Number(header)*1000||Date.parse(header)-now()||0;
    until=now()+Math.max(Math.min(delay,86400000),minute*2**Math.min(5,failures++));
    invalidate();checked=undefined;
  }
  function coverage(revision){
    const cooldown=until>now(),due=checked!==revision||now()-checkedAt>=5*minute;
    return {storedChangesEnabled:true,needsReconcile:!cooldown&&due&&(revision!==failedRevision||now()>=retry),
      coverage:{mode:cooldown?'cooldown':due?'targeted':'stored',
        retryAt:cooldown?new Date(until).toISOString():retry>now()?new Date(retry).toISOString():null}};
  }
  function finish(revision,at,complete){
    if(complete&&at>=checkedAt&&now()>=until){
      checked=revision;checkedAt=at;retry=0;failures=0;
    }else if(!complete){checked=undefined;failedRevision=revision;retry=now()+minute}
  }
  function publish(id,value,at){
    if(pages.get(hash(id))?.at>at)return;
    const packed=pack(value);
    if(packed.bytes.length>512*1024)return;
    pages.set(hash(id),{...packed,peer:null,at,expires:at+5*minute});
    if(pages.size>48)pages.delete(pages.keys().next().value);
  }
  async function display(id,peer,load){
    check();
    const at=now(),generation=epoch;
    for(const [k,v] of pages)if(v.expires<=at)pages.delete(k);
    const k=hash(id);
    const existing=pages.get(k);
    if(existing)return {value:unpack(existing),storedAt:existing.at};
    const slot=generation+':'+k;
    if(!pending.has(slot)){
      const request=load().then(value=>{
        if(generation!==epoch)throw Object.assign(Error('changed'),{reason:'provider_error',status:502});
        const packed=pack(value);
        if(packed.bytes.length<=512*1024){
          pages.set(k,{...packed,peer,at,expires:at+5*minute});
          if(pages.size>48)pages.delete(pages.keys().next().value);
        }
        return packed;
      }).finally(()=>pending.delete(slot));
      pending.set(slot,request);
    }
    return {value:unpack(await pending.get(slot)),storedAt:null};
  }
  return {changed,publish,display,observe,check,invalidate,sync,limit,coverage,finish};
}
