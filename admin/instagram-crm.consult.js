'use strict';
(() => {
  const get=id=>document.getElementById('consult'+id);
  const create=(tag,text,cls='')=>{
    const el=document.createElement(tag);
    el.textContent=text;
    el.className=cls;
    return el;
  };
  const sources={
    web:['웹 문의','홈페이지 채팅과 웹 예약 요청 · 사진은 기존 대화창에서 확인하세요.'],
    email:['이메일','병원 서버 저장본 · 등록된 주소 위주로 수집합니다. 이미 읽은 메일과 새 주소는 Gmail 원메일에서도 확인하세요.'],
    gmail:['Gmail 원메일','lofidentalcs@lofiesthetic.com · 읽은 메일과 보관 메일 포함 · 임시보관함, 스팸, 휴지통 제외. 저장본과 겹칠 수 있습니다.']
  };
  const labels={unanswered:'미답',answered:'기답',unknown:'확인 필요',auto:'자동 안내',booking:'예약 요청',
    failed:'발신 실패',outbound:'발신',candidate:'미답 후보',check:'대화 확인',in:'수신',out:'발신'};
  const dirs={in:'수신',out:'발신',auto:'자동 안내',booking:'예약 요청',unknown:'확인 필요'};
  const errors={mailbox_unconfigured:'병원 Gmail 연결 설정을 확인해 주세요.',mailbox_folder:'Gmail 전체보관함을 확인할 수 없습니다.',
    mailbox_auth:'Gmail 계정 인증 실패 · 원메일 확인이 필요합니다.',mailbox_tls:'Gmail 보안 연결을 확인할 수 없습니다.',
    mailbox_connect:'Gmail 연결 실패',mailbox_getBoxes:'메일함 목록 조회 실패',mailbox_openBox:'전체보관함 접근 실패',
    mailbox_search:'Gmail 검색 실패',mailbox_fetch:'메일 수신 실패',mailbox_parse:'원메일 형식을 확인할 수 없습니다.',
    mailbox_busy:'다른 메일 조회가 진행 중입니다.',mailbox_timeout:'Gmail 조회 시간이 지났습니다.',
    mailbox_incomplete:'Gmail 조회가 완료되지 않았습니다.',auth:'관리자 로그인이 필요합니다.'};
  const format=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',year:'2-digit',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const date=value=>value?format.format(new Date(value)):'시각 미확인';
  let channel='instagram',revision=0,selection=0,selected='',query='',filter='',cursor=null,loading=false;
  const loaded=new Map(), searches=new Map();
  const active=()=>channel!=='instagram';
  async function request({offset=0,id='',fresh=false}={}) {
    const params=new URLSearchParams({channel,offset,id,filter:id?'':filter});
    if (fresh) params.set('fresh','1');
    const r=await fetch('/api/admin/consultations?'+params,{cache:'no-store',
      headers:{'X-Clinic-Search':id?'':encodeURIComponent(query)},signal:AbortSignal.timeout(30000)});
    if (r.status===401) throw Error('auth');
    const data=await r.json();
    if (!r.ok) throw Error(data.error);
    return data;
  }
  const error=e=>errors[e.message]||'조회하지 못했습니다. 새로고침 후 다시 확인하세요.';
  function resetChat(){
    selection++;selected='';
    get('Open').hidden=true;get('Open').removeAttribute('href');
    get('Grid').classList.remove('selected');
    get('Person').textContent='대화 상세';
    get('Detail').replaceChildren(create('p','목록에서 대화를 선택하세요.','empty'));
    for (const button of loaded.values()) button.setAttribute('aria-pressed','false');
  }
  function renderRow(t) {
    if (loaded.has(t.id)) return;
    const button=create('button','','row');
    button.type='button';button.setAttribute('aria-pressed','false');
    const copy=create('span','','copy'),top=create('span','','rowTop');
    const name=t.name||t.email;
    top.append(create('strong',name),create('time',date(t.at)));
    const badge=['failed','unknown','candidate'].includes(t.status)?'uncertain':t.status==='unanswered'?'dot':'badge';
    copy.append(top,create('span',(dirs[t.direction]||'')+' · '+t.preview,'preview'),create('span',labels[t.status],badge));
    if (t.unread) copy.append(create('span',' · 안 읽음','note'));
    if (t.email && t.email!==name && !t.email.endsWith('.lofi.internal')) copy.append(create('span',' '+t.email,'note'));
    button.append(copy);button.onclick=()=>open(t.id);
    loaded.set(t.id,button);get('Rows').append(button);
  }
  async function list(more=false,fresh=false) {
    if (!active() || (more&&(loading||cursor===null))) return;
    const rev=++revision;
    loading=true;
    if (!more) {
      resetChat();loaded.clear();get('Rows').replaceChildren();cursor=null;
      get('Rows').parentElement.scrollTop=0;
    }
    get('More').hidden=true;
    get('Status').textContent='확인 중…';
    try {
      const data=await request({offset:more?cursor:0,fresh});
      if (rev!==revision||data.channel!==channel) return;
      for (const t of data.items) renderRow(t);
      cursor=data.next;
      const status=channel==='gmail'? '메일 '+data.total+'건 · 같은 대화는 한 번 표시합니다. 기답 여부는 대화를 열어 확인하세요.'
        :'대화 '+data.total+'개 · 최근 활동순';
      get('Status').textContent=status+' · '+date(data.checkedAt)+' 확인';
      if (!loaded.size) get('Rows').append(create('p','해당 조건의 내역이 없습니다.','empty'));
    } catch(e) {
      if (rev===revision) get('Status').textContent=error(e);
    } finally {
      if (rev===revision) {loading=false;get('More').hidden=cursor===null}
    }
  }
  function renderMessage(m) {
    const article=create('article','',m.direction==='out'||m.direction==='auto'?'out':'');
    const delivery={failed:'발신 실패',unknown:'발신 미확인',sent:'발신 확인'}[m.state];
    article.append(create('time',[dirs[m.direction],delivery,date(m.at),m.slot].filter(Boolean).join(' · ')));
    if (m.subject) article.append(create('strong',m.subject));
    if (m.email) article.append(create('p',m.email,'note'));
    if (m.text) article.append(create('p',m.text,'bubble'));
    if (m.files) article.append(create('p','첨부 '+m.files+'개 · 기존 대화에서 확인','note'));
    if (m.limited || channel==='email' && m.text.length>=4000) article.append(create('p','전문과 첨부는 Gmail에서 확인하세요.','note'));
    if (!m.text&&!m.files&&!m.limited&&!m.slot) article.append(create('p','본문 미확인','note'));
    return article;
  }
  async function open(id,offset=0){
    const serial=++selection,detail=get('Detail'),link=get('Open');
    selected=id;
    if (!offset) {
      for (const [key,button] of loaded) button.setAttribute('aria-pressed',String(key===id));
      get('Grid').classList.add('selected');
      link.hidden=true;link.removeAttribute('href');
      get('Person').textContent='대화 확인 중…';
      detail.replaceChildren();get('Person').focus({preventScroll:true});
    }
    const progress=create('p','불러오는 중…','empty');detail.prepend(progress);
    try {
      const data=await request({id,offset});
      if (serial!==selection||data.channel!==channel||id!==data.id) return;
      progress.remove();
      const oldHeight=detail.scrollHeight;
      const fragment=document.createDocumentFragment();
      if (data.next!=null) {
        const more=create('button','이전 메일 보기','consultOlder');
        more.onclick=()=>{more.remove();open(id,data.next)};
        fragment.append(more);
      }
      if (!offset) {
        get('Person').textContent=(data.name||data.email||'대화')+' · '+labels[data.status];
        if (channel==='gmail') {
          link.href='https://mail.google.com/mail/u/?authuser=lofidentalcs%40lofiesthetic.com#all/'+BigInt(id).toString(16);
          link.textContent='Gmail에서 열기 ↗';link.hidden=false;
        } else if (data.canReply) {
          link.href='/admin/patients#consult='+channel+'-'+id;
          link.textContent='기존 답장창 열기 ↗';link.hidden=false;
        } else if (data.status==='booking') {
          link.href='/admin/calendar';link.textContent='예약표 열기 ↗';link.hidden=false;
        }
        if (data.email&&!data.email.endsWith('.lofi.internal')) fragment.append(create('p',data.email,'note'));
        if (['unknown','failed'].includes(data.status)) fragment.append(create('p','기존 발신과 원문을 먼저 확인하세요.','uncertain'));
      }
      for (const m of data.messages) fragment.append(renderMessage(m));
      detail.prepend(fragment);
      detail.scrollTop=offset?detail.scrollHeight-oldHeight:detail.scrollHeight;
    } catch(e) {
      if (serial!==selection) return;
      if (!offset) get('Person').textContent='상세 미확인';
      progress.textContent=error(e);
    }
  }
  function switchChannel(next) {
    if(next===channel)return;
    searches.set(channel,[get('Query').value,get('Filter').value]);
    channel=next;revision++;resetChat();
    document.getElementById('igPane').hidden=active();
    get('Pane').hidden=!active();
    for (const b of document.querySelectorAll('[data-source]')) b.setAttribute('aria-pressed',String(b.dataset.source===next));
    if (!active()) return;
    const gmail=next==='gmail';
    [query,filter]=searches.get(next)||['',''];
    get('Title').textContent=sources[next][0];get('Scope').textContent=sources[next][1];
    get('Query').value=query;
    get('Query').placeholder=gmail?'Gmail에서 검색':'이름, 주소, 제목, 내용 검색';
    const filters=gmail?['in','out']:['unanswered','answered','unknown','failed','outbound',next==='web'?'booking':'auto'];
    get('Filter').replaceChildren(new Option('전체',''),...filters.map(x=>new Option(labels[x],x)));
    get('Filter').value=filter;
    list();
  }
  for (const b of document.querySelectorAll('[data-source]')) b.onclick=()=>switchChannel(b.dataset.source);
  get('Back').onclick=()=>{const old=loaded.get(selected);resetChat();old?.focus()};
  get('More').onclick=()=>list(true);
  get('Refresh').onclick=()=>list(false,true);
  // Only refresh a visible, idle first page. Preserve selections, searches and drafts.
  const onReturn=()=>{
    if (active() && channel!=='gmail' && !document.hidden && !loading && !selected &&
        loaded.size<=40 && get('Rows').parentElement.scrollTop===0 &&
        get('Query').value.trim()===query) list(false,true);
  };
  window.addEventListener('focus',onReturn);
  get('Search').onsubmit=e=>{e.preventDefault();query=get('Query').value.trim();list()};
  get('Filter').onchange=()=>{filter=get('Filter').value;query=get('Query').value.trim();list()};
})();
