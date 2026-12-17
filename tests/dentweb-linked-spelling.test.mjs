import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { linkedSpelling as production } from '../lib/dentweb-linked-spelling.mjs';

const date='2030-03-15', time='10:30';
const booking={id:'1000000000000-demo', dentwebReservationId:10, name:'Test\u00e9 Example',
  phone:'01000001239', email:'test@example.org', date, time, confirmedSlot:{date,time},
  updatedAt:'2030-01-01', concerns:'Example', dentwebSyncStatus:'failed',
  dentwebSyncError:'Linked reservation identity does not match the verified patient.',
  dentwebSyncUpdatedAt:'2030-01-02'};
const note='Synthetic note';
const fields=[booking.id,10,booking.name,booking.phone,booking.email,date,time,null,date,time,
  booking.updatedAt,booking.concerns,null,note];
const key=createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const source=await readFile(new URL('../lib/dentweb-linked-spelling.mjs',import.meta.url),'utf8');
const fixture=source.replace(/const verifiedRevision = '[a-f0-9]{64}'/, "const verifiedRevision = '"+key+"'")
  .replace('./dentweb-job-identity.mjs',new URL('../lib/dentweb-job-identity.mjs',import.meta.url).href);
const {linkedSpelling,spellingRecoveryFilter}=await import('data:text/javascript;base64,'+Buffer.from(fixture).toString('base64'));
const request={note,failedAt:booking.dentwebSyncUpdatedAt};

test('spelling stays in the outgoing job for one independently matched record',()=>{
  assert.equal(production(booking,note),null);
  const original=structuredClone(booking);
  assert.deepEqual(linkedSpelling(booking,note),{name:'Teste Example',concerns:note});
  assert.deepEqual(booking,original);
  for (const [k,v] of Object.entries({id:'1000000000000-other',name:'Else',phone:'01022223333',
    email:'other@example.org',date:'2030-03-16',time:'10:45',confirmedSlot:null,source:'dentweb',
    durationMinutes:60,updatedAt:'2030-02-01',concerns:'new',dentwebReservationId:12,
    dentwebAction:'cancel',dentwebReschedule:{},sharedPhoneIdentity:{},cancelledAt:'2030-01-05'}))
    assert.equal(linkedSpelling({...booking,[k]:v},note),null,k);
  assert.equal(linkedSpelling(booking,note+'!'),null);
});
test('pending recovery must consume the same failure exactly once',()=>{
  const filter=spellingRecoveryFilter(booking,request);
  assert.equal(filter.dentwebReservationId,10);
  assert.equal(filter.dentwebSyncStatus,'failed');
  assert.equal(filter.dentwebSyncUpdatedAt,booking.dentwebSyncUpdatedAt);
  for(const status of ['pending','processing','completed'])
    assert.equal(spellingRecoveryFilter({...booking,dentwebSyncStatus:status},request),null);
  assert.equal(spellingRecoveryFilter(booking,{...request,failedAt:'other'}),null);
  assert.equal(spellingRecoveryFilter({...booking,dentwebSyncError:'timeout'},request),null);
  assert.equal(spellingRecoveryFilter(booking,null),null);
});
