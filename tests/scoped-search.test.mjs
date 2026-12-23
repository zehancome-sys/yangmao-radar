import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceScope,filterScopedResults,searchLibrary,monthWindow,publicationDay,recentResults} from '../lib/scoped-search.mjs';
import {searchBocha} from '../lib/bocha.mjs';
import {renderSearch} from '../dist/views.mjs';
const sources=[{id:'a',name:'网站A',url:'https://www.a.com/yangmao',enabled:true},{id:'b',name:'暂停站',url:'https://b.com',enabled:false}];

test('library scope normalizes domains and excludes paused sources',()=>{
  assert.deepEqual(sourceScope([...sources,{id:'dup',url:'https://a.com/feed.xml'}]).map(s=>s.domain),['a.com']);
  for(const rows of [undefined,[],[{url:'https://b.com',enabled:false}]])assert.throws(()=>sourceScope(rows));
  for(const url of ['http://127.0.0.1','http://localhost','https://user:secret@a.com','not-url'])assert.throws(()=>sourceScope([{url}]));
});
test('only specific pages inside library domains survive response filtering',()=>{
  const rows=[{url:'https://a.com/post/1?activity=9&utm_source=test'},{url:'https://www.a.com/post/1?activity=9'},{url:'https://sub.a.com/article?id=123'},{url:'https://a.com.evil.com/post/2'},{url:'https://b.com/post/1'},{url:'https://a.com/'},{url:'https://a.com/yangmao'},{url:'https://a.com/feed.xml'}];
  const r=filterScopedResults(rows,sourceScope(sources));
  assert.equal(r.results.length,3);assert.equal(r.excludedCount,5);
  assert.equal(r.results[0].url,'https://a.com/post/1?activity=9');
  assert.equal(r.results[0].sourceId,'a');assert.equal(r.results[2].sourceName,'网站A');
});
test('library search sends explicit domains, respects time range and never adds discovery words or profile',async()=>{
  let sent;
  const result=await searchLibrary({query:'AI 免费会员',timeRange:'month',sources,profile:{private:'never-send'}},{apiKey:'synthetic'}, {search:async input=>{sent=input;return {results:[{url:'https://a.com/post/1'},{url:'https://offsite.com/post/1'}]};}});
  assert.deepEqual(sent,{query:'AI 免费会员',timeRange:'month',count:20,include:['a.com']});
  assert.equal(result.results.length,1);assert.equal(result.scopeMode,'library');
  let called=false;await assert.rejects(searchLibrary({query:'q',sources:[]},{},{search:async()=>{called=true;}}));assert.equal(called,false);
});
test('Bocha includes exact library domain constraint in provider request',async()=>{
  let payload;
  await searchBocha({query:'免费会员',timeRange:'all',include:['a.com','b.com']},{apiKey:'synthetic',fetchImpl:async(_url,options)=>{payload=JSON.parse(options.body);return {ok:true,json:async()=>({webPages:{value:[]}})};}});
  assert.equal(payload.include,'a.com|b.com');assert.equal(payload.query,'免费会员');assert.equal(payload.freshness,'noLimit');
});
test('search screen presents library article search and an empty-library action',()=>{
  const html=renderSearch({query:'免费会员',timeRange:'month'},sources);
  assert(html.includes('搜索情报'));assert(html.includes('网站A'));assert(!html.includes('暂停站'));assert(!html.includes('发现羊毛网站'));assert(!html.includes('候选网站'));
  assert(renderSearch({},[]).includes('请先添加并启用网站'));
});
test('month search is enforced even if the client asks for all time, with local publication checks',async()=>{
  const now=new Date('2026-11-27T04:00:00Z');let sent;
  const r=await searchLibrary({query:'会员',timeRange:'all',sources},{},{now,search:async p=>{sent=p;return {results:[{url:'https://a.com/post/old',publishedAt:'2026-10-28'},{url:'https://a.com/post/new',publishedAt:'2026-10-29'},{url:'https://a.com/post/unknown',publishedAt:null}]};}});
  assert.equal(sent.timeRange,'month');assert.equal(r.results.length,2);assert.equal(r.outsideDateCount,1);
  assert.equal(r.results[1].publicationStatus,'unknown');assert.deepEqual(monthWindow(now),{startDate:'2026-10-29',endDate:'2026-11-27',timeZone:'Asia/Shanghai',days:30});
  assert.equal(publicationDay('2026-02-30'),null);assert.equal(publicationDay('2026-11-26T20:00:00Z'),'2026-11-27');
  assert.equal(recentResults([{publishedAt:'2026-11-28'}],monthWindow(now)).results.length,0);
});

