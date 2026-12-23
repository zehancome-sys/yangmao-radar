// Public HTML adapters only: no login, arbitrary script execution or guessed APIs.
import {readICBCWithWindows} from './windows-bank-reader.mjs';
const clean=value=>String(value||'').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&(amp|lt|gt|quot|apos|nbsp);/gi,(_,name)=>({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '})[name.toLowerCase()]).replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Math.min(Number(n),0x10ffff))).replace(/\s+/g,' ').trim();
const attr=(tag,name)=>new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,'i').exec(tag)?.slice(1).find(value=>value!==undefined)||'';
export function bankKind(value) {
  try {const u=new URL(value),host=u.hostname.toLowerCase();
    if(['www.abchina.com','abchina.com','www.abchina.com.cn','abchina.com.cn'].includes(host)&&/^\/cn\/personalservices\/abcpromotion(?:\/|$)/i.test(u.pathname))return 'abc';
    if(['www.icbc.com.cn','icbc.com.cn'].includes(host)&&(/^\/column\/1438058326469787985\.html$/i.test(u.pathname)||/^\/icbc\/(?:优惠活动|%e4%bc%98%e6%83%a0%e6%b4%bb%e5%8a%a8)(?:\/|$)/i.test(u.pathname)))return 'icbc';
  }catch{}return null;
}
export function bankEntry(value) {
  const u=new URL(value);
  if(bankKind(value)==='abc'&&/^\/cn\/personalservices\/abcpromotion\/(?:default\.(?:htm|html))?$/i.test(u.pathname))return new URL('/cn/PersonalServices/ABCPromotion/National/',u).href;
  return u.href;
}
function articleUrl(value,base,kind) {
  try {
    const u=new URL(value.replace(/&amp;/gi,'&'),base),origin=new URL(base);
    if(u.protocol!=='https:'&&u.protocol!=='http:'||u.username||u.password||u.port||u.hostname!==origin.hostname)return null;
    const pathname=decodeURIComponent(u.pathname),file=pathname.split('/').pop();
    if(!/\.s?html?$/i.test(file)||/^(?:default|index)(?:_\d+)?\./i.test(file))return null;
    if(kind==='abc'&&!/^\/cn\/personalservices\/abcpromotion\//i.test(pathname))return null;
    if(kind==='icbc'&&!/^\/page\/\d{6,}\.html$/i.test(pathname)&&!/^\/icbc\/优惠活动\/.+\.s?html?$/i.test(pathname))return null;
    u.hash='';return u.href;
  }catch{return null;}
}
function fullDate(value) {
  const match=/(?:^|[^\d])(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})(?:日)?(?:$|[^\d])/.exec(String(value||''));
  if(!match)return null;
  const date=`${match[1]}-${match[2].padStart(2,'0')}-${match[3].padStart(2,'0')}`;
  try{return new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date?date:null;}catch{return null;}
}
export function parseBankListing(html,base,kind=bankKind(base)) {
  if(!kind)return [];
  const items=[],seen=new Set();
  const add=(href,title,context='',explicitDate='')=>{
    const url=articleUrl(href,base,kind);title=clean(title);
    if(!url||seen.has(url)||title.length<4||title.length>500||/^(了解详情|了解详细|查看详情|点击进入|更多|下一页|上一页|返回列表)$/.test(title))return;
    if(kind==='icbc'&&/^(?:网银助手|网站声明|安全专区|服务指南|信用卡章程|收费标准|防范假网站)$/.test(title))return;
    const publishedAt=fullDate(explicitDate);
    seen.add(url);items.push({url,title,snippet:'',publishedAt,dateEvidence:publishedAt?explicitDate.slice(0,300):'',listDateLabel:publishedAt||clean(context).match(/\b\d{2}-\d{2}\b/)?.[0]||null});
  };
  // Work from list rows when possible, so a nearby date stays with its article.
  const listRows=[...html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(m=>m[1]);
  const sections=listRows.length?listRows:[html];
  for(const section of sections)for(const match of section.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const [,tag,body]=match;
    const image=/<img\b[^>]*>/i.exec(body)?.[0]||'';
    const title=attr(tag,'title')||attr(tag,'aria-label')||clean(body)||attr(image,'alt')||attr(image,'title');
    const date=attr(tag,'data-published')||attr(tag,'data-publishdate')||attr(section,'datetime')||(/<time\b[^>]*>[^<]*(20\d{2}[-/年]\d{1,2}[-/月]\d{1,2})/i.exec(section)?.[1])||'';
    add(attr(tag,'href')||attr(tag,'data-url'),title,section,date);
  }
  // Cards outside list elements are common on the ICBC portal.
  for(const [,tag,body]of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const image=/<img\b[^>]*>/i.exec(body)?.[0]||'';
    add(attr(tag,'href'),attr(tag,'title')||attr(image,'alt')||attr(image,'title')||clean(body));
  }
  // Only parse explicit JSON data blocks; never evaluate a bank's JavaScript.
  for(const [,json]of html.matchAll(/<script\b[^>]*type=["']application\/(?:ld\+)?json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const queue=[JSON.parse(json)];for(let i=0;i<queue.length&&i<2000;i++) {
        const row=queue[i];if(!row||typeof row!=='object')continue;
        if(Array.isArray(row)){queue.push(...row.slice(0,2000));continue;}
        const href=row.url||row.href||row.linkUrl, title=row.title||row.name||row.contentTitle;
        if(typeof href==='string'&&typeof title==='string')add(href,title,'',row.datePublished||row.publishDate||'');
        queue.push(...Object.values(row).filter(value=>value&&typeof value==='object'));
      }
    }catch{/* Malformed embedded data is not an article. */}
  }
  return items;
}

export function bankListFrames(html,base,kind) {
  const urls=[];
  for(const [tag]of html.matchAll(/<iframe\b[^>]*>/gi)) {
    try {
      const src=attr(tag,'src');if(!src)continue;const u=new URL(src,base);
      if(u.origin!==new URL(base).origin||u.username||u.password)continue;
      const path=decodeURIComponent(u.pathname);
      if(kind==='abc'&&!/^\/cn\/personalservices\/abcpromotion\//i.test(path))continue;
      if(kind==='icbc'&&!/优惠活动|promotion|discount|\/column\/1438058326469787985/i.test(path))continue;
      if(!urls.includes(u.href))urls.push(u.href);
    }catch{}
  }
  return urls.slice(0,2);
}

// Observed in the public credit-card page's loadPostings(1), not an invented API.
export function icbcPublicListUrl() {
  const url=new URL('https://papi.icbc.com.cn/cmspage/columns/webpart/webservice/channelSummaryList');
  const fields={cisCode:'',customerGroupNoList:'',isBindGroup:'true',currentColumnId:'1438058326469787985',summaryColumnId:'1438058319784067091',displayTopPostings:'0',needDisplayChildrenPostings:'true',author:'牡丹卡',enablePager:'true',page:'1',size:'15',isUseDomain:'false',domainName:''};
  for(const [key,value]of Object.entries(fields))url.searchParams.set(key,value);
  return url.href;
}
export function parseICBCPublicList(payload,base) {
  if(!payload||!Array.isArray(payload.data?.postings))throw new Error('ICBC_PUBLIC_LIST_FORMAT');
  const items=[],seen=new Set();
  for(const row of payload.data.postings.slice(0,100)) {
    if(!row||typeof row.path!=='string')continue;
    const url=articleUrl(row.path,base,'icbc'),title=clean(row.displayName||row.contentTitle||row.name);
    if(!url||seen.has(url)||!title)continue;seen.add(url);
    let publishedAt=fullDate(row.publishedDate);
    if(typeof row.publishedDate==='number'&&Number.isFinite(row.publishedDate))publishedAt=new Date(row.publishedDate).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
    items.push({url,title,snippet:clean(row.summary).slice(0,4000),publishedAt,dateEvidence:publishedAt?'官网 publishedDate='+String(row.publishedDate):''});
  }
  return {items,emptyConfirmed:payload.data.postings.length===0,truncated:Number(payload.data.totalPages)>1};
}

export async function collectBankSource(input,{fetchPage,maxItems=30,nativeReader=readICBCWithWindows}={}) {
  const kind=bankKind(input.url);if(!kind)return null;
  const entry=bankEntry(input.url),warnings=[],diagnostics=[];
  const mode=input.networkMode||'auto';
  const read=async(url,options={})=>{diagnostics.push({url});return fetchPage(url,{...options,networkMode:mode});};
  if(kind==='icbc') {
    const api=icbcPublicListUrl();
    try {
      let response,native=false;
      try{response=await read(api,{format:'json',referer:entry,origin:new URL(entry).origin});}
      catch(error){
        if(!nativeReader||!['SOURCE_UNAVAILABLE','SOURCE_TLS','SOURCE_TIMEOUT','SOURCE_DNS'].includes(error.code))throw error;
        try{response=await nativeReader(api,{networkMode:mode});native=true;warnings.push('Node连接失败，已使用Windows系统网络读取公开活动列表。');}
        catch(nativeError){
          // Keep both sanitized diagnoses; never mask permission rejection by retrying it.
          if(nativeError.code==='WINDOWS_BANK_UNAVAILABLE')throw error;
          const combined=new Error((error.message||'Node连接失败')+'；'+(nativeError.message||'系统网络读取失败'));combined.code='ICBC_CONNECTION';throw combined;
        }
      }
      const result=parseICBCPublicList(JSON.parse(response.text),entry);
      if(result.truncated)warnings.push('本次读取官网列表第1页，未遍历全部历史活动');
      return {sourceUrl:input.url,resolvedSourceUrl:api,sourceName:input.name,channel:'银行官网公开列表',adapter:native?'icbc-public-api-windows':'icbc-public-api',networkMode:mode,collectedAt:new Date().toISOString(),items:result.items.slice(0,maxItems),warnings,truncated:result.truncated||result.items.length>maxItems,itemLimit:maxItems,diagnostics,needsAttention:!result.items.length&&!result.emptyConfirmed};
    }catch(error){warnings.push('工行公开活动接口未能读取：'+(error.code?error.message:'返回的数据格式无法识别')+'；已尝试官网栏目HTML。');}
  }
  let page;
  try{page=await read(entry);}catch(error){
    if(error.code==='SOURCE_BLOCKED')error.message=`${kind==='icbc'?'工商银行活动接口及栏目':'农业银行'}读取未完成（${error.message}）。可在来源设置中改选“直连”后重试，或打开官网导入单篇文章。`;
    throw error;
  }
  let items=parseBankListing(page.text,page.url,kind);
  for(const url of items.length?[]:bankListFrames(page.text,page.url,kind)) {
    try {const child=await read(url);items.push(...parseBankListing(child.text,child.url,kind));}catch{warnings.push('官网内嵌活动列表未能读取');}
  }
  if(!items.length&&kind==='icbc')warnings.push('工行栏目可能由JavaScript加载，当前响应中未提供可读取的活动链接；可导入单篇官网文章。');
  if(!items.length&&kind==='abc')warnings.push('已读取农行全行活动列表，但未匹配活动链接；可能是页面结构变化或访问验证页。');
  const unique=[...new Map(items.map(item=>[item.url,item])).values()];
  return {sourceUrl:input.url,resolvedSourceUrl:page.url,sourceName:input.name,channel:'银行官网',adapter:kind==='abc'?'abc-public-html':'icbc-public-html',networkMode:mode,collectedAt:new Date().toISOString(),items:unique.slice(0,maxItems),warnings,truncated:unique.length>maxItems,itemLimit:maxItems,diagnostics,needsAttention:unique.length===0};
}

export function bankArticleText(html) {
  // Prefer the bank CMS's article block, excluding menus/footer and hidden code.
  const cleaned=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
  const opening=/<(div|section)\b[^>]*(?:class|id)=["'][^"']*(?:TRS_Editor|Custom_UnionStyle|Content_txt|article-content|article_detail)[^"']*["'][^>]*>/i.exec(cleaned);
  if(!opening)return null;
  const start=opening.index+opening[0].length,tag=opening[1];let depth=1;
  const tokens=new RegExp(`<\\/?${tag}\\b[^>]*>`,'gi');tokens.lastIndex=start;
  let token;while((token=tokens.exec(cleaned))){depth+=token[0].startsWith('</')?-1:1;if(!depth)return clean(cleaned.slice(start,token.index)).slice(0,20000);}
  return null;
}
