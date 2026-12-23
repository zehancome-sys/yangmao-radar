import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {LocalLibrary,localQueryMatches} from '../lib/local-library.mjs';
import {articlePublication,parseFeed} from '../lib/collector.mjs';
import {createAppServer} from '../server.mjs';
const owner={id:'a',name:'来源A',url:'https://a.com/',enabled:true};
const config={apiKey:'mock-secret',model:'mock',baseUrl:'https://models.example.com/v1'};
const prefs={wanted:'免费会员，支付立减，AI',excluded:'看广告'};
const now=()=>new Date('2026-11-27T09:00:00Z');
const article=(index=1,extra={})=>({title:'免费领取 AI 会员 '+index,url:`https://a.com/posts/${index}`,snippet:'免费领取一个月 AI 会员，需按原文完成认证，活动真实资格待核验。'.repeat(2),publishedAt:'2026-11-27',...extra});
async function fixture(t,options={}){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'yangmao-cache-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return new LocalLibrary({cachePath:path.join(dir,'articles.json'),now,promptVersion:'test-v1',...options});}
const searchInput=(extra={})=>({sources:[owner],query:'免费会员',preferences:prefs,...extra});
const model=async data=>({items:data.items.map(item=>({id:item.id,decision:'keep',reasonCode:'relevant',reason:'有明确免费会员权益，继续核验',evidence:item.title}))});

test('list refresh persists locally, deduplicates links and avoids article or model calls',async t=>{
  let requests=0;const library=await fixture(t,{collector:async(_input,options)=>{requests++;assert.equal(options.listOnly,true);return {items:[article(),article(1,{url:'https://www.a.com/posts/1?utm_source=x'}),article(2,{publishedAt:'2026-10-01'})],channel:'RSS',collectedAt:now().toISOString()};}});
  const initial=await library.collect(owner);assert.equal(initial.added,2);assert.equal(initial.unchanged,1);
  const again=await library.collect(owner);assert.equal(again.added,0);assert.equal(again.reusedList,true);assert.equal(requests,1);
  const restarted=new LocalLibrary({cachePath:library.cachePath,now,promptVersion:'test-v1'});
  const result=await restarted.search(searchInput(),config);assert.equal(result.rawCount,2);assert.equal(result.outsideDateCount,1);assert.equal(result.results.length,1);assert.equal(result.requestCount,0);
  await assert.rejects(restarted.search(searchInput({sources:[{...owner,enabled:false}]}),config),{code:'EMPTY_SCOPE'});
  assert.equal((await restarted.status()).articleCount,2);
});

test('only new relevant candidates call AI; keywords reuse cache while changed preferences and content invalidate it',async t=>{
  let version=1,calls=0;const library=await fixture(t,{collector:async()=>({items:[article(1,{title:'免费领取 AI 会员 '+version}),article(2,{title:'公司招聘职位介绍',snippet:'招聘信息，与会员活动无关'})],collectedAt:new Date(+now()-120000).toISOString(),channel:'网页'})});
  await library.collect(owner);
  const run=async(input=searchInput())=>{const result=await library.search(input,config);return library.filter({...input,ids:result.results.map(row=>row.id)},config,async data=>{calls++;assert.equal(data.query,'');assert.equal(data.profile,undefined);return model(data);});};
  assert.equal((await run()).sent,1);assert.equal(calls,1);
  const reused=await run(searchInput({query:'AI'}));assert.equal(reused.reused,1);assert.equal(reused.sent,0);assert.equal(calls,1);
  await run(searchInput({preferences:{...prefs,excluded:'广告，开户'}}));assert.equal(calls,2);
  version=2;assert.equal((await library.collect(owner)).changed,1);assert.equal((await run()).sent,1);assert.equal(calls,3);
});

test('body reads are bounded and reused, unknown dates stay pending and explicit old dates never reach AI',async t=>{
  let reads=0,calls=0;const library=await fixture(t,{collector:async()=>({items:Array.from({length:6},(_,i)=>article(i,{publishedAt:null,snippet:''})),collectedAt:now().toISOString(),channel:'网页'}),fetchPage:async url=>{reads++;return {url,text:`<meta property="article:published_time" content="${url.endsWith('/0')?'2020-01-01':'2026-11-27'}"><article>公开免费会员活动正文，需要核验资格。${'活动说明。'.repeat(10)}</article>`};}});
  await library.collect(owner);assert.equal((await library.search(searchInput(),config)).results.length,0);
  const result=await library.search(searchInput({dateScope:'review'}),config),input={...searchInput({dateScope:'review'}),ids:result.results.map(row=>row.id)};
  const first=await library.filter(input,config,async data=>{calls++;return model(data);});assert.equal(reads,4);assert.equal(first.sent,3);assert.equal(first.items.filter(row=>row.pending).length,2);assert.equal(calls,1);
  const nextSearch=await library.search(searchInput({dateScope:'review'}),config);assert.equal(nextSearch.results.length,2);
  const second=await library.filter({...input,ids:nextSearch.results.map(row=>row.id)},config,async data=>{calls++;return model(data);});assert.equal(reads,6);assert.equal(second.sent,2);assert.equal(second.reused,0);assert.equal(calls,2);
  const recent=await library.search(searchInput(),config);assert.equal(recent.results.length,5);assert.equal(recent.cachedAICount,5);
  const cached=await library.cachedBody(article(1).url);assert.equal(cached.cached,true);
});

test('simultaneous screening is serialized and incomplete responses are retriable without losing articles',async t=>{
  let calls=0;const library=await fixture(t,{collector:async()=>({items:[article()],channel:'RSS',collectedAt:now().toISOString()})});await library.collect(owner);
  const found=await library.search(searchInput(),config),input={...searchInput(),ids:[found.results[0].id]};
  await assert.rejects(library.filter(input,config,async()=>({bad:true})),{code:'AI_FILTER_FORMAT'});assert.equal((await library.search(searchInput(),config)).pendingCount,1);
  const results=await Promise.all([1,2].map(()=>library.filter(input,config,async data=>{calls++;await new Promise(resolve=>setTimeout(resolve,10));return model(data);})));
  assert.equal(calls,1);assert.equal(results.reduce((sum,row)=>sum+row.sent,0),1);assert.equal(results.reduce((sum,row)=>sum+row.reused,0),1);
});

test('a content change while AI is working cannot save a stale judgment against new content',async t=>{
  let version=1;const library=await fixture(t,{collector:async()=>({items:[article(1,{title:'免费会员版本'+version})],channel:'RSS',collectedAt:new Date(+now()-120000).toISOString()})});await library.collect(owner);
  const found=await library.search(searchInput(),config);
  const result=await library.filter({...searchInput(),ids:[found.results[0].id]},config,async data=>{version=2;await library.collect(owner);return model(data);});
  assert.equal(result.items[0].pending,true);assert.equal((await library.search(searchInput(),config)).pendingCount,1);
});

test('browser migration retains existing cache and local querying respects topic OR and keyword AND',async t=>{
  const library=await fixture(t);await library.importBrowser({items:[{...article(),source:owner,body:'已读取正文'}]});
  assert.equal((await library.importBrowser({items:[{...article(1,{title:'过时浏览器副本'}),source:owner}]})).added,0);
  const found=await library.search(searchInput(),config);assert.equal(found.results[0].title,article().title);assert.equal(found.results[0].body,'已读取正文');
  assert(localQueryMatches('微信支付立减金活动','免费会员，支付立减'));assert(localQueryMatches('学生认证免费会员','学生 免费会员'));assert(!localQueryMatches('免费会员活动','学生 免费会员'));assert(!localQueryMatches('daily updates','AI'));
});

test('publication evidence distinguishes original publication from feed/article modification dates',()=>{
  assert.equal(parseFeed('<entry><title>免费会员消息</title><link href="https://a.com/posts/1"/><updated>2026-11-27</updated></entry>',owner.url)[0].publishedAt,null);
  assert.equal(articlePublication('<meta property="article:modified_time" content="2026-11-27"><article>最后更新于2026-11-27</article>').publishedAt,null);
  assert.equal(articlePublication('<script type="application/ld+json">{"@type":"BlogPosting","datePublished":"2026-11-26"}</script>').publishedAt,'2026-11-26');
  assert.equal(articlePublication('<article><time datetime="2026-11-26">日期</time></article>').publishedAt,'2026-11-26');
  assert.equal(articlePublication('<script type="application/ld+json">{"@content":"https://ziyuan.baidu.com/contexts/cambrian.jsonld","pubDate":"2026-10-23T22:21:00","upDate":"2026-11-27T00:00:00"}</script>').publishedAt,'2026-10-23T22:21:00');
});

test('local routes work without search keys and never forward client profile or credentials to AI',async t=>{
  const library=await fixture(t,{collector:async()=>({items:[article()],channel:'RSS',collectedAt:now().toISOString()})});let bochaCalls=0,aiCalls=0;
  const server=createAppServer({localLibrary:library,configLoader:async()=>({apiKey:''}),search:async()=>{bochaCalls++;throw Error();},aiConfigLoader:async()=>config,aiWorker:{close(){},async call(action,data){aiCalls++;assert.equal(action,'filter-search');assert.equal(data.profile,undefined);assert.equal(data.apiKey,undefined);return model(data);}}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const base=`http://127.0.0.1:${server.address().port}`,post=(action,data,headers={})=>fetch(base+'/api/local/'+action,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
  assert.equal((await post('collect',owner)).status,200);
  const found=await(await post('search',searchInput())).json();assert.equal(found.provider,'local');
  const filtered=await(await post('filter',{...searchInput(),ids:[found.results[0].id],profile:{bank:'private'},apiKey:'client-secret'})).json();assert.equal(filtered.sent,1);assert.equal(bochaCalls,0);assert.equal(aiCalls,1);assert(!JSON.stringify(filtered).includes('secret'));
  assert.equal((await post('collect',owner,{Origin:'https://evil.com'})).status,403);
});

test('原文和 RSS 只认发布证据，区分更新、活动日期和冲突',()=>{
  const pub='<meta property="article:published_time" content="2026-11-22">';
  const parse=body=>articlePublication('<article>'+body+'</article>');
  assert.equal(parse('<header>发布时间：2026年11月23日</header>').publishedAt,'2026年11月23日');
  assert.equal(parse('本活动截至 <time datetime="2026-11-25">明天</time>').publishedAt,null);
  assert.equal(parse('<time datetime="2026-11-25">2026-11-25</time> 截止').publishedAt,null);
  assert.equal(parse('<time itemprop="dateModified" datetime="2026-11-27">更新</time>').publishedAt,null);
  assert.equal(parse(pub+'<header>发布于 2026-11-23</header>').dateConflict,true);
  const entry=fields=>parseFeed('<rss><item><title>会员福利</title><link>https://a.com/a</link>'+fields+'</item></rss>',owner.url)[0];
  assert.equal(entry('<updated>2026-11-27</updated>').publishedAt,null);
  assert.equal(entry('<dcterms:issued>2026-11-20</dcterms:issued>').publishedAt,'2026-11-20');
  assert.equal(entry('<published>2026-11-20</published><pubDate>2026-11-22</pubDate>').publishedAt,null);
});

test('按发布日期筛选信息库，手动查原文只补可信日期并保留原文、截止时间和待核验内容',async t=>{
  let requests=0;
  const items=['2026-11-13','2026-11-12','2026-11-28',null,null,null,null].map((publishedAt,i)=>article(i,{publishedAt,body:'入库时的原文内容'}));
  const library=await fixture(t,{collector:async()=>({items,collectedAt:now().toISOString(),channel:'网页'}),fetchPage:async url=>{
    requests++;
    if(url.endsWith('/6'))return {url:'https://a.com/changed',text:''};
    const meta='<meta property="article:published_time" content="2026-11-20">';
    return {url,text:url.endsWith('/3')?meta:url.endsWith('/4')?'<meta itemprop="dateModified" content="2026-11-25">':meta+'<article>发布于 2026-11-23</article>'};
  }});
  await library.collect(owner);
  const total=async period=>(await library.inbox({period})).total;
  const id=i=>Object.values(library.data.articles).find(x=>x.url.endsWith('/'+i)).id;
  assert.equal(await total('recent15'),1);
  assert.equal(await total('undated'),4);
  assert.equal(await total('today'),7);
  assert.equal(await library.checkPublication(id(0)),'known');
  assert.equal(requests,0);
  await library.write(data=>{data.articles[id(3)].expiresAt='2026-11-30';});
  assert.equal(await library.checkPublication(id(3)),'confirmed');
  const updated=await library.inboxArticle(id(3));
  assert.equal(updated.body,'入库时的原文内容');
  assert.equal(updated.deadline,'2026-11-30');
  assert.equal(updated.publishedAt,'2026-11-20');
  assert.equal(await library.checkPublication(id(4)),'unknown');
  assert.equal(await library.checkPublication(id(5)),'conflict');
  await assert.rejects(library.checkPublication(id(6)),{code:'SOURCE_MOVED'});
  assert.equal(await total('recent15'),2);
  assert.equal(await total('undated'),3);
  assert.equal(await total('all'),7);
  assert.equal(requests,4);
});

test('RSS 与文章发布日期不一致时不推荐，原文核查请求只使用本库已保存的文章地址',async t=>{
  let date='2026-11-12',reads=0;
  const lib=await fixture(t,{
    collector:async()=>({items:[article(1,{bodyOrigin:'feed',body:'摘要'})],channel:'RSS',collectedAt:now().toISOString()}),
    fetchPage:async url=>{
      reads++;assert.equal(url,article().url);
      return {url,text:'<meta property="article:published_time" content="'+date+'"><article>原文</article>'};
    }
  });
  await lib.collect(owner);
  const id=Object.keys(lib.data.articles)[0];
  await lib.readInboxBody(id);
  assert.equal((await lib.inbox({period:'undated'})).total,1);
  const server=createAppServer({localLibrary:lib,subscriptionService:{init:async()=>{},article:id=>lib.inboxArticle(id),stop(){}},aiWorker:{close(){}}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const endpoint='http://127.0.0.1:'+server.address().port+'/api/inbox/check-date';
  const post=async id=>fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,url:'https://b.com/not-in-cache'})});
  assert.equal((await fetch(endpoint)).status,405);
  assert.equal((await post('invalid')).status,404);
  assert.equal((await (await post(id)).json()).result,'conflict');
  date='2026-11-27';
  const checked=await (await post(id)).json();
  assert.equal(checked.result,'confirmed');
  assert.equal(checked.article.publishedAt,date);
  assert.equal((await lib.inbox({period:'recent15'})).total,1);
  assert.equal(reads,3);
});
