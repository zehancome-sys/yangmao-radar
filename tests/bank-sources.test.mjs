import test from 'node:test';
import assert from 'node:assert/strict';
import {bankKind,bankEntry,parseBankListing,bankListFrames,bankArticleText,icbcPublicListUrl,parseICBCPublicList} from '../lib/bank-sources.mjs';
import {collectSource,articleText,createPublicFetcher} from '../lib/collector.mjs';
import {SearchError} from '../lib/bocha.mjs';
import {renderSubscriptionReport} from '../dist/subscriptions-ui.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {LocalLibrary} from '../lib/local-library.mjs';
import {SubscriptionService} from '../lib/article-subscriptions.mjs';

const abcRoot='https://www.abchina.com/cn/personalservices/abcpromotion/';
const abcList='https://www.abchina.com/cn/PersonalServices/ABCPromotion/National/';
const icbc='https://www.icbc.com.cn/column/1438058326469787985.html';
// Small structural fixtures from the observed public DOM; no full article copy.
const abcHTML=`<nav><a href="/cn/PersonalServices/ABCPromotion/National/">全行</a></nav>
  <ul><li class="cf"><span class="details_rightC fl"><a href="./wphfqmj20261203.htm">农行信用卡唯品会分期满减活动（2026年12月）</a><span class="details_rightD fr">12-03</span></span></li>
  <li class="cf"><span><a href="./ysfcgjdtxjf20261202.htm">云闪付乘公交地铁享积分抵现</a><span>12-02</span></span></li></ul>
  <a href="default_1.htm">下一页</a><a href="https://evil.example/offer.htm">第三方广告活动</a>`;
const icbcHTML='<ul><li><a href="/column/1438058326469787985.html">优惠活动</a></li></ul><table><tr><td><a href="/page/1271396085160640512.html" class="textdy">工银e生活 美食刮刮乐活动</a></td></tr><tr><td><a href="/page/1293891417852846080.html">工银e生活 乐园机票刮刮乐活动</a></td></tr></table>';
// Synthetic payload with fields seen in the public page's rendering code.
const payload={data:{postings:[{path:'/page/1271396085160640512.html',displayName:'工银e生活 美食刮刮乐活动',publishedDate:'2026-12-01 09:00:00',summary:'消费优惠，规则待核验。'}],totalPages:3,currentPage:1}};

test('bank adapter identifies only supported official sources and follows the ABC National list',()=>{
  assert.equal(bankKind(abcRoot),'abc');assert.equal(bankEntry(abcRoot),abcList);
  assert.equal(bankEntry(abcList),abcList);assert.equal(bankKind(icbc),'icbc');
  assert.equal(bankKind('https://evil.example/cn/PersonalServices/ABCPromotion/'),null);
  assert.equal(bankKind('https://www.icbc.com.cn.evil.example/column/1438058326469787985.html'),null);
});

test('ABC parses relative htm links and month-day labels without inventing publication years',()=>{
  const rows=parseBankListing(abcHTML,abcList,'abc');assert.equal(rows.length,2);
  assert.equal(rows[0].url,abcList+'wphfqmj20261203.htm');assert.equal(rows[0].publishedAt,null);assert.equal(rows[0].listDateLabel,'12-03');
  assert.equal(rows.some(row=>row.url.includes('default_1')),false);
  assert.equal(rows.some(row=>row.url.includes('evil.example')),false);
});

test('ICBC numeric page URLs are articles, including links outside navigation lists',()=>{
  const rows=parseBankListing(icbcHTML,icbc,'icbc');assert.equal(rows.length,2);
  assert.equal(rows[0].url,'https://www.icbc.com.cn/page/1271396085160640512.html');
  const image=parseBankListing('<a href="/page/1271396085160640512.html"><img alt="工银消费优惠活动"></a>',icbc,'icbc');assert.equal(image[0].title,'工银消费优惠活动');
});

test('ICBC uses the observed anonymous public data endpoint and validates returned article identities',()=>{
  const url=new URL(icbcPublicListUrl());assert.equal(url.hostname,'papi.icbc.com.cn');assert.equal(url.searchParams.get('currentColumnId'),'1438058326469787985');
  assert.equal(url.searchParams.get('cisCode'),'');assert.equal(url.searchParams.get('customerGroupNoList'),'');assert.equal(url.searchParams.get('page'),'1');
  const result=parseICBCPublicList({...payload,data:{...payload.data,postings:[...payload.data.postings,{path:'http://127.0.0.1/offer',name:'本地信息'},{path:'https://evil.example/page/123456789.html',name:'广告信息'}]}},icbc);
  assert.equal(result.items.length,1);assert.equal(result.items[0].publishedAt,'2026-12-01');assert.equal(result.truncated,true);
  assert.throws(()=>parseICBCPublicList({data:{}},icbc));
  assert.equal(parseICBCPublicList({data:{postings:[]}},icbc).emptyConfirmed,true);
});

test('bank collector routes legacy ABC settings to the verified public list and keeps budgets',async()=>{
  const calls=[];const result=await collectSource({url:abcRoot,name:'农行',networkMode:'direct'},{listOnly:true,maxItems:1,fetchPage:async(url,options)=>{calls.push({url,options});return {url,text:abcHTML};}});
  assert.equal(calls[0].url,abcList);assert.equal(calls[0].options.networkMode,'direct');assert.equal(result.items.length,1);assert.equal(result.truncated,true);assert.equal(result.adapter,'abc-public-html');
});

