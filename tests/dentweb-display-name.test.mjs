import test from 'node:test';
import assert from 'node:assert/strict';
import {dentwebDisplayName, dentwebDisplayJob} from '../lib/dentweb-display-name.mjs';
import {prepareDentwebIdentity} from '../lib/dentweb-job-identity.mjs';

const input = {id:'1900000000000-demo', action:'upsert', name:'Ánna Example',
  date:'2030-01-07', time:'11:00', confirmedSlot:{date:'2030-01-07',time:'11:00'},
  phone:'+12025550123', email:'demo@example.test', concerns:'Résumé – 검진'};

test('Latin accent projection is idempotent and preserves other scripts and punctuation',()=>{
  for (const [source,expected] of [
    ['Zoë García-Pérez','Zoe Garcia-Perez'],['İğde Šárka Žůžo','Igde Sarka Zuzo'],
    ["Đặng Thị Quyên O’Brién","Đang Thi Quyen O’Brien"],['Müller Ångström François','Muller Angstrom Francois'],
    ['한글 Chloé Καλή مُنى が','한글 Chloe Καλή مُنى が'],['Łódź Søren Æsir ß','Łodz Søren Æsir ß'],
    ['E\u0301le\u0300ne','Elene'],['A\u0306\u0301','A']]) {
    assert.equal(dentwebDisplayName(source),expected);
    assert.equal(dentwebDisplayName(expected),expected);
  }
});

test('Latin base letters with combining accents agree in composed and decomposed names',()=>{
  for(let cp=0xc0;cp<=0x1eff;cp++){
    const letter=String.fromCodePoint(cp), split=letter.normalize('NFD');
    if (!/^\p{Script=Latin}$/u.test(letter) || !/^[A-Za-z]\p{M}+$/u.test(split)) continue;
    assert.equal(dentwebDisplayName(letter),split[0]);
    assert.equal(dentwebDisplayName(split),split[0]);
  }
});

test('project the outgoing name only, retaining IDs, contacts, notes and schedule',()=>{
  for(const fields of [{}, {dentwebReservationId:17,action:'cancel'}, {phone:''},
    {email:'',phone:'',verifiedMessagingContact:{channel:'instagram',account:'démo'}}]){
    const job=Object.freeze({...input,...fields});
    const projected=dentwebDisplayJob(job);
    assert.deepEqual(projected,{...job,name:'Anna Example'});
    const before=prepareDentwebIdentity(job),after=prepareDentwebIdentity(projected);
    assert.equal(before.identityMarker,after.identityMarker);
    assert.equal(after.provisional,false);
  }
});

test('provisional, imported, guest, unverified and native-proof operations are left intact',()=>{
  for(const fields of [{name:'demo@example.test'},{name:''},{source:'dentweb'},
    {phone:'',email:''},{confirmedSlot:null},{action:'linked-reschedule'},{action:'reservation-operation'}]){
    const job={...input,...fields};
    assert.equal(dentwebDisplayJob(job),job);
  }
  const pending={...input,phone:'',confirmedSlot:null};
  assert.throws(()=>prepareDentwebIdentity(dentwebDisplayJob(pending)),/SCHEDULE_UNCONFIRMED/);
  const a=prepareDentwebIdentity(dentwebDisplayJob({...input,phone:''}));
  const b=prepareDentwebIdentity(dentwebDisplayJob({...input,phone:'',id:'1900000000001-demo',name:'Anna Example'}));
  assert.equal(a.name,b.name);
  assert.notEqual(a.identityMarker,b.identityMarker);
});
