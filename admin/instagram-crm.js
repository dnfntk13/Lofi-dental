'use strict';
const byId = id => document.getElementById(id);
const base = '/api/admin/instagram-crm';
const stamp = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const types = {image:'사진', video:'동영상', audio:'음성', file:'파일', reel:'릴스', share:'공유', story_mention:'스토리 언급'};
const label = key => '대화 ' + key.slice(0, 8).toUpperCase();
const preview = row => [row.body, ...row.types.map(t => '[' + (types[t] || '첨부') + ']')].filter(Boolean).join('\n');
const node = (tag, value, cls) => {
  const el = document.createElement(tag);
  el.textContent = value;
  if (cls) el.className = cls;
  return el;
};
let selected = '', listPage, detailPage, generation = 0, readId = 0;
let remote = false;
const localExplain=byId('explain').textContent;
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
const describe=row=>row.username?'@'+row.username:label(row.key||row.thread);
function historyNote(data){
  notice('Meta에서 직접 조회한 대화입니다. 한국 시간 기준입니다.'+
    (data.skipped?' 계정과 방향이 불분명한 항목은 제외했습니다.':'')+
    (data.limited?' 다음 페이지를 확인할 수 없습니다.':''),data.skipped||data.limited?'wait':'');
}
function notice(message, state = '') {
  byId('status').dataset.state = state;
  byId('status').textContent = message;
}
function clearDetail() {
  selected = '';
  readId++;
  byId('inbox').classList.remove('selected');
  byId('person').textContent = '대화 상세';
  byId('messages').replaceChildren(node('p', '목록에서 대화를 선택하세요.', 'empty'));
  byId('older').hidden = true;
}
function failed(err) {
  if (err.status === 401) {
    generation++;
    clearDetail();
    byId('threads').replaceChildren();
    byId('more').hidden = true;
    byId('refresh').disabled = false;
    notice('관리자 로그인이 필요합니다. 페이지를 다시 열어 주세요.', 'error');
  } else if(remote){
    if(['login_required','permission_denied','wrong_account','wrong_business','wrong_app'].includes(err.reason)){
      byId('connect').hidden=false;
      clearDetail();
      byId('threads').replaceChildren();
      byId('more').hidden=true;
    }
    notice(reasons[err.reason]||reasons.provider_error,err.reason==='login_required'?'wait':'error');
  } else notice('수신 기록을 확인하지 못했습니다. 새로고침해 주세요.', 'error');
}
async function load(thread = '', cursor = '') {
  const path = remote ? base+'/history' : base + (thread ? '/' + thread : '') + (cursor ? '?before=' + encodeURIComponent(cursor) : '');
  const headers={};
  if(remote && thread) headers['X-Clinic-Thread']=thread;
  if(remote && cursor) headers['X-Clinic-Page']=cursor;
  const r = await fetch(path, {headers,cache:'no-store', credentials:'same-origin', signal:AbortSignal.timeout(16000)});
  if (!r.ok) throw {status:r.status,reason:(await r.json().catch(()=>({}))).error};
  return r.json();
}
async function openThread(id, earlier = false, name = label(id)) {
  const version = ++readId;
  selected = id;
  const pane = byId('detail'), box = byId('messages');
  if (!earlier) {
    for (const item of byId('threads').children) item.setAttribute('aria-pressed', String(item.dataset.id === id));
    byId('person').textContent = name;
    byId('inbox').classList.add('selected');
    byId('person').focus();
    byId('older').hidden = true;
    box.replaceChildren(node('p','메시지를 불러오는 중입니다.', 'empty'));
  }
  byId('older').disabled = true;
  try {
    const data = await load(id, earlier ? detailPage : '');
    if (version !== readId) return;
    const oldHeight = pane.scrollHeight, oldTop = pane.scrollTop;
    if (!earlier) box.replaceChildren();
    box.querySelector('.empty')?.remove();
    if(remote)historyNote(data);
    const known=new Set(Array.from(box.children,x=>x.dataset.key));
    for (const row of data.items) {
      if(row.key && known.has(row.key))continue;
      const article = document.createElement('article');
      if(row.key)article.dataset.key=row.key;
      const out=row.direction==='out';
      if(out)article.className='out';
      const when=(remote?(out?'병원 발신 · ':'병원 수신 · '):'')+stamp.format(new Date(row.at));
      article.append(node('time',when),node('p',preview(row)||'본문이 제공되지 않은 메시지','bubble'));
      box.prepend(article);
    }
    if (!box.childElementCount) box.append(node('p',remote?'이 페이지에 표시할 메시지가 없습니다.':'수신 기록이 없습니다.', 'empty'));
    detailPage = data.next;
    byId('older').hidden = !detailPage;
    pane.scrollTop = earlier ? oldTop + pane.scrollHeight - oldHeight : pane.scrollHeight;
  } catch (err) {
    if (version !== readId) return;
    if (!earlier) box.replaceChildren();
    failed(err);
  } finally { if (version === readId) byId('older').disabled = false; }
}
async function refresh(more = false) {
  const version = ++generation;
  const resume = remote?'':selected;
  if (!more) {
    clearDetail();
    byId('threads').replaceChildren();
    byId('more').hidden = true;
    byId('connect').hidden=true;
    notice(remote?'Meta에서 이전 대화를 조회하고 있습니다.':'수신 기록을 확인하고 있습니다.');
  }
  byId('refresh').disabled = byId('more').disabled = true;
  try {
    const data = await load('', more ? listPage : '');
    if (version !== generation) return;
    const list = byId('threads');
    if(remote)historyNote(data);
    else if (!data.configured) notice('연결 준비 중 · 병원 전용 앱 설정이 완료되지 않았습니다.', 'wait');
    else if (!data.items.length && !more) notice('저장된 수신 메시지가 없습니다. 최신 활동과 병원 발신은 ‘이전 대화 조회’에서 확인하세요.');
    else notice('저장된 수신 기록입니다. 새 메시지를 확인하려면 새로고침하세요.');
    list.querySelector('.empty')?.remove();
    const known=new Set(Array.from(list.children,x=>x.dataset.key));
    for (const row of data.items) {
      if(row.key && known.has(row.key))continue;
      const btn = node('button', '', 'row');
      if(row.key)btn.dataset.key=row.key;
      btn.dataset.id = row.thread;
      btn.setAttribute('aria-pressed', 'false');
      const top = node('span','','rowTop');
      top.append(node('strong', describe(row)), node('time', stamp.format(new Date(row.at))));
      btn.append(top);
      if(!remote)btn.append(node('span',preview(row),'preview'),node('span','받은 메시지 ' + row.total + '개','note'));
      btn.addEventListener('click',()=>openThread(row.thread,false,describe(row)));
      list.append(btn);
    }
    if (!list.childElementCount) {
      const empty=node('div',remote?'Meta가 이 페이지에 제공한 대화가 없습니다.':'최근 대화를 찾으시나요?', 'empty');
      if(!remote){
        const go=node('button','Instagram 최근 활동 보기 →');
        go.onclick=()=>{byId('history').focus();mode(true)};
        empty.append(go);
      }
      list.append(empty);
    }
    listPage = data.next;
    byId('more').hidden = !listPage;
    if (!more && resume && data.items.some(x=>x.thread===resume)) openThread(resume);
  } catch (err) { if (version === generation) failed(err); }
  finally { if (version === generation) byId('refresh').disabled = byId('more').disabled = false; }
}
byId('back').onclick = () => {
  const current = document.querySelector('.row[aria-pressed="true"]');
  clearDetail();
  current?.setAttribute('aria-pressed','false');
  (current || byId('listTitle')).focus();
};
byId('more').onclick = () => refresh(true);
byId('older').onclick = () => openThread(selected, true);
byId('refresh').onclick = () => refresh();
function mode(isHistory,reason){
  remote=isHistory;
  byId('local').setAttribute('aria-pressed',String(!remote));
  byId('history').setAttribute('aria-pressed',String(remote));
  byId('listTitle').textContent=remote?'Instagram 대화':'받은 대화';
  byId('order').textContent=remote?'최근 활동순':'최근 수신순';
  byId('zone').textContent=remote?'조회 전용 · 한국 시간':'수신 전용 · 한국 시간';
  byId('explain').textContent=remote?'Meta가 제공하는 범위만 표시합니다. 이전 대화 본문은 병원 DB에 복사하지 않으며 미답 처리나 자동 발신에 사용하지 않습니다.':localExplain;
  if(reason && Object.hasOwn(reasons,reason)){
    byId('connect').hidden=false;
    notice(reasons[reason],'error');
  } else refresh();
}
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
byId('local').onclick=()=>mode(false);
byId('history').onclick=()=>mode(true);
byId('connect').onclick=async()=>{
  const version=generation;
  byId('connect').disabled=true;
  try{
    const r=await fetch(base+'/oauth/start',{method:'POST',headers:{'X-Clinic-Login':'start'},cache:'no-store'});
    const data=await r.json();
    if(!r.ok)throw {status:r.status,reason:data.error};
    if(version===generation && remote && data.url.startsWith('https://www.facebook.com/dialog/oauth?')) location.assign(data.url);
  }catch(err){if(version===generation)failed(err)}
  finally{byId('connect').disabled=false}
};
window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
const result=location.hash.match(/^#history=([a-z_]+)$/);
if(result)history.replaceState(null,'',location.pathname);
mode(!!result,result?.[1]);
