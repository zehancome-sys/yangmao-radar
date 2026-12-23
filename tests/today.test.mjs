import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {buildToday,extractionQueue} from '../lib/today.mjs';
import {contentKey} from '../lib/article-content.mjs';
import {matchOffer,offerActivity} from '../dist/offer-match.mjs';
import {makePortraitQuestions} from '../dist/portrait.mjs';
import {createAppServer} from '../server.mjs';

const now = new Date('2026-12-08T17:00:00Z'); // 9 December in Beijing.
const sources = [{key:'active',name:'订阅来源',enabled:true},{key:'paused',enabled:false}];
const row = (id, title='江苏支付立减', extra={}) => ({id,title,url:`https://example.com/${id}`,
  firstSeenAt:'2026-12-09',publishedAt:'2026-12-09',sourceKeys:['active'],...extra});
const fact = (field,value,extra={}) => ({field,value,status:'confirmed',...extra});
const recommendations = (records,portrait={}) => buildToday({records,sources,portrait,now});

test('known dates, limits and source status are evaluated with the Beijing date',()=>{
  const data=recommendations([
    row('today'),row('end','南京支付优惠',{publishedAt:'2026-11-25',expiresAt:'2026-12-09'}),
    row('unknown','江苏公交消费券',{publishedAt:null}),row('future','江苏立减',{publishedAt:'2026-12-10'}),
    row('expired','南京立减',{expiresAt:'2026-12-08'}),row('ended','扬州立减',{sourceStatus:'ended'}),
    row('backlog','江苏立减',{publishedAt:null,firstSeenAt:'2026-12-02'}),row('old','南京支付立减',{publishedAt:'2026-11-24'}),
    row('paused','江苏立减',{sourceKeys:['paused']}),row('manual','扬州支付立减',{sourceKeys:[],manualImport:true}),
  ]);
  assert.equal(data.day,'2026-12-09');
  assert.deepEqual(data.recent.map(item=>item.id),['end','manual','today']);
  assert.deepEqual(data.window,{startDate:'2026-11-25',endDate:'2026-12-09',timeZone:'Asia/Shanghai',days:15});
  assert.deepEqual(data.review,[]);
});

test('prefers the intended topics and suppresses ads, cashback noise and clearly paid subscriptions',()=>{
  const portrait={preferences:{wanted:'AI、免费会员、支付立减',excluded:'看广告'},profile:{banks:['cmb'],regions:['江苏']}};
  const data=recommendations([
    row('bank','招行江苏支付立减'),row('free','在读学生免费会员'),row('ai','OpenRouter 免费开放模型'),
    row('ad','AI 免费会员，需观看广告'),row('no-ad','免费会员，无需看广告'),
    row('cash','即融AI小程序：每天签到领红包'),row('paid','日区 Gemini Pro 学生认证订阅，33 元/月'),
  ],portrait);
  assert.deepEqual(data.recent.map(item=>item.id).sort(),['ai','bank','free','no-ad']);
  assert.ok(data.recent.find(item=>item.id==='bank').reasons.includes('原文提到江苏'));
  assert.ok(data.recent.find(item=>item.id==='bank').reasons.includes('标题提到已填写的持卡银行'));
});

test('uses the same explicit requirements for recommendation, activity and portrait questions',()=>{
  const offer=row('member','在读学生免费会员',{body:'仅限在读学生。须使用学校邮箱。'});
  const facts=[fact('student','yes')];
  const first=recommendations([offer],{facts}).recent[0];
  assert.equal(first.match,'needs_info');assert.deepEqual(first.missing,['须使用学校邮箱']);
  assert.equal(matchOffer(offer,facts,now).status,first.match);
  assert.equal(makePortraitQuestions([offerActivity(offer)],facts,{},now)[0].field,'schoolEmail');
  assert.equal(recommendations([offer],{facts:[...facts,fact('schoolEmail','yes')]}).recent[0].match,'eligible');
  assert.equal(recommendations([offer],{facts:[fact('student','no')]}).recent.length,0);
  assert.equal(matchOffer({...offer,body:'须使用学校邮箱或提交学生证。'},facts,now),null);
  assert.equal(matchOffer({...offer,title:'免费会员汇总'},facts,now),null);
  const bank=row('bank','招商银行南京支付立减',{body:'仅限持有招商银行信用卡的用户。'});
  assert.equal(matchOffer(bank,[fact('cardType','both',{bank:'cmb'})],now).status,'eligible');
});

