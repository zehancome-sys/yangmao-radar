import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {offerActivity,matchOffer} from '../dist/offer-match.mjs';
import {explicitOfferTerms} from '../dist/portrait.mjs';
import {PortraitStore} from '../lib/portrait-store.mjs';
import {contentKey} from '../lib/article-content.mjs';
import {SubscriptionService} from '../lib/article-subscriptions.mjs';
import {createAppServer} from '../server.mjs';
import {renderPortraitWorkspace} from '../dist/portrait-ui.mjs';

const fee='中到多少钱就可以支付多少钱领取10元微信立减金',limit='每个月都可以参加1次';
const article={
  id:'monthly',title:'新一期建行惠省钱最低0.99元买10元微信立减金秒到',url:'https://example.org/offer',
  body:'打开建行 App，先抽奖，'+fee+'，'+limit+'。部分用户会送折扣道具，'+limit+'。',
  aiAnalysis:{status:'complete',entities:[
    {kind:'condition',quote:fee,attributes:{field:'allowPaid',value:'yes'}},
    {kind:'caution',quote:limit,attributes:{}},
  ]}
};
const init=async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'terms-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let clock=new Date('2026-12-31T15:59:59Z');
  const open=()=>new PortraitStore({filePath:path.join(dir,'portrait.json'),now:()=>clock});
  const store=open();
  await store.migrate({profile:{allowPaid:'yes'},preferences:{wanted:'支付立减'}});
  const data=await store.setActivities({activities:[offerActivity(article)]});
  return {store,data,open,nextDay:()=>{clock=new Date(+clock+1000);}};
};
test('monthly rule is deduplicated and shared by raw, old and newly extracted records',()=>{
  const fresh=structuredClone(article);
  fresh.aiAnalysis.entities[1]={kind:'condition',quote:limit,attributes:{field:'participated',value:'no',cycle:'month'}};
  assert.deepEqual(offerActivity(fresh),offerActivity(article));
  assert.equal(offerActivity({...article,aiAnalysis:null}).requirements[0].cycle,'month');
  const r=matchOffer(article,[{field:'allowPaid',value:'yes',status:'confirmed'}],new Date('2026-12-15T01:00:00Z'));
  assert.deepEqual(r.matched.map(x=>x.field),['allowPaid']);
  assert.deepEqual(r.missing.map(x=>[x.field,x.period,x.evidence]),[['participated','2026-12',limit]]);
  assert.equal(r.status,'needs_info');assert.equal(r.reviewRequired,true);
});
test('cached cautions become source-grounded conditions without changing the stored model response',()=>{
  const row={...article,subscriptionSourceName:'线报',body:'🎁。'+article.body};
  row.extraction={...article.aiAnalysis,fingerprint:contentKey(row)};
  const s=new SubscriptionService({}).present(row).structured;
  const c=s.conditions.find(c=>c.attributes.field==='participated');
  assert.equal(Array.from(row.body).slice(c.start,c.end).join(''),limit);
  assert.equal(c.attributes.cycle,'month');assert.equal(s.costsAndLimits.length,0);
  assert.equal(row.extraction.entities[1].kind,'caution');
});
test('daily, monthly and whole-campaign rules are distinct from inventory, drawings and exceptions',()=>{
  for(const [body,cycle] of [['每人每日限参与一次','day'],['每人每月限1次','month'],['每个自然月最多可参加一次','month'],['活动期间每人仅可参与一次',undefined]]){
    const rule=explicitOfferTerms({body}).terms[0];
    assert.equal(rule.field,'participated');assert.equal(rule.cycle,cycle);
  }
  for(const body of ['每天限100名','每天可抽奖1次','每月可以参加2次','并非每人每月限1次','每月仅限参加一次或每天抽奖一次','每月发放一次','每月一次','每月可参加一次，活动二：每天可参加一次','每个商户每月限参加一次']){
    assert.deepEqual(explicitOfferTerms({body}).terms,[],body);
  }
  assert.equal(matchOffer({...article,title:'活动汇总'},[]).status,'unverified');
});
test('only explicit extra costs and required payment methods are compared',()=>{
  const offer={id:'pay',title:'优惠',body:'需额外支付3.50元，必须使用微信支付。'};
  const facts=[{field:'paymentApp',value:['微信'],status:'confirmed'},{field:'allowPaid',value:'yes',status:'confirmed'}];
  assert.equal(matchOffer(offer,facts).missing[0].field,'maxExtraSpend');
  const max={field:'maxExtraSpend',value:3,status:'confirmed'};
  assert.equal(matchOffer(offer,[...facts,max]).status,'not_preferred');
  assert.equal(matchOffer(offer,[...facts,{...max,value:3.5}]).status,'eligible');
  assert.deepEqual(explicitOfferTerms({body:'微信扫描，低至0.99元，满100元减10元，送微信立减金。'}).terms,[]);
});
test('participation answers keep their polarity, memory scope, expiry and undo',async t=>{
  for(const [value,status] of [['yes','ineligible'],['no','eligible'],['unknown','needs_info']]){
    const {store,data,nextDay,open}=await init(t);
    const q=data.interview.question;
    assert.equal(q.text,'你这个月参加过「建行惠省钱」吗？');
    assert.deepEqual(q.options,[['yes','参加过'],['no','没参加过']]);
    const s=await store.answer({key:q.key,value});
    assert.equal(s.matches[0].status,status);
    if(value==='unknown')assert.equal(s.facts.length,1);
    else{
      const f=s.facts.at(-1);
      assert.deepEqual([f.activityId,f.period,f.validUntil],['monthly','2026-12','2026-12-31']);
      assert.equal((await store.updateFact({id:f.id,action:'delete'})).matches[0].status,'needs_info');
      await store.updateFact({id:f.id,action:'restore'});
    }
    nextDay();
    const january=await open().state();
    assert.equal(january.interview.question.period,'2027-01');
    assert.equal(january.matches[0].status,'needs_info');
    await assert.rejects(store.answer({key:q.key,value:'no'}),{code:'QUESTION_CHANGED'});
  }
});
test('AI can phrase one question, but cannot change activity, period, polarity or answer options',async t=>{
  for(const text of ['这个月你参加过「建行惠省钱」吗？','你今天参加过「建行惠省钱」吗？','本月你能参加吗？','本月你没有参加过吗？','这个月你参加过「其他活动」吗？','请提供验证码']){
    const {store,data,open}=await init(t);
    const result=await store.selectQuestion({},async payload=>{
      assert.deepEqual(Object.keys(payload),['candidates']);
      assert.deepEqual(Object.keys(payload.candidates[0].activities[0]),['title','evidence']);
      return {candidateId:'0',question:text,options:[],value:'yes'};
    });
    const valid=text.startsWith('这个月你参加过「建行');
    assert.equal(result.interview.aiWording,valid);
    const q=(await open().state()).interview.question;
    assert.equal(q.text,valid?text:data.interview.question.text);
    assert.deepEqual(q.options,data.interview.question.options);
    const html=renderPortraitWorkspace({tab:'overview',data:result},{});
    assert(html.includes(q.text)&&html.includes('没参加过')&&html.includes(limit));
    const answered=await store.answer({key:q.key,value:'no'});
    assert( answered.facts.at(-1).source.text.includes(q.text));
  }
});
test('a pending December answer cannot block January or be applied after rollover',async t=>{
  const {store,data,nextDay}=await init(t);
  const draft=await store.interpretAnswer({key:data.interview.question.key,text:'没参加过'},async()=>({clear:true,value:'no',evidence:'没参加过'}));
  assert.equal(draft.interview.pending,true);
  nextDay();const s=await store.state();
  assert.equal(s.interview.question.period,'2027-01');assert.equal(s.drafts.length,0);
  await assert.rejects(store.confirmDraft({id:draft.drafts[0].id}),{code:'DRAFT_EXPIRED'});
});
test('today can feed the interview without a browser collection; honors skipped URLs and avoids duplicates',async t=>{
  const {store}=await init(t);
  const row={...article,sourceKeys:['active'],publishedAt:'2026-12-17',firstSeenAt:'2026-12-17'};
  row.extraction={...row.aiAnalysis,fingerprint:contentKey(row)};
  const localLibrary={data:{articles:{monthly:row}},load:async()=>{},writes:Promise.resolve(),now:()=>new Date('2026-12-31T15:59:59Z')};
  const subscriptions={state:async()=>({sources:[{key:'active',name:'线报',enabled:true}]}),stop(){}};
  const server=createAppServer({portrait:store,localLibrary,subscriptions,aiWorker:{close(){},call(){throw Error('no model expected');}}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const post=async input=>{
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/portrait/evaluate',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({includeToday:true,activities:[],...input})});
    assert.equal(res.status,200);return res.json();
  };
  assert.equal((await post({})).interview.question.field,'participated');
  assert.equal((await post({activities:[offerActivity(article)]})).matches.length,1);
  assert.equal((await post({ignoredUrls:[row.url]})).matches.length,0);
  assert.equal((await post({includeToday:false})).matches.length,0);
  row.publishedAt='2026-12-16';
  assert.equal((await post({})).matches.length,0);
});
