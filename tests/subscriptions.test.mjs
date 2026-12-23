import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {SubscriptionService,dailyDue} from '../lib/subscriptions.mjs';
import {LocalLibrary} from '../lib/local-library.mjs';
import {createAppServer} from '../server.mjs';
import {collectSource} from '../lib/collector.mjs';

async function setup(t,options={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'push-library-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let now=new Date('2026-12-03T02:00:00Z'),calls=0;
  const library=new LocalLibrary({cachePath:path.join(dir,'articles.json'),now:()=>now,promptVersion:'test',collector:async owner=>{
    calls++;if(options.fail?.(owner))throw Error('network failure');
    return {channel:'RSS',collectedAt:now.toISOString(),items:[{title:'免费推送',url:'https://articles.example.com/posts/1',publishedAt:options.publishedAt??null,body:'公开推送正文，保存后可以查看原文和来源。',bodyOrigin:'feed',snippet:'推送摘要'}]};
  }});
  const service=new SubscriptionService({library,filePath:path.join(dir,'subscriptions.json'),now:()=>now});
  t.after(()=>service.stop());return {dir,library,service,setNow:value=>{now=new Date(value);},calls:()=>calls};
}
const feed={name:'测试 RSS',url:'https://feeds.example.com/rss',kind:'rss',enabled:true};

test('server-side sources survive restart; duplicate URL variants are rejected; deletion is reversible',async t=>{
  const {service,library}=await setup(t);const row=await service.save(feed);
  await assert.rejects(service.save({...feed,url:feed.url+'?utm_source=test'}),{code:'DUPLICATE_SOURCE'});
  const restarted=new SubscriptionService({library,filePath:service.filePath});assert.equal((await restarted.state()).sources[0].id,row.id);
  await service.save({id:row.id,enabled:false});await service.remove(row.id);assert.equal((await service.state()).sources.length,0);
  await service.remove(row.id,true);assert.equal((await service.state()).sources[0].enabled,false);
  await assert.rejects(service.save({...feed,url:'http://127.0.0.1/private'}),{code:'INVALID_SOURCE'});
});

test('legacy migration is one-time, preserves IDs and does not enable deleted or paused sources',async t=>{
  const {service}=await setup(t);
  await service.migrate({sources:[{...feed,id:'kept',enabled:false}],deletedSources:[{source:{id:'deleted',name:'旧来源',url:'https://old.example.com'},deletedAt:'2026-12-01T00:00:00Z'}]});
  const state=await service.state();assert.equal(state.sources[0].id,'kept');assert.equal(state.sources[0].enabled,false);assert.equal(state.deletedSources[0].source.enabled,false);
  assert.equal((await service.migrate({sources:[{name:'不要迁入',url:'https://new.example.com'}]})).migrated,0);
});

test('Shanghai daily boundary is exact and one daily run is persisted across service restarts',async t=>{
  const {service,library,setNow,calls}=await setup(t);await service.save(feed);
  setNow('2026-12-03T00:59:00Z');await service.tick();assert.equal(calls(),0);
  setNow('2026-12-03T01:00:00Z');await Promise.all([service.tick(),service.tick()]);await service.idle();assert.equal(calls(),1);
  assert.equal((await service.state()).lastRun.reason,'daily');
  const restarted=new SubscriptionService({library,filePath:service.filePath,now:()=>new Date('2026-12-03T10:00:00Z')});await restarted.tick();await restarted.idle();assert.equal(calls(),1);
  setNow('2026-12-04T02:00:00Z');await service.tick();await service.idle();assert.equal(calls(),2);
  assert.equal((await library.status()).articleCount,1);
});

test('late startup catches up once; paused sources and disabled schedule issue no requests',async t=>{
  const {service,calls}=await setup(t);await service.save({...feed,enabled:false});await service.tick();assert.equal(calls(),0);
  const row=(await service.state()).sources[0];await service.save({id:row.id,enabled:true});await service.setSchedule({enabled:false,hour:9,minute:0});await service.tick();assert.equal(calls(),0);
  await service.setSchedule({enabled:true,hour:9,minute:0});await service.tick();await service.idle();assert.equal(calls(),1);
  await service.tick();assert.equal(calls(),1);
  assert.equal(dailyDue({enabled:true,hour:9,minute:0,lastStartedDay:'2026-12-03'},new Date('2026-12-03T20:00:00Z')),false);
});

test('manual and daily updates coalesce; one failed source does not lose successful content',async t=>{
  const {service,library,calls}=await setup(t,{fail:owner=>owner.name==='失败来源'});
  await service.save(feed);await service.save({name:'失败来源',url:'https://bad.example.com/'});
  await Promise.all([service.startRun(),service.startRun(),service.tick()]);await service.idle();
  assert.equal(calls(),2);const state=await service.state();assert.equal(state.lastRun.status,'partial');assert.equal(state.lastRun.added,1);assert.equal((await library.status()).articleCount,1);
  assert.equal(state.sources.find(s=>s.name==='失败来源').lastError,'更新未完成，已有内容已保留');
  await service.tick();assert.equal(calls(),2);
});

test('information warehouse includes old, ended and undated content without analysis filters',async t=>{
  const {service,library}=await setup(t,{publishedAt:'2020-01-01'});await service.save(feed);await service.startRun();await service.idle();
  const inbox=await library.inbox();assert.equal(inbox.total,1);assert.equal(inbox.items[0].publishedAt,'2020-01-01');assert.equal(inbox.todayAdded,1);
  assert.equal((await library.inbox({query:'公开正文不匹配'})).total,0);
  const row=await library.inboxArticle(inbox.items[0].id);assert.match(row.body,/公开推送正文/);assert.equal(row.url,'https://articles.example.com/posts/1');
  await assert.rejects(library.inbox({period:'invalid'}),{code:'INVALID_SCOPE'});
});

test('inbox and subscriptions routes do not load AI configuration or call model/search APIs',async t=>{
  const {service,library}=await setup(t);const server=createAppServer({localLibrary:library,subscriptions:service,aiConfigLoader:async()=>{throw Error('AI config must not be read');},configLoader:async()=>{throw Error('Search config must not be read');},aiWorker:{close(){},call(){throw Error('No AI');}}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const base=`http://127.0.0.1:${server.address().port}`,post=(action,body)=>fetch(base+'/api/subscriptions/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post('save',feed)).status,200);assert.equal((await post('run',{})).status,202);await service.idle();
  const r=await(await fetch(base+'/api/inbox')).json();assert.equal(r.total,1);
  assert.equal((await fetch(base+'/api/subscriptions/state')).status,200);
  const denied=await fetch(base+'/api/subscriptions/run',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://evil.example'},body:'{}'});assert.equal(denied.status,403);
});

test('corrupt source configuration is never replaced with defaults',async t=>{
  const {service}=await setup(t);await fs.writeFile(service.filePath,'bad JSON');
  await assert.rejects(service.save(feed),{code:'SUBSCRIPTIONS_READ'});assert.equal(await fs.readFile(service.filePath,'utf8'),'bad JSON');
});

test('actual RSS parsing preserves full feed text and short titles across article domains',async t=>{
  const {dir}=await setup(t);let requests=0;
  const library=new LocalLibrary({cachePath:path.join(dir,'rss-articles.json'),now:()=>new Date('2026-12-03T02:00:00Z'),promptVersion:'test',
    collector:collectSource,fetchPage:async url=>{requests++;return {url,text:'<rss><channel><item><title>福利</title><link>https://articles.example.com/posts/offer</link><description>简短摘要</description><content:encoded><![CDATA[<article><p>'+('完整推送正文。'.repeat(1000))+'</p></article>]]></content:encoded><pubDate>Thu, 3 Dec 2026 09:00:00 +0800</pubDate></item></channel></rss>'};}});
  const result=await library.collect(feed);assert.equal(requests,1);assert.equal(result.itemCount,1);
  const inbox=await library.inbox(),detail=await library.inboxArticle(inbox.items[0].id);
  assert.equal(detail.title,'福利');assert.equal(detail.bodyOrigin,'feed');assert(detail.body.length>4000);assert.equal(detail.url,'https://articles.example.com/posts/offer');
});

test('invalid RSS responses preserve existing warehouse records and report a clear error',async t=>{
  const {dir}=await setup(t);
  const library=new LocalLibrary({cachePath:path.join(dir,'rss-invalid.json'),promptVersion:'test',collector:collectSource,fetchPage:async url=>({url,text:'<html><h1>访问失败</h1></html>'})});
  await assert.rejects(library.collect(feed),{code:'INVALID_FEED'});assert.equal((await library.inbox()).total,0);
});

test('empty RSS is a successful no-new-items update; description-only feeds retain the available content',async()=>{
  const empty=await collectSource(feed,{listOnly:true,fetchPage:async url=>({url,text:'<rss><channel></channel></rss>'})});
  assert.equal(empty.channel,'RSS');assert.equal(empty.items.length,0);assert.deepEqual(empty.warnings,[]);
  const described=await collectSource(feed,{listOnly:true,fetchPage:async url=>({url,text:'<rss><item><title>推送</title><link>https://articles.example.com/posts/2</link><description><![CDATA[<p>推送提供的摘要正文</p>]]></description></item></rss>'})});
  assert.equal(described.items[0].body,'推送提供的摘要正文');assert.equal(described.items[0].bodyOrigin,'feed');
});

test('RSS content changes beyond the preview update one stored record and keep first entry time',async t=>{
  const {dir}=await setup(t);let version=1,now=new Date('2026-12-03T02:00:00Z');
  const library=new LocalLibrary({cachePath:path.join(dir,'rss-changes.json'),now:()=>now,promptVersion:'test',collector:async()=>({channel:'RSS',collectedAt:now.toISOString(),items:[{title:'同一推送',url:'https://articles.example.com/posts/versioned',snippet:'不变的摘要',bodyOrigin:'feed',body:'正文'.repeat(3000)+'版本'+version}]})});
  await library.collect(feed);const before=(await library.inbox()).items[0];
  version=2;now=new Date('2026-12-03T02:02:00Z');const refreshed=await library.collect(feed);
  assert.equal(refreshed.added,0);assert.equal(refreshed.changed,1);assert.equal((await library.inbox()).total,1);
  const after=await library.inboxArticle(before.id);assert.equal(after.firstSeenAt,before.firstSeenAt);assert.match(after.body,/版本2$/);
});