test('an old extraction is ignored after its source text changes',()=>{
  const offer=row('cached','开发者免费会员',{body:'需已拥有开发者身份。'});
  offer.extraction={status:'complete',fingerprint:contentKey(offer),entities:[{kind:'condition',quote:'需已拥有开发者身份',attributes:{field:'developer',value:'yes'}}]};
  const portrait={facts:[fact('developer','yes')]};
  assert.equal(recommendations([offer],portrait).recent[0].match,'eligible');
  offer.body='新一期对参与身份没有限制。';
  assert.equal(recommendations([offer],portrait).recent[0].match,'unverified');
});

test('today endpoint uses local snapshots without contacting sources or models',async t=>{
  const reads=[];
  const localLibrary={load:async()=>{},writes:Promise.resolve(),now:()=>now,data:{articles:{id:row('id')}},fetchPage:()=>{throw Error('unexpected network call');}};
  const subscriptions={state:async()=>({sources}),stop(){}};
  const portrait={state:async()=>{reads.push('portrait');return {facts:[]};}};
  const server=createAppServer({localLibrary,subscriptions,portrait,aiConfigLoader:()=>{throw Error('unexpected model call');},aiWorker:{close(){}}});
  t.after(()=>server.emit('close'));
  const call=(method,headers={})=>new Promise(resolve=>{
    const req=new PassThrough();Object.assign(req,{url:'/api/today',method,headers:{host:'127.0.0.1:4318',...headers}});
    const res={writeHead(code){this.code=code;},end(text){resolve({code:this.code,data:JSON.parse(text)});}};
    server.emit('request',req,res);req.end();
  });
  const result=await call('GET');assert.equal(result.code,200);assert.equal(result.data.recent[0].id,'id');
  assert.equal((await call('POST')).code,405);assert.equal((await call('GET',{origin:'https://example.com'})).code,403);
  assert.deepEqual(reads,['portrait']);
});

