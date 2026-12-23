import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import fs from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {gunzipSync,inflateSync,brotliDecompressSync} from 'node:zlib';
import {SearchError} from './bocha.mjs';

const execute=promisify(execFile);
const envPath=fileURLToPath(new URL('../.env',import.meta.url));
let windowsCache={until:0,value:''};
function envSetting(text,key) {
  const row=text.split(/\r?\n/).find(line=>new RegExp('^\\s*'+key+'\\s*=').test(line));
  if(!row)return undefined;
  let value=row.slice(row.indexOf('=')+1).trim();
  if((value.startsWith('"')&&value.endsWith('"'))||(value.startsWith("'")&&value.endsWith("'")))return value.slice(1,-1);
  return value.replace(/\s+#.*$/,'').trim();
}
export function parseSourceProxy(value) {
  if(!value)return null;
  let url;try{url=new URL(value);}catch{throw new SearchError('SOURCE_PROXY_CONFIG','采集代理地址无效，请使用 http://127.0.0.1:7890 这样的地址',503);}
  if(!['http:','https:'].includes(url.protocol)||url.search||url.hash||url.pathname!=='/'||!url.hostname)throw new SearchError('SOURCE_PROXY_CONFIG','采集器支持 HTTP/HTTPS 代理；SOCKS 请改用代理软件的 HTTP 或 mixed 端口',503);
  return url;
}
export function chooseSourceProxy({setting='auto',env={},systemProxy='',protocol='https:'}={}) {
  if(setting==='direct')return null;
  if(setting!=='auto')return parseSourceProxy(setting);
  let value=(protocol==='https:'?(env.HTTPS_PROXY||env.https_proxy):null)||env.HTTP_PROXY||env.http_proxy||env.ALL_PROXY||env.all_proxy;
  if(!value&&systemProxy) {
    const entry=systemProxy.split(';').find(part=>part.startsWith(protocol.slice(0,-1)+'='));
    value=entry?entry.slice(entry.indexOf('=')+1):systemProxy.includes('=')?'':systemProxy;
    if(value&&!/^[a-z]+:\/\//i.test(value))value='http://'+value;
  }
  return parseSourceProxy(value);
}
async function windowsProxy() {
  if(process.platform!=='win32')return '';
  if(Date.now()<windowsCache.until)return windowsCache.value;
  let value='';
  try {
    const {stdout}=await execute('reg.exe',['query','HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],{windowsHide:true,timeout:3000,maxBuffer:65536});
    if(/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(stdout))value=/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(stdout)?.[1].trim()||'';
  }catch{/* A system proxy is optional. */}
  windowsCache={until:Date.now()+10000,value};return value;
}
export async function sourceNetworkSettings(protocol='https:') {
  let text='';try{text=await fs.readFile(envPath,'utf8');}catch(error){if(error.code!=='ENOENT')throw new SearchError('SOURCE_PROXY_CONFIG','无法读取采集网络设置',503);}
  const setting=envSetting(text,'SOURCE_PROXY')??process.env.SOURCE_PROXY??'auto';
  const hasEnvironmentProxy=Boolean(process.env.HTTPS_PROXY||process.env.https_proxy||process.env.HTTP_PROXY||process.env.http_proxy||process.env.ALL_PROXY||process.env.all_proxy);
  const systemProxy=setting==='auto'&&!hasEnvironmentProxy?await windowsProxy():'';
  const proxy=chooseSourceProxy({setting,env:process.env,systemProxy,protocol});
  const rawTimeout=envSetting(text,'SOURCE_TIMEOUT_SECONDS')??process.env.SOURCE_TIMEOUT_SECONDS??'30';
  const seconds=Number(rawTimeout);
  if(!Number.isInteger(seconds)||seconds<5||seconds>120)throw new SearchError('SOURCE_PROXY_CONFIG','SOURCE_TIMEOUT_SECONDS 应为5—120秒的整数',503);
  return {proxy,timeoutMs:seconds*1000,mode:proxy?'proxy':'direct'};
}
export async function sourceNetworkInfo() {
  const settings=await sourceNetworkSettings();
  return {mode:settings.mode,proxyAddress:settings.proxy?settings.proxy.origin:null,timeoutSeconds:settings.timeoutMs/1000};
}

export function sourceNetworkError(error,{proxy=false,dns=false}={}) {
  if(error instanceof SearchError)return error;
  const code=error?.code;
  if(dns||['ENOTFOUND','EAI_AGAIN'].includes(code))return new SearchError('SOURCE_DNS','域名解析失败：请检查 DNS、代理软件和网络；浏览器能访问不代表后台直连可用',502);
  if(['TIMEOUT','ETIMEDOUT','ESOCKETTIMEDOUT'].includes(code))return new SearchError('SOURCE_TIMEOUT',proxy?'通过代理读取网站超时，请确认代理节点可用后重试':'直连网站超时；若浏览器依赖代理，请开启代理软件后重启本地服务',504);
  if(['EACCES','EPERM'].includes(code))return new SearchError('SOURCE_NETWORK_DENIED','当前进程的网络访问被系统或执行环境拒绝，请在本机终端运行服务并检查网络权限',503);
  if(proxy&&code==='ECONNREFUSED')return new SearchError('SOURCE_PROXY_UNAVAILABLE','无法连接采集代理，请确认代理软件正在运行、HTTP端口正确',503);
  if(['CERT_HAS_EXPIRED','DEPTH_ZERO_SELF_SIGNED_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE','ERR_TLS_CERT_ALTNAME_INVALID'].includes(code))return new SearchError('SOURCE_TLS','网站或代理的 TLS 证书校验失败；未关闭证书校验',502);
  const safeCode=typeof code==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(code)?code:'';
  const suffix=safeCode?`（连接代码：${safeCode}）`:'';
  if(code==='EPROTO'||safeCode.startsWith('ERR_SSL_')||safeCode.startsWith('ERR_TLS_'))return new SearchError('SOURCE_TLS','网站连接在 TLS 握手阶段失败'+suffix,502);
  const result=new SearchError('SOURCE_UNAVAILABLE',(proxy?'通过代理读取网站失败':'直连网站失败')+suffix+'，请检查网络或采集代理设置',502);
  result.transportCode=safeCode||null;return result;
}

// CONNECT always targets a previously validated public IP; Host/SNI retain the
// original hostname. The trusted proxy is the transport, never a new source URL.
export function openSourceTunnel(proxy,address,port,hostname,{secure=true,timeoutMs=30000,httpImpl=http,httpsImpl=https,tlsImpl=tls}={}) {
  return new Promise((resolve,reject)=>{
    let socket,settled=false;
    const headers={Host:address+':'+port};
    if(proxy.username||proxy.password)headers['Proxy-Authorization']='Basic '+Buffer.from(decodeURIComponent(proxy.username)+':'+decodeURIComponent(proxy.password)).toString('base64');
    const client=proxy.protocol==='https:'?httpsImpl:httpImpl;
    const req=client.request({protocol:proxy.protocol,hostname:proxy.hostname,port:proxy.port||undefined,path:address+':'+port,method:'CONNECT',headers,agent:false});
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);if(error){req.destroy();socket?.destroy();reject(error);}else resolve(value);};
    const timer=setTimeout(()=>finish(Object.assign(new Error('timeout'),{code:'TIMEOUT'})),timeoutMs);
    req.on('error',error=>finish(error));
    req.on('response',res=>{res.resume();finish(new SearchError('SOURCE_PROXY_CONNECT',res.statusCode===407?'采集代理要求认证，请检查代理配置':'代理未建立 CONNECT 隧道，请使用 HTTP/mixed 代理端口',502));});
    req.on('connect',(res,raw,head)=>{
      socket=raw;
      if(res.statusCode!==200){finish(new SearchError('SOURCE_PROXY_CONNECT',res.statusCode===407?'采集代理要求认证，请检查代理配置':`代理隧道返回 ${res.statusCode}，请检查节点和代理端口`,502));return;}
      raw.on('error',error=>finish(error));if(head.length)raw.unshift(head);
      if(!secure){finish(null,raw);return;}
      socket=tlsImpl.connect({socket:raw,servername:hostname,rejectUnauthorized:true});
      socket.once('secureConnect',()=>finish(null,socket));socket.on('error',error=>finish(error));
    });
    req.end();
  });
}

export function requestSourceBytes(url,{address,proxy=null,timeoutMs=30000,maxBytes=2000000,accept='text/html,application/xhtml+xml,application/xml;q=0.9,application/rss+xml;q=0.9,*/*;q=0.8',referer,origin,httpImpl=http,httpsImpl=https,tunnel=openSourceTunnel}={}) {
  return new Promise((resolve,reject)=>{
    const client=url.protocol==='https:'?httpsImpl:httpImpl;
    let agent,settled=false;
    if(proxy) {
      agent=new client.Agent({keepAlive:false});
      agent.createConnection=(_options,callback)=>{tunnel(proxy,address,url.protocol==='https:'?443:80,url.hostname,{secure:url.protocol==='https:',timeoutMs}).then(socket=>{if(settled)socket.destroy();else callback(null,socket);},callback);};
    }
    const req=client.request(url,{agent:agent||false,headers:{'User-Agent':'Mozilla/5.0 (compatible; YangmaoRadar/0.5; personal feed reader)',Accept:accept,'Accept-Language':'zh-CN,zh;q=0.9,en;q=0.5','Accept-Encoding':'identity',...(referer?{Referer:referer}:{}),...(origin?{Origin:origin}:{})},lookup:(_host,options,callback)=>options.all?callback(null,[{address,family:4}]):callback(null,address,4)},res=>{
      const chunks=[];let size=0;
      res.on('data',chunk=>{size+=chunk.length;if(size>maxBytes)finish(new SearchError('SOURCE_SIZE','网站响应超过允许大小，未继续读取',502));else chunks.push(chunk);});
      res.on('error',error=>finish(error));res.on('aborted',()=>finish(Object.assign(new Error('aborted'),{code:'ECONNRESET'})));
      res.on('end',()=>{
        try {
          let bytes=Buffer.concat(chunks),encoding=String(res.headers['content-encoding']||'').toLowerCase();
          const decoder={gzip:gunzipSync,deflate:inflateSync,br:brotliDecompressSync}[encoding];
          if(decoder)bytes=decoder(bytes,{maxOutputLength:maxBytes});
          if(bytes.length>maxBytes)throw new SearchError('SOURCE_SIZE','网站解压后的响应过大',502);
          finish(null,{status:res.statusCode,headers:res.headers,bytes});
        }catch(error){finish(error instanceof SearchError?error:new SearchError('SOURCE_PARSE','网页压缩内容解码失败',502));}
      });
    });
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);if(error){req.destroy();agent?.destroy();reject(sourceNetworkError(error,{proxy:Boolean(proxy)}));}else{agent?.destroy();resolve(value);}};
    const timer=setTimeout(()=>finish(Object.assign(new Error('timeout'),{code:'TIMEOUT'})),timeoutMs);
    req.on('error',error=>finish(error));req.end();
  });
}