test('publication timestamps handle Chinese and space formats and reject impossible calendar dates',()=>{
  assert.equal(publicationDay('2026-10-01 14:30:00'),'2026-10-01');
  assert.equal(publicationDay('2026年11月27日 09:20'),'2026-11-27');
  assert.equal(publicationDay('2026.11.27'),'2026-11-27');
  for(const value of ['2026-02-30T10:00:00Z','2026-11-27 24:30:00','2026-11-27T08:61:00Z','昨天','11月27日'])assert.equal(publicationDay(value),null);
  assert.equal(recentResults([{publishedAt:'2026-10-01 14:30:00'}],monthWindow(new Date('2026-11-27T04:00:00Z'))).outsideDateCount,1);
});

test('per-site search gives each site a request and merges fairly within a single AI batch budget',async()=>{
  const active=[{id:'a',name:'A',url:'https://a.com'},{id:'b',name:'B',url:'https://b.com'}];const calls=[];
  const result=await searchLibrary({query:'免费会员',searchMode:'per-site',count:4,sources:active},{},{search:async p=>{
    calls.push(p);const domain=p.include[0];return {rawCount:4,results:Array.from({length:4},(_,i)=>({id:domain+i,title:'会员'+i,url:`https://${domain}/post/${i}`}))};
  }});
  assert.equal(calls.length,2);assert(calls.every(c=>c.include.length===1&&c.timeRange==='month'));
  assert.deepEqual(result.results.map(r=>r.sourceId),['a','b','a','b']);
  assert.equal(result.requestCount,2);assert.equal(result.rawCount,8);assert.equal(result.candidateCount,8);assert.equal(result.truncatedCount,4);
});

test('per-site errors are visible while successful sites survive, and budget violations call nothing',async()=>{
  const active=[{id:'a',name:'A',url:'https://a.com'},{id:'b',name:'B',url:'https://b.com'}];
  const result=await searchLibrary({query:'会员',searchMode:'per-site',sources:active},{},{search:async p=>{
    if(p.include[0]==='b.com')throw Error('raw internal secret');return {results:[{url:'https://a.com/post/1'}]};
  }});
  assert.equal(result.results.length,1);assert.equal(result.reports[1].status,'error');assert(!JSON.stringify(result).includes('secret'));
  let calls=0;const search=async()=>{calls++;return {results:[]};};
  await assert.rejects(searchLibrary({query:'会员',searchMode:'per-site',sources:Array.from({length:7},(_,i)=>({url:`https://s${i}.com`}))},{},{search}),{code:'SEARCH_BUDGET'});
  await assert.rejects(searchLibrary({query:'会员',searchMode:'bad',sources:active},{},{search}),{code:'INVALID_SEARCH_MODE'});assert.equal(calls,0);
  const empty=await searchLibrary({query:'会员',sources:active},{},{search});assert.equal(empty.rawCount,0);assert.equal(empty.candidateCount,0);assert.equal(empty.requestCount,1);
});

test('search screen retains the user query verbatim and discloses per-site request costs',()=>{
  const html=renderSearch({provider:'bocha',query:'AI 网站',searchMode:'per-site'},sources);
  assert(html.includes('value="AI 网站"'));assert(html.includes('每站1次，最多6站'));assert(html.includes('value="per-site" selected'));
});
