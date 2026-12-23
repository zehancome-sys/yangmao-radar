import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable, PassThrough} from 'node:stream';
import {searchBocha, normalizeBochaResponse, safeArticleUrl, bochaEndpoint, validateSearchInput} from '../lib/bocha.mjs';
import {createAppServer, isLocalRequest, parseLocalEnv, readJsonBody} from '../server.mjs';

const good = {code:200,data:{webPages:{value:[{name:'消费券活动',url:'https://example.com/posts/123?activity=9',snippet:'活动摘要',summary:'详情',datePublished:'2026-11-26',siteName:'示例站'}]}}};
const jsonResponse = payload => ({ok:true,status:200,json:async()=>payload});
function request(body, headers = {}) {
  const req = Readable.from([Buffer.from(body)]);
  req.headers = {'content-type':'application/json',...headers};
  return req;
}
async function callApp({method = 'GET', pathname = '/api/status', headers = {}, body = '', config = {apiKey:''}, search} = {}) {
  const server = createAppServer({configLoader:async()=>config, ...(search?{search}:{})});
  const req = request(body, {host:'127.0.0.1:4317',...headers});
  req.method = method;
  req.url = pathname;
  return new Promise(resolve=>{
    const res = {headersSent:false, writeHead(status, responseHeaders){this.status=status;this.headers=responseHeaders;this.headersSent=true;},end(value){resolve({status:this.status,headers:this.headers,payload:JSON.parse(value || '{}')});}};
    server.listeners('request')[0](req,res);
  });
}

test('maps supported time ranges to official parameters and sends only search input', async()=>{
  for (const [timeRange,freshness] of [['day','oneDay'],['week','oneWeek'],['month','oneMonth']]) {
    let sent;
    const result=await searchBocha({query:' 江苏 消费券 ',timeRange,count:6,profile:{private:'never sent'}},{apiKey:'test-secret',fetchImpl:async(url,options)=>{sent={url,...options};return jsonResponse(good);}});
    assert.equal(sent.url,'https://api.bocha.cn/v1/web-search');
    assert.equal(sent.headers.Authorization,'Bearer test-secret');
    assert.equal(sent.redirect,'error');
    assert.deepEqual(JSON.parse(sent.body),{query:'江苏 消费券',freshness,summary:true,count:6});
    assert.equal(result.results[0].url,'https://example.com/posts/123?activity=9');
    assert.equal(result.mode,'live');
  }
});

test('missing key rejects before any paid search can be issued',async()=>{
  let called=false;
  await assert.rejects(searchBocha({query:'test'},{apiKey:'',fetchImpl:async()=>{called=true;}}),{code:'API_NOT_CONFIGURED',status:503});
  assert.equal(called,false);
});

test('accepts only official HTTPS API bases without credential or path injection',()=>{
  assert.equal(bochaEndpoint('https://api.bochaai.com/v1/'),'https://api.bochaai.com/v1/web-search');
  for (const base of ['http://api.bocha.cn','https://evil.test','https://api.bocha.cn.evil.test','https://user:pass@api.bocha.cn','https://api.bocha.cn:444','https://api.bocha.cn/other','https://api.bocha.cn/?redirect=evil']) assert.throws(()=>bochaEndpoint(base),{code:'INVALID_API_CONFIG'});
});

test('preserves specific article identities and deduplicates only canonical equivalents',()=>{
  const rows=[
    {name:'第一篇',url:'https://example.com/article?id=123&source=editor&utm_source=feed#top'},
    {name:'同一篇',url:'https://example.com/article?id=123&source=editor&utm_source=other'},
    {name:'另一篇',url:'https://example.com/article?id=456&source=editor'},
  ];
  const result=normalizeBochaResponse({webPages:{value:rows}},{query:'test'});
  assert.equal(result.results.length,2);
  assert.equal(result.results[0].url,'https://example.com/article?id=123&source=editor');
  assert.equal(result.results[1].url,'https://example.com/article?id=456&source=editor');
  assert.notEqual(result.results[0].id,result.results[1].id);
});

test('filters executable, malformed and credential-bearing article URLs',()=>{
  for (const value of ['javascript:alert(1)','data:text/html,test','ftp://example.com/file','https://user:password@example.com/article','not a URL',null]) assert.equal(safeArticleUrl(value),null);
  const value=normalizeBochaResponse({webPages:{value:[{url:'javascript:alert(1)'},{url:'https://example.com/a'}]}},{query:'test'});
  assert.equal(value.results.length,1);
});

test('supports wrapped/root payloads and genuine empty results without inventing activities',()=>{
  assert.equal(normalizeBochaResponse(good,{query:'q'}).results.length,1);
  for (const webPages of [{value:[]},null]) assert.deepEqual(normalizeBochaResponse({code:200,data:{webPages}},{query:'q'}).results,[]);
  assert.throws(()=>normalizeBochaResponse({code:200,data:{unexpected:'shape'}}),{code:'INVALID_API_RESPONSE'});
});