// Local proxy clients can return benchmark-range fake DNS addresses. If local
// DNS fails or is synthetic, resolve over authenticated HTTPS through the same
// proxy, then pin and validate the returned address before reading any source.
export function isProxyFakeIP(ip) {return /^198\.(18|19)\./.test(ip);}
export async function resolveSourceAddress(hostname,{proxy,lookupImpl,publicAddress,requestBytes=requestSourceBytes,timeoutMs=30000}={}) {
  let addresses=[],dnsError;
  let timer;
  try{addresses=await Promise.race([lookupImpl(hostname,{all:true}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error('DNS timeout'),{code:'EAI_AGAIN'})),Math.min(timeoutMs,5000));})]);}catch(error){dnsError=error;}finally{clearTimeout(timer);}
  if(addresses.some(row=>row.family===4&&!publicAddress(row.address)&&!isProxyFakeIP(row.address)))throw new SearchError('INVALID_SOURCE','不允许访问解析到内网或保留地址的网站',400);
  const address=addresses.find(row=>publicAddress(row.address)&&!isProxyFakeIP(row.address));
  if(address)return address.address;
  if(!proxy)throw sourceNetworkError(dnsError||{code:'ENOTFOUND'},{dns:true});
  const url=new URL('https://cloudflare-dns.com/dns-query');url.searchParams.set('name',hostname);url.searchParams.set('type','A');
  const response=await requestBytes(url,{proxy,address:'1.1.1.1',timeoutMs,maxBytes:65536,accept:'application/dns-json'});
  let answer;try{answer=JSON.parse(response.bytes.toString('utf8'));}catch{throw new SearchError('SOURCE_DNS','通过代理的安全 DNS 返回无效结果',502);}
  const rows=(answer.Answer||[]).filter(row=>row.type===1);
  if(response.status!==200||answer.Status!==0||!rows.length)throw new SearchError('SOURCE_DNS','通过代理仍无法解析网站域名，请检查节点或 DNS 设置',502);
  if(rows.some(row=>!publicAddress(row.data)||isProxyFakeIP(row.data)))throw new SearchError('INVALID_SOURCE','安全 DNS 返回内网或保留地址，未读取该网站',400);
  return rows[0].data;
}
