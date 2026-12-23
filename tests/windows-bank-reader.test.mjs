import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createWindowsBankReader,validateWindowsBankUrl} from '../lib/windows-bank-reader.mjs';
import {collectBankSource,icbcPublicListUrl} from '../lib/bank-sources.mjs';
import {sourceNetworkError} from '../lib/source-network.mjs';
import {SearchError} from '../lib/bocha.mjs';

const settings={proxy:new URL('http://user:proxy-secret@127.0.0.1:7890'),timeoutMs:1000};
const data={code:0,data:{totalPages:1,postings:[{path:'/page/1271396085160640512.html',displayName:'工银公开优惠活动',publishedDate:1796109445677}]}};
function fixture(response={ok:true,status:200,bodyBase64:Buffer.from(JSON.stringify(data)).toString('base64')}) {
  let invocation,packet,killed=false;
  const reader=createWindowsBankReader({platform:'win32',settingsLoader:async()=>settings,scriptLoader:async()=>'fixed script without credentials',spawnImpl:(file,args,options)=>{
    invocation={file,args,options};const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{killed=true;};
    const chunks=[];child.stdin.on('data',chunk=>chunks.push(chunk));child.stdin.on('end',()=>{
      packet=JSON.parse(Buffer.concat(chunks).toString('utf8'));child.stdout.write(typeof response==='string'?response:JSON.stringify(response));child.emit('close',0);
    });return child;
  }});
  return {reader,getInvocation:()=>invocation,getPacket:()=>packet,wasKilled:()=>killed};
}

test('Windows fallback is restricted to the single public ICBC HTTPS endpoint',()=>{
  assert.equal(new URL(validateWindowsBankUrl(icbcPublicListUrl())).hostname,'papi.icbc.com.cn');
  for(const url of ['http://papi.icbc.com.cn/cmspage/columns/webpart/webservice/channelSummaryList','https://evil.example/cmspage/columns/webpart/webservice/channelSummaryList','https://papi.icbc.com.cn/private','https://user:secret@papi.icbc.com.cn/cmspage/columns/webpart/webservice/channelSummaryList','https://papi.icbc.com.cn:444/cmspage/columns/webpart/webservice/channelSummaryList'])assert.throws(()=>validateWindowsBankUrl(url));
});

test('system reader uses hidden fixed-code process, puts credentials only on stdin and returns decoded data',async()=>{
  const f=fixture(),result=await f.reader(icbcPublicListUrl());
  assert.deepEqual(JSON.parse(result.text),data);assert.equal(result.transport,'windows-system');
  const invocation=f.getInvocation();assert.equal(invocation.file,'powershell.exe');assert.equal(invocation.options.windowsHide,true);assert.equal(invocation.args.includes('-ExecutionPolicy'),false);
  assert.equal(invocation.args.join(' ').includes('proxy-secret'),false);assert.ok(f.getPacket().proxy.includes('proxy-secret'));
  assert.equal(Buffer.from(invocation.args.at(-1),'base64').toString('utf16le'),'fixed script without credentials');
});

test('per-source direct fallback does not mutate the configured proxy and unsupported platforms fail clearly',async()=>{
  const f=fixture();await f.reader(icbcPublicListUrl(),{networkMode:'direct'});assert.equal(f.getPacket().proxy,null);assert.ok(settings.proxy.href.includes('7890'));
  const reader=createWindowsBankReader({platform:'linux'});await assert.rejects(reader(icbcPublicListUrl()),{code:'WINDOWS_BANK_UNAVAILABLE'});
});

test('system reader masks raw exception text and rejects invalid payloads or HTTP denial',async()=>{
  const f=fixture({ok:false,detail:'HttpRequestException',message:'raw proxy-secret'});
  await assert.rejects(f.reader(icbcPublicListUrl()),error=>error.code==='WINDOWS_BANK_FAILED'&&error.message.includes('HttpRequestException')&&!error.message.includes('proxy-secret'));
  await assert.rejects(fixture('not JSON').reader(icbcPublicListUrl()),{code:'WINDOWS_BANK_FORMAT'});
  await assert.rejects(fixture({ok:true,status:403,bodyBase64:''}).reader(icbcPublicListUrl()),{code:'SOURCE_BLOCKED'});
});

test('ICBC collection can use Windows transport after a Node connection failure',async()=>{
  let nativeCalls=0;
  const result=await collectBankSource({url:'https://www.icbc.com.cn/column/1438058326469787985.html',networkMode:'direct'},{fetchPage:async()=>{throw sourceNetworkError({code:'ECONNRESET'});},nativeReader:async(url,options)=>{
    nativeCalls++;assert.equal(url,icbcPublicListUrl());assert.equal(options.networkMode,'direct');return {url,text:JSON.stringify(data)};
  }});
  assert.equal(nativeCalls,1);assert.equal(result.adapter,'icbc-public-api-windows');assert.equal(result.items.length,1);
});

test('Windows transport is never used to retry execution-environment permission rejection or HTTP access denial',async()=>{
  for(const code of ['SOURCE_NETWORK_DENIED','SOURCE_BLOCKED']) {
    let nativeCalls=0;
    await assert.rejects(collectBankSource({url:'https://www.icbc.com.cn/column/1438058326469787985.html'},{fetchPage:async()=>{throw new SearchError(code,'blocked');},nativeReader:async()=>{nativeCalls++;return {};}}));
    assert.equal(nativeCalls,0);
  }
});

test('connection diagnostics retain safe transport codes, including TLS failures, without exception contents',()=>{
  const reset=sourceNetworkError({code:'ECONNRESET',message:'raw credential'});assert.equal(reset.transportCode,'ECONNRESET');assert.ok(reset.message.includes('ECONNRESET'));assert.equal(reset.message.includes('credential'),false);
  const tls=sourceNetworkError({code:'EPROTO'});assert.equal(tls.code,'SOURCE_TLS');assert.ok(tls.message.includes('EPROTO'));
  const invalid=sourceNetworkError({code:'secret with spaces'});assert.equal(invalid.message.includes('secret'),false);
});
