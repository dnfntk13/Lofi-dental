'use strict';
const byId = id => document.getElementById(id);
const base = '/api/admin/instagram-crm';
const stamp = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const node = (tag, value, cls) => {
  const el = document.createElement(tag);
  el.textContent = value;
  if (cls) el.className = cls;
  return el;
};
const reasons={
  login_required:'병원 계정 인증이 필요합니다. 처음 연결하거나 인증이 만료된 경우 다시 로그인하세요.',
  permission_denied:'Meta에서 대화 조회 권한을 허용하지 않았습니다. 기존 앱 권한과 로그인 계정을 확인하세요.',
  wrong_app:'병원 전용 앱의 인증인지 확인해 주세요.',
  wrong_business:'병원 사업자 계정과 일치하지 않아 연결하지 않았습니다.',
  wrong_account:'@lofi_esthetic_dentistry 한 계정만 선택해 주세요.',
  provider_error:'Meta 대화 조회에 실패했습니다. 잠시 후 다시 시도하세요.',
  configuration:'병원 전용 로그인 설정을 확인해 주세요.',
  expired_link:'조회 시간이 지났습니다. 새로고침 후 대화를 다시 선택하세요.',
  rate_limit:'Meta 조회 한도에 도달했습니다. 잠시 후 다시 시도하세요.'
};

const el=byId;
const statusText={...reasons,blocked:'연락 거부 대화입니다.',unknown:'전송 결과 미확인 · 원앱 확인 전 재전송할 수 없습니다.',
  changed:'대화가 바뀌었습니다. 새로고침 후 확인하세요.',unverified:'수신 정보 미확인 · 원앱에서 확인하세요.',
  expired:'답장 가능 시간(24시간)이 지났습니다. 초안을 복사해 원앱에서 확인하세요.',
  reserved:'이미 접수됐거나 처리 중인 요청입니다. 원앱을 확인하세요.',
  invalid:'요청 형식을 확인하지 못했습니다. 대화를 다시 열어 주세요.',
  payload_too_large:'요청 용량이 서버의 1MB 한도를 넘었습니다.',
  bad_origin:'공식 관리자 페이지에서 다시 열어 주세요.',
  rejected:'Meta에서 전송을 거절했습니다. 원앱에서 확인하세요.',unauthorized:'관리자 로그인이 필요합니다.'};
