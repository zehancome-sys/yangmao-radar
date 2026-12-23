import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {LocalLibrary} from '../lib/local-library.mjs';
import {adaptedSource,SiteAdapter} from '../lib/site-adapter.mjs';

const owner={id:'saibo',name:'赛博鸡蛋',url:'https://saibodan.com/#library'};
const now=()=>new Date('2026-12-02T04:00:00Z');
const query=(extra={})=>({query:'',sources:[owner],...extra});
const item=(slug,extra={})=>({url:`https://saibodan.com/deals/${slug}`,title:slug,body:'公开活动的完整正文。需要阅读原文的资格与截止说明。',publishedAt:null,contentStatus:'complete',sourceStatus:'active',...extra});
async function fixture(t,options){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'site-adapter-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return new LocalLibrary({cachePath:path.join(dir,'articles.json'),now,promptVersion:'test',...options});}

test('adapters only take over supported library entries, preserving other scope filters',()=>{
  assert.equal(adaptedSource(owner.url),'saibodan');
  assert.equal(adaptedSource('http://daydayzhuan.com/yangmao'),'dayday');
  assert.equal(adaptedSource('https://www.daydayzhuan.com/yangmao?labelId=123'),null);
  assert.equal(adaptedSource('https://saibodan.com/notes/'),null);
  assert.equal(adaptedSource('https://example.com/'),null);
});

test('migration replaces polluted body and clears an unconfirmed old publication without changing article identity',async t=>{
  const clean=item('opencode-go',{title:'OpenCode 免费额度'});
  const library=await fixture(t,{collector:async()=>({items:[clean],adapterVersion:2,discoveredUrls:[clean.url],directoryComplete:true,collectedAt:now().toISOString()})});
  await library.importBrowser({items:[{...clean,body:'推荐栏 WorkBuddy',publishedAt:'2026-12-02',source:owner}]});
  const before=(await library.search(query({dateScope:'review'}))).results[0];
  assert.equal(await library.cachedBody(clean.url),null);
  assert.equal(before.publicationStatus,'needs_refresh');assert.equal((await library.search(query())).candidateCount,0);
  await library.collect(owner);
  const after=(await library.search(query({dateScope:'review'}))).results[0];
  assert.equal(after.id,before.id);assert.equal(after.firstSeenAt,before.firstSeenAt);assert.equal(after.publishedAt,null);
  assert.equal(after.publicationStatus,'unknown');assert.equal(after.body,clean.body);
  assert.equal((await library.search(query({query:'WorkBuddy',dateScope:'review'}))).candidateCount,0);
  let models=0;const screened=await library.filter({...query({dateScope:'review'}),ids:[after.id]}, {},async()=>{models++;throw Error();});
  assert.equal(screened.sent,0);assert.equal(models,0);assert.equal(screened.items[0].pending,true);
});

test('recent, unknown, empty and ended records remain distinct and full directory is not cut to 30',async t=>{
  const items=[...Array.from({length:45},(_,i)=>item('recent-'+i,{publishedAt:'2026-12-01'})),
    item('unknown'),item('empty',{publishedAt:'2026-12-01',body:'',contentStatus:'empty'}),
    item('ended',{publishedAt:'2026-12-01',sourceStatus:'ended'}),item('expired',{publishedAt:'2026-12-01',expiresAt:'2026-12-01'})];
  const library=await fixture(t,{collector:async()=>({items,adapterVersion:2,collectedAt:now().toISOString()})});
  assert.equal((await library.collect(owner)).itemCount,49);
  const recent=await library.search(query());assert.equal(recent.recentCount,45);assert.equal(recent.reviewCount,2);assert.equal(recent.inactiveCount,2);
  assert.equal(recent.results.length,20);assert.equal((await library.search(query({offset:40}))).results.length,5);
  const review=await library.search(query({dateScope:'review'}));assert.deepEqual(new Set(review.results.map(r=>r.publicationStatus)),new Set(['unknown','missing_content']));
});

test('withdrawn catalog entries are retained but excluded from search and failed refresh preserves cache',async t=>{
  let version=1,fail=false;const row=item('offer',{publishedAt:'2026-12-01'});
  const library=await fixture(t,{collector:async()=>{if(fail)throw Error('network');return {items:version===1?[row]:[],adapterVersion:2,directoryComplete:true,discoveredUrls:version===1?[row.url]:[],collectedAt:'2026-12-02T00:00:00Z'};}});
  await library.collect(owner);assert.equal((await library.search(query())).candidateCount,1);
  fail=true;await assert.rejects(library.collect(owner));assert.equal((await library.search(query())).candidateCount,1);
  fail=false;version=2;await library.collect(owner);assert.equal((await library.search(query())).candidateCount,0);assert.equal((await library.status()).articleCount,1);
});

test('full body search finds terms beyond the display excerpt',async t=>{
  const row=item('long',{publishedAt:'2026-12-01',body:'正文'.repeat(1800)+' WorkBuddy 专属免费权益'});
  const library=await fixture(t,{collector:async()=>({items:[row],adapterVersion:2,collectedAt:now().toISOString()})});
  await library.collect(owner);assert.equal((await library.search(query({query:'WorkBuddy'}))).candidateCount,1);
});

test('partial detail failure retains body while new catalog end status takes effect immediately',async t=>{
  let version=1;const row=item('partial',{publishedAt:'2026-12-01'});
  const library=await fixture(t,{collector:async()=>({items:version===1?[row]:[],adapterVersion:2,
    collectedAt:'2026-12-02T00:00:00Z',failedUrls:version===1?[]:[row.url],
    catalogStates:[{url:row.url,sourceStatus:version===1?'active':'ended',expiresAt:null}]})});
  await library.collect(owner);version=2;await library.collect(owner);
  assert.equal((await library.search(query())).candidateCount,0);
  assert.equal((await library.search(query({dateScope:'review'}))).candidateCount,0);
  assert.equal(Object.values(library.data.articles)[0].body,row.body);
  assert.equal(Object.values(library.data.articles)[0].sourceStatus,'ended');
});

test('real Python bridge extracts scoped body and treats generated publication date as unconfirmed without network',async()=>{
  const adapter=new SiteAdapter();
  const result=await adapter.read('https://saibodan.com/deals/test-scoped-body','<script type="application/ld+json">{"@type":"Article","datePublished":"2026-12-02"}</script><article class="page-sheet"><h1>免费会员</h1><p class="meta">首次收录 — · 核验 2026-12-02</p><p>学生用户可以领取一个月免费会员，需要按官方要求核验身份。</p></article><div class="rails-wrap">WorkBuddy 推荐栏</div>');
  assert.equal(result.adapterVersion,2);assert.equal(result.publishedAt,null);assert.match(result.body,/学生用户/);assert.doesNotMatch(result.body,/WorkBuddy/);
});
