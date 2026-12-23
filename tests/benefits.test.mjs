import test from 'node:test';
import assert from 'node:assert/strict';
import {buildBenefits} from '../lib/benefits.mjs';
import {buildToday} from '../lib/today.mjs';
import {renderBenefits} from '../dist/benefits-ui.mjs';
import {renderTodayResults} from '../dist/today-ui.mjs';
import {contentKey} from '../lib/article-content.mjs';
import {createAppServer} from '../server.mjs';

const now=new Date('2026-12-22T16:03:00Z');
const sources=[{enabled:true,key:'feed',name:'测试站'},{key:'paused',enabled:false}];
const row=(id,extra={})=>({id,title:'AI 免费会员',url:'https://offers.example.org/'+id,sourceKeys:['feed'],sourceStatus:'active',
  contentStatus:'complete',body:'用户免费试用基础功能，免费版长期开放。',firstSeenAt:'2026-12-23',verifiedAt:'2026-12-22',publishedAt:null,...extra});
const layout=(benefit,conditions,deadline)=>'更新于 2026-12-22 权益与条件 能拿到 '+benefit+' 条件与限制 '+conditions+' 截止 '+deadline+' 官方入口 https://example.com/ 相关推荐 永久免费 2030年';
const feed=(records,portrait={})=>buildBenefits({records,sources,now,portrait});
const eligible=result=>result.items.filter(r=>r.bucket!=='review').map(r=>r.id).sort();

test('长期依据独立于发布、入库和修改时间，保留周期权益和待核验项',()=>{
  const input=[
    row('renew',{body:layout('学生免费使用编辑器','需提交在校凭证','在校期间有效、每年续期')}),
    row('old',{publishedAt:'2022-05-05'}),
    row('cycle',{body:layout('免费档每月发放 300 积分','需注册','官方未写截止日')}),
    row('unknown',{body:layout('学生免费会员','需申请','未公布截止时间')}),
    row('expired',{expiresAt:'2026-12-22'}),
    row('limited',{body:layout('每日免费积分','需注册','2026-12-31 结束')}),
    row('no-evidence',{body:'免费会员。相关推荐 永久免费'}),
    row('one-year',{title:'学生计划每月免费 100 积分',body:layout('每月 100 积分，免费一年','在校学生','申请截止日未知')})
  ];
  const before=structuredClone(input),result=feed(input);
  assert.deepEqual(result.counts,{long:2,cycle:1,review:3,out:2});
  assert.deepEqual(eligible(result),['cycle','old','renew']);
  assert.equal(result.items.find(r=>r.id==='renew').evidence,'在校期间有效、每年续期');
  assert.equal(result.undated,7);
  assert.deepEqual(input,before);
  assert.equal(buildToday({records:input,sources,now}).recent.length,0);
});

test('仅纳入来源近 30 天核验可用且原文完整的权益，不使用未来核验日',()=>{
  const records=[row('first',{verifiedAt:'2026-11-24'}),row('stale',{verifiedAt:'2026-11-23'}),
    row('none',{verifiedAt:null}),row('future',{verifiedAt:'2026-12-24'}),row('missing',{contentStatus:'short'}),
    row('removed',{sourceStatus:'removed'}),row('closed',{sourceStatus:'ended'}),row('unknown',{sourceStatus:'unknown'}),
    row('paused',{sourceKeys:['paused']}),row('short',{body:'',snippet:'免费会员长期开放'}),
    row('published-later',{publishedAt:'2026-12-24'}),row('duplicate',{url:row('first').url})];
  const result=feed(records);
  assert.deepEqual(eligible(result),['first']);
  assert.equal(result.reasons.duplicate,1);
  assert.equal(result.reasons.stale,1);
  assert.equal(result.reasons.closed,2);
  assert.deepEqual(eligible(buildBenefits({records,sources,now:new Date('2026-12-23T16:00:00Z')})),['future','published-later']);
});

test('排除一次性奖励、领取后余额永久有效、否定语、限时活动和混合冲突',()=>{
  const rows=['官方没有写截止日','送积分，积分长期有效','不保证长期开放','免费版长期有效，活动时间 2026年1月1日—2026年12月31日',
    '免费档每月发放，预览期内使用','免费档每月 100 积分，活动已结束','免费档一次性赠送 10 积分，用完为止',
    '限时免费，官方未公布截止时间','本次为常设免费试用','免费版不再长期开放','免费档每月 100 积分，本期截止 2027-02-21'];
  assert.deepEqual(eligible(feed(rows.map((body,i)=>row('r'+i,{body})))),[]);
});

