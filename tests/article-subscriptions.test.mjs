import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {LocalLibrary} from '../lib/local-library.mjs';
import {parseFeed,collectSource} from '../lib/collector.mjs';
import {SubscriptionService,validateSubscriptionConfig,groundedEntities,defaultSubscriptions} from '../lib/article-subscriptions.mjs';
import {renderSubscriptionItem,formatBeijingTime} from '../dist/subscriptions-ui.mjs';
import {renderCollectionSettings,renderCollectionRuns} from '../dist/collection-ui.mjs';
import {createAppServer} from '../server.mjs';
import {PassThrough} from 'node:stream';

const source={id:'feed',name:'福利订阅',url:'https://example.com/feed.xml',kind:'rss',enabled:true,articleHosts:[]};
const config={apiKey:'do-not-export-secret',model:'test-model',baseUrl:'https://model.example.com/v1'};
const body='在读学生可以免费领取会员，需要学校邮箱认证，截止2026年12月31日。';
const item=(id=1,extra={})=>({title:'学生会员优惠 '+id,url:`https://example.com/posts/${id}`,snippet:body,feedText:body,feedContentComplete:true,publishedAt:'2026-12-06',...extra});
async function fixture(t,options={}) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'radar-subscriptions-'));
  t.after(async()=>{const parent=path.resolve(os.tmpdir())+path.sep;assert.ok(path.resolve(dir).startsWith(parent));await fs.rm(dir,{recursive:true,force:true});});
  const library=new LocalLibrary({cachePath:path.join(dir,'articles.json'),collector:async()=>({items:[item()],channel:'RSS',warnings:[]}),...options});
  const service=new SubscriptionService({library,now:()=>new Date('2026-12-06T01:00:00Z'),configLoader:async()=>config,analyze:async data=>({entities:[{kind:'condition',quote:'在读学生',start:0,end:4,attributes:{field:'student',value:'yes'}}]}),...options});
  await service.configure({sources:[source]});return {library,service};
}

test('RSS retains full content ahead of short summaries and handles Atom, dates and GUID links',()=>{
  const rss='<rss><item><title>学生会员福利</title><guid>https://example.com/posts/1</guid><pubDate>Sun, 06 Dec 2026 01:00:00 GMT</pubDate><description>短摘要</description><content:encoded><![CDATA[<p>'+body+'</p>]]></content:encoded></item></rss>';
  const [row]=parseFeed(rss,source.url);assert.equal(row.feedText,body);assert.equal(row.publishedAt,'Sun, 06 Dec 2026 01:00:00 GMT');assert.equal(row.url,item().url);
  const [atom]=parseFeed('<feed><entry><title>每周软件优惠</title><link rel="self" href="/self"/><link rel="alternate" href="/posts/2"/><published>2026-12-06T09:00:00+08:00</published><updated>2026-12-07</updated><content>免费工具</content></entry></feed>',source.url);
  assert.equal(atom.url,'https://example.com/posts/2');assert.equal(atom.publishedAt,'2026-12-06T09:00:00+08:00');
});

test('configuration rejects local URLs, duplicate sources, malformed domains and oversized budgets',()=>{
  for(const value of [null,{sources:[{...source,url:'http://127.0.0.1/'}]},{sources:[source,source]},{sources:[{...source,articleHosts:['localhost']}]},{maxExtract:0},{maxExtract:21},{enabled:'yes'},{dailyTime:'25:00'}])assert.throws(()=>validateSubscriptionConfig(value));
  assert.deepEqual(validateSubscriptionConfig({sources:[{...source,articleHosts:['mp.weixin.qq.com']}]}).sources[0].articleHosts,['mp.weixin.qq.com']);
});

test('daily scheduling uses Shanghai time, catches up once, and survives restart without another fetch',async t=>{
  let clock=new Date('2026-12-06T00:59:00Z'),calls=0;
  const {service,library}=await fixture(t,{now:()=>clock,collector:async()=>{calls++;return {items:[item()],channel:'RSS'};}});
  await service.tick();assert.equal(calls,0);
  clock=new Date('2026-12-06T01:01:00Z');await service.tick();await service.tick();assert.equal(calls,1);
  const restarted=new SubscriptionService({library:new LocalLibrary({cachePath:library.cachePath}),now:()=>clock});
  await restarted.tick();assert.equal((await restarted.status()).lastScheduledDay,'2026-12-06');assert.equal(calls,1);
  clock=new Date('2026-12-07T01:01:00Z');await service.tick();assert.equal(calls,2);
  await service.configure({enabled:false});clock=new Date('2026-12-08T01:01:00Z');await service.tick();assert.equal(calls,2);
});

