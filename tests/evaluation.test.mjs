import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {buildToday} from '../lib/today.mjs';
import {EvaluationService,runFeed,evaluate,selectSample,summarize} from '../lib/evaluation.mjs';
import {publicArticle,analyzeSample} from '../lib/evaluation-ai.mjs';
import {renderEvaluation} from '../dist/evaluation-ui.mjs';
import {createAppServer} from '../server.mjs';

async function directory(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'offer-eval-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
}
function inputs(n=60){
  const sources=[{key:'a',enabled:true},{key:'b',enabled:true}];
  const now=new Date('2026-12-08T08:00:00Z'),day='2026-12-07';
  const records=Array.from({length:n},(_,i)=>({
    id:'item-'+i,url:'https://news.example.org/'+i,title:(i%5===0?'每日资讯':'支付立减')+i,
    body:'学生认证后免费领取。'+(i%7===0?'需要看广告':'')+'活动资格须按原文规定逐项核实，最终金额以活动页面显示为准。',
    publishedAt:i%3?day:null,firstSeenAt:day,sourceKeys:[i%2?'a':'b'],subscriptionSourceId:i%2?'A':'B'
  }));
  return {records,sources,now,portrait:{profile:{},facts:[],preferences:{wanted:['支付立减'],excluded:['看广告']}}};
}
const model={model:'model',baseUrl:'https://model.invalid',apiKey:'bad-test-key'};
const analyze=async()=>({entities:[{quote:'学生认证',kind:'condition',start:0,end:4},{quote:'编造',kind:'step',start:4,end:6}]});

test('沿用实际首页的排序和过滤，覆盖待核验、时间与浏览器忽略，评测不污染快照',()=>{
  const ctx=inputs();
  Object.assign(ctx.records[1],{sourceStatus:'ended'});
  ctx.records[2].publishedAt='2026-01-01';
  ctx.records[3].firstSeenAt='2026-11-01';
  const original=structuredClone(ctx);
  const feed=buildToday(ctx),{decisions,shown}=runFeed(ctx);
  assert.deepEqual(shown,[...feed.recent,...feed.review].map(r=>r.id));
  assert.deepEqual([1,2,3,5,7].map(i=>decisions.get(ctx.records[i].id).cause),['ended','old','unknown','topic','excluded']);
  const ignored=runFeed({...ctx,ignored:[feed.recent[0].url]});
  assert.equal(ignored.decisions.get(feed.recent[0].id).cause,'ignored');
  assert.equal(ignored.decisions.get(feed.recent[1].id).rank,1);
  const result=evaluate(ctx,selectSample(ctx,40));
  assert.equal(result.metrics.top.length,5);
  assert.equal(result.metrics.judged,0);
  assert.deepEqual(ctx,original);
});

test('分层抽样可复现，排除手动导入、非公开文章和重复项，保留两组前五',()=>{
  const ctx=inputs(90);
  ctx.records.push({...ctx.records[1],id:'dup',url:ctx.records[1].url+'#copy',title:'重复条目'});
  const selected=selectSample(ctx,40,'seed');
  assert.deepEqual(selected,selectSample(ctx,40,'seed'));
  assert.equal(new Set(selected.map(x=>x.url.split('#')[0])).size,40);
  const {recent,review}=buildToday(ctx);
  for(const r of [...recent.slice(0,5),...review.slice(0,5)])assert.ok(selected.some(x=>x.id===r.id));
  for(const data of [{manualImport:true},{inputKind:'pasted'},{url:'javascript:void(0)'},{url:'file:///a'},{subscriptionSourceId:null},{body:'短'}])
    assert.equal(publicArticle({...ctx.records[1],...data}),false);
  assert.throws(()=>selectSample(inputs(20),30),/不足/);
  assert.throws(()=>selectSample(ctx,51),/数量/);
});

test('TP、FP、FN、TN 分开统计，未知不进分母，单条追问和实际可见分开',()=>{
  const ctx=inputs(),items=evaluate(ctx,ctx.records.slice(0,6)).items;
  for(const [i,target] of ['keep','drop','keep','drop','uncertain',undefined].entries()){
    const bucket=i%2?'out':'recent';
    items[i].before=items[i].after={bucket,rank:1,status:'unverified',questions:[]};
    items[i].reference={target};
  }
  items[1].review={target:'keep'};
  items[2].review={target:'drop'};
  items[0].reference.ask=['student'];
  items[1].reference.ask=['schoolEmail'];
  items[1].after.questions=[{field:'schoolEmail'}];
  items[2].reference.ask=[];
  const {metrics:m}=summarize({items});
  assert.deepEqual([m.judged,m.tp,m.fp,m.fn,m.tn],[4,1,1,1,1]);
  assert.deepEqual([m.askChecks,m.askHits,m.shouldAsk,m.askedCorrectly,m.reachable],[3,2,2,1,0]);
  assert.equal(m.voted,0);
});

