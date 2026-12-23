import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {PortraitStore,validatePortraitDrafts} from '../lib/portrait-store.mjs';
import {evaluatePortraitActivity,factKey,activityFromAnalysis} from '../dist/portrait.mjs';
import {renderPortraitWorkspace} from '../dist/portrait-ui.mjs';
import {createAppServer} from '../server.mjs';

async function setup(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'portrait-test-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));let now=new Date('2026-12-04T03:00:00Z');return {filePath:path.join(dir,'portrait.json'),store:new PortraitStore({filePath:path.join(dir,'portrait.json'),now:()=>now}),advance:days=>{now=new Date(+now+days*86400000);}};}
const condition=(field,value,extra={})=>({field,value,op:'eq',label:field,evidence:field,...extra});
const activity=(id='offer',requirements=[condition('student','yes'),condition('schoolEmail','yes')])=>({id,title:'测试条件（仅测试数据）',rulesVerified:true,requirements});

test('progressive profile: a missing condition produces one question; a yes answer persists and recomputes all related activities',async t=>{
  const {store,filePath}=await setup(t);await store.migrate({profile:{student:'yes'}});let state=await store.setActivities({activities:[activity('a'),activity('b')]});
  assert.equal(state.questions.length,1);assert.equal(state.questions[0].activities.length,2);assert.equal(state.matches[0].status,'needs_info');
  state=await store.answer({revision:state.revision,key:state.questions[0].key,value:'yes'});
  assert.equal(state.questions.length,0);assert(state.matches.every(m=>m.status==='eligible'));assert.equal(state.profile.schoolEmail,'yes');
  const reloaded=await new PortraitStore({filePath}).state();assert.equal(reloaded.profile.schoolEmail,'yes');assert.equal(reloaded.facts.find(f=>f.field==='schoolEmail').source.kind,'answer');
});
test('an explicit no is remembered; four of five requirements cannot override a hard failure',async t=>{
  const {store}=await setup(t);await store.migrate({profile:{student:'yes',developer:'yes',schoolEmail:'yes',allowPaid:'yes'}});
  let state=await store.setActivities({activities:[activity('a',['student','developer','schoolEmail','allowPaid','educationVerification'].map(f=>condition(f,'yes')))]});
  state=await store.answer({key:state.questions[0].key,value:'no'});assert.equal(state.matches[0].matched.length,4);assert.equal(state.matches[0].status,'ineligible');assert.equal(state.profile.educationVerification,'no');assert.equal(state.questions.length,0);
});
test('bank-card follow-up does not guess credit from a bank name, and a debit answer blocks a credit-only offer',async t=>{
  const {store}=await setup(t);await store.migrate({profile:{banks:['cmb']}});
  let state=await store.setActivities({activities:[activity('card',[condition('bank','cmb',{op:'includes'}),condition('cardType','credit',{bank:'cmb'})])]});
  assert.equal(state.questions[0].field,'cardType');state=await store.answer({key:state.questions[0].key,value:'debit'});assert.equal(state.matches[0].status,'ineligible');assert.equal(state.profile.cardTypes.cmb,'debit');
});
test('unknown and skipped answers do not create negative facts and do not immediately repeat',async t=>{
  const {store,advance}=await setup(t);await store.migrate({profile:{student:'yes'}});let state=await store.setActivities({activities:[activity()]});
  state=await store.answer({key:state.questions[0].key,value:'unknown'});assert.equal(state.questions.length,0);assert.equal(state.profile.schoolEmail,undefined);advance(2);state=await store.state();assert.equal(state.questions.length,1);
  state=await store.answer({key:state.questions[0].key,value:'skip'});advance(6);assert.equal((await store.state()).questions.length,0);advance(2);assert.equal((await store.state()).questions.length,1);
});
test('membership expiry makes eligibility unknown and unrelated edits cannot extend the expiry',async t=>{
  const {store,advance}=await setup(t);await store.migrate({profile:{student:'yes',platformAccounts:[{id:'p',platform:'平台甲',membershipStatus:'active',expiresAt:'2026-12-04'}]}});
  let state=await store.setActivities({activities:[activity('member',[condition('membershipStatus','active',{platform:'平台甲'})])]});assert.equal(state.matches[0].status,'eligible');
  advance(1);state=await store.state();assert.equal(state.matches[0].status,'needs_info');assert.equal(state.profile.platformAccounts[0].membershipStatus,'unknown');
  state=await store.saveProfile({profile:{...state.profile,student:'no'}});assert.equal(state.matches[0].status,'needs_info');assert(state.facts.some(f=>f.field==='membershipStatus'&&!f.current));
});
test('explicitly changing a membership expiry is saved; current location expires after its Shanghai calendar day',async t=>{
  const {store,advance}=await setup(t);let state=await store.migrate({profile:{currentCity:'南京',platformAccounts:[{id:'p',platform:'平台甲',membershipStatus:'active',expiresAt:'2026-12-05'}]}});
  state.profile.platformAccounts[0].expiresAt='2026-12-20';state=await store.saveProfile({profile:state.profile});assert.equal(state.facts.find(f=>f.field==='membershipStatus').validUntil,'2026-12-20');
  advance(1);state=await store.state();assert.equal(state.profile.currentCity,undefined);assert.equal(state.profile.platformAccounts[0].membershipStatus,'active');
});
test('an activity-scoped answer can be corrected directly without turning it into a platform-wide assertion',async t=>{
  const {store}=await setup(t);let state=await store.setActivities({activities:[activity('a',[condition('firstPayment','yes',{platform:'平台甲'})])]});
  state=await store.answer({key:state.questions[0].key,value:'yes'});const fact=state.facts.find(f=>f.field==='firstPayment');
  state=await store.updateFact({id:fact.id,action:'renew',value:'no'});assert.equal(state.matches[0].status,'ineligible');assert.equal(state.facts.find(f=>f.field==='firstPayment').activityId,'a');
});
test('new-user eligibility is scoped to the exact activity; legacy platform new-user flags are not evidence',async t=>{
  const {store}=await setup(t);await store.migrate({profile:{platformAccounts:[{id:'p',platform:'平台甲',isNewUser:'yes',firstBinding:'yes'}]}});
  const req=[condition('platformNewUser','yes',{platform:'平台甲'})];let state=await store.setActivities({activities:[activity('a',req),activity('b',req)]});assert.equal(state.questions.length,2);
  state=await store.answer({key:state.questions.find(q=>q.activityId==='a').key,value:'yes'});assert.equal(state.matches.find(m=>m.id==='a').status,'eligible');assert.equal(state.matches.find(m=>m.id==='b').status,'needs_info');
});
test('AI output is only a grounded draft; confirmation, rejection and persistent correction are explicit',async t=>{
  const {store}=await setup(t);await store.migrate({profile:{student:'no'}});
  const text='我目前是学生，没有学校邮箱';let state=await store.saveDrafts({text},{facts:[{field:'student',value:'yes',evidence:'我目前是学生'},{field:'schoolEmail',value:'no',evidence:'没有学校邮箱'},{field:'developer',value:'yes',evidence:'没说过的话'},{field:'platformNewUser',platform:'平台甲',value:'yes',evidence:'我目前是学生'}]});
  assert.equal(state.drafts.length,2);assert.equal(state.profile.student,'no');state=await store.confirmDraft({id:state.drafts.find(d=>d.field==='student').id});assert.equal(state.profile.student,'yes');
  state=await store.confirmDraft({id:state.drafts[0].id,reject:true});assert.equal(state.profile.schoolEmail,undefined);assert.equal(state.drafts.length,0);
  assert.equal(validatePortraitDrafts({facts:[{field:'student',value:'perhaps',evidence:'学生'}]},'学生').length,0);
});
test('soft deletion removes a condition from matching and restoration brings it back; stale writes are rejected',async t=>{
  const {store}=await setup(t);let state=await store.migrate({profile:{student:'yes'}});const fact=state.facts[0];const revision=state.revision;
  state=await store.updateFact({revision,id:fact.id,action:'delete'});assert.equal(state.profile.student,undefined);assert.equal(state.facts[0].status,'deleted');
  await assert.rejects(store.saveProfile({revision,profile:{student:'no'}}),{code:'PORTRAIT_CONFLICT'});
  state=await store.updateFact({id:fact.id,action:'restore'});assert.equal(state.profile.student,'yes');
});
test('unverified rules and unsupported conditions do not become eligibility or questions; partial possessions do not imply absence',()=>{
  const facts=[{field:'bank',value:['cmb'],status:'confirmed'}];
  assert.equal(evaluatePortraitActivity(activity('a',[condition('bank','abc',{op:'includes'})]),facts).status,'needs_info');
  assert.equal(evaluatePortraitActivity({...activity(),rulesVerified:false},[]).status,'unverified');
  assert.equal(evaluatePortraitActivity(activity('a',[condition('unknown-rule','yes')]),[]).status,'unverified');
  const converted=activityFromAnalysis({id:'x',title:'活动',body:'必须有学校邮箱',aiAnalysis:{entities:[{kind:'condition',quote:'不在正文中的条件',attributes:{field:'student',value:'yes'}}]}});assert.equal(evaluatePortraitActivity(converted,[]).status,'unverified');
});
test('a corrupt profile file is never overwritten, and migration does not replace a later saved profile',async t=>{
  const {store,filePath}=await setup(t);await store.migrate({profile:{student:'yes'}});await store.migrate({profile:{student:'no'}});assert.equal((await store.state()).profile.student,'yes');
  await fs.writeFile(filePath,'corrupted');const bad=new PortraitStore({filePath});await assert.rejects(bad.saveProfile({profile:{student:'no'}}),{code:'PORTRAIT_READ'});assert.equal(await fs.readFile(filePath,'utf8'),'corrupted');
});
test('preferences are saved in the same durable profile without changing confirmation times',async t=>{
  const {store,filePath}=await setup(t);const before=await store.migrate({profile:{student:'yes'}});const state=await store.savePreferences({revision:before.revision,wanted:'免费会员',excluded:'看广告'});
  assert.equal(state.facts[0].confirmedAt,before.facts[0].confirmedAt);assert.equal(state.profile.student,'yes');
  assert.deepEqual((await new PortraitStore({filePath}).state()).preferences,{wanted:'免费会员',excluded:'看广告'});
});
test('profile UI escapes user content, exposes provenance, and has distinct loading, empty, question and error states',()=>{
  const state={tab:'overview',data:{facts:[],drafts:[],questions:[],matches:[]}};assert.match(renderPortraitWorkspace(state,{}),/暂时没有需要追问/);
  assert.match(renderPortraitWorkspace({loading:true,tab:'overview'},{}),/aria-busy/);assert.match(renderPortraitWorkspace({error:'无法连接',tab:'overview'},{}),/重新连接/);
  const records=renderPortraitWorkspace({tab:'records',data:{facts:[{id:'1',field:'schoolName',value:'<script>bad</script>',status:'confirmed',current:true,source:{kind:'form',text:'<img onerror=bad>'}}]}},{});
  assert(!records.includes('<script>'));assert(!records.includes('<img onerror'));assert(records.includes('手动填写'));assert(records.includes('恢复')===false);
});
test('profile API keeps saving and matching local; only explicit extraction forwards the new note to the model',async t=>{
  const {store}=await setup(t);const calls=[];const server=createAppServer({portrait:store,aiConfigLoader:async()=>({model:'mock'}),aiWorker:{close(){},async call(action,data){calls.push({action,data});return {facts:[{field:'student',value:'yes',evidence:'我是学生'}]};}}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const base='http://127.0.0.1:'+server.address().port,post=(action,input,extra={})=>fetch(base+'/api/portrait/'+action,{method:'POST',headers:{'Content-Type':'application/json',...extra},body:JSON.stringify(input)});
  assert.equal((await post('save',{profile:{student:'no'}})).status,200);assert.equal((await post('evaluate',{activities:[activity()]})).status,200);assert.equal(calls.length,0);
  const response=await post('extract',{text:'我是学生',profile:{secret:'must not forward'}});assert.equal(response.status,200);assert.deepEqual(calls,[{action:'portrait-extract',data:{text:'我是学生'}}]);assert.equal((await response.json()).profile.student,'no');
  assert.equal((await post('save',{profile:{}},{Origin:'https://evil.example'})).status,403);
});