const state=new Map(), drafts=new Map(), busy=new Set(), removed=new Map(), notices=new Map();
const attempts=new Map();
// A lost HTTP response must not turn a second click into a second delivery.
const uncertainSubmissions=new Map();
let composing=false;
let checking=false,autoAfter=0,pauseUntil=0,listFailed=false,nextPeer='',loadingDetail=0;
let peer='',page='',localPage='',filter='all',serial=0,reading='',loading=false,detail=null,messages=new Map();
const name=t=>t.username?'@'+t.username:'대화 '+t.peer.slice(0,6).toUpperCase();
const text=m=>m.unsent?'보내기 취소됨':m.unverified?'원문 미확인':m.body||'본문이 제공되지 않은 메시지';
const when=m=>stamp.format(new Date(m.at));
const current=()=>state.get(peer);
const gone=m=>removed.has(m.peer+'/'+m.direction+'/'+m.key);
const nativeLink=t=>t.username?'https://ig.me/m/'+encodeURIComponent(t.username):'https://www.instagram.com/direct/inbox/';
function notice(message,kind=''){el('status').textContent=message;el('status').dataset.state=kind}
function warn(error){
  if(error.reason==='rejected'&&Number.isInteger(error.code)){
    const codes=[error.code,error.subcode].filter(Number.isInteger).join('/');
    return 'Meta에서 전송을 거절했습니다. 오류 코드 '+codes+' · 초안을 유지했습니다.';
  }
  return statusText[error.reason]||'조회에 실패했습니다. 다시 확인해 주세요.';
}
function requestHeaders(thread,cursor){
  const headers={};
  if(thread)headers['X-Clinic-Thread']=thread;
  if(cursor)headers['X-Clinic-Page']=cursor;
  return headers;
}
async function api(path,headers={},payload){
  const options={headers,cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(25000)};
  if(payload){
    options.method='POST';headers['Content-Type']='application/json';headers['X-Clinic-Action']='manual';
    options.body=JSON.stringify(payload);
  }
  const r=await fetch(base+path,options);
  if(r.status===401){
    ++serial;peer='';state.clear();messages.clear();detail=null;
    el('threads').replaceChildren();el('messages').replaceChildren();el('draft').value='';
    el('compose').hidden=el('native').hidden=true;el('person').textContent='대화 상세';
    notice(statusText.unauthorized,'error');
    throw {reason:'unauthorized'};
  }
  const data=await r.json();
  if(!r.ok)throw {reason:data.error,code:data.code,subcode:data.subcode};
  return data;
}
function uncertain(t){
  t.reviewRequired=true;t.unanswered=t.unread=null;
}
function reviewPanel(){
  const rows=[...state.values()].filter(t=>t.reviewRequired&&!t.index);
  el('review').hidden=!rows.length;
  if(!rows.length)return;
  el('reviewText').textContent='판정 불가 '+rows.length+'건 · 미답과 안 읽음에 포함'+(checking?' · 자동 확인 중':'');
}
async function resolvePreviews(){
  if(checking||listFailed||document.hidden||Date.now()<pauseUntil||Date.now()<autoAfter)return;
  const rows=[...state.values()].filter(t=>t.reviewRequired&&!t.index&&t.thread&&peer!==t.peer&&!busy.has(t.peer)
    &&Date.now()>=(attempts.get(t.peer)||0));
  rows.sort((a,b)=>(attempts.get(a.peer)||0)-(attempts.get(b.peer)||0)||Date.parse(b.at)-Date.parse(a.at));
  if(!rows.length)return;
  checking=true;autoAfter=Date.now()+21000;reviewPanel();
  try{
    for(const t of rows.slice(0,2)){
      if(document.hidden||listFailed)break;
      const valid=()=>state.get(t.peer)===t&&t.reviewRequired&&peer!==t.peer&&!busy.has(t.peer);
      if(!valid())continue;
      attempts.set(t.peer,Date.now()+300000);
      try{
        const data=await api('/inbox/preview',requestHeaders(t.thread));
        if(!valid()||listFailed||data.peer!==t.peer||data.reviewRequired!==false||!data.preview||
          typeof data.unanswered!=='boolean'||Date.parse(data.at)+999<Date.parse(t.at))continue;
        mergeRemote({...t,...data,skipped:0,verifiedAt:Date.now()});
        renderList();
      }catch(error){
        if(['rate_limit','check_limit','login_required','unauthorized','permission_denied','expired_link'].includes(error.reason)){
          pauseUntil=Date.now()+60000;break;
        }
        // Keep this row unclassified. A failed lookup never means answered.
      }
    }
  }finally{checking=false;reviewPanel()}
}
function renderList(){
  reviewPanel();
  const list=el('threads'),q=el('search').value.trim().toLowerCase();
  const rows=[...state.values()].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
  const prior=document.activeElement?.closest('.row')?.dataset.peer;
  list.replaceChildren();
  for(const t of rows){
    const m=t.preview;
    if(filter!=='all'&&!t[filter]&&!t.reviewRequired)continue;
    const snippet=t.index?'메시지 확인 중…':m?(m.direction==='out'?'나 · ':'')+text(m):
      t.verifiedAt&&!t.reviewRequired?'개별 확인 · 미리보기 지연':'원문 미확인';
    if(q&&!(name(t)+' '+snippet).toLowerCase().includes(q))continue;
    const row=node('button','','row');
    row.dataset.peer=t.peer;row.setAttribute('aria-pressed',String(t.peer===peer));
    const avatar=node('span',(t.username||'IG').slice(0,2).toUpperCase(),'avatar');
    const copy=node('span','','copy'),top=node('span','','rowTop');
    top.append(node('strong',name(t)),node('time',when(t)));
    copy.append(top,node('span',snippet,'preview'));
    if(t.reviewRequired&&!t.index)copy.append(node('span','판정 불가','uncertain'));
    else{
      if(t.unread)copy.append(node('span','안 읽음','dot'));
      if(t.unanswered)copy.append(node('span','미답','badge'));
    }
    if(drafts.has(t.peer))copy.append(node('span','초안','badge'));
    row.append(avatar,copy);
    row.onclick=()=>select(t.peer);list.append(row);
    if(t.peer===prior)row.focus({preventScroll:true});
  }
  const shown=[...list.children].map(row=>row.dataset.peer);
  if(peer&&shown.includes(peer))nextPeer=shown[shown.indexOf(peer)+1]||'';
  if(!shown.includes(nextPeer))nextPeer='';
  el('nextChat').hidden=!peer||!nextPeer;
  if(!list.children.length)list.append(node('p',listFailed?'대화 목록을 확인하지 못했습니다.':q?'불러온 대화에 검색 결과가 없습니다.':'불러온 목록에서 해당하는 대화가 없습니다.','empty'));
  el('more').hidden=!(page||localPage);
}
function mergeLocal(row){
  const id=row.thread;
  const t=state.get(id)||{peer:id,at:row.at};
  const m={key:row.key,peer:id,direction:'in',at:row.at,unsent:row.unsent,unverified:true};
  m.unsent ||= gone(m);
  t.local=m;
  if(!t.thread||Date.parse(row.at)>Date.parse(t.at)+999){
    t.at=row.at;t.preview=m;uncertain(t);
  }
  state.set(id,t);
}
function mergeRemote(t){
  const old=state.get(t.peer);
  if(!t.preview||t.skipped||typeof t.unanswered!=='boolean')uncertain(t);
  if(t.preview){
    t.preview.peer=t.peer;
    if(gone(t.preview)&&!t.preview.unsent){t.preview.unsent=true;t.preview.body='';uncertain(t)}
  }
  state.set(t.peer,t);
  if(old?.local)mergeLocal({...old.local,thread:t.peer});
}
async function refresh(more=false){
  if(loading)return;
  const version=serial,first=!state.size&&!more,started=Date.now();
  loading=true;el('more').disabled=el('refresh').disabled=true;
  let pending=first;
  if(first)api('/inbox',{'X-Clinic-Index':'1'}).then(data=>{
    if(!pending||!data.index||version!==serial)return;
    for(const t of data.items)mergeRemote({...t,index:true});
    notice('최근 대화부터 열 수 있습니다. 미리보기를 불러오고 있습니다.');
    renderList();
  }).catch(()=>{}); // The full list independently reports any failure.
  const [remote,local]=await Promise.allSettled([
    more&&!page?null:api('/inbox',requestHeaders('',more?page:'')),
    more&&!localPage?null:api(more?'?before='+encodeURIComponent(localPage):'')
  ]);
  pending=false;
  try{
    if(!more){
      listFailed=!!remote.reason;
      if(remote.reason)for(const t of state.values()){
        t.index=false;uncertain(t);
        if(t.preview&&!t.preview.unsent){t.preview.body='';t.preview.unverified=true}
      }
    }
    if(remote.value){
      const data=remote.value;
      el('connect').hidden=true;
      if(more||!page||!data.next||state.size<=data.items.length)page=data.next;
      for(const t of state.values())t.index=false;
      for(const t of data.items){
        const old=state.get(t.peer);
        if(old&&(old.verifiedAt>=started||t.peer===peer&&(serial!==version||busy.has(peer)||loadingDetail))){
          old.thread=t.thread;
          continue;
        }
        if(old?.verifiedAt&&!data.previews&&old.at===t.at&&Date.now()-old.verifiedAt<300000&&!old.reviewRequired){
          // Same official revision, individually checked. Never reuse an old text preview on a failed list.
          old.thread=t.thread;old.preview=undefined;
          continue;
        }
        mergeRemote(t);
      }
      const partial=data.limited||data.skipped;
      notice(partial?'일부 대화는 확인할 수 없습니다.':!data.previews?'미리보기 지연 · 읽음 표시 없이 최근 대화부터 자동으로 확인합니다.':
        '이전 대화와 새 수신을 함께 표시합니다. 검색은 불러온 목록 기준입니다.',partial||!data.previews?'wait':'');
    }else if(remote.reason){
      notice(warn(remote.reason),'error');
      el('connect').hidden=remote.reason.reason!=='login_required';
    }
    if(local.value){
      if(more||!localPage||!local.value.next)localPage=local.value.next;
      local.value.items.forEach(mergeLocal);
    }
    if(local.reason)notice('저장된 수신 기록은 확인하지 못했습니다.','wait');
    renderList();
    if(remote.value)resolvePreviews();
    if(!more&&peer&&version===serial&&!loadingDetail&&!busy.has(peer)&&!(current()?.verifiedAt>=started))await openDetail(false,true);
  }finally{loading=false;el('more').disabled=el('refresh').disabled=false}
}
function select(id){
  if(id===peer&&loadingDetail){el('draft').focus({preventScroll:true});return}
  composing=false;peer=id;detail=null;messages.clear();notices.delete(id);
  el('inbox').classList.add('selected');el('person').textContent=name(current());
  el('person').focus({preventScroll:true});
  el('native').hidden=false;el('native').href=nativeLink(current());
  el('compose').hidden=false;el('draft').value=drafts.get(id)||'';
  const m=current().preview;
  const preview=m&&!m.unsent&&!m.unverified&&m.body&&!gone(m);
  el('messages').replaceChildren(node('p',preview?'최근 미리보기 · 최신 대화 확인 중…':'대화 확인 중…','loading'));
  if(preview){
    const article=node('article','',m.direction==='out'?'out':'');
    article.append(node('p',m.body,'bubble'));el('messages').append(article);
  }
  el('older').hidden=true;
  renderList();compose();el('draft').focus({preventScroll:true});openDetail();
}
function compose(){
  if(!peer)return;
  const draft=el('draft');
  const reason=detail?.until&&Date.now()>=detail.until&&!detail.reason?'expired':detail?.reason;
  const wait=busy.has(peer);
  draft.readOnly=wait;
  el('send').disabled=!!(wait||composing||!detail||reason||!draft.value);
  el('copyDraft').disabled=!draft.value;
  el('replyStatus').textContent=wait?'전송 결과를 확인하고 있습니다.':notices.get(peer)||statusText[reason]||
    (detail?'답장 가능 · '+stamp.format(detail.until)+'까지':'원문 확인 전에는 전송할 수 없습니다.');
}
async function copy(value){
  const id=peer;
  try{await navigator.clipboard.writeText(value);notices.set(id,'복사했습니다.')}
  catch{notices.set(id,'복사할 수 없습니다. 직접 선택해 복사하세요.')}
  compose();
}
function menu(article,m){
  const toggle=node('button','⋯','dots');
  toggle.setAttribute('aria-label','보낸 메시지 작업');
  const panel=node('div','','menu');panel.hidden=true;
  function show(open){
    document.querySelectorAll('.menu:not([hidden])').forEach(p=>{p.hidden=true;p.previousElementSibling.setAttribute('aria-expanded','false')});
    panel.hidden=!open;toggle.setAttribute('aria-expanded',String(open));
    if(open)panel.scrollIntoView({block:'nearest'});
  }
  toggle.setAttribute('aria-expanded','false');
  toggle.onclick=()=>show(panel.hidden);
  const copyButton=node('button','복사'),again=node('button','다시 조회');
  copyButton.onclick=()=>{show(false);if(!gone(m)&&m.body)copy(m.body)};
  again.onclick=()=>{show(false);openDetail(false,true)};
  for(const title of ['원앱에서 수정 ↗','원앱에서 보내기 취소 ↗']){
    const link=node('a',title);link.href=nativeLink(current());link.target='_blank';link.rel='noopener noreferrer';
    panel.append(link);
  }
  panel.append(copyButton,again);
  article.append(toggle,panel);
  let timer;
  article.onpointerdown=e=>{if(e.pointerType==='touch'&&e.target.classList.contains('bubble'))timer=setTimeout(()=>show(true),500)};
  article.onpointerup=article.onpointercancel=article.onpointerleave=article.onpointermove=()=>clearTimeout(timer);
  article.oncontextmenu=e=>{e.preventDefault();show(true)};
  article.onkeydown=e=>{if(e.key==='Escape'){show(false);toggle.focus()}};
}
function renderMessages(scroll=false,older=false){
  const pane=el('detail'),box=el('messages'),h=pane.scrollHeight,y=pane.scrollTop;
  const bottom=h-y-pane.clientHeight<60;
  box.replaceChildren();
  for(const m of [...messages.values()].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))){
    const article=node('article','',m.direction==='out'?'out':'');
    article.dataset.key=m.key;
    if(m.unsent||m.unverified)article.classList.add('missing');
    article.append(node('time',(m.direction==='out'?'병원 발신 · ':'병원 수신 · ')+(m.removedOnly?'취소 확인 ':'')+when(m)),node('p',text(m),'bubble'));
    if(m.direction==='out'&&m.body&&!m.unsent&&!m.unverified)menu(article,m);
    box.append(article);
  }
  if(!box.childElementCount)box.append(node('p','표시할 메시지가 없습니다.','empty'));
  el('older').hidden=!detail?.next;
  if(older)pane.scrollTop=y+pane.scrollHeight-h;
  else if(scroll||bottom)pane.scrollTop=pane.scrollHeight;
  else pane.scrollTop=y;
  requestAnimationFrame(readVisible);
}
async function openDetail(older=false,keep=false){
  let t=current();if(!t)return;
  const pages=detail?.pages||1;
  if(older&&!detail?.next)return;
  const id=++serial;
  loadingDetail=id;
  el('older').disabled=true;
  if(!older){detail=null;compose()}
  try{
    if(!t.thread)throw {reason:'unverified'};
    const data=await api('/inbox',requestHeaders(t.thread,older?detail?.next:''));
    if(id!==serial)return;
    t=current();t.index=false;
    const old=messages;
    if(!older){
      data.pages=1;
      while(data.pages<pages&&data.next){
        const extra=await api('/inbox',requestHeaders(t.thread,data.next));
        if(id!==serial)return;
        data.items.push(...extra.items);
        data.next=extra.next;
        data.limited ||= extra.limited||extra.skipped;
        data.pages++;
      }
      messages=new Map();
      for(const m of old.values()){
        if(m.unsent||!data.items.some(x=>x.key===m.key)){
          messages.set(m.key,{...m,body:'',unverified:!m.unsent});
        }
      }
      if(t.local&&!data.items.some(x=>x.key===t.local.key)&&!data.next)messages.set(t.local.key,t.local);
      detail=data;notices.delete(peer);
      if(data.skipped||data.limited)notices.set(peer,'일부 메시지의 원문을 확인하지 못했습니다.');
      Object.assign(t,{unread:data.unread,unanswered:data.unanswered,reviewRequired:!!data.reviewRequired,verifiedAt:Date.now()});
      if(data.skipped||!data.items.length||typeof data.unanswered!=='boolean')uncertain(t);
      if(t.local&&!t.local.unsent&&!data.items.some(x=>x.key===t.local.key)&&
          (!data.items.length||Date.parse(t.local.at)>Date.parse(data.items[0].at)+999)){
        uncertain(t);detail.reason='unverified';
        notices.set(peer,'새 수신을 확인 중입니다. 최신 원문이 확인되면 답장할 수 있습니다.');
      }
    }else {detail.next=data.next;detail.pages++}
    for(const m of data.items){
      if(gone(m)||messages.get(m.key)?.unsent){m.unsent=true;m.body=''}
      messages.set(m.key,m);
    }
    if(!older){
      t.preview=data.items[0]||t.local;
      if(t.preview)t.at=t.preview.at;
    }
    for(const r of data.removed||[]){
      removed.set(r.peer+'/'+r.direction+'/'+r.key,r);
      if(!messages.has(r.key))messages.set(r.key,{...r,at:r.removedAt,removedOnly:true,unsent:true});
    }
    renderMessages(!keep&&!older,older);
    renderList();
  }catch(error){
    if(id!==serial)return;
    if(!older){
      for(const m of messages.values()){m.body='';m.unverified=!m.unsent}
      if(t.local)messages.set(t.local.key,t.local);
      t.index=false;uncertain(t);
      if(t.preview){t.preview.body='';t.preview.unverified=!t.preview.unsent}
      renderList();
      renderMessages();
    }
    notices.set(peer,warn(error));
  }finally{if(loadingDetail===id)loadingDetail=0;if(id===serial){el('older').disabled=false;compose()}}
}
function view(){return {latest:detail.latest,inbound:detail.inbound,version:detail.version}}
async function readVisible(){
  const t=current();
  if(!t||!t.unread||!detail?.inbound||!detail.latest||reading||document.hidden||!document.hasFocus())return;
  const m=messages.get(detail.inbound);
  if(!m||m.unsent||m.unverified)return;
  const item=el('messages').querySelector('[data-key="'+m.key+'"] .bubble');
  if(!item)return;
  const rect=item.getBoundingClientRect(),pane=el('detail').getBoundingClientRect();
  const top=window.visualViewport?.offsetTop||0;
  const bottom=top+(window.visualViewport?.height||innerHeight);
  if(rect.height<1||rect.bottom>Math.min(bottom,pane.bottom)+1||rect.bottom<=Math.max(top,pane.top)+8)return;
  reading=m.key;
  try{
    await api('/inbox/read',requestHeaders(t.thread),view());
    if(peer===t.peer&&detail?.inbound===m.key){current().unread=false;renderList()}
  }catch{if(peer===t.peer){notices.set(peer,'CRM 읽음 상태를 확인하지 못했습니다.');compose()}}
  finally{reading='';if(peer!==t.peer||detail?.inbound!==m.key)requestAnimationFrame(readVisible)}
}
async function send(){
  const t=current(),body=el('draft').value;
  if(!t||composing||busy.has(peer)||el('send').disabled||!detail||!body)return;
  const id=peer,previous=uncertainSubmissions.get(id);
  const submissionId=previous?.body===body?previous.submissionId:crypto.randomUUID();
  const payload={...view(),body,submissionId};
  drafts.set(id,body);busy.add(id);compose();
  try{
    const data=await api('/inbox/send',requestHeaders(t.thread),payload);
    if(data.sent!==true||!data.key)throw {reason:'unknown'};
    uncertainSubmissions.delete(id);
    drafts.delete(id);
    if(peer===id){
      el('draft').value='';await openDetail(false,true);
      if(peer===id){
        const echoed=messages.get(data.key);
        const verified=echoed?.direction==='out'&&!echoed.unsent&&!echoed.unverified&&echoed.body===body;
        notices.set(id,verified?'전송 완료':'Meta 전송 접수 · 원대화 반영 미확인');
        el('detail').scrollTop=el('detail').scrollHeight;
      }
    }
  }catch(e){
    const reason=e.reason||'unknown';
    if(reason==='unknown')uncertainSubmissions.set(id,{submissionId,body});
    if(peer===id){
      if(reason==='changed')await openDetail(false,true);
      else if(reason!=='rejected'&&reason!=='payload_too_large')detail=null;
    }
    notices.set(id,warn({...e,reason}));
  }finally{
    busy.delete(id);compose();renderList();
    if(peer===id&&!el('draft').readOnly)el('draft').focus({preventScroll:true});
  }
}
async function syncRemoved(){
  if(document.hidden||!state.size)return;
  const peers=[...state.keys()];
  if(peer)peers.unshift(peer);
  for(let i=0;i<peers.length;i+=90){
    const chunk=peers.slice(i,i+90);
    try{
      const data=await api('/inbox/removed',{'X-Clinic-Peers':chunk.join(',')});
      let changed=false,redraw=false;
      for(const r of data.items){
        const signature=r.peer+'/'+r.direction+'/'+r.key;
        if(removed.has(signature))continue;
        removed.set(signature,r);
        const t=state.get(r.peer);
        if(!t)continue;
        for(const m of [t.preview,t.local,peer===r.peer?messages.get(r.key):null]){
          if(!m||!gone(m))continue;
          m.unsent=true;m.body='';changed=true;
          if(peer===r.peer)redraw=true;
        }
        if(t.preview?.unsent)uncertain(t);
      }
      if(changed)renderList();
      if(redraw){detail=null;renderMessages();compose();await openDetail(false,true)}
    }catch{notice('취소 상태 확인이 지연되고 있습니다. 새로고침해 주세요.','wait');break}
  }
}
el('draft').oninput=()=>{
  if(el('draft').value)drafts.set(peer,el('draft').value);else drafts.delete(peer);
  notices.delete(peer);compose();
};
el('draft').addEventListener('compositionstart',()=>{composing=true;compose()});
el('draft').addEventListener('compositionend',()=>{composing=false;compose()});
el('draft').onkeydown=e=>{
  if(e.key==='Enter'&&!composing&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();if(!e.repeat)send()}
};
el('send').onclick=send;
el('copyDraft').onclick=()=>copy(el('draft').value);
el('search').oninput=renderList;
for(const button of document.querySelectorAll('[data-filter]'))button.onclick=()=>{
  filter=button.dataset.filter;
  document.querySelectorAll('[data-filter]').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
  renderList();
};
el('back').onclick=()=>{
  const previous=peer;
  peer='';++serial;detail=null;messages.clear();el('messages').replaceChildren();
  el('draft').value='';el('compose').hidden=true;el('inbox').classList.remove('selected');renderList();
  (el('threads').querySelector('[data-peer="'+previous+'"]')||el('search')).focus();
};
el('more').onclick=()=>refresh(true);
el('nextChat').onclick=()=>{if(nextPeer&&state.has(nextPeer))select(nextPeer)};
el('older').onclick=()=>openDetail(true);
el('refresh').onclick=()=>refresh();
el('detail').addEventListener('scroll',readVisible);
window.addEventListener('scroll',readVisible);
window.visualViewport?.addEventListener('resize',readVisible);
window.addEventListener('focus',()=>{syncRemoved();readVisible()});
document.addEventListener('visibilitychange',()=>{if(!document.hidden){syncRemoved();refresh()}});
setInterval(()=>{if(peer)compose();if(!loading)resolvePreviews();syncRemoved()},8000);
setInterval(()=>{if(!document.hidden&&!loading&&!document.querySelector('.menu:not([hidden])'))refresh()},60000);