test('屏蔽排除偏好和明确不符的身份，账号门槛保持待确认',()=>{
  const records=[row('ad',{title:'必须观看广告'}),row('blocked',{body:'仅限在读学生，免费版长期开放。'}),
    row('education',{title:'学生免费会员',body:layout('学生软件免费','需学生验证：学生证、学生卡、邮箱三选一','在校期间有效、每年续期')}),
    row('ok',{title:'无需看广告'})];
  const portrait={preferences:{excluded:'看广告'},facts:[{field:'student',status:'confirmed',value:'no'}]};
  const result=feed(records,portrait);
  assert.equal(result.reasons.blocked,1);
  assert.equal(result.reasons.excluded,1);
  const personal=feed(records,{profile:{student:'yes'},preferences:{wanted:'免费会员',excluded:'看广告'}});
  const education=personal.items.find(r=>r.id==='education');
  assert.ok(personal.items.indexOf(education)<personal.items.findIndex(r=>r.id==='ok'));
  assert.equal(education.match,'needs_info');
  assert.ok(education.missing.includes('可完成在读认证'));
});

test('缓存模型的失效结果和无出处的期限不可当作依据',()=>{
  const items=[row('known'),row('weak',{body:'提供免费会员，详情见原网站。'})];
  for(const item of items)item.extraction={status:'complete',fingerprint:contentKey(item),entities:[{kind:'deadline',quote:'永久免费'}]};
  items[0].extraction.fingerprint='outdated';
  const result=feed(items);
  assert.deepEqual(eligible(result),['known']);
  assert.equal(result.items.find(x=>x.id==='known').analyzed,false);
  assert.equal(result.items.find(x=>x.id==='weak').evidence,'');
});

test('权益页面可搜索、按状态筛选、显示领取进度和安全原文链接，忽略的线报不显示',()=>{
  const rows=[row('safe',{title:'学生会员 <img src=x>'}),row('omit',{title:'不想要'}),row('different',{title:'其他软件'}),row('pending',{body:'免费会员，期限未知'})];
  const result=feed(rows);
  const status=r=>({ignored:r.id==='omit',stage:r.id==='safe'?'claimed':'',collected:r.id==='safe'});
  const view=(query='',bucket='long')=>renderBenefits(result,{query,bucket,limit:10},status);
  assert.match(view(),/已领取/);
  assert.match(view(),/学生会员 &lt;img/);
  assert.doesNotMatch(view(),/<img|不想要|data-inbox-open="pending"/);
  assert.doesNotMatch(view('学生会员'),/其他软件/);
  assert.match(view('','review'),/data-inbox-open="pending"/);
  assert.match(view('找不到'),/清除搜索/);
  assert.ok(view().includes('href="'+rows[0].url+'"'));
});

test('两页共享库存，各自独立筛选，读取接口不触发模型或采集',async t=>{
  const records=[row('long'),row('bank',{title:'支付立减',body:'符合条件的用户可享受立减',publishedAt:'2026-12-21'}),
    row('other',{title:'每日抽奖',body:'领取现金红包',publishedAt:'2026-12-19'}),
    row('ad',{title:'看广告领取红包',body:'看广告',publishedAt:'2026-12-17'})];
  const localLibrary={load:async()=>{},writes:Promise.resolve(),now:()=>now,data:{articles:Object.fromEntries(records.map(r=>[r.id,r]))},fetchPage:()=>assert.fail('network')};
  const subscriptions={state:async()=>({sources}),stop(){}};
  const portrait={state:async()=>({facts:[],preferences:{excluded:'看广告'}})};
  const server=createAppServer({localLibrary,subscriptions,portrait,aiConfigLoader:()=>assert.fail('AI'),aiWorker:{close(){}}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const get=(route,options)=>fetch('http://127.0.0.1:'+server.address().port+'/api/'+route,options);
  const benefits=await (await get('benefits')).json();
  assert.deepEqual(eligible(benefits),['long']);
  assert.equal((await get('benefits',{method:'POST'})).status,405);
  assert.equal((await get('benefits',{headers:{origin:'https://external.invalid'}})).status,403);
  const today=await (await get('today')).json();
  assert.deepEqual(today.featured,['bank']);
  assert.deepEqual(today.screening,{considered:3,excluded:1,topic:1});
  const html=renderTodayResults(today,'all',()=>({}),8);
  assert.match(html,/命中排除偏好 1 条，未匹配关注主题 1 条/);
  assert.match(html,/data-nav="benefits"/);
});
