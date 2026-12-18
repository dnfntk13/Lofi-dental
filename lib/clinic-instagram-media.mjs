import {createHash} from 'node:crypto';
const cap=25*1024*1024;
const hash=x=>createHash('sha256').update(x).digest('hex');
export function problem(error,status=409){
  throw Object.assign(Error(error),{inboxError:error,status});
}
export function identify(data,hint='',incoming=false){
  const at=(s,i=0)=>data.toString('latin1',i,i+s.length)===s;
  let type;
  if(at('\xff\xd8\xff'))type='image/jpeg';
  else if(at('\x89PNG\r\n\x1a\n'))type='image/png';
  else if(at('GIF87a')||at('GIF89a'))type='image/gif';
  else if(at('%PDF-'))type='application/pdf';
  else if(at('RIFF')&&at('WAVE',8))type='audio/wav';
  else if(at('RIFF')&&at('AVI ',8))type='video/x-msvideo';
  else if(at('ftyp',4)){
    if(/^(heic|heix|mif1|avif|avis|hevc)/.test(data.toString('ascii',8,12)))problem('file_type');
    type=at('qt  ',8)?'video/quicktime':at('M4A',8)||hint.startsWith('audio')?'audio/mp4':'video/mp4';
  }else if(at('OggS'))type=incoming&&hint.startsWith('audio')?'audio/ogg':'video/ogg';
  else if(at('\x1a\x45\xdf\xa3'))type='video/webm';
  else if(data[0]===255&&(data[1]&246)===240)type='audio/aac';
  else if(incoming&&at('RIFF')&&at('WEBP',8))type='image/webp';
  else if(incoming&&(at('ID3')||(data[0]===255&&(data[1]&224)===224)))type='audio/mpeg';
  if(!type)problem('file_type',415);
  const kind=type==='application/pdf'?'file':type.split('/')[0];
  if(!incoming&&kind==='image'&&data.length>8*1024*1024)problem('file_size',413);
  const ext=({'video/quicktime':'mov','video/x-msvideo':'avi','audio/mp4':'m4a'})[type]||type.split('/')[1];
  return {type,kind,ext};
}
async function bounded(stream){
  let length=0;const chunks=[];
  for await(const chunk of stream){
    length+=chunk.length;
    if(length>cap)problem('file_size',413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export async function upload(req){
  const size=Number(req.headers['content-length']);
  if(!Number.isInteger(size)||size<=0||size>cap)problem('file_size',413);
  const data=await bounded(req);
  if(data.length!==size)problem('invalid',400);
  return {data,...identify(data,req.headers['x-clinic-mime']||'')};
}
export function mediaBody(recipient,file){
  const form=new FormData();
  form.set('recipient',JSON.stringify({id:recipient}));
  form.set('messaging_type','RESPONSE');
  form.set('message',JSON.stringify({attachment:{type:file.kind,payload:{is_reusable:false}}}));
  form.set('filedata',new Blob([file.data],{type:file.type}),'attachment.'+file.ext);
  return form;
}
const dataOf=x=>Array.isArray(x)?x:Array.isArray(x?.data)?x.data:[];
export function hearts(raw,account,other){
  let liked=false,peerLiked=false;
  for(const row of dataOf(raw.reactions)){
    if(!['❤','❤️','love','heart'].includes(row?.reaction))continue;
    for(const user of dataOf(row.users)){
      if(user?.id===account)liked=true;
      if(user?.id===other)peerLiked=true;
    }
  }
  return {liked,peerLiked};
}
function parts(raw){
  if(raw.safeParts)return raw.safeParts;
  return dataOf(raw.attachments).map(a=>{
    const kind=a?.image_data?'image':a?.video_data?'video':a?.audio_data?'audio':
      String(a?.mime_type).startsWith('audio')?'audio':'file';
    const url=a?.video_data?.url||a?.audio_data?.url||a?.image_data?.url||a?.file_url;
    return {kind,url,tag:hash(String(a?.id||url||''))};
  });
}
// Preserve only the type, availability and fingerprint. Opening a file always
// obtains its actual URL again from the provider.
export function stripLinks(page){
  if(page.paging?.next)page.paging.next='more';
  for(const m of page.data){
    if(m.messages)stripLinks(m.messages);
    if(m.attachments){
      m.safeParts=parts(m).map(({kind,url,tag})=>({kind,url:!!url,tag}));
      delete m.attachments;
    }
  }
  return page;
}
export function decorate(items,raw,{seal,account,thread,reactions,attachments}){
  const byKey=new Map(raw.map(m=>[hash(account+':'+m.id),m]));
  for(const item of items){
    const m=byKey.get(item.key);
    if(!m||item.unsent)continue;
    const ref={id:thread.id,other:thread.other,mid:m.id};
    if(reactions){
      Object.assign(item,hearts(m,account,thread.other));
      if(item.direction==='in')item.reactionRef=seal('reaction',ref);
    }
    if(attachments)item.files=parts(m).map(({kind,url,tag},index)=>({
      kind,ref:url?seal('media',{...ref,index,tag}):null
    }));
  }
}
// Only a fresh provider response supplies the URL. No credentials, redirects or public links.
export async function download(raw,ref,fetchMeta){
  const part=parts(raw)[ref.index];
  if(!part?.url||part.tag!==ref.tag)problem('media_expired');
  try{
    const url=new URL(part.url);
    if(url.protocol!=='https:'||url.username||url.password||url.port||
       !/(?:^|\.)(?:fbcdn\.net|cdninstagram\.com|facebook\.com|instagram\.com)$/.test(url.hostname))problem('media_unavailable');
    const res=await fetchMeta(url.href,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(18000)});
    if(!res.ok||!res.body)problem('media_expired');
    if(Number(res.headers.get('content-length'))>cap)problem('file_size',413);
    const bytes=await bounded(res.body);
    return {bytes,...identify(bytes,res.headers.get('content-type')||part.kind,true)};
  }catch(e){if(e.inboxError)throw e;problem('media_unavailable')}
}
export async function react({graph,account,other,mid,token,fetchMeta,liked}){
  let res,data;
  try{
    res=await fetchMeta(graph+'/'+account+'/messages',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8500),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({recipient:{id:other},sender_action:liked?'react':'unreact',
        payload:{message_id:mid,...(liked?{reaction:'❤️'}:{})}})});
    data=await res.json();
  }catch{problem('reaction_unknown')}
  if(!res.ok&&[400,401,403,404,429].includes(res.status)&&data?.error&&!data.error.is_transient)
    throw Object.assign(Error('rejected'),{inboxError:'rejected',status:409,code:data.error.code,subcode:data.error.error_subcode});
  if(!res.ok||data?.error||data?.recipient_id&&data.recipient_id!==other)problem('reaction_unknown');
}