const comparison=byId('comparison');
const check=byId('check');
check.onclick=async()=>{
  check.disabled=true;
  comparison.hidden=false;
  comparison.dataset.state='';
  comparison.textContent='Instagram 최근 수신과 저장 기록을 대조하고 있습니다.';
  try {
    const response=await fetch(base+'/delivery-check',{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(22000)});
    const data=await response.json();
    if(!response.ok)throw {reason:data.error,status:response.status};
    const {incoming,stored,latestStored,outgoing,threads,limited,skipped,legacy}=data;
    const date=value=>stamp.format(new Date(value));
    const title=incoming
      ?'최근 수신 '+date(data.latestAt)+' · '+(latestStored?'저장 확인':'저장 여부 미확인')
      :'조회 범위에 대조할 수신이 없습니다.';
    const scope='최근 대화 최대 5개, 각 10건까지 확인합니다.';
    const counts=['대화 '+threads+'개',incoming?'수신 '+incoming+'건 중 저장 확인 '+stored+'건':'',
      outgoing?'병원 발신 '+outgoing+'건 제외':''].filter(Boolean).join(' · ');
    comparison.dataset.state=stored<incoming||skipped?'wait':'';
    comparison.replaceChildren(node('strong',title),
      node('p',counts),
      node('small',date(data.since)+' – '+date(data.checkedAt)+' (한국 시간)'),
      node('small',scope+(limited?' 전체 내역은 포함되지 않습니다.':'')+
        (legacy?' 기존 연결은 인증 시작 10분 후부터 대조합니다.':'')+
        (skipped?' 계정이나 방향이 불분명한 '+skipped+'건은 제외했습니다.':'')));
    if(stored<incoming)comparison.append(node('small','전달 지연이나 메시지 형식에 따라 일치하지 않을 수 있습니다. 잠시 후 다시 확인하거나 이전 대화 조회에서 원문을 확인하세요.'));
  } catch(err) {
    comparison.dataset.state='wait';
    const reason=err.status===401?'관리자 로그인이 필요합니다.':reasons[err.reason]||'잠시 후 다시 확인하세요.';
    comparison.textContent='저장 여부를 확인하지 못했습니다. '+reason;
  } finally {check.disabled=false}
};
byId('connect').onclick=async()=>{
  const version=serial;
  byId('connect').disabled=true;
  try{
    const r=await fetch(base+'/oauth/start',{method:'POST',headers:{'X-Clinic-Login':'start'},cache:'no-store'});
    const data=await r.json();
    if(!r.ok)throw {status:r.status,reason:data.error};
    if(version===serial && data.url.startsWith('https://www.facebook.com/dialog/oauth?')) location.assign(data.url);
  }catch(err){if(version===serial)notice(warn(err))}
  finally{byId('connect').disabled=false}
};
window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
const result=location.hash.match(/^#history=([a-z_]+)$/);
if(result)history.replaceState(null,'',location.pathname);
refresh();
