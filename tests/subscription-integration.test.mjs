import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import {LocalLibrary} from '../lib/local-library.mjs';
import {SubscriptionService as SourceSubscriptions} from '../lib/subscriptions.mjs';
import {SubscriptionService as ArticleSubscriptions} from '../lib/article-subscriptions.mjs';
import {IntegratedSubscriptions} from '../lib/subscription-integration.mjs';
import {createAppServer} from '../server.mjs';

const body='在读学生可以领取一个月免费会员，需使用学校邮箱核验，每位用户仅限领取一次。';
const source={id:'feed',name:'公众号 RSS',url:'https://feeds.example.com/rss',kind:'rss',enabled:true,networkMode:'direct',articleHosts:['mp.weixin.qq.com']};
const clock=()=>new Date('2026-12-06T02:00:00Z');
async function setup(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'radar-integrated-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let reads=0,calls=0;
  const library=new LocalLibrary({cachePath:path.join(dir,'articles.json'),now:clock,collector:async owner=>{
    reads++;assert.equal(owner.networkMode,'direct');
    return {channel:'RSS',collectedAt:clock().toISOString(),items:[{title:'学生会员公开优惠',url:'https://mp.weixin.qq.com/s/example',body,bodyOrigin:'feed',feedText:body,feedContentComplete:true,publishedAt:'2026-12-06'}]};
  }});
  const legacy=new ArticleSubscriptions({library,now:clock});await legacy.configure({sources:[source],dailyTime:'08:30',autoExtract:true,maxExtract:1});
  const sources=new SourceSubscriptions({library,filePath:path.join(dir,'subscriptions.json'),now:clock});
  const articles=new IntegratedSubscriptions({library,sourceService:sources,now:clock,configLoader:async()=>({apiKey:'mock-only',model:'mock-model'}),analyze:async data=>{
    calls++;assert.equal(data.useMemory,false);assert.equal(data.profile,undefined);
    return {entities:[{kind:'condition',quote:'在读学生',start:0,end:4}]};
  }});
  await articles.init();return {dir,library,sources,articles,counts:()=>({reads,calls})};
}
test('existing subscriptions migrate once and both APIs share source edits, network routes and the daily schedule',async t=>{
  const {sources,articles,library,dir}=await setup(t);
  let state=await sources.state();assert.equal(state.sources.length,1);assert.equal(state.sources[0].networkMode,'direct');assert.deepEqual(state.sources[0].articleHosts,['mp.weixin.qq.com']);assert.equal(state.schedule.hour,8);assert.equal(state.schedule.minute,30);
  await sources.save({...state.sources[0],name:'已修改的公众号 RSS',enabled:false});
  assert.equal((await articles.status()).sources[0].enabled,false);
  await articles.configure({dailyTime:'10:15',sources:[{...(await articles.status()).sources[0],enabled:true}]});
  state=await sources.state();assert.equal(state.schedule.hour,10);assert.equal(state.schedule.minute,15);assert.equal(state.sources.length,1);assert.equal(state.sources[0].name,'已修改的公众号 RSS');
  const restartedSources=new SourceSubscriptions({library,filePath:path.join(dir,'subscriptions.json'),now:clock});
  const restarted=new IntegratedSubscriptions({library,sourceService:restartedSources,now:clock});await restarted.init();
  assert.equal((await restarted.status()).dailyTime,'10:15');assert.equal((await restarted.status()).sources.length,1);
});
test('one source job populates both inboxes and performs at most one cached extraction across both entry points',async t=>{
  const {sources,articles,library,counts}=await setup(t);
  await sources.startRun();await sources.idle();
  assert.deepEqual(counts(),{reads:1,calls:1});
  const modern=await library.inbox(),legacy=await articles.items();
  assert.equal(modern.total,1);assert.equal(legacy.total,1);assert.equal(modern.items[0].id,legacy.items[0].id);
  assert.equal(legacy.items[0].structured.conditions[0].quote,'在读学生');assert.equal(legacy.items[0].sourceName,source.name);
  await articles.run();assert.deepEqual(counts(),{reads:1,calls:1});
  await sources.remove((await sources.state()).sources[0].id);assert.equal((await articles.status()).sources.length,0);
  assert.equal((await library.inbox()).total,1);
});
test('source removal from the advanced editor is recoverable in the canonical source list',async t=>{
  const {sources,articles}=await setup(t);const id=(await sources.state()).sources[0].id;
  await articles.configure({sources:[]});assert.equal((await sources.state()).sources.length,0);assert.equal((await sources.state()).deletedSources.length,1);
  await sources.remove(id,true);assert.equal((await articles.status()).sources.length,1);assert.equal((await articles.status()).sources[0].id,id);
});
test('full RSS text from the old cache becomes visible in the new inbox without losing identity or first entry time',async t=>{
  const {library,sources}=await setup(t);
  await library.write(data=>{data.articles.old={id:'old',title:'保留的公开推文',url:'https://mp.weixin.qq.com/s/old',sourceKeys:[source.url],feedText:body,feedContentComplete:true,body:'',firstSeenAt:'2026-11-30T01:00:00Z',lastSeenAt:clock().toISOString()};});
  const restarted=new IntegratedSubscriptions({sourceService:sources,library,now:clock});await restarted.init();
  const article=await library.inboxArticle('old');assert.equal(article.body,body);assert.equal(article.bodyOrigin,'feed');assert.equal(article.firstSeenAt,'2026-11-30T01:00:00Z');
  assert.equal((await library.inbox()).total,1);
});
test('merged server exposes both subscription APIs and the upstream portrait routes without AI calls on reads',async t=>{
  const {sources,library}=await setup(t);let modelCalls=0;
  const server=createAppServer({localLibrary:library,subscriptions:sources,portrait:{state:async()=>({facts:[]})},aiConfigLoader:async()=>{throw Error('No model configuration read on these routes');},aiWorker:{close(){},call(){modelCalls++;throw Error('No model');}}});
  t.after(()=>server.emit('close'));
  const call=(url,method='GET',body,headers={})=>new Promise(resolve=>{
    const req=new PassThrough();Object.assign(req,{url,method,headers:{host:'127.0.0.1:4318','content-type':'application/json',...headers}});
    const res={headersSent:false,writeHead(status){this.status=status;this.headersSent=true;},end(text){resolve({status:this.status,body:JSON.parse(text)});}};
    server.emit('request',req,res);req.end(body===undefined?'':JSON.stringify(body));
  });
  assert.equal((await call('/api/subscriptions/state')).body.sources.length,1);
  assert.equal((await call('/api/subscriptions')).body.sources.length,1);
  assert.equal((await call('/api/portrait/state')).status,200);
  assert.equal((await call('/api/subscriptions/run','POST',{})).status,202);await sources.idle();
  assert.equal((await call('/api/inbox')).body.total,1);assert.equal((await call('/api/subscriptions/items')).body.total,1);
  assert.equal((await call('/api/subscriptions/export')).body.total,1);assert.equal(modelCalls,0);
  assert.equal((await call('/api/subscriptions/config','POST',{autoExtract:false},{origin:'https://evil.example'})).status,403);
});

