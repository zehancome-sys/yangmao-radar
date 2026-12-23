import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {gzipSync} from 'node:zlib';
import {chooseSourceProxy,parseSourceProxy,sourceNetworkError,resolveSourceAddress,openSourceTunnel,requestSourceBytes} from '../lib/source-network.mjs';
import {createPublicFetcher,publicAddress} from '../lib/collector.mjs';

const proxy=new URL('http://127.0.0.1:7890');
const dns=async()=>[{address:'93.184.216.34',family:4}];
const xml=Buffer.from('<rss><channel><title>优惠订阅</title></channel></rss>');

test('collector proxy chooses explicit setting, environment variables, Windows manual proxy or direct mode',()=>{
  assert.equal(chooseSourceProxy({setting:'direct',env:{HTTPS_PROXY:proxy.href}}),null);
  assert.equal(chooseSourceProxy({setting:proxy.href,env:{HTTPS_PROXY:'http://other.example:8080'}}).port,'7890');
  assert.equal(chooseSourceProxy({env:{HTTPS_PROXY:proxy.href}}).hostname,'127.0.0.1');
  assert.equal(chooseSourceProxy({env:{https_proxy:proxy.href}}).port,'7890');
  assert.equal(chooseSourceProxy({systemProxy:'127.0.0.1:7890'}).port,'7890');
  assert.equal(chooseSourceProxy({systemProxy:'http=127.0.0.1:8080;https=127.0.0.1:7890'}).port,'7890');
  assert.equal(chooseSourceProxy(),null);
  for(const value of ['socks5://127.0.0.1:1080','http://localhost:7890/path','http://localhost:7890/?token=secret','invalid'])assert.throws(()=>parseSourceProxy(value));
});

test('network errors distinguish DNS, timeout, unavailable proxy, TLS and execution permission without echoing secrets',()=>{
  assert.equal(sourceNetworkError({code:'ENOTFOUND'}).code,'SOURCE_DNS');
  assert.equal(sourceNetworkError({code:'TIMEOUT'}).status,504);
  assert.equal(sourceNetworkError({code:'ECONNREFUSED'},{proxy:true}).code,'SOURCE_PROXY_UNAVAILABLE');
  assert.equal(sourceNetworkError({code:'EACCES'}).code,'SOURCE_NETWORK_DENIED');
  assert.equal(sourceNetworkError({code:'ERR_TLS_CERT_ALTNAME_INVALID'}).code,'SOURCE_TLS');
  assert.equal(sourceNetworkError({message:'proxy-secret'}).message.includes('proxy-secret'),false);
});

test('public address resolution pins ordinary DNS and rejects private DNS even when a proxy exists',async()=>{
  assert.equal(await resolveSourceAddress('example.com',{proxy,lookupImpl:dns,publicAddress}),'93.184.216.34');
  await assert.rejects(resolveSourceAddress('example.com',{proxy,lookupImpl:async()=>[{address:'127.0.0.1',family:4}],publicAddress}),{code:'INVALID_SOURCE'});
  assert.equal(publicAddress('198.18.0.1'),false);
});

test('proxy DNS fallback uses pinned HTTPS resolver and validates public A records',async()=>{
  for(const lookupImpl of [async()=>{throw Object.assign(Error('dns'),{code:'ENOTFOUND'});},async()=>[{address:'198.18.1.2',family:4}]]) {
    let calls=0;
    const address=await resolveSourceAddress('saibodan.com',{proxy,lookupImpl,publicAddress,requestBytes:async(url,opts)=>{
      calls++;assert.equal(url.hostname,'cloudflare-dns.com');assert.equal(url.searchParams.get('name'),'saibodan.com');assert.equal(opts.address,'1.1.1.1');assert.equal(opts.proxy,proxy);
      return {status:200,bytes:Buffer.from(JSON.stringify({Status:0,Answer:[{type:1,data:'93.184.216.34'}]}))};
    }});
    assert.equal(address,'93.184.216.34');assert.equal(calls,1);
  }
  await assert.rejects(resolveSourceAddress('example.com',{proxy,lookupImpl:async()=>[],publicAddress,requestBytes:async()=>({status:200,bytes:Buffer.from('{"Status":0,"Answer":[{"type":1,"data":"10.0.0.1"}]}')})}),{code:'INVALID_SOURCE'});
  await assert.rejects(resolveSourceAddress('example.com',{proxy:null,lookupImpl:async()=>[],publicAddress}),{code:'SOURCE_DNS'});
});

