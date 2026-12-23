import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {PortraitStore} from '../lib/portrait-store.mjs';
import {factKey} from '../dist/portrait.mjs';
import {renderPortraitWorkspace} from '../dist/portrait-ui.mjs';
import {createAppServer} from '../server.mjs';

const offer={id:'offer',title:'按月活动',rulesVerified:true,requirements:[
  {field:'participated',value:'no',op:'eq',cycle:'month',evidence:'每月仅可参与一次'}]};
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const fixture=async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'portrait-layers-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let clock=new Date('2026-12-31T15:59:59Z');
  const filePath=path.join(dir,'portrait.json'),ledger=path.join(dir,'portrait.activities.json');
  const open=()=>new PortraitStore({filePath,now:()=>clock});
  return {dir,filePath,ledger,open,store:open(),advance:(ms=1000)=>{clock=new Date(+clock+ms);}};
};
const base={version:1,revision:5,legacyImported:true,profile:{regions:['江苏']},preferences:{wanted:'支付立减'},
  activities:[offer],drafts:[],facts:[],suppressed:{}};
function fact(field,value,id,extra={}){
  const f={id,field,value,status:'confirmed',confirmedAt:'2026-12-31T03:00:00Z',...extra};
  return {...f,key:factKey(f)};
}

test('v1 migration separates personal data, scoped answers, drafts and workflow state without duplicating on restart',async t=>{
  const {filePath,ledger,open}=await fixture(t);
  const facts=[fact('student','yes','id'),fact('schoolEmail','yes','resource'),fact('allowPaid','yes','pref'),
    fact('currentCity','南京','tmp'),fact('participated','yes','a',{period:'2026-12',activityId:'offer'})];
  const drafts=[{id:'draft',field:'firstPayment',platform:'应用',activityId:'offer',status:'pending',questionKey:'k'}];
  await fs.writeFile(filePath,JSON.stringify({...base,facts,drafts}));
  const s=await open().state();
  assert.equal(s.revision,5);assert.equal(s.profile.student,'yes');assert.equal(s.profile.currentCity,'南京');
  assert.equal(s.matches[0].status,'ineligible');assert.equal(s.memory.activityCount,1);
  const main=await read(filePath),side=await read(ledger);
  assert.deepEqual(main.facts.map(f=>f.layer),['identity','resource','preference','temporary']);
  assert.deepEqual(main.drafts,[]);assert.equal(main.activities,undefined);
  assert.equal(side.facts[0].layer,'activity');assert.equal(side.facts[0].validUntil,'2026-12-31');
  assert.equal(side.drafts[0].id,'draft');assert.equal(side.profile,undefined);
  assert.equal((await open().state()).facts.length,5);assert.deepEqual(await read(filePath),main);
});
test('monthly participation and location are purged at Shanghai midnight, long-term facts survive',async t=>{
  const {store,advance,open,filePath,ledger}=await fixture(t);
  await store.migrate({profile:{currentCity:'南京',student:'yes',maxMinutes:15,paymentApps:['微信']}});
  const s=await store.setActivities({activities:[offer]});
  const answered=await store.answer({key:s.interview.question.key,value:'yes'});
  assert.equal(answered.matches[0].status,'ineligible');
  const record=(await store.activityRecords()).rows[0];
  const changed=await store.updateFact({id:record.id,action:'renew',value:'no',validUntil:'2030-12-31'});
  assert.equal(changed.matches[0].status,'eligible');
  assert.equal((await read(ledger)).facts[0].validUntil,'2026-12-31');
  advance();await Promise.all([store.cleanup(),store.cleanup(),store.state()]);
  assert.deepEqual((await read(ledger)).facts,[]);
  assert(!JSON.stringify(await read(filePath)).includes('南京'));
  const jan=await open().state();
  assert.equal(jan.interview.question.period,'2027-01');assert.equal(jan.memory.activityCount,0);
  assert.equal(jan.profile.student,'yes');assert.equal(jan.profile.maxMinutes,15);assert.deepEqual(jan.profile.paymentApps,['微信']);
});
test('startup after offline period respects earlier activity deadline and preserves undated records',async t=>{
  const {store,advance,open,ledger}=await fixture(t);
  const data=await store.setActivities({activities:[{...offer,deadline:'2026-12-31'},
    {id:'new',title:'另一个活动',rulesVerified:true,requirements:[{field:'firstBinding',platform:'平台',value:'yes',evidence:'限首绑'}]}]});
  for(const q of data.questions)await store.answer({key:q.key,value:'yes'});
  await store.setActivities({activities:[]});advance(100*86400000);
  const live=open();assert.equal((await live.state()).memory.activityCount,1);
  assert.deepEqual((await read(ledger)).facts.map(r=>r.activityId),['new']);
  assert.equal((await live.activityRecords()).rows[0].field,'firstBinding');
});
test('expired memberships leave matching immediately, deleted facts and drafts are physically compacted',async t=>{
  const {store,advance,filePath}=await fixture(t);
  const s=await store.migrate({profile:{student:'yes',platformAccounts:[{platform:'平台',membershipStatus:'active',expiresAt:'2026-12-31'}]}});
  await store.updateFact({id:s.facts.find(f=>f.field==='student').id,action:'delete'});
  await store.saveDrafts({text:'是开发者'},{facts:[{field:'developer',value:'yes',evidence:'是开发者'}]});
  advance();
  assert.equal((await store.state()).profile.platformAccounts[0].membershipStatus,'unknown');
  assert.equal((await read(filePath)).facts.length,2);
  advance(31*86400000);await store.cleanup();
  const core=await read(filePath);assert.deepEqual(core.facts,[]);assert.deepEqual(core.drafts,[]);
  assert(!JSON.stringify(core.profile).includes('student'));
});
test('a staged ledger is recoverable; a missing or damaged companion never resets data',async t=>{
  const {store,filePath,ledger,open}=await fixture(t);
  await store.migrate({profile:{student:'yes'}});
  const initial=await fs.readFile(filePath,'utf8');
  await fs.rename(ledger,ledger+'.next');
  assert.equal((await open().state()).profile.student,'yes');
  await fs.writeFile(ledger,'broken');
  await assert.rejects(open().state(),{code:'PORTRAIT_READ'});
  assert.equal(await fs.readFile(ledger,'utf8'),'broken');
  await fs.unlink(ledger);await assert.rejects(open().state(),{code:'PORTRAIT_READ'});
  assert.equal(await fs.readFile(filePath,'utf8'),initial);
});
test('an interrupted write before commit keeps the previous two files usable',async t=>{
  const {store,open,filePath,ledger}=await fixture(t);
  await store.migrate({profile:{student:'yes'}});
  const bytes=await fs.readFile(filePath,'utf8');
  await fs.mkdir(ledger+'.next');
  await assert.rejects(store.setActivities({activities:[offer]}));
  assert.equal((await store.state()).matches.length,0);
  assert.equal(await fs.readFile(filePath,'utf8'),bytes);
  assert.equal((await open().state()).profile.student,'yes');
});
test('1000 old activity answers stay out of the profile payload; a separate page supports undo and edit',async t=>{
  const {store,filePath}=await fixture(t);
  const facts=Array.from({length:1000},(_,i)=>fact('participated','yes','r'+i,{activityId:'old-'+i}));
  facts.push(fact('student','yes','student'));
  await fs.writeFile(filePath,JSON.stringify({...base,facts}));
  const server=createAppServer({portrait:store});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/portrait/';
  const get=async action=>(await fetch(url+action)).json();
  const s=await get('state');assert.equal(s.facts.length,1);assert.equal(s.memory.activityCount,1000);
  assert.equal(JSON.stringify(s).includes('old-999'),false);
  assert.equal((await fs.stat(filePath)).size<2000,true);
  const p=await get('activity-records?offset=20');assert.equal(p.rows.length,20);assert.equal(p.total,1000);
  assert.equal((await fetch(url+'activity-records?offset=-1')).status,400);
  const html=renderPortraitWorkspace({tab:'activity',data:s,activityPage:p},{});
  assert.match(html,/上一页/);assert.match(html,/下一页/);assert.match(html,/修改/);
  const row=p.rows[0];
  await store.updateFact({id:row.id,action:'delete'});
  assert.equal((await store.activityRecords(20)).rows[0].status,'deleted');
  await store.updateFact({id:row.id,action:'restore'});
  assert.equal((await store.activityRecords(20)).rows[0].status,'confirmed');
});
test('record view excludes activity answers from the identity count while matching still uses them',async t=>{
  const {store}=await fixture(t);
  await store.migrate({profile:{student:'yes',paymentApps:['微信'],allowPaid:'yes',currentCity:'南京'}});
  const s=await store.setActivities({activities:[offer]});
  const result=await store.answer({key:s.interview.question.key,value:'no'});
  const html=renderPortraitWorkspace({tab:'overview',data:result},{});
  for(const label of ['基础身份','个人资源','兴趣与偏好','临时状态','活动记录','4 项已确认'])assert(html.includes(label));
  assert.equal(result.matches[0].status,'eligible');
  assert(!renderPortraitWorkspace({tab:'records',data:result},{}).includes('按月活动'));
});