test('ICBC reads public JSON directly without requiring the 406 column page or a browser login',async()=>{
  const calls=[];
  const result=await collectSource({url:icbc,name:'工行'},{listOnly:true,fetchPage:async(url,options)=>{calls.push({url,options});assert.equal(new URL(url).hostname,'papi.icbc.com.cn');return {url,text:JSON.stringify(payload)};}});
  assert.equal(calls.length,1);assert.equal(calls[0].options.format,'json');assert.equal(result.adapter,'icbc-public-api');assert.equal(result.items.length,1);
});

test('ICBC falls back to available static HTML and reports blocked or unrecognized sources accurately',async()=>{
  const result=await collectSource({url:icbc},{listOnly:true,fetchPage:async url=>({url,text:url.includes('papi.icbc.com.cn')?'not valid JSON':icbcHTML})});
  assert.equal(result.adapter,'icbc-public-html');assert.equal(result.items.length,2);assert.ok(result.warnings.length);
  const missing=await collectSource({url:abcRoot},{listOnly:true,fetchPage:async url=>({url,text:'<html>访问验证或栏目结构已变化</html>'})});
  assert.equal(missing.needsAttention,true);assert.equal(missing.items.length,0);
  await assert.rejects(collectSource({url:icbc},{fetchPage:async()=>{throw new SearchError('SOURCE_BLOCKED','HTTP 406');}}),error=>error.code==='SOURCE_BLOCKED'&&error.message.includes('直连'));
});

test('embedded frame discovery remains bounded to the same official activity origin',()=>{
  const frames=bankListFrames('<iframe src="/cn/PersonalServices/ABCPromotion/National/"></iframe><iframe src="https://evil.example/cn/PersonalServices/ABCPromotion/"></iframe><iframe src="http://127.0.0.1/"></iframe>',abcRoot,'abc');
  assert.deepEqual(frames,[abcList]);
});

test('bank detail extraction preserves nested CMS content and excludes surrounding menus',()=>{
  const html='<nav>网上银行 登录 注册</nav><div class="TRS_Editor"><h2>活动条件</h2><div>限农行信用卡持卡人</div><p>消费满300元减10元</p></div><footer>网站地图</footer>';
  const text=bankArticleText(html);assert.ok(text.includes('满300元减10元'));assert.equal(text.includes('登录'),false);assert.equal(text.includes('网站地图'),false);assert.equal(articleText(html),text);
});

test('per-source direct mode leaves other subscriptions on their default proxy, JSON is explicit and HTML meta charset is respected',async()=>{
  const proxy=new URL('http://127.0.0.1:7890'),calls=[];
  const read=createPublicFetcher({lookupImpl:async()=>[{address:'93.184.216.34',family:4}],settingsLoader:async()=>({proxy,timeoutMs:30000}),requestBytes:async(url,options)=>{
    calls.push(options);return url.pathname==='/json'?{status:200,headers:{'content-type':'application/json'},bytes:Buffer.from('{"data":{}}')}:{status:200,headers:{'content-type':'text/html'},bytes:Buffer.concat([Buffer.from('<meta charset="gb2312"><p>'),Buffer.from([0xd6,0xd0,0xb9,0xfa]),Buffer.from('</p>')])};
  }});
  assert.ok((await read(abcList,{networkMode:'direct'})).text.includes('中国'));assert.equal(calls[0].proxy,null);
  await read('https://saibodan.com/feed.xml');assert.equal(calls[1].proxy,proxy);
  assert.equal((await read('https://papi.icbc.com.cn/json',{format:'json'})).text,'{"data":{}}');
  await assert.rejects(read('https://papi.icbc.com.cn/json'),{code:'SOURCE_TYPE'});
});

test('source reports distinguish an unrecognized list from a successfully parsed empty public list',()=>{
  const attention=renderSubscriptionReport({name:'农行',status:'attention',networkMode:'direct',warnings:[]});
  assert.ok(attention.includes('需要检查'));assert.equal(attention.includes('收到 0 条'),false);
  const empty=renderSubscriptionReport({name:'工行',status:'ok',networkMode:'auto',itemCount:0,added:0,changed:0,skipped:0});assert.ok(empty.includes('收到 0 条'));
});

test('both bank adapters populate the real subscription inbox and retain source ownership across refreshes',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'radar-bank-inbox-'));
  t.after(async()=>{assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep));await fs.rm(dir,{recursive:true,force:true});});
  const fetchPage=async url=>({url,text:url.startsWith('https://papi.icbc.com.cn/')?JSON.stringify(payload):abcHTML});
  const library=new LocalLibrary({cachePath:path.join(dir,'articles.json'),fetchPage});
  const service=new SubscriptionService({library});
  await service.configure({sources:[{name:'农行',url:abcRoot,kind:'web',enabled:true,networkMode:'direct'},{name:'工行',url:icbc,kind:'web',enabled:true}]});
  const result=await service.run();assert.deepEqual(result.reports.map(row=>row.status),['ok','ok']);
  const page=await service.items();assert.equal(page.total,3);assert.equal(page.items.filter(row=>row.sourceName==='农行').length,2);assert.equal(page.items.filter(row=>row.sourceName==='工行').length,1);
  assert.equal((await library.search({query:'农行',dateScope:'review',sources:[{url:abcRoot,enabled:true}]})).results.length,1);
  const again=await service.run();assert.equal(again.reports.reduce((sum,row)=>sum+row.added,0),0);assert.equal((await service.items()).total,3);
});
