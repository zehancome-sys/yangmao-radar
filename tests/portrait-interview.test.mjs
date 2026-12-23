import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {PortraitStore} from '../lib/portrait-store.mjs';
import {normalizeActivity,evaluatePortraitActivity,makePortraitQuestions,activityFromAnalysis} from '../dist/portrait.mjs';
import {renderPortraitWorkspace} from '../dist/portrait-ui.mjs';
import {createAppServer} from '../server.mjs';

const requirement=(field,value='yes',extra={})=>({field,value,op:'eq',evidence:'活动原文要求：'+field,...extra});
const offer=(id,fields,extra={})=>({id,title:'AI 免费会员 '+id,url:'https://example.com/'+id,rulesVerified:true,requirements:fields.map(f=>typeof f==='string'?requirement(f):f),...extra});
async function setup(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'portrait-interview-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const filePath=path.join(dir,'portrait.json');let now=new Date('2026-12-06T03:00:00Z');
  return {store:new PortraitStore({filePath,now:()=>now}),reload:()=>new PortraitStore({filePath,now:()=>now}),advance:()=>{now=new Date(+now+86400000);}};
}
test('question priority favors a decision and then reuse, with source link and evidence intact',()=>{
  const qs=makePortraitQuestions([offer('many',['student','developer']),offer('one',['schoolEmail']),offer('two',['schoolEmail'])],[]);
  assert.equal(qs[0].field,'schoolEmail');assert.equal(qs[0].resolves,2);assert.equal(qs[0].activities.length,2);assert.equal(qs[0].activities[0].url,'https://example.com/one');assert.match(qs[0].activities[0].evidence,/schoolEmail/);
});
test('OR rules accept one branch and do not demand the other; failed alternatives do not block a viable unknown',()=>{
  const a=normalizeActivity(offer('or',[{anyOf:[requirement('schoolEmail'),requirement('educationVerification')]}]));
  let r=evaluatePortraitActivity(a,[{field:'schoolEmail',value:'yes',status:'confirmed'}]);assert.equal(r.status,'eligible');assert.equal(r.missing.length,0);
  r=evaluatePortraitActivity(a,[{field:'schoolEmail',value:'no',status:'confirmed'}]);assert.equal(r.status,'needs_info');assert.deepEqual(r.missing.map(m=>m.field),['educationVerification']);
  assert.equal(evaluatePortraitActivity(a,['schoolEmail','educationVerification'].map(field=>({field,value:'no',status:'confirmed'}))).status,'ineligible');
});
test('OR preserves an unsupported alternative as unverified and never flattens nested conditions',()=>{
  const a=normalizeActivity(offer('or',[{anyOf:[requirement('student'),{anyOf:[requirement('developer')]}]}]));
  assert.equal(evaluatePortraitActivity(a,[]).status,'unverified');assert.equal(makePortraitQuestions([a],[]).length,0);
});
test('extracted alternatives keep their original quote and complex card alternatives remain unverified',()=>{
  const deal={id:'a',title:'教育福利',body:'学校邮箱或在读认证，满足其一即可',aiAnalysis:{entities:[{kind:'condition',quote:'学校邮箱或在读认证，满足其一即可',attributes:{anyOf:[{field:'schoolEmail',value:'yes'},{field:'educationVerification',value:'yes'}]}}]}};
  const a=activityFromAnalysis(deal);assert.equal(a.requirements.length,1);assert.equal(a.requirements[0].anyOf.length,2);assert.equal(evaluatePortraitActivity(a,[{field:'schoolEmail',value:'yes',status:'confirmed'}]).status,'eligible');
  deal.aiAnalysis.entities[0].attributes.anyOf[0]={field:'bank',value:'cmb',cardType:'credit'};assert.equal(evaluatePortraitActivity(activityFromAnalysis(deal),[]).status,'unverified');
});
test('no-card answers block both card and bank rules, survive form saving and do not pretend ownership',async t=>{
  const {store}=await setup(t);await store.migrate({profile:{banks:['cmb']}});let s=await store.setActivities({activities:[offer('a',[requirement('bank','cmb'),requirement('cardType','credit',{bank:'cmb'})])]});
  s=await store.answer({key:s.questions[0].key,value:'none'});assert.equal(s.matches[0].status,'ineligible');assert.equal(s.profile.cardTypes.cmb,'none');assert(!s.profile.banks.includes('cmb'));
  s=await store.saveProfile({profile:s.profile});assert.equal(s.profile.cardTypes.cmb,'none');assert.equal(s.matches[0].status,'ineligible');
});
test('preference conflicts are distinguished from eligibility and numeric limits use explicit comparison',()=>{
  const a=offer('cost',[requirement('allowAutoRenew')]);
  const r=evaluatePortraitActivity(a,[{field:'allowAutoRenew',value:'no',status:'confirmed'}]);assert.equal(r.status,'not_preferred');assert.equal(r.blocked.length,0);assert.equal(r.preferenceBlocked.length,1);
  const b=offer('time',[requirement('maxMinutes',5,{op:'gte'})]);assert.equal(evaluatePortraitActivity(b,[{field:'maxMinutes',value:10,status:'confirmed'}]).status,'eligible');
});
test('known blockers, expired offers, explicit dislikes and excluded topics produce no interview',async t=>{
  const {store}=await setup(t);await store.migrate({profile:{student:'no'},preferences:{excluded:'看广告'}});
  const s=await store.setActivities({activities:[offer('blocked',['student','schoolEmail']),offer('old',['developer'],{deadline:'2026-12-01'}),offer('skip',['schoolEmail'],{feedback:'skip'}),offer('ads',['educationVerification'],{title:'看广告领会员'})]});
  assert.equal(s.questions.length,0);assert.equal(s.interview.question,null);
});
test('two-answer budget persists on reload and requires an explicit next round, or a new Shanghai day',async t=>{
  const {store,reload,advance}=await setup(t);let s=await store.setActivities({activities:[offer('a',['student']),offer('b',['developer']),offer('c',['schoolEmail'])]});
  for(let i=0;i<2;i++)s=await store.answer({key:s.interview.question.key,value:'yes'});
  assert.equal(s.interview.complete,true);assert.equal(s.questions.length,1);assert.equal((await reload().state()).interview.question,null);
  await assert.rejects(store.answer({key:s.questions[0].key,value:'yes'}),{code:'ROUND_COMPLETE'});
  s=await store.nextRound({revision:s.revision});assert.equal(s.interview.used,0);assert(s.interview.question);
  s=await store.answer({key:s.interview.question.key,value:'unknown'});advance();assert.equal((await store.state()).interview.used,0);
});
test('dismissing offers is reversible and does not write false personal facts',async t=>{
  const {store,reload}=await setup(t);let s=await store.setActivities({activities:[offer('a',['student']),offer('b',['student'])]});
  s=await store.answer({key:s.questions[0].key,value:'dismiss'});assert.equal(s.facts.length,0);assert.equal(s.questions.length,0);assert.equal(s.interview.dismissedCount,2);assert.equal((await reload().state()).questions.length,0);
  s=await store.restoreDismissed({});assert.equal(s.questions.length,1);
});
test('direct answers report changed activities and can be undone without reopening the round',async t=>{
  const {store}=await setup(t);let s=await store.setActivities({activities:[offer('a',['schoolEmail']),offer('b',['schoolEmail'])]});
  s=await store.answer({key:s.questions[0].key,value:'yes'});assert.equal(s.feedback.changed.length,2);assert.equal(s.profile.schoolEmail,'yes');
  s=await store.updateFact({id:s.feedback.factId,action:'delete'});assert.equal(s.profile.schoolEmail,undefined);assert.equal(s.interview.used,1);assert.equal(s.questions.length,1);
});
test('selection uses minimal candidates, caches the selected question, and rejects invented ids',async t=>{
  const {store}=await setup(t);await store.migrate({profile:{schoolName:'不应发送的学校名称'},preferences:{wanted:'免费会员'}});await store.setActivities({activities:[offer('a',['student']),offer('b',['developer'])]});
  let calls=0;const run=async data=>{calls++;assert(!JSON.stringify(data).includes('不应发送的学校名称'));assert.equal(data.candidates.length,2);return {candidateId:'1'};};
  let s=await store.selectQuestion({},run);assert.equal(s.interview.question.field,'developer');assert.equal(s.interview.selection,'ai');
  await store.selectQuestion({},run);assert.equal(calls,1);
  await store.savePreferences({wanted:'支付立减'});s=await store.selectQuestion({},async()=>({candidateId:'invented',facts:[{field:'student',value:'yes'}]}));assert.match(s.notice,/有效问题/);assert.equal(s.profile.student,undefined);
});
test('selection failure falls back to local ranking; no candidates means no model call',async t=>{
  const {store}=await setup(t);let calls=0;const run=async()=>{calls++;throw Error('offline');};
  await store.selectQuestion({},run);assert.equal(calls,0);await store.setActivities({activities:[offer('a',['student'])]});
  const s=await store.selectQuestion({},run);assert.equal(calls,1);assert.equal(s.interview.selection,'rules');assert.match(s.notice,/本地排序/);assert.equal(s.facts.length,0);
});
test('concurrent AI selection is shared; stale AI results cannot overwrite a newer profile',async t=>{
  const {store}=await setup(t);await store.setActivities({activities:[offer('a',['student'])]});let release,start;const started=new Promise(r=>start=r);let calls=0;
  const run=async()=>{calls++;start();return new Promise(r=>release=r);};
  const first=store.selectQuestion({},run),second=store.selectQuestion({},run);await started;await store.saveProfile({profile:{student:'no'}});release({candidateId:'0'});
  const results=await Promise.allSettled([first,second]);assert(results.every(r=>r.status==='rejected'&&r.reason.code==='PORTRAIT_CONFLICT'));assert.equal(calls,1);assert.equal((await store.state()).profile.student,'no');
});
test('free answers remain scoped drafts until confirmed, then are reused; model scope overrides are ignored',async t=>{
  const {store,reload}=await setup(t);let s=await store.setActivities({activities:[offer('a',[requirement('firstPayment','yes',{platform:'平台甲'})]),offer('b',[requirement('firstPayment','yes',{platform:'平台甲'})])]});
  const q=s.questions[0];s=await store.interpretAnswer({key:q.key,text:'我符合这条活动的首付条件'},async data=>{assert.equal(data.question.field,'firstPayment');return {clear:true,value:'yes',evidence:'我符合这条活动的首付条件',activityId:'b',platform:'伪造平台'};});
  assert.equal(s.facts.length,0);assert.equal(s.drafts.length,1);assert.equal(s.drafts[0].activityId,'a');assert.equal(s.drafts[0].platform,'平台甲');assert.equal(s.interview.pending,true);assert.equal(s.interview.question,null);
  s=await reload().confirmDraft({id:s.drafts[0].id});assert.equal(s.matches[0].status,'eligible');assert.equal(s.matches[1].status,'needs_info');assert.equal(s.facts[0].source.kind,'confirmed_draft');assert.equal(s.interview.used,1);
});
test('uncertain or ungrounded free answers never consume a round or make memories',async t=>{
  const {store}=await setup(t);let s=await store.setActivities({activities:[offer('a',['schoolEmail'])]});const key=s.questions[0].key;
  for(const result of [{clear:false,value:'yes',evidence:'可能有'}, {clear:true,value:'yes',evidence:'没有说过'}, {clear:true,value:'maybe',evidence:'可能有'}]){
    s=await store.interpretAnswer({key,text:'可能有'},async()=>result);assert.equal(s.facts.length,0);assert.equal(s.drafts.length,0);assert.equal(s.interview.used,0);assert.match(s.notice,/没有写入画像/);
  }
});
test('pending question drafts survive general note extraction; rejection postpones the same question',async t=>{
  const {store}=await setup(t);let s=await store.setActivities({activities:[offer('a',['schoolEmail'])]});
  s=await store.interpretAnswer({key:s.questions[0].key,text:'我有学校邮箱'},async()=>({clear:true,value:'yes',evidence:'我有学校邮箱'}));const id=s.drafts[0].id;
  s=await store.saveDrafts({text:'我是学生'},{facts:[{field:'student',value:'yes',evidence:'我是学生'}]});assert.equal(s.drafts.length,2);
  s=await store.confirmDraft({id,reject:true});assert.equal(s.questions.length,0);assert.equal(s.profile.schoolEmail,undefined);
});
test('numeric and named conditions accept validated direct input',async t=>{
  const {store}=await setup(t);let s=await store.setActivities({activities:[offer('a',[requirement('maxMinutes',5,{op:'gte'})]),offer('b',[requirement('rcbName','南京农商银行')])]});
  const number=s.questions.find(q=>q.field==='maxMinutes');await assert.rejects(store.answer({key:number.key,value:'oops'}),{code:'INVALID_ANSWER'});
  s=await store.answer({key:number.key,value:'10'});assert.equal(s.profile.maxMinutes,10);assert.equal(s.interview.used,1);
  s=await store.answer({key:s.questions[0].key,value:'南京农商银行'});assert.equal(s.profile.rcbName,'南京农商银行');
});
test('UI renders only one question with evidence, scope, safe links and explicit AI actions',async t=>{
  const {store}=await setup(t);const data=await store.setActivities({activities:[offer('a',['student'],{url:'javascript:alert(1)',title:'<img src=x onerror=bad>'}),offer('b',['developer'])]});
  const html=renderPortraitWorkspace({tab:'overview',data},{});assert.equal((html.match(/data-portrait-question=/g)||[]).length,1);assert(!html.includes('javascript:'));assert(!html.includes('<img src=x'));assert.match(html,/data-portrait-free/);assert.match(html,/data-portrait-select/);assert.match(html,/本轮 0 \/ 2/);
});
test('HTTP routes forward only the server question and new text, and never call AI on reads or direct answers',async t=>{
  const {store}=await setup(t);const calls=[];
  const server=createAppServer({portrait:store,aiConfigLoader:async()=>({model:'test'}),aiWorker:{close(){},async call(action,data){calls.push({action,data});return action==='portrait-question'?{candidateId:'0'}:{clear:true,value:'yes',evidence:'我有学校邮箱'};}}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
  const base='http://127.0.0.1:'+server.address().port+'/api/portrait/';
  const post=async(action,body)=>{const r=await fetch(base+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});assert.equal(r.status,200);return r.json();};
  let s=await post('evaluate',{activities:[offer('a',['schoolEmail'])]});await fetch(base+'state');assert.equal(calls.length,0);
  s=await post('select-question',{revision:s.revision});const key=s.interview.question.key;
  s=await post('interpret-answer',{revision:s.revision,key,text:'我有学校邮箱',profile:{secret:'private'},question:{field:'developer'}});
  assert.deepEqual(calls.map(x=>x.action),['portrait-question','portrait-answer']);assert.equal(calls[1].data.question.field,'schoolEmail');assert(!JSON.stringify(calls).includes('private'));assert.equal(s.profile.schoolEmail,undefined);
  s=await post('confirm',{id:s.drafts[0].id,revision:s.revision});assert.equal(s.profile.schoolEmail,'yes');assert.equal(calls.length,2);
});
