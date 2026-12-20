import {parseConversationEmail} from './imap-conversation-parser.mjs';
import {conversationState} from './clinic-consultations.mjs';

export const mailboxAddress='lofidentalcs@lofiesthetic.com';
const call=(client,method,...args)=>new Promise((resolve,reject)=>{
  client[method](...args,(err,value)=>err?reject(Error('mailbox_'+method)):resolve(value));
});
export function allMail(boxes,prefix='') {
  for (const [name,box] of Object.entries(boxes||{})) {
    const path=prefix+name;
    if ((box.attribs||[]).some(x=>/^\\All(?:Mail)?$/i.test(x))) return path;
    const nested=allMail(box.children,path+(box.delimiter||'/'));
    if (nested) return nested;
  }
}
function fetchRows(client,ids,withBody=false) {
  if (!ids.length) return Promise.resolve([]);
  return new Promise((resolve,reject)=>{
    const rows=[];
    const batch=client.fetch(ids,{envelope:true,size:true,markSeen:false,...(withBody?{bodies:''}:{})});
    batch.on('message',message=>{
      const row={};
      rows.push(row);
      message.once('attributes',a=>{row.attrs=a});
      message.on('body',stream=>{row.text=parseConversationEmail(stream).then(m=>m.text||'',()=>null)});
      message.once('error',reject);
    });
    batch.once('error',()=>reject(Error('mailbox_fetch')));
    batch.once('end',()=>{
      if (rows.length!==ids.length || rows.some(x=>!x.attrs || !ids.includes(x.attrs.uid))) {
        reject(Error('mailbox_incomplete'));return;
      }
      resolve(rows.sort((a,b)=>b.attrs.uid-a.attrs.uid));
    });
  });
}
function addressList(values) {
  return (values||[]).filter(v=>v.mailbox&&v.host).map(v=>(v.mailbox+'@'+v.host).toLowerCase());
}
function meta({attrs:a}) {
  const id=String(a['x-gm-thrid']||'');
  if (!/^\d{1,20}$/.test(id)) throw Error('mailbox_incomplete');
  const env=a.envelope||{},from=addressList(env.from),to=addressList(env.to);
  const sent=a['x-gm-labels']?.some(l=>/^\\Sent$/i.test(l));
  const direction=sent?'out':from.length===1&&from[0]!==mailboxAddress?'in':'unknown';
  const email=(sent?to:from).join(', ');
  const name=(sent?env.to:env.from)?.[0]?.name||email||'발신자 확인 필요';
  const at=new Date(a.date).toISOString();
  return {id,at,name,email,subject:env.subject||'(제목 없음)',direction,
    state:sent?'sent':'',unread:!a.flags.includes('\\Seen')};
}

export async function originalPage(client,{id,query='',filter='',offset=0}) {
  if (!client.serverSupports('X-GM-EXT-1')) throw Error('mailbox_folder');
  const folder=allMail(await call(client,'getBoxes'));
  if (!folder) throw Error('mailbox_folder');
  await call(client,'openBox',folder,true);
  const criteria=['UNDRAFT','UNDELETED'];
  if (id) criteria.push(['X-GM-THRID',id]);
  else {
    // Gmail accepts the native search operators, not unquoted system label names.
    const folderFilter=filter==='out'?'in:sent':filter==='in'?'-in:sent':'';
    const expression=[folderFilter,query].filter(Boolean).join(' ');
    if (expression) criteria.push(['X-GM-RAW',expression]);
  }
  const hits=(await call(client,'search',criteria)).sort((a,b)=>b-a);
  const ids=hits.slice(offset,offset+(id?12:40));
  const rows=await fetchRows(client,ids);
  const next=offset+ids.length<hits.length?offset+ids.length:null;
  if (!id) {
    const items=[],seen=new Set();
    for (const row of rows) {
      const m=meta(row);
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      items.push({...m,preview:m.subject,status:query||filter||offset?'check':
        m.direction==='in'?'candidate':m.direction==='out'?'outbound':'unknown'});
    }
    return {items,total:hits.length,next};
  }
  if (!rows.length) return null;
  // Do not download large files into a conversation preview.
  let remaining=4*1024*1024;
  const small=rows.filter(({attrs})=>{
    if (!(attrs.size>0 && attrs.size<=Math.min(remaining,1024*1024))) return false;
    remaining-=attrs.size;return true;
  }).map(x=>x.attrs.uid);
  const parts=await fetchRows(client,small,true);
  const messages=[];
  for (const row of rows) {
    const m=meta(row);
    if (m.id!==id) throw Error('mailbox_incomplete');
    const text=await parts.find(p=>p.attrs.uid===row.attrs.uid)?.text;
    messages.push({...m,text:text?.slice(0,24000)||'',limited:!text||text.length>24000});
  }
  const {name,email}=messages[0];
  messages.reverse();
  const status=offset?'unknown':conversationState(messages,'gmail');
  return {id,name,email,messages,next,total:hits.length,status,
    url:'https://mail.google.com/mail/u/?authuser='+encodeURIComponent(mailboxAddress)+'#all/'+BigInt(id).toString(16)};
}

export function originalMailbox({host,user,pass,port,connect}) {
  let active=0;
  return async options=>{
    if (String(user).trim().toLowerCase()!==mailboxAddress ||
        String(host).toLowerCase()!=='imap.gmail.com'||port!==993||!pass) throw Error('mailbox_unconfigured');
    if (active>=2) throw Error('mailbox_busy');
    const client=connect({user,password:pass,host,port,tls:true,tlsOptions:{rejectUnauthorized:true,servername:'imap.gmail.com'},
      connTimeout:8000,authTimeout:8000,socketTimeout:18000,keepalive:false});
    active++;
    let timer;
    try {
      return await new Promise((resolve,reject)=>{
        timer=setTimeout(()=>reject(Error('mailbox_timeout')),24000);
        client.on('error',err=>{
          const reason=err.source==='authentication'?'auth':
            /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/.test(err.code||'')?'tls':
            /TIME/.test(err.code||'')?'timeout':'connect';
          reject(Error('mailbox_'+reason));
        });
        client.once('close',()=>reject(Error('mailbox_incomplete')));
        client.once('ready',()=>originalPage(client,options).then(resolve,err=>{
          reject(err.message?.startsWith('mailbox_')?err:Error('mailbox_parse'));
        }));
        client.connect();
      });
    } finally {
      clearTimeout(timer);active--;client.destroy();
    }
  };
}