test('automatic extraction only spends the configured quota on new relevant public articles',async t=>{
  const {library,sources,articles}=await setup(t);
  const calls=[];
  articles.analyze=async data=>{
    calls.push(data);
    return {entities:[]};
  };
  const rows=[
    {id:1,title:'抽红包签到',body:'签到有机会获得随机小礼品。请查看详细操作步骤，活动资格须以发布页面为准。'},
    {id:2,title:'南京支付立减活动',body:'通过指定支付方式完成消费后可领取立减福利，具体活动金额以页面为准。'},
    {id:3,title:'江苏支付立减旧活动',body:'已过时效的活动即便有标题和足够的原文长度，也不应花费本次采集的模型额度。',old:true},
    {id:4,title:'学生免费会员体验活动',body}
  ];
  library.collector=async()=>({channel:'RSS',collectedAt:clock().toISOString(),items:rows.map(item=>({
    title:item.title,url:'https://mp.weixin.qq.com/s/test-'+item.id,body:item.body,bodyOrigin:'feed',feedText:item.body,
    feedContentComplete:true,publishedAt:item.old?'2026-08-22':'2026-12-05'
  }))});
  await sources.startRun();await sources.idle();
  assert.equal(calls.length,1);
  assert.equal(calls[0].title,rows[1].title);
  assert.deepEqual(Object.keys(calls[0]).sort(),['body','title','useMemory']);
  assert.equal(calls[0].useMemory,false);
  await sources.startRun();await sources.idle();
  assert.equal(calls.length,1,'cache reuse must not extract an unchanged backlog');
});