test('does not treat a crawl timestamp as a verified publication date',()=>{
  const result=normalizeBochaResponse({webPages:{value:[{url:'https://example.com/article',dateLastCrawled:'2026-11-26'}]}},{query:'q'});
  assert.equal(result.results[0].publishedAt,null);
});

test('HTTP and provider authentication errors never expose upstream secrets',async()=>{
  let errorBodyRead=false;
  await assert.rejects(searchBocha({query:'test'},{apiKey:'do-not-leak',fetchImpl:async()=>({ok:false,status:401,json:async()=>{errorBodyRead=true;return {message:'do-not-leak'};}})}),error=>error.code==='API_AUTH_FAILED'&&!error.message.includes('do-not-leak'));
  assert.equal(errorBodyRead,false);
  assert.throws(()=>normalizeBochaResponse({code:401,message:'Authorization: do-not-leak'}),error=>error.code==='API_AUTH_FAILED'&&!error.message.includes('do-not-leak'));
  await assert.rejects(searchBocha({query:'test'},{apiKey:'do-not-leak',fetchImpl:async()=>{throw new Error('Failed with Authorization do-not-leak');}}),error=>error.code==='API_UNAVAILABLE'&&!error.message.includes('do-not-leak'));
});

test('request validation rejects empty/long queries, unsupported ranges and oversized result counts',()=>{
  for (const value of [null,[],{query:''},{query:' '.repeat(20)},{query:'x'.repeat(201)},{query:42},{query:'q',timeRange:'year'},{query:'q',count:21},{query:'q',count:'10'},{query:'q',count:0}]) assert.throws(()=>validateSearchInput(value));
  assert.deepEqual(validateSearchInput({query:' q '}),{query:'q',timeRange:'week',count:10});
});

test('local proxy rejects cross-origin, null-origin and rebinding hosts',()=>{
  assert.equal(isLocalRequest({host:'127.0.0.1:4317',origin:'http://127.0.0.1:4317'}),true);
  assert.equal(isLocalRequest({host:'localhost:4317'}),true);
  for (const headers of [{host:'evil.test:4317'},{host:'127.0.0.1.evil.test'},{host:'127.0.0.1:4317',origin:'https://evil.test'},{host:'127.0.0.1:4317',origin:'null'},{host:'localhost:4317',origin:'http://127.0.0.1:4317'},{host:'localhost:4317','sec-fetch-site':'cross-site'},{}]) assert.equal(isLocalRequest(headers),false);
});

test('parses only supported local environment keys without evaluating values',()=>{
  assert.deepEqual(parseLocalEnv('# comment\nBOCHA_API_KEY="literal-secret"\nBOCHA_API_BASE=https://api.bocha.cn # official\nOTHER=ignored'),{BOCHA_API_KEY:'literal-secret',BOCHA_API_BASE:'https://api.bocha.cn'});
  assert.deepEqual(parseLocalEnv('BOCHA_API_KEY=$(must-not-run)'),{BOCHA_API_KEY:'$(must-not-run)'});
});

test('body reader enforces JSON, size and request timeout',async()=>{
  assert.deepEqual(await readJsonBody(request('{"query":"江苏"}')),{query:'江苏'});
  await assert.rejects(readJsonBody(request('x',{'content-type':'text/plain'})),{status:415});
  await assert.rejects(readJsonBody(request('{bad}')),{code:'INVALID_JSON'});
  await assert.rejects(readJsonBody(request('12345'),{limit:4}),{status:413});
  const stream=new PassThrough();stream.headers={'content-type':'application/json'};
  await assert.rejects(readJsonBody(stream,{timeoutMs:5}),{status:408});stream.destroy();
});

test('status distinguishes configuration from authentication and never contains credentials',async()=>{
  const result=await callApp({config:{apiKey:'private-test-key'}});
  assert.equal(result.status,200);
  assert.deepEqual(result.payload,{provider:'bocha',configured:true,authenticated:null,mode:'live'});
  assert.ok(!JSON.stringify(result).includes('private-test-key'));
});

test('API endpoint returns structured not-configured error and rejects cross-origin searches',async()=>{
  const missing=await callApp({method:'POST',pathname:'/api/search',body:'{"query":"江苏 消费券","sources":[{"id":"a","url":"https://example.com"}]}'});
  assert.equal(missing.status,503);assert.equal(missing.payload.code,'API_NOT_CONFIGURED');
  let called=false;
  const denied=await callApp({method:'POST',pathname:'/api/search',headers:{origin:'https://evil.test'},body:'{"query":"q"}',search:async()=>{called=true;}});
  assert.equal(denied.status,403);assert.equal(called,false);
  const unsupported=await callApp({method:'GET',pathname:'/api/search'});assert.equal(unsupported.status,405);
});
test('retired discovery and empty library cannot issue a global search',async()=>{
  let called=false;const search=async()=>{called=true;};
  const retired=await callApp({method:'POST',pathname:'/api/discover',body:'{"query":"q"}',search});
  assert.equal(retired.status,410);
  const empty=await callApp({method:'POST',pathname:'/api/search',body:'{"query":"q","sources":[]}',search});
  assert.equal(empty.status,400);assert.equal(called,false);
});
