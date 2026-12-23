import {monthWindow,publicationDay} from './dates.mjs';
import {SearchError,validateSearchInput,safeArticleUrl} from './bocha.mjs';
import {publicUrl} from './collector.mjs';

export function sourceScope(sources){
  if(!Array.isArray(sources)||sources.length>100)throw new SearchError('INVALID_SCOPE','网站库每次最多检索 100 个网站',400);
  const sites=new Map();
  for(const source of sources){
    if(!source||source.enabled===false)continue;
    if(typeof source.url!=='string'||source.url.length>2048)throw new SearchError('INVALID_SCOPE','网站地址无效，请检查网站库',400);
    const url=publicUrl(source.url),domain=url.hostname.toLowerCase().replace(/^www\./,'');
    if(!domain.includes('.'))throw new SearchError('INVALID_SCOPE','请填写公开网站域名',400);
    if(!sites.has(domain))sites.set(domain,{id:String(source.id||domain).slice(0,120),name:String(source.name||domain).slice(0,120),domain,url:url.href});
  }
  if(!sites.size)throw new SearchError('EMPTY_SCOPE','请先在网站库添加并启用网站',400);
  return [...sites.values()];
}

export function filterScopedResults(results,scope){
  const seen=new Set(),accepted=[];let excludedCount=0;
  for(const hit of results||[]){
    const href=safeArticleUrl(hit.url);if(!href){excludedCount++;continue;}
    const url=new URL(href),host=url.hostname.toLowerCase().replace(/^www\./,'');
    const source=scope.filter(s=>host===s.domain||host.endsWith('.'+s.domain)).sort((a,b)=>b.domain.length-a.domain.length)[0];
    const entry=source?new URL(source.url):null;
    const isEntry=entry&&host===source.domain&&url.pathname.replace(/\/$/,'')===entry.pathname.replace(/\/$/,'')&&url.search===entry.search;
    if(!source||url.port||url.pathname==='/'&&!url.search||isEntry||/\/(?:tags?|categor(?:y|ies)|feed|rss|search|page)(?:\/|$)|\.(?:xml|rss|png|jpg|zip|pdf)$/i.test(url.pathname)){excludedCount++;continue;}
    if(seen.has(href))continue;seen.add(href);
    accepted.push({...hit,url:href,sourceId:source.id,sourceName:source.name,sourceDomain:source.domain});
  }
  return {results:accepted,excludedCount};
}

export {monthWindow,publicationDay} from './dates.mjs';
export function recentResults(results,window){
  let outsideDateCount=0;
  const rows=results.filter(hit=>{const day=publicationDay(hit.publishedAt);if(day&&(day<window.startDate||day>window.endDate)){outsideDateCount++;return false;}return true;}).map(hit=>({...hit,publicationStatus:publicationDay(hit.publishedAt)?'recent':'unknown'}));
  return {results:rows,outsideDateCount};
}

export async function searchLibrary(input,config,{search,now=new Date()}={}){
  const scope=sourceScope(input?.sources);
  const params=validateSearchInput({query:input.query,timeRange:'month',count:input.count??20});
  const searchMode=input.searchMode??'combined';
  if(!['combined','per-site'].includes(searchMode))throw new SearchError('INVALID_SEARCH_MODE','检索方式无效',400);
  if(searchMode==='per-site'&&scope.length>6)throw new SearchError('SEARCH_BUDGET','逐站检索每次最多6个网站，请选择单站或使用合并检索',400);
  const groups=searchMode==='per-site'?scope.map(source=>[source]):[scope],window=monthWindow(now);
  const responses=await Promise.allSettled(groups.map(async group=>{
    const result=await search({...params,include:group.map(s=>s.domain)},config);
    const scoped=filterScopedResults(result.results,group),recent=recentResults(scoped.results,window);
    return {...recent,excludedCount:scoped.excludedCount,rawCount:result.rawCount??result.results.length,normalizedCount:result.results.length};
  }));
  const successful=responses.filter(r=>r.status==='fulfilled');
  if(!successful.length)throw responses[0].reason;
  const reports=responses.map((response,index)=>({domains:groups[index].map(s=>s.domain),names:groups[index].map(s=>s.name),status:response.status==='fulfilled'?'ok':'error',...(response.status==='fulfilled'?{rawCount:response.value.rawCount,candidateCount:response.value.results.length}:{message:response.reason instanceof SearchError?response.reason.message:'该站检索未完成'})}));
  // Round-robin merging gives each responding site a place before the batch cap.
  const merged=[],seen=new Set(),lists=successful.map(r=>r.value.results);
  for(let index=0;lists.some(list=>index<list.length);index++)for(const list of lists){const hit=list[index];if(hit&&!seen.has(hit.url)){seen.add(hit.url);merged.push(hit);}}
  const total=field=>successful.reduce((sum,r)=>sum+r.value[field],0);
  return {provider:'bocha',query:params.query,mode:'live',retrievedAt:new Date().toISOString(),results:merged.slice(0,params.count),rawCount:total('rawCount'),normalizedCount:total('normalizedCount'),candidateCount:merged.length,truncatedCount:Math.max(0,merged.length-params.count),excludedCount:total('excludedCount'),outsideDateCount:total('outsideDateCount'),requestCount:groups.length,reports,searchMode,window,timeRange:'month',scope:scope.map(({id,name,domain})=>({id,name,domain})),scopeMode:'library'};
}