test('subscription collection persists deduplicated articles and permits only explicit cross-domain article hosts',async t=>{
  const {service,library}=await fixture(t,{collector:async()=>({items:[item(),item(2,{url:'https://mp.weixin.qq.com/s/123'}),item(3,{url:'https://ads.example.org/posts/3'})],channel:'RSS'})});
  const result=await service.run();assert.equal(result.reports[0].added,1);assert.equal(result.reports[0].skipped,2);
  assert.equal((await service.run()).reports[0].added,0);
  await service.configure({sources:[{...source,articleHosts:['mp.weixin.qq.com']}]});await service.run();
  const page=await service.items();assert.equal(page.total,2);assert.ok(page.items.some(r=>r.url.startsWith('https://mp.weixin.qq.com/')));
  const search=await library.search({sources:[source],query:'学生'});assert.equal(search.results.length,2);
  assert.equal(JSON.stringify(page).includes(config.apiKey),false);
});

test('AI is opt-in, bounded per batch, cached by content and model, and gets no profile or memories',async t=>{
  let calls=0;
  const {service}=await fixture(t,{collector:async()=>({items:[item(1),item(2),item(3)],channel:'RSS'}),analyze:async(data,c)=>{calls++;assert.equal(data.useMemory,false);assert.equal(data.profile,undefined);assert.equal(c.apiKey,config.apiKey);return {entities:[{kind:'condition',quote:'在读学生',start:0,end:4}]};}});
  await service.run();assert.equal(calls,0);
  await service.configure({autoExtract:true,maxExtract:1});assert.equal((await service.run()).attempted,1);assert.equal(calls,1);
  await service.run();await service.run();assert.equal(calls,3);
  await service.run();assert.equal(calls,3);
  const page=await service.items();assert.equal(page.items[0].structured.conditions[0].quote,'在读学生');assert.equal(page.items[0].structured.scope,'article');assert.equal(page.items[0].rulesVerified,false);
  assert.equal(JSON.stringify(await service.status()).includes(config.apiKey),false);
});

test('missing model configuration keeps subscription text and reports the reason',async t=>{
  const {service}=await fixture(t,{configLoader:async()=>({})});await service.configure({autoExtract:true});
  const result=await service.run();assert.match(result.extractionMessage,/未配置/);assert.equal((await service.items()).total,1);
});

test('summary-only feeds read the original article once, while full feeds need no extra network',async t=>{
  let reads=0;
  const {service}=await fixture(t,{collector:async()=>({items:[item(1,{feedText:'仅有摘要',snippet:'仅有摘要',feedContentComplete:false}),item(2)],channel:'RSS'}),fetchPage:async url=>{reads++;return {url,text:'<article>'+body+'</article>'};}});
  await service.configure({autoExtract:true});await service.run();
  assert.equal(reads,1);assert.equal((await service.items()).items.filter(r=>r.extractionStatus==='complete').length,2);
  await service.run();assert.equal(reads,1);
});

test('evidence uses Unicode code point positions and rejects invented or malformed quotes',()=>{
  const text='🎁在读学生免费领取会员';
  const result=groundedEntities(text,[{kind:'condition',quote:'在读学生',start:1,end:5},{kind:'benefit',quote:'并不存在',start:0,end:4},{kind:'condition',quote:'在读学生',start:-1,end:4}]);
  assert.equal(result.length,1);assert.equal(result[0].quote,'在读学生');
});

test('manual WeChat text import requires no login or network and is deduplicated',async t=>{
  const {service}=await fixture(t,{fetchPage:async()=>{throw Error('must not fetch pasted content');}});
  const input={title:'公众号学生会员活动',url:'https://mp.weixin.qq.com/s/offer',text:body,publishedAt:''};
  const first=await service.importArticle(input),second=await service.importArticle(input);assert.equal(first.id,second.id);assert.equal(first.publicationStatus,'unknown');
  const analyzed=await service.extract(first.id);assert.equal(analyzed.extractionStatus,'complete');assert.equal(analyzed.structured.conditions.length,1);
  await assert.rejects(service.importArticle({...input,url:'http://localhost/'}));
});

test('failed sources and model errors retain cached articles and expose retryable states',async t=>{
  let fail=false;
  const {service}=await fixture(t,{collector:async()=>{if(fail)throw Error('network');return {items:[item()],channel:'RSS'};},analyze:async()=>{throw Error('provider secret must not leak');}});
  await service.run();fail=true;const report=await service.run();assert.equal(report.reports[0].status,'error');assert.equal((await service.items()).total,1);
  const record=(await service.items()).items[0];await assert.rejects(service.extract(record.id));
  const failed=(await service.items()).items[0];assert.equal(failed.extractionStatus,'error');assert.ok(failed.body);assert.equal(JSON.stringify(failed).includes('provider secret'),false);
});

test('simultaneous update and extraction requests coalesce and stale results never overwrite changed content',async t=>{
  let calls=0,release;const barrier=new Promise(resolve=>{release=resolve;});
  const {service,library}=await fixture(t,{analyze:async()=>{calls++;await barrier;return {entities:[{kind:'condition',quote:'在读学生',start:0,end:4}]};}});
  const run1=service.run(),run2=service.run();assert.equal(run1,run2);await run1;
  const id=(await service.items()).items[0].id;const task1=service.extract(id),task2=service.extract(id);assert.equal(task1,task2);
  await new Promise(resolve=>setImmediate(resolve));
  await library.write(data=>{data.articles[id].feedText='活动已修改，原有学生条件已经取消，需要重新确认新的活动要求。';});
  release();await task1;assert.equal(calls,1);assert.equal((await service.items()).items[0].extractionStatus,'pending');
});