test('daily picks combine relevant topics, cap the first screen, and backfill hidden items consistently',async()=>{
  const {renderTodayResults}=await import('../dist/today-ui.mjs');
  const records=[
    ...Array.from({length:10},(_,i)=>row('bank'+i,'招行南京支付立减 '+i)),
    ...Array.from({length:6},(_,i)=>row('edu'+i,'高校学生试用套餐 '+i)),
    row('duplicate','招行南京支付立减 0'),
    row('dup-link','招行南京支付立减 20',{url:'https://example.com/bank1'})
  ];
  const ctx={records,portrait:{profile:{banks:['cmb'],student:'yes'}},sources,now};
  const feed=buildToday(ctx);
  assert.equal(feed.featured.length,8);
  assert.equal(feed.featured.filter(id=>id.startsWith('edu')).length,4);
  const selected=feed.featured.map(id=>records.find(r=>r.id===id));
  assert.equal(new Set(selected.map(r=>r.url)).size,8);
  assert.equal(new Set(selected.map(r=>r.title)).size,8);
  const ignore=selected[0].url;
  const after=buildToday({...ctx,ignored:[ignore]});
  const html=renderTodayResults(feed,'all',r=>({ignored:r.url===ignore}),8);
  const shown=[...html.split('<details')[0].matchAll(/data-inbox-open="([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(shown,after.featured);
  assert.ok(html.includes('更多候选'));
  assert.deepEqual(buildToday({...ctx,records:[...records].reverse()}).featured,feed.featured);
});

test('newly collected or verified offers without publication evidence cannot become daily picks',()=>{
  const common={publishedAt:null,firstSeenAt:'2026-11-01',sourceStatus:'active',verifiedAt:'2026-12-03'};
  const feed=recommendations([
    row('keep','在读学生免费会员',common),row('hide','学生免费体验',{...common,verifiedAt:'2026-10-12'}),
    row('new','江苏支付立减',{...common,firstSeenAt:'2026-12-08',verifiedAt:null}),
    row('old','南京消费券',{...common,publishedAt:'2026-10-17'}),
    row('ended','学生免费会员限领',{...common,expiresAt:'2026-12-08'})
  ]);
  assert.deepEqual(feed.featured,[]);
  assert.deepEqual(feed.review,[]);
  assert.equal(feed.recent.length,0);
});

test('broader recall uses lead evidence, not related links, stale AI or unrelated payments',()=>{
  const profile={banks:['cmb'],student:'yes'},preferences={wanted:'AI，免费会员，银行卡优惠',excluded:'看广告'};
  const feed=recommendations([
    row('gift','招行每月会员礼包领红包'),row('tool','工具新版本',{body:'大模型服务提供免费额度，活动期以官方为准。'}),
    row('related','工具更新',{body:'应用修复问题。相关推荐：免费大模型额度'}),
    row('price','数字助手',{body:'AI 助手 10元购买。'}),row('priced','数字应用',{body:'AI 助手 ¥0.99'}),
    row('ad','会员免费领取',{body:'必须观看广告'}),
    row('unrelated','商户签到现金红包',{body:'普通签到'})
  ],{profile,preferences});
  assert.deepEqual(feed.recent.map(r=>r.id).sort(),['gift','tool']);
});

test('monthly claims and explicit verification can produce a question without sending model requests',()=>{
  const monthly=row('monthly','招行会员礼包领红包',{body:'会员礼包，每月可以领一次，本月福利。'});
  const student=row('study','学生免费会员',{body:'条件与限制 需通过学生身份验证（官方页说明）；时效以页面为准。'});
  const ctx={records:[monthly,student],sources,portrait:{profile:{banks:['cmb']}},now,includeActivities:true};
  const feed=buildToday(ctx);
  const asks=makePortraitQuestions(feed.recent.map(r=>r.activity),[],{},now);
  assert.deepEqual(asks.map(q=>q.field).sort(),['educationVerification','participated']);
  assert.equal(asks.find(q=>q.field==='participated').period,'2026-12');
  for(const body of ['每月可以领取一次或等额积分','每个商户每月可以领一次','如果完成指定任务，每月可以领一次','无需通过学生身份验证。']){
    assert.equal(offerActivity({...monthly,body}),null,body);
  }
});

test('Beijing midnight removes yesterday’s oldest item, including from the automatic extraction queue',()=>{
  const records=[
    row('edge','支付立减',{publishedAt:'2026-11-24T16:00:00Z'}),
    row('old','免费会员',{publishedAt:'2026-11-24T15:59:59Z'}),
    row('conflict','支付立减',{dateWarnings:['Conflicting publication dates']}),
    row('invalid','支付立减',{publishedAt:'2026-11-31'}),
    row('fresh','免费会员',{publishedAt:null,firstSeenAt:'2026-12-09',verifiedAt:'2026-12-09',sourceStatus:'active',expiresAt:'2027-01-08'}),
  ].map(r=>({...r,subscriptionSourceId:'a'}));
  const ctx={records,sources,now,includeActivities:true};
  assert.deepEqual(buildToday(ctx).featured,['edge']);
  assert.deepEqual(extractionQueue(ctx),['edge']);
  const next={...ctx,now:new Date('2026-12-09T16:00:00Z')};
  assert.deepEqual(buildToday(next).recent,[]);
  assert.deepEqual(extractionQueue(next),[]);
});