test('可核验引文才被保留，缓存按正文和模型隔离，AI 输入没有个人档案',async t=>{
  const dir=await directory(t),ctx=inputs();
  const rows=[ctx.records[1],{...ctx.records[2],manualImport:true}];
  let calls=0;
  const options={dir,rows,config:model,analyze:async data=>{
    calls++;
    assert.deepEqual(Object.keys(data).sort(),['body','title','useMemory']);
    assert.equal(data.useMemory,false);
    return analyze();
  }};
  const result=await analyzeSample(options);
  assert.equal(result.get('item-1').extraction.entities.length,1);
  assert.equal(result.get('item-2').origin,'skipped');
  assert.equal((await analyzeSample(options)).get('item-1').origin,'cache');
  const ref={'item-1':{target:'keep',anchor:'学生认证',kinds:['condition']}};
  const report=evaluate(ctx,[rows[0]],result,ref);
  assert.equal(report.baseline.anchors,0);
  assert.equal(report.metrics.anchorHits,1);
  assert.equal(rows[0].extraction,undefined);
  assert.throws(()=>evaluate(ctx,[rows[0]],result,{'item-1':{anchor:'原文没有'}}),/依据/);
  rows[0].body+='本期条件有变';
  await analyzeSample(options);
  await analyzeSample({...options,config:{...model,model:'new'}});
  assert.equal(calls,3);
  assert.ok(!JSON.stringify(report).includes(model.apiKey));
});

test('连续 3 次失败停止发送，跳过、失败分开，错误文本不落报告',async t=>{
  const ctx=inputs(),rows=ctx.records.slice(0,5),dir=await directory(t);
  let calls=0;
  const results=await analyzeSample({dir,rows,config:model,analyze:async()=>{calls++;throw Error('private-error');}});
  const report=evaluate(ctx,rows,results);
  assert.equal(calls,3);
  assert.equal(report.metrics.failed,3);
  assert.equal(report.items[3].origin,'skipped');
  assert.ok(!JSON.stringify(report).includes('private-error'));
});

test('保存、覆盖、回读与同批复测保留原文和标注，移除来源文章后不再发给 AI',async t=>{
  const dir=await directory(t),ctx=inputs(),store=new EvaluationService({dir,snapshot:async()=>ctx,analyze,loadConfig:async()=>model});
  assert.equal((await store.get()).report,null);
  await assert.rejects(store.read('../bad'),/编号/);
  await assert.rejects(store.start({size:15}),/30/);
  const progress=await store.start({size:30,mode:'ai'});
  await assert.rejects(store.start(),/已有/);
  await store.job;
  assert.equal(progress.status,'done');
  const {report}=await store.get(),item=report.items[0];
  const vote={id:report.id,itemId:item.id,target:'keep',note:'我感兴趣',willing:'yes',anchor:'学生认证',ask:[],status:'unverified'};
  await assert.rejects(store.review({...vote,anchor:'根本没有的句子'}),/原文/);
  await assert.rejects(store.review({...vote,ask:['no-such-field']}),/追问/);
  const updated=await store.review(vote);
  assert.equal(updated.metrics.judged,1);
  assert.equal(updated.metrics.voted,1);
  assert.equal(updated.metrics.anchorHits,1);
  const live=ctx.records.find(x=>x.id===item.id);
  live.body+='新的内容';
  const second=await store.start({parent:report.id});await store.job;
  assert.equal(second.status,'done');
  const replay=await store.read(second.id);
  assert.deepEqual(replay.metrics,updated.metrics);
  assert.equal(replay.items[0].body,item.body);
  assert.equal(replay.items[0].origin,'replay');
  assert.equal((await store.list()).length,2);
  ctx.records.splice(ctx.records.indexOf(live),1);
  const third=await store.start({parent:report.id,mode:'ai'});await store.job;
  assert.equal(third.status,'error');
  assert.equal((await store.list()).length,2);
});

