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
  } else notice('수신 기록을 확인하지 못했습니다. 새로고침해 주세요.', 'error');
}
async function load(thread = '', cursor = '') {
  const path = base + (thread ? '/' + thread : '') + (cursor ? '?before=' + encodeURIComponent(cursor) : '');
  const r = await fetch(path, {cache:'no-store', credentials:'same-origin', signal:AbortSignal.timeout(14000)});
  if (!r.ok) throw {status:r.status};
  return r.json();
}
async function openThread(id, earlier = false) {
  const version = ++readId;
  selected = id;
  const pane = byId('detail'), box = byId('messages');
  if (!earlier) {
    for (const item of byId('threads').children) item.setAttribute('aria-pressed', String(item.dataset.id === id));
    byId('person').textContent = label(id);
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
    for (const row of data.items) {
      const article = document.createElement('article');
      article.append(node('time',stamp.format(new Date(row.at))),node('p',preview(row),'bubble'));
      box.prepend(article);
    }
    if (!box.childElementCount) box.append(node('p', '수신 기록이 없습니다.', 'empty'));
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
  const resume = selected;
  if (!more) {
    clearDetail();
    byId('threads').replaceChildren();
    byId('more').hidden = true;
    notice('수신 기록을 확인하고 있습니다.');
  }
  byId('refresh').disabled = byId('more').disabled = true;
  try {
    const data = await load('', more ? listPage : '');
    if (version !== generation) return;
    const list = byId('threads');
    if (!data.configured) notice('연결 준비 중 · 병원 전용 앱 설정이 완료되지 않았습니다.', 'wait');
    else if (!data.items.length && !more) notice('서버 설정 완료 · 첫 메시지 수신 전입니다. Meta 구독 상태는 별도 확인이 필요합니다.', 'wait');
    else notice('저장된 수신 기록입니다. 새 메시지를 확인하려면 새로고침하세요.');
    for (const row of data.items) {
      const btn = node('button', '', 'row');
      btn.dataset.id = row.thread;
      btn.setAttribute('aria-pressed', 'false');
      const top = node('span','','rowTop');
      top.append(node('strong', label(row.thread)), node('time', stamp.format(new Date(row.at))));
      btn.append(top,node('span',preview(row),'preview'),node('span','받은 메시지 ' + row.total + '개','note'));
      btn.addEventListener('click',()=>openThread(row.thread));
      list.append(btn);
    }
    if (!list.childElementCount) list.append(node('p','아직 받은 대화가 없습니다.','empty'));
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
window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
refresh();
