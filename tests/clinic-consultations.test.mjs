import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {indexConsultations,consultPage,clinicConsultations,conversationState} from '../lib/clinic-consultations.mjs';
import {originalPage,originalMailbox,allMail} from '../lib/clinic-original-mail.mjs';
const email='demo@example.com', receivedAt='2026-12-20T03:00:00Z',sentAt='2026-12-20T03:01:00Z';
const incoming={type:'customer-reply',channel:'web',content:'Clinic test',receivedAt};
const reply={type:'admin-reply',channel:'web',content:'Response',sentAt,deliveryStatus:'sent'};
const index=(messages,records=[])=>indexConsultations([{email,messages}],records,m=>m.channel);
test('no legacy cap, search earlier messages, separate channel and exclude Instagram',()=>{
  const threads=Array.from({length:1050},(_,i)=>({email:i+'@chat.lofi.internal',messages:[{...incoming,content:'Archived '+i},reply]}));
  threads.push({email,messages:[incoming,{...reply,channel:'email'},{...incoming,channel:'instagram'}]});
  const all=indexConsultations(threads,[],m=>m.channel);
  assert.equal(all.rows.length,1052);
  assert.equal(consultPage(all,{channel:'web',offset:1040}).items.length,11);
  const one=consultPage(all,{channel:'web',query:'archived 1049'}).items[0];
  assert.equal(one.status,'answered');
  assert.equal(consultPage(all,{channel:'email',id:one.id}),null);
  assert.equal(consultPage(all,{channel:'web',filter:'unanswered'}).total,1);
  assert.equal(consultPage(all,{channel:'email'}).items[0].status,'outbound');
});
test('delivery evidence, ordering and unconfirmed states',()=>{
  for(const [m,status] of [[{deliveryStatus:'unknown'},'unknown'],[{deliveryStatus:'failed'},'failed'],
    [{type:'auto-reply'},'unanswered'],[{sentAt:receivedAt},'unknown'],[{sentAt:''},'unknown'],[{},'answered']]){
    assert.equal(index([incoming,{...reply,...m}]).rows[0].status,status);
  }
  const a={...incoming,channel:'email',subject:'Test',messageId:'one'};
  const b={...reply,channel:'email',subject:'Re: Test',mailbox:'Sent',deliveryStatus:undefined};
  assert.equal(index([a,a,b]).rows[0].count,2);
  assert.equal(index([a,b]).rows[0].status,'answered');
  assert.equal(index([a,{...b,subject:'Other'}]).rows[0].status,'unknown');
  assert.equal(conversationState([], 'web'),'unknown');
});
test('web reservations and missing transcripts are not fabricated messages',()=>{
  const r={id:'1',email,createdAt:receivedAt,measurement:{event:'booking_request'}};
  const booking={type:'reservation',id:'1',receivedAt};
  assert.equal(index([booking,booking],[r]).rows[0].count,1);
  assert.equal(index([],[r]).rows[0].status,'booking');
  assert.equal(index([],[{...r,source:'consult-chat'}]).rows[0].status,'unknown');
  assert.equal(index([{type:'reservation',source:'schedule',id:'2'}]).rows.length,0);
});
test('authentication, methods, query validation, no-store',async()=>{
  let loads=0;
  const handler=clinicConsultations({loadIndex:async()=>{loads++;return index([incoming])},challenge:r=>r.writeHead(401)});
  for(const [admin,method,q,status] of [[false,'GET','web',401],[true,'POST','web',405],[true,'GET','wrong',400],[true,'GET','web&offset=-1',400],[true,'GET','web',200]]){
    const res={writeHead(n,h){this.n=n;this.h=h},end(x){this.x=x}};
    await handler({method,headers:{}},res,new URL('https://example.com/api/admin/consultations?channel='+q),admin);
    assert.equal(res.n,status);
    if(status===200)assert.match(res.h['Cache-Control'],/no-store/);
  }
  assert.equal(loads,1);
});
test('Gmail read-only, archived/read messages, exact thread identity, no draft or Seen write',async()=>{
  const id='1781234567891234567';
  const boxes={'[Gmail]':{delimiter:'/',children:{Archive:{attribs:['\\All']}}}};
  assert.equal(allMail(boxes),'[Gmail]/Archive');
  const client={serverSupports:()=>true,getBoxes:cb=>cb(null,boxes),
    openBox(folder,readOnly,cb){assert.equal(readOnly,true);cb(null,{})},
    search(criteria,cb){assert.ok(criteria.includes('UNDRAFT'));assert.ok(!criteria.includes('UNSEEN'));cb(null,[1,2])},
    fetch(ids,options){
      assert.equal(options.markSeen,false);
      const emitter=new EventEmitter();
      queueMicrotask(()=>{
        for(const uid of ids){
          const msg=new EventEmitter();
          emitter.emit('message',msg);
          msg.emit('attributes',{uid,'x-gm-thrid':id,'x-gm-labels':uid===2?['\\Sent']:[],size:90,
            envelope:{subject:'Test',from:[{mailbox:'demo',host:'example.com'}]},flags:['\\Seen'],date:new Date(uid===1?receivedAt:sentAt)});
          if(options.bodies==='')msg.emit('body',Readable.from([Buffer.from('Subject: Test\r\n\r\nhello')]));
        }
        emitter.emit('end');
      });
      return emitter;
    }};
  const list=await originalPage(client,{});
  assert.equal(list.items.length,1);
  assert.equal(list.total,2);
  for(const [filter,expression] of [['in','-in:sent'],['out','in:sent']]) {
    const fake={...client,search(c,cb){
      assert.deepEqual(c.at(-1),['X-GM-RAW',expression+' newer_than:7d']);
      cb(null,[]);
    }};
    await originalPage(fake,{filter,query:'newer_than:7d'});
  }
  const data=await originalPage(client,{id});
  assert.equal(data.status,'answered');
  assert.deepEqual(data.messages.map(m=>m.direction),['in','out']);
  assert.equal(data.messages[0].text,'hello');
  await assert.rejects(originalPage(client,{id:'123'}),/incomplete/);
  await assert.rejects(originalMailbox({user:'different',connect:()=>assert.fail()})({}),/unconfigured/);
});