test('评测页面转义外部正文，过滤危险链接，零分母不展示虚假百分比',()=>{
  const ctx=inputs(),report=evaluate(ctx,ctx.records.slice(0,2));
  report.items[0].title='<script>bad()</script>';
  report.items[0].url='javascript:alert(1)';
  const html=renderEvaluation({report});
  assert.doesNotMatch(html,/<script>|javascript:|NaN|Infinity/);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/暂无评分/);
});

test('本机 API 可启动、查询进度、标注和读取历史报告',async t=>{
  const dir=await directory(t),store=new EvaluationService({dir,snapshot:async()=>inputs()});
  const server=createAppServer({evaluationService:store});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const request=(route,data)=>fetch('http://127.0.0.1:'+server.address().port+'/api/evaluations/'+route,
    data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{});
  assert.equal((await request('start',{size:30})).status,202);
  await store.job;
  const {progress}=await (await request('progress')).json();
  assert.equal(progress.status,'done');
  const {report}=await (await request('report?id='+progress.id)).json();
  const result=await request('review',{id:report.id,itemId:report.items[0].id,target:'drop',willing:'',note:''});
  assert.equal((await result.json()).metrics.fp,1);
  assert.equal((await request('report?id=bad')).status,400);
});

test('首页与离线对照分别限近 15 和 30 天发布，均排除近期核验的无日期活动',()=>{
  const ctx=inputs();
  const sample=[3,6,9,12,18,24].map(i=>ctx.records[i]);
  for(const row of sample)Object.assign(row,{sourceStatus:'active',firstSeenAt:'2026-10-03',verifiedAt:'2026-12-02'});
  sample[0].publishedAt='2026-11-20';
  sample[1].sourceStatus='ended';
  sample[2].verifiedAt='2026-10-12';
  sample[3].verifiedAt='2026-12-09';
  sample[4].expiresAt='2026-12-07';
  sample[5].publishedAt='2026-09-12';
  const original=structuredClone(ctx);
  const report=evaluate(ctx,sample,new Map(),{[sample[0].id]:{target:'keep'}});
  assert.equal(report.metrics.tp,0);
  assert.equal(report.metrics.timeExcluded,1);
  assert.equal(report.experiment.tp,1);
  assert.equal(report.metrics.review,0);
  assert.equal(report.metrics.recent,0);
  assert.equal(report.shownTrial,report.shownAfter+1);
  assert.equal(report.items[0].published,'2026-11-20');
  assert.deepEqual([report.window.days,report.trialWindow.days],[15,30]);
  assert.equal(report.items[2].trial.cause,'unknown');
  assert.deepEqual(ctx,original);
});

test('同批复测可固定报告日期，跨日复测分开处理，不重写原标注或重发 AI',async t=>{
  const ctx=inputs(),dir=await directory(t);
  const service=new EvaluationService({dir,snapshot:async()=>ctx,loadConfig:async()=>{throw Error('unexpected AI load')}});
  const base=await service.start({size:40});await service.job;
  const report=await service.read(base.id);
  ctx.now=new Date('2027-01-11T10:00:00Z');
  const fixed=await service.start({parent:base.id,useParentDate:true});await service.job;
  const replay=await service.read(fixed.id);
  assert.equal(replay.day,report.day);
  assert.deepEqual(replay.featured,report.featured);
  assert.deepEqual(replay.items.map(i=>i.fingerprint),report.items.map(i=>i.fingerprint));
  const shifted=await service.start({parent:base.id});await service.job;
  const today=await service.read(shifted.id);
  assert.notEqual(today.day,report.day);
  assert.equal(today.shownAfter,0);
  assert.deepEqual(await service.read(base.id),report);
});

test('候选命中与首页精选分开计分，未抽到的精选不算正确',()=>{
  const ctx=inputs(),selection=buildToday(ctx).featured;
  const first=ctx.records.find(r=>r.id===selection[0]);
  const other=ctx.records.find(r=>!selection.includes(r.id)&&r.title.includes('立减')&&r.publishedAt&&!r.body.includes('广告'));
  const report=evaluate(ctx,[first,other],new Map(),{[first.id]:{target:'keep'},[other.id]:{target:'keep'}});
  assert.equal(report.metrics.tp,2);
  assert.equal(report.metrics.picked,1);
  assert.equal(report.metrics.pickHits,1);
  assert.equal(report.metrics.firstHits,1);
  assert.equal(report.featured.length,8);
});