test('subscription rendering escapes article text, evidence and executable links',()=>{
  const html=renderSubscriptionItem({title:'<img src=x onerror=alert(1)>',url:'javascript:alert(1)',sourceName:'<script>',body:'<script>alert(1)</script>',structured:{benefits:[{quote:'<iframe>'}]}},0);
  assert.ok(html.includes('&lt;img'));assert.ok(html.includes('href="#"'));assert.equal(html.includes('<script>'),false);assert.equal(html.includes('href="javascript:'),false);
});

test('subscription dates show Beijing time for UTC, GMT and timezone-free local timestamps',()=>{
  assert.equal(formatBeijingTime('2026-12-06T04:55:09.101Z'),'2026-12-06 12:55:09（北京时间）');
  assert.equal(formatBeijingTime('Sun, 06 Dec 2026 04:54:00 GMT'),'2026-12-06 12:54:00（北京时间）');
  assert.equal(formatBeijingTime('2026-12-06T20:55:09Z'),'2026-12-07 04:55:09（北京时间）');
  assert.equal(formatBeijingTime('2026-12-06 12:55:09'),'2026-12-06 12:55:09（北京时间）');
  assert.equal(formatBeijingTime('2026-12-06'),'2026-12-06（仅日期）');
  assert.equal(formatBeijingTime(null),'未知');
});

test('collection settings and logs keep Beijing time without a duplicate inbox or source editor',()=>{
  const settings={...defaultSubscriptions(),runs:[]};
  const html=renderCollectionSettings(settings,{enabled:true,hour:9,minute:0})+renderCollectionRuns({lastRun:{finishedAt:'2026-12-06T04:55:09.101Z'},runs:[{status:'done',finishedAt:'2026-12-06T04:55:09.101Z',reports:[]}]});
  assert.ok(html.includes('每天 09:00'));assert.ok(html.includes('2026-12-06 12:55:09'));
  assert.ok(html.includes('调用模型'));assert.equal(html.includes('2026-12-06T04:55'),false);
  assert.equal(html.includes('data-sub-item'),false);assert.equal(html.includes('source-form'),false);
});

test('collection and inbox retain older articles when a source has no newly published items today',async t=>{
  let calls=0;
  const {service}=await fixture(t,{collector:async()=>({channel:'RSS',items:[item(1,{publishedAt:'2026-11-30'}),item(2,{publishedAt:'2025-01-01'})]}),analyze:async()=>{calls++;return {entities:[]};}});
  await service.run();assert.equal((await service.items()).total,2);
  assert.equal((await service.run()).reports[0].added,0);
  await service.configure({autoExtract:true});await service.run();assert.equal(calls,1);
  assert.equal((await service.items()).total,2);
});

test('subscription HTTP routes reject cross-origin calls and expose settings, updates, imports and exports',async t=>{
  const {service}=await fixture(t);
  const server=createAppServer({subscriptionService:service,aiWorker:{close(){}}});
  t.after(()=>server.emit('close'));
  // Dispatch real request handlers in memory: no loopback socket permission needed.
  const call=(url,method='GET',body,headers={})=>new Promise(resolve=>{
    const req=new PassThrough();Object.assign(req,{url,method,headers:{host:'127.0.0.1:4318','content-type':'application/json',...headers}});
    const res={headersSent:false,writeHead(status){this.status=status;this.headersSent=true;},end(text){resolve({status:this.status,body:JSON.parse(text)});}};
    server.emit('request',req,res);req.end(body===undefined?'':JSON.stringify(body));
  });
  assert.equal((await call('/api/subscriptions')).body.timeZone,'Asia/Shanghai');
  assert.equal((await call('/api/subscriptions/config','POST',{dailyTime:'10:30'})).body.dailyTime,'10:30');
  assert.equal((await call('/api/subscriptions/config','POST',{enabled:false},{origin:'https://evil.example'})).status,403);
  assert.equal((await call('/api/subscriptions/run','POST',{})).status,202);if(service.job)await service.job;
  assert.equal((await call('/api/subscriptions/items')).body.total,1);
  assert.equal((await call('/api/subscriptions/items?offset=-1')).status,400);
  const imported=await call('/api/subscriptions/import','POST',{title:'微信活动信息',url:'https://mp.weixin.qq.com/s/1',text:body});
  assert.equal(imported.status,200);
  assert.equal((await call('/api/subscriptions/extract','POST',{id:imported.body.id})).body.extractionStatus,'complete');
  const exported=await call('/api/subscriptions/export');assert.equal(exported.body.total,2);assert.equal(JSON.stringify(exported).includes(config.apiKey),false);
});
