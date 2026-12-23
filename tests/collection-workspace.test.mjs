import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import {LocalLibrary} from '../lib/local-library.mjs';
import {SubscriptionService} from '../lib/subscriptions.mjs';
import {IntegratedSubscriptions} from '../lib/subscription-integration.mjs';
import {createAppServer} from '../server.mjs';

const now=()=>new Date('2026-12-09T05:00:00Z');
const body='在读学生可以领取一个月免费会员，需要学校邮箱认证，每位用户仅限领取一次。';
async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'radar-workspace-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let calls=0;
  const library=new LocalLibrary({cachePath:path.join(dir,'articles.json'),now,fetchPage:async()=>{throw Error('No network expected');}});
  const sources=new SubscriptionService({library,filePath:path.join(dir,'sources.json'),now});
  const articles=new IntegratedSubscriptions({library,sourceService:sources,now,configLoader:async()=>({apiKey:'mock-secret',model:'mock'}),analyze:async()=>{calls++;return {entities:[{kind:'condition',quote:'在读学生',start:0,end:4}]};}});
  await articles.init();
  await library.write(data=>{for(let i=0;i<25;i++)data.articles['old-'+i]={id:'old-'+i,title:'旧来源文章 '+i,url:'https://example.com/article/'+i,body,bodyFetchedAt:now().toISOString(),sourceKeys:['https://example.com/'],firstSeenAt:new Date(+now()-i*1000).toISOString(),lastSeenAt:now().toISOString(),publishedAt:'2026-12-09'};});
  return {library,sources,articles,calls:()=>calls};
}

test('one inbox can extract and export legacy, removed-source and manually imported articles without subscription markers',async t=>{
  const {library,articles,calls}=await fixture(t);
  const extracted=await articles.extract('old-24');assert.equal(extracted.extractionStatus,'complete');assert.equal(calls(),1);
  const saved=await articles.importArticle({title:'手动文章',url:'https://example.net/manual',text:body});
  const details=await articles.article('old-24');assert.equal(details.structured.conditions[0].quote,'在读学生');assert.equal(details.firstSeenAt,library.data.articles['old-24'].firstSeenAt);
  const exported=await articles.exportInbox();assert.equal(exported.total,26);assert.ok(exported.items.some(row=>row.id===saved.id));assert.ok(exported.items.some(row=>row.id==='old-24'));assert.equal(JSON.stringify(exported).includes('mock-secret'),false);
  assert.equal((await library.inbox()).total,26);assert.equal(calls(),1);
  await articles.extract('old-24');assert.equal(calls(),1);
  await assert.rejects(articles.article('missing'),{status:404});
});

test('extraction filters apply before paging and changed content stops showing cached evidence as complete',async t=>{
  const {library,articles}=await fixture(t);
  await articles.extract('old-24');
  const complete=await library.inbox({stage:'complete'});assert.equal(complete.total,1);assert.equal(complete.items[0].id,'old-24');assert.equal(complete.totalStored,25);
  assert.equal((await library.inbox({stage:'pending'})).nextOffset,20);
  assert.equal((await library.inbox({stage:'pending',offset:20})).items.length,4);
  await library.write(data=>{data.articles['old-24'].body+='更新了参与条件。';data.articles['old-23'].extraction={status:'error',message:'提取失败'};});
  assert.equal((await library.inbox({stage:'complete'})).total,0);assert.equal((await articles.article('old-24')).aiAnalysis,null);
  assert.equal((await library.inbox({stage:'error'})).items[0].id,'old-23');
  await assert.rejects(library.inbox({stage:'invalid'}),{code:'INVALID_STAGE'});
  await assert.rejects(library.inbox({offset:-1}),{code:'INVALID_PAGE'});
});

test('saving collection options leaves source identity, routing, scope and deletion history unchanged',async t=>{
  const {sources,articles}=await fixture(t);
  await sources.save({name:'订阅',url:'https://example.com/feed',kind:'rss',enabled:false,networkMode:'proxy',articleHosts:['mp.weixin.qq.com'],restrictArticleHosts:true});
  await sources.save({name:'归档',url:'https://example.net/feed',kind:'rss'});await sources.remove((await sources.state()).sources.find(row=>row.name==='归档').id);
  const before=await sources.state();
  await articles.configure({enabled:false,dailyTime:'10:45',autoExtract:false,maxExtract:3});
  const after=await sources.state();assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.deletedSources,before.deletedSources);assert.equal(after.schedule.hour,10);assert.equal(after.schedule.minute,45);assert.equal(after.schedule.enabled,false);
  assert.equal((await articles.status()).maxExtract,3);
});

test('unified detail, stage and export endpoints are local-only and reads never call a model',async t=>{
  const {library,sources,articles,calls}=await fixture(t);
  const server=createAppServer({localLibrary:library,subscriptions:sources,subscriptionService:articles,aiWorker:{close(){}}});t.after(()=>server.emit('close'));
  const call=(url,headers={})=>new Promise(resolve=>{const req=new PassThrough();Object.assign(req,{url,method:'GET',headers:{host:'127.0.0.1:4318',...headers}});const res={writeHead(status){this.status=status;},end(text){resolve({status:this.status,body:JSON.parse(text)});}};server.emit('request',req,res);req.end();});
  assert.equal((await call('/api/inbox?stage=pending')).body.total,25);
  assert.equal((await call('/api/inbox?stage=invalid')).status,400);
  assert.equal((await call('/api/inbox/article?id=old-24')).body.extractionStatus,'pending');
  assert.equal((await call('/api/inbox/export')).body.total,25);
  assert.equal((await call('/api/inbox/export',{origin:'https://evil.example'})).status,403);assert.equal(calls(),0);
});
