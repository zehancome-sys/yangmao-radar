import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
import {SearchError} from './bocha.mjs';
import {publicationDay} from './dates.mjs';
import {sourceNetworkSettings,requestSourceBytes,resolveSourceAddress,sourceNetworkError} from './source-network.mjs';
import {collectBankSource,bankArticleText} from './bank-sources.mjs';

export function publicAddress(ip) {
  if(isIP(ip)===4){const [a,b]=ip.split('.').map(Number);return !(a===0||a===10||a===127||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&b===168||a===198&&(b===18||b===19)||a===100&&b>=64&&b<=127||a>=224);}
  // Use public IPv4 for this bounded collector; reject IPv6 literals/answers.
  return false;
}
export function publicUrl(value) {
  let u;try{u=new URL(value);}catch{throw new SearchError('INVALID_SOURCE','请输入有效网站地址',400);}
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port||u.hostname==='localhost'||u.hostname.endsWith('.local')||isIP(u.hostname)&&!publicAddress(u.hostname))throw new SearchError('INVALID_SOURCE','仅支持公开网站的标准 HTTP/HTTPS 地址',400);
  u.hash='';return u;
}
export function createPublicFetcher({lookupImpl=lookup,settingsLoader=sourceNetworkSettings,requestBytes=requestSourceBytes}={}) {
  return async function read(value,redirects=0,options={}) {
    if(redirects&&typeof redirects==='object'){options=redirects;redirects=0;}
    const url=publicUrl(value),baseSettings=await settingsLoader(url.protocol),startedAt=Date.now();
    const mode=options.networkMode||'auto';
    if(!['auto','direct','proxy'].includes(mode))throw new SearchError('SOURCE_ROUTE','来源网络方式无效',400);
    if(mode==='proxy'&&!baseSettings.proxy)throw new SearchError('SOURCE_PROXY_CONFIG','此来源选择了代理，但未配置可用代理',503);
    const settings={...baseSettings,proxy:mode==='direct'?null:baseSettings.proxy};
    try {
      const address=await resolveSourceAddress(url.hostname,{proxy:baseSettings.proxy,lookupImpl,publicAddress,requestBytes,timeoutMs:settings.timeoutMs});
      const remaining=settings.timeoutMs-(Date.now()-startedAt);
      if(remaining<=0)throw Object.assign(new Error('timeout'),{code:'TIMEOUT'});
      const response=await requestBytes(url,{address,proxy:settings.proxy,timeoutMs:remaining,referer:options.referer,origin:options.origin});
      if(response.status>=300&&response.status<400&&response.headers.location) {
        if(redirects>=3)throw new SearchError('SOURCE_REDIRECT','网站重定向过多');
        return read(new URL(response.headers.location,url).href,redirects+1,options);
      }
      if(response.status!==200){const error=new SearchError('SOURCE_BLOCKED',`网站返回 HTTP ${response.status}，请求未被接受`);error.upstreamStatus=response.status;throw error;}
      const contentType=String(response.headers['content-type']||'');
      if(!/html|xml|text/i.test(contentType)&&!(options.format==='json'&&/json/i.test(contentType)))throw new SearchError('SOURCE_TYPE','该地址不是网页、订阅源或已声明的公开列表数据');
      const preview=response.bytes.subarray(0,4096).toString('latin1');
      const charset=/charset\s*=\s*["']?([^\s;"']+)/i.exec(contentType)?.[1]||/<meta\b[^>]*charset\s*=\s*["']?([^\s;"'/>]+)/i.exec(preview)?.[1]||'utf-8';
      let text;try{text=new TextDecoder(charset).decode(response.bytes);}catch{text=response.bytes.toString('utf8');}
      return {url:url.href,text};
    }catch(error){throw sourceNetworkError(error,{proxy:Boolean(settings.proxy)});}
  };
}
export const fetchPublic=createPublicFetcher();
export function plain(value='') {
  return String(value).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/<(script|style|nav|footer|header)\b[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&#x([0-9a-f]+);/gi,(_,n)=>String.fromCodePoint(Math.min(parseInt(n,16),0x10ffff))).replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Math.min(Number(n),0x10ffff))).replace(/&(amp|lt|gt|quot|apos|nbsp);/g,(_,n)=>({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '})[n]).replace(/\s+/g,' ').trim();
}
const attr=(tag,key)=>new RegExp(`\\b${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,'i').exec(tag)?.slice(1).find(v=>v!==undefined)||'';
const xml=(s,key)=>new RegExp(`<${key}\\b[^>]*>([\\s\\S]*?)<\\/${key}>`,'i').exec(s)?.[1]||'';
function linkUrl(value,base){try{const u=publicUrl(new URL(value.replace(/&amp;/g,'&'),base).href);return u.href;}catch{return null;}}
export function parseFeed(text,base) {
  return [...text.matchAll(/<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi)].map(([,s])=>{
    const links=[...s.matchAll(/<link\b[^>]*>/gi)].map(m=>m[0]);const href=links.filter(tag=>!attr(tag,'rel')||attr(tag,'rel')==='alternate').map(tag=>attr(tag,'href')).find(Boolean)||plain(xml(s,'link'))||(/^https?:\/\//i.test(plain(xml(s,'guid')))?plain(xml(s,'guid')):'');
    const dates=['pubDate','published','dcterms:issued'].map(field=>plain(xml(s,field))).filter(value=>publicationDay(value));
    const dateConflict=new Set(dates.map(publicationDay)).size>1;
    const publishedAt=!dateConflict&&dates.length?dates[0]:null;
    const feedBody=plain(xml(s,'content:encoded')||xml(s,'content')||xml(s,'description')||xml(s,'summary'));
    return {title:plain(xml(s,'title')),url:href?linkUrl(href,base):null,snippet:plain(xml(s,'description')||xml(s,'summary')||xml(s,'content:encoded')||xml(s,'content')).slice(0,4000),feedText:feedBody.slice(0,20000),feedContentComplete:Boolean(xml(s,'content:encoded')||xml(s,'content')),body:feedBody.slice(0,20000),bodyOrigin:feedBody?'feed':null,bodyTruncated:feedBody.length>20000,publishedAt,...(dateConflict?{dateConflict:true}:{}),updatedAt:plain(xml(s,'updated'))||null};
  }).filter(x=>x.url&&x.title.length>=1);
}
export function parseListing(text,base) {
  const feeds=[...text.matchAll(/<link\b[^>]*>/gi)].map(m=>m[0]).filter(tag=>/rss|atom/i.test(attr(tag,'type'))).map(tag=>linkUrl(attr(tag,'href'),base)).filter(Boolean);
  const host=new URL(base).hostname.replace(/^www\./,'');const links=[];const seen=new Set();
  const content=/<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(text)?.[1]||text;
  for(const [,attributes,body] of content.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)){
    const url=linkUrl(attr(attributes,'href'),base);const title=plain(body);if(!url||title.length<4||title.length>180||seen.has(url))continue;
    const u=new URL(url);if(u.hostname.replace(/^www\./,'')!==host||/\.(png|jpg|pdf|zip)$/i.test(u.pathname)||/隐私|服务协议|关于我们|联系我们|下一页|上一页|备案|登录|注册/.test(title)||/\/(tag|tags|category|categories|page|rss|feed)(\/|$)/i.test(u.pathname))continue;
    if(u.pathname==='/'||url===base||!(/\/posts?\/|\/articles?\/|\/\d{3,}|\.(html?|shtml)$|\/[^/]+\/[^/]+\/?$/i.test(u.pathname)))continue;
    seen.add(url);links.push({title,url,snippet:'',publishedAt:null,pinned:/icon-zhiding|置顶/.test(body)});
  }
  links.sort((a,b)=>Number(a.pinned)-Number(b.pinned));
  return {feeds,links};
}
export function articleText(text){const bank=bankArticleText(text);if(bank)return bank;const content=/<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(text)?.[1]||/<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(text)?.[1]||text;return plain(content).slice(0,8000);}
export function articlePublication(text){
  // Require agreement across explicit publication fields. A deadline, page
  // update or an arbitrary date in the body is not a publication timestamp.
  const explicit=[],fallback=[];
  const add=(value,evidence,list=explicit)=>{
    const day=publicationDay(value);
    if(day)list.push({day,publishedAt:value,dateEvidence:evidence.slice(0,600)});
  };
  for(const [tag]of text.matchAll(/<meta\b[^>]*>/gi)){
    const name=attr(tag,'property')||attr(tag,'name')||attr(tag,'itemprop');
    if(/^(?:article:published_time|datePublished|pubdate|publishdate|publish_date|publication_date|dcterms\.issued)$/i.test(name))
      add(plain(attr(tag,'content')),tag);
  }
  for(const [,body]of text.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)){
    try{
      const queue=[JSON.parse(body)];
      for(let i=0;i<queue.length&&i<100;i++){
        const node=queue[i];
        if(Array.isArray(node)){queue.push(...node);continue;}
        if(!node||typeof node!=='object')continue;
        if(node['@graph'])queue.push(node['@graph']);
        if(/Article|BlogPosting/i.test(String(node['@type']||'')))add(node.datePublished,JSON.stringify({datePublished:node.datePublished}));
        if(/ziyuan\.baidu\.com\/contexts\/cambrian\.jsonld/.test(String(node['@context']||node['@content']||'')))add(node.pubDate,JSON.stringify({pubDate:node.pubDate}));
      }
    }catch{/* Invalid structured data is not evidence. */}
  }
  const content=/<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(text)?.[1]||/<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(text)?.[1]||'';
  const head=content.slice(0,6000).replace(/<\/?header\b[^>]*>/gi,' ');
  for(const match of head.matchAll(/<time\b[^>]*>([^<]{0,120})/gi)){
    const tag=match[0],before=plain(head.slice(Math.max(0,match.index-100),match.index)).slice(-24);
    const after=plain(head.slice(match.index+tag.length,match.index+tag.length+90));
    if(/^(?:起|前|后|截止|到期|结束|开始|失效|生效|开放|可领|至\s*\d)/u.test(after))continue;
    if(/modified|update|expiry|expires?|deadline|(?:start|end)date|valid(?:from|until)|更新|修改|核验|截止|失效|报名|结束|开始|首次收录/i.test(tag+before))continue;
    const marked=/datePublished|pubdate|published|发布|发表/i.test(tag+before);
    if(marked||!before||/^(?:日期|时间)[:：]?$/.test(before))add(attr(tag,'datetime'),tag,marked?explicit:fallback);
  }
  const visible=plain(head).slice(0,300);
  for(const m of visible.matchAll(/(?:^|[\s|·])(?:发布时间|发布日期|发布于|发表时间|发表于)\s*[:：]?\s*(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?)(?!\d)/gu))
    add(m[1],m[0]);
  const dates=explicit.length?explicit:fallback;
  if(new Set(dates.map(x=>x.day)).size>1)return {publishedAt:null,dateEvidence:'',dateConflict:true};
  if(!dates.length)return {publishedAt:null,dateEvidence:''};
  const {publishedAt,dateEvidence}=dates[0];
  return {publishedAt,dateEvidence};
}
// Feed and original page are independent witnesses. Keep disagreements out of
// the feed until an update supplies consistent dates. A missing date is neutral.
export function mergePublication(record,publication,origin='article'){
  const day=publicationDay(publication.publishedAt);
  if(!day&&!publication.dateConflict)return 'unknown';
  // Recover older cached evidence before adding a second source.
  if(record.publishedAt&&!record.feedPublishedAt&&!record.articlePublishedAt){
    if(record.inputKind==='rss'&&!record.dateEvidence)record.feedPublishedAt=record.publishedAt;
    else if(record.dateEvidence)record.articlePublishedAt=record.publishedAt;
  }
  record[origin+'DateConflict']=!!publication.dateConflict;
  record[origin+'PublishedAt']=day?publication.publishedAt:null;
  if(origin==='article')record.dateEvidence=publication.dateEvidence||'';
  const {feedPublishedAt:feed,articlePublishedAt:article}=record;
  if(record.feedDateConflict||record.articleDateConflict||(article&&feed&&publicationDay(feed)!==publicationDay(article))){
    record.publishedAt=null;
    record.dateWarnings=['Conflicting publication dates'];
    return 'conflict';
  }
  record.publishedAt=article||feed;
  record.dateWarnings=[];
  return 'confirmed';
}
export async function collectSource(input,{fetchPage=fetchPublic,listOnly=false,maxItems=12}={}) {
  if(!input||typeof input.url!=='string')throw new SearchError('INVALID_SOURCE','请选择来源网站',400);
  publicUrl(input.url);
  const bank=await collectBankSource(input,{fetchPage,maxItems});
  if(bank)return bank;
  const routedFetch=url=>fetchPage(url,{networkMode:input.networkMode||'auto'});
  const entry=publicUrl(input.url).href;const first=await routedFetch(entry);let items=parseFeed(first.text,first.url);let channel=items.length?'RSS':'网页';const warnings=[];
  if(input.kind==='rss'){
    if(!/<(?:rss|feed|rdf:RDF)(?:\s|>)/i.test(first.text))throw new SearchError('INVALID_FEED','该地址未返回 RSS/Atom 订阅内容，已有信息已保留',400);
    channel='RSS';
  }
  if(!items.length&&channel!=='RSS'){const listing=parseListing(first.text,first.url);items=listing.links;
    if(listing.feeds.length){try{const feed=await routedFetch(listing.feeds[0]);const rows=parseFeed(feed.text,feed.url);if(rows.length){items=rows;channel='RSS';}}catch{warnings.push('RSS 读取失败，使用网页栏目');}}
  }
  const unique=[...new Map(items.map(x=>[x.url,x])).values()].slice(0,maxItems);
  // Follow up to four article pages on the same website, not just search snippets.
  const entryHost=new URL(first.url).hostname.replace(/^www\./,'');
  await Promise.all((listOnly?[]:unique.slice(0,4)).map(async item=>{
    if(new URL(item.url).hostname.replace(/^www\./,'')!==entryHost)return;
    try{const page=await routedFetch(item.url);item.body=articleText(page.text);item.bodyFetched=true;if(channel==='RSS'){item.feedPublishedAt=item.publishedAt;item.feedDateConflict=!!item.dateConflict;}mergePublication(item,articlePublication(page.text));if(!item.snippet)item.snippet=item.body.slice(0,600);}catch{item.bodyFetched=false;warnings.push(`正文未读取：${item.title.slice(0,25)}`);}
  }));
  if(!unique.length&&channel!=='RSS')warnings.push('未识别到静态条目；该站可能需要专用适配或 JavaScript 渲染');
  return {sourceUrl:entry,sourceName:String(input.name||new URL(entry).hostname).slice(0,100),channel,collectedAt:new Date().toISOString(),items:unique,warnings,truncated:items.length>maxItems,itemLimit:maxItems};
}