test('public fetcher forwards proxy and pinned IP, decodes RSS and rechecks redirects',async()=>{
  const requests=[];
  const read=createPublicFetcher({lookupImpl:dns,settingsLoader:async()=>({proxy,timeoutMs:30000}),requestBytes:async(url,opts)=>{
    requests.push({url,opts});
    if(url.pathname==='/start')return {status:302,headers:{location:'/feed.xml'},bytes:Buffer.alloc(0)};
    return {status:200,headers:{'content-type':'application/rss+xml; charset=utf-8'},bytes:xml};
  }});
  const result=await read('https://saibodan.com/start');assert.equal(result.url,'https://saibodan.com/feed.xml');assert.ok(result.text.includes('优惠订阅'));assert.equal(requests.length,2);
  assert.equal(requests[0].opts.address,'93.184.216.34');assert.equal(requests[0].opts.proxy,proxy);
  const unsafe=createPublicFetcher({lookupImpl:dns,settingsLoader:async()=>({proxy,timeoutMs:30000}),requestBytes:async()=>({status:302,headers:{location:'http://127.0.0.1/admin'},bytes:Buffer.alloc(0)})});
  await assert.rejects(unsafe('https://saibodan.com/'),{code:'INVALID_SOURCE'});
});

test('public fetcher preserves DNS and proxy connection failures rather than calling all errors a timeout',async()=>{
  const read=createPublicFetcher({lookupImpl:dns,settingsLoader:async()=>({proxy,timeoutMs:30000}),requestBytes:async()=>{throw Object.assign(Error('raw secret'),{code:'ECONNREFUSED'});}});
  await assert.rejects(read('https://saibodan.com/feed.xml'),{code:'SOURCE_PROXY_UNAVAILABLE'});
  const direct=createPublicFetcher({lookupImpl:async()=>{throw Object.assign(Error('dns'),{code:'ENOTFOUND'});},settingsLoader:async()=>({proxy:null,timeoutMs:30000})});
  await assert.rejects(direct('https://saibodan.com/feed.xml'),{code:'SOURCE_DNS'});
});

test('CONNECT pins the destination IP and isolates proxy credentials from the website TLS connection',async()=>{
  let connectOptions,tlsOptions;
  const raw=new PassThrough();
  const httpImpl={request(options){connectOptions=options;const req=new EventEmitter();req.destroy=()=>{};req.end=()=>queueMicrotask(()=>req.emit('connect',{statusCode:200},raw,Buffer.alloc(0)));return req;}};
  const tlsImpl={connect(options){tlsOptions=options;const socket=new EventEmitter();socket.destroy=()=>{};queueMicrotask(()=>socket.emit('secureConnect'));return socket;}};
  await openSourceTunnel(new URL('http://user:proxy-secret@127.0.0.1:7890'),'93.184.216.34',443,'saibodan.com',{httpImpl,tlsImpl});
  assert.equal(connectOptions.path,'93.184.216.34:443');assert.ok(connectOptions.headers['Proxy-Authorization'].startsWith('Basic '));
  assert.equal(tlsOptions.servername,'saibodan.com');assert.equal(tlsOptions.rejectUnauthorized,true);assert.equal(tlsOptions.headers,undefined);raw.destroy();
});

test('HTTP transport bounds and decodes gzip, preserves website Host, and never adds proxy authorization to website headers',async()=>{
  let requestOptions,destroyed=0;
  const implementation={Agent:class{destroy(){destroyed++;}},request(url,options,onResponse){
    requestOptions=options;assert.equal(url.hostname,'saibodan.com');
    const req=new EventEmitter();req.destroy=()=>{};req.end=()=>queueMicrotask(()=>{
      const res=new EventEmitter();res.headers={'content-type':'application/rss+xml','content-encoding':'gzip'};res.statusCode=200;
      onResponse(res);res.emit('data',gzipSync(xml));res.emit('end');
    });return req;
  }};
  const response=await requestSourceBytes(new URL('https://saibodan.com/feed.xml'),{proxy,address:'93.184.216.34',httpsImpl:implementation});
  assert.deepEqual(response.bytes,xml);assert.equal(requestOptions.headers['Proxy-Authorization'],undefined);assert.equal(destroyed,1);
  assert.equal(typeof requestOptions.agent.createConnection,'function');
});
