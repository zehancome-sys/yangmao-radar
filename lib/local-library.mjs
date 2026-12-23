import {contentOf,contentKey,extractionStatus} from './article-content.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {SearchError,safeArticleUrl} from './bocha.mjs';
import {collectSource,fetchPublic,publicUrl,articleText,articlePublication,mergePublication} from './collector.mjs';
import {monthWindow,todayWindow,publicationDay} from './dates.mjs';
import {prepareFilterInput,validateFilterOutput} from './search-filter.mjs';
import {SiteAdapter,adaptedSource,adaptedArticle,ADAPTER_VERSION} from './site-adapter.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const host=value=>new URL(value).hostname.replace(/^www\./,'');
export function canonicalEntry(value){const url=publicUrl(safeArticleUrl(value));url.hostname=url.hostname.replace(/^www\./,'');return url.href;}
function source(input){if(!input||typeof input.url!=='string')throw new SearchError('INVALID_SOURCE','请先添加网站',400);const url=publicUrl(input.url).href,networkMode=input.networkMode||'auto';if(!['auto','direct','proxy'].includes(networkMode))throw new SearchError('SOURCE_ROUTE','来源网络方式无效',400);return {id:String(input.id||canonicalEntry(url)).slice(0,120),name:String(input.name||host(url)).slice(0,120),url,key:canonicalEntry(url),kind:input.kind==='rss'||input.channel==='RSS'?'rss':'website',articleHosts:input.articleHosts||[],restrictArticleHosts:input.restrictArticleHosts===true,networkMode};}
function sources(input){if(!Array.isArray(input)||input.length>100)throw new SearchError('INVALID_SCOPE','网站范围无效',400);const rows=input.filter(s=>s?.enabled!==false).map(source);if(!rows.length)throw new SearchError('EMPTY_SCOPE','请先添加并启用网站',400);return [...new Map(rows.map(s=>[s.key,s])).values()];}
function preferences(input={}){return {wanted:String(input?.wanted||'').slice(0,1000),excluded:String(input?.excluded||'').slice(0,1000)};}
const aliases={'免费会员':['免费会员','会员免费','会员','教育优惠'],'支付立减':['立减','支付优惠','消费券'],'AI':['人工智能','大模型','AI','API','ChatGPT','Claude','千问','DeepSeek','Kimi','开发者']};
const termMatch=(text,term)=>(aliases[term]||[term]).some(t=>/^(AI|API)$/i.test(t)?new RegExp(`\\b${t}\\b`,'i').test(text):text.toLocaleLowerCase().includes(t.toLocaleLowerCase()));
export function localQueryMatches(text,query=''){
  const groups=String(query).split(/[\n,，;；、|]+/).map(s=>s.trim()).filter(Boolean);
  return !groups.length||groups.some(group=>group.split(/\s+/).every(term=>termMatch(text,term)));
}
const summary=record=>((record.feedContentComplete&&record.feedText)||record.body||record.feedText||record.snippet||'').slice(0,3000);
const fingerprint=record=>hash([record.title,record.body||record.snippet,record.publishedAt,record.sourceStatus,record.expiresAt,record.contentStatus,record.adapterVersion]);
const outside=(record,window)=>{const day=publicationDay(record.publishedAt);return day&&(day<window.startDate||day>window.endDate);};
const pending=(id,reason)=>({id,decision:'review',reasonCode:'uncertain',reason,evidence:'',pending:true});
export function confirmedPublication(record){
  if(!publicationDay(record.publishedAt))return null;
  if(adaptedArticle(record.url)&&record.adapterVersion!==ADAPTER_VERSION)return null;
  if(record.dateWarnings?.some(message=>/conflict|unconfirmed/i.test(message)))return null;
  return record.publishedAt;
}
export function recordStatus(record,window){
  if(['ended','removed'].includes(record.sourceStatus)||/已下架/.test(record.title))return 'ended';
  const expires=publicationDay(record.expiresAt);if(expires&&expires<window.endDate)return 'expired';
  if(adaptedArticle(record.url)&&record.adapterVersion!==ADAPTER_VERSION)return 'needs_refresh';
  const published=publicationDay(confirmedPublication(record));if(!published)return 'unknown';
  if(published<window.startDate)return 'old';if(published>window.endDate)return 'future';
  if(['empty','short','stale'].includes(record.contentStatus))return 'missing_content';
  return 'recent';
}
const reviewStatuses=new Set(['unknown','missing_content','needs_refresh']);
function adapterFields(item,stamp){return {
  adapterVersion:ADAPTER_VERSION,publishedAt:publicationDay(item.publishedAt)?item.publishedAt:null,
  dateEvidence:JSON.stringify(item.publicationEvidence||[]).slice(0,3000),publicationEvidence:item.publicationEvidence||[],
  publicationCandidates:item.publicationCandidates||[],dateWarnings:item.dateWarnings||[],dateChecked:true,
  body:String(item.body||'').slice(0,20000),bodyFetchedAt:item.fetchedAt||stamp,bodyAttemptedAt:item.fetchedAt||stamp,
  contentStatus:item.contentStatus||'complete',sourceStatus:item.sourceStatus||'unknown',
  expiresAt:publicationDay(item.expiresAt)?item.expiresAt:null,expiryText:item.expiryText||'',
  updatedAt:item.updatedAt||null,verifiedAt:item.verifiedAt||null,firstCollectedAt:item.firstCollectedAt||null
};}

export class LocalLibrary{
  constructor({cachePath=path.join(root,'.runtime','articles.json'),fetchPage=fetchPublic,collector,siteAdapter=new SiteAdapter(),now=()=>new Date(),promptVersion}={}){
    Object.assign(this,{cachePath,fetchPage,siteAdapter,now,promptVersion});
    this.collector=collector||((owner,options)=>owner.kind!=='rss'&&adaptedSource(owner.url)?this.siteAdapter.collect(adaptedSource(owner.url),monthWindow(this.now()).endDate):collectSource(owner,options));
    this.data=null;this.loading=null;this.writes=Promise.resolve();this.screening=Promise.resolve();this.collecting=new Map();
  }
  async load(){if(this.data)return;if(!this.loading)this.loading=(async()=>{try{const data=JSON.parse(await fs.readFile(this.cachePath,'utf8'));if(data.version!==1||!data.articles||!data.sources)throw Error();this.data=data;}catch(error){if(error.code!=='ENOENT')throw new SearchError('CACHE_READ','本地缓存无法读取，未覆盖原文件',500);this.data={version:1,articles:{},sources:{}};}})();await this.loading;}
  async write(fn){
    const task=this.writes.then(async()=>{await this.load();const backup=structuredClone(this.data);const temporary=this.cachePath+'.'+randomUUID()+'.tmp';
      try{const result=fn(this.data);await fs.mkdir(path.dirname(this.cachePath),{recursive:true});await fs.writeFile(temporary,JSON.stringify(this.data),{encoding:'utf8',mode:0o600,flag:'wx'});await fs.rename(temporary,this.cachePath);return structuredClone(result);}
      catch(error){this.data=backup;throw error;}finally{await fs.unlink(temporary).catch(()=>{});}});
    this.writes=task.catch(()=>{});return task;
  }
  async context(prefs,config={}){
    if(!this.promptVersion)this.promptVersion=hash(await fs.readFile(path.join(root,'prompts','search-filter.zh.md'),'utf8'));
    // Retrieval keywords do not change the activity judgment; preference/model changes do.
    return hash([preferences(prefs),config.baseUrl||'',config.model||'',this.promptVersion,'local-library-v2']);
  }
  saved(record,context){const saved=record.screenings?.[context];return saved?.fingerprint===fingerprint(record)?saved:null;}
  present(record,scope,context){
    const owner=scope.find(s=>record.sourceKeys.includes(s.key));const saved=this.saved(record,context);
    const status=recordStatus(record,monthWindow(this.now()));
    return {id:record.id,url:record.url,title:record.title,snippet:record.snippet,summary:summary(record),body:record.body||'',bodyFetched:Boolean(record.bodyFetchedAt),publishedAt:status==='needs_refresh'?null:record.publishedAt,publicationStatus:status,contentStatus:record.contentStatus,updatedAt:record.updatedAt,verifiedAt:record.verifiedAt,sourceId:owner?.id,sourceName:owner?.name||host(record.url),sourceDomain:host(record.url),firstSeenAt:record.firstSeenAt,retrievedAt:record.lastSeenAt,aiFilter:status==='recent'&&saved?{...saved,cached:true}:undefined};
  }
  upsert(data,item,owner,{importing=false,allowFeedLinks=false}={}){
    owner={...owner,key:owner.key||canonicalEntry(owner.url)};
    const key=canonicalEntry(item.url);if(host(key)!==host(owner.url)&&!allowFeedLinks)return {skipped:true};
    const stamp=this.now().toISOString(),id='local-'+hash(key).slice(0,20),old=data.articles[id];
    const title=String(item.title||'').trim().slice(0,500);if(!title)return {skipped:true};
    const snippet=String(item.snippet||'').slice(0,4000),publishedAt=publicationDay(item.publishedAt)?item.publishedAt:null;
    if(old){
      if(!old.sourceKeys.includes(owner.key))old.sourceKeys.push(owner.key);
      old.lastSeenAt=stamp;
      if(importing)return {id,unchanged:true};
      if(item.adapterVersion===ADAPTER_VERSION){
        const before=fingerprint(old);Object.assign(old,{title,snippet,listSnippet:snippet,...adapterFields(item,stamp)});
        const changed=before!==fingerprint(old);return {id,changed,unchanged:!changed};
      }
      let changed=old.title!==title||snippet&&old.listSnippet!==snippet||item.updatedAt&&old.listUpdatedAt&&item.updatedAt!==old.listUpdatedAt||item.bodyOrigin==='feed'&&item.body&&old.feedContentHash&&old.feedContentHash!==hash(item.body);
      if(changed){old.title=title;old.listSnippet=snippet;old.snippet=snippet;old.listUpdatedAt=item.updatedAt||null;old.body='';old.bodyFetchedAt=null;old.bodyAttemptedAt=null;old.dateChecked=Boolean(publishedAt);}
      if(item.bodyOrigin==='feed'||item.dateConflict||owner.kind==='rss'){
        const previous=old.publishedAt;
        mergePublication(old,item,'feed');
        if(previous!==old.publishedAt){old.dateChecked=!!old.publishedAt;changed=true;}
      }else if(publishedAt&&(!old.publishedAt||changed))old.publishedAt=publishedAt;
      if(item.bodyOrigin==='feed'&&item.body&&(changed||!old.body||old.bodyOrigin==='feed')){old.body=String(item.body).slice(0,20000);old.bodyOrigin='feed';old.bodyTruncated=item.bodyTruncated===true;old.bodyFetchedAt=stamp;}
      if(item.bodyOrigin==='feed')old.feedContentHash=hash(item.body);
      return {id,changed:Boolean(changed),unchanged:!changed};
    }
    data.articles[id]={id,url:publicUrl(safeArticleUrl(item.url)).href,title,snippet,listSnippet:snippet,publishedAt,dateChecked:Boolean(publishedAt),dateEvidence:String(item.dateEvidence||'').slice(0,600),listUpdatedAt:item.updatedAt||null,body:String(item.body||'').slice(0,8000),bodyFetchedAt:item.body?stamp:null,sourceKeys:[owner.key],firstSeenAt:stamp,lastSeenAt:stamp,screenings:{}};
    if(item.dateConflict||item.bodyOrigin==='feed'||owner.kind==='rss')mergePublication(data.articles[id],item,'feed');
    if(!importing&&item.adapterVersion===ADAPTER_VERSION)Object.assign(data.articles[id],adapterFields(item,stamp));
    if(!importing&&item.bodyOrigin==='feed'){Object.assign(data.articles[id],{body:String(item.body||'').slice(0,20000),bodyOrigin:'feed',bodyTruncated:item.bodyTruncated===true,feedContentHash:hash(item.body)});}
    return {id,added:true};
  }
  async importBrowser(input){
    if(!Array.isArray(input?.items)||input.items.length>20)throw new SearchError('INVALID_IMPORT','每批最多导入20条原有情报',400);
    const rows=input.items.map(item=>({item,owner:source(item.source)}));
    return this.write(data=>{let added=0;for(const {item,owner}of rows){if(this.upsert(data,item,owner,{importing:true}).added)added++;}return {added};});
  }
  async collect(input){
    const owner=source(input);if(this.collecting.has(owner.key))return this.collecting.get(owner.key);
    const job=this.collectSite(owner).finally(()=>this.collecting.delete(owner.key));this.collecting.set(owner.key,job);return job;
  }
  async collectSite(owner){
    await this.load();await this.writes;const previous=this.data.sources[owner.key];
    if(previous&&(owner.kind==='rss'||!adaptedSource(owner.url)||previous.adapterVersion===ADAPTER_VERSION)&&+this.now()-Date.parse(previous.collectedAt)<60000)return {...previous,added:0,changed:0,updatedIds:[],unchanged:previous.itemCount,reusedList:true};
    const result=await this.collector(owner,{fetchPage:this.fetchPage,listOnly:true,maxItems:owner.kind==='rss'?200:30});
    return this.write(data=>{
      let added=0,changed=0,unchanged=0;const ids=[],updatedIds=[];
      for(const item of result.items){try{if(owner.restrictArticleHosts&&host(item.url)!==host(owner.url)&&!owner.articleHosts.some(h=>h.replace(/^www\./,'')===host(item.url)))continue;const change=this.upsert(data,{...item,adapterVersion:result.adapterVersion},result.channel==='RSS'?{...owner,kind:'rss'}:owner,{allowFeedLinks:result.channel==='RSS'});if(change.id){ids.push(change.id);if(change.added||change.changed)updatedIds.push(change.id);const record=data.articles[change.id];Object.assign(record,{sourceNetworkMode:owner.networkMode,subscriptionSourceId:owner.id,subscriptionSourceName:owner.name,inputKind:result.channel==='RSS'?'rss':'web',feedText:String(item.feedText||'').slice(0,20000),feedContentComplete:item.feedContentComplete===true});}if(change.added)added++;if(change.changed)changed++;if(change.unchanged)unchanged++;}catch{/* Ignore invalid and offsite article links. */}}
      if(result.adapterVersion===ADAPTER_VERSION){
        const states=new Map((result.catalogStates||[]).map(row=>[canonicalEntry(row.url),row]));
        const failed=new Set((result.failedUrls||[]).map(canonicalEntry));
        for(const row of Object.values(data.articles))if(row.sourceKeys.includes(owner.key)){
          const key=canonicalEntry(row.url),state=states.get(key);
          if(state)Object.assign(row,{sourceStatus:state.sourceStatus,expiresAt:publicationDay(state.expiresAt)?state.expiresAt:null,expiryText:state.expiryText||''});
          if(failed.has(key))row.contentStatus='stale';
        }
      }
      if(result.adapterVersion===ADAPTER_VERSION&&result.directoryComplete&&host(owner.url)==='saibodan.com'){
        const current=new Set((result.discoveredUrls||[]).map(canonicalEntry));
        for(const row of Object.values(data.articles))if(row.sourceKeys.includes(owner.key)&&/^\/deals\//.test(new URL(row.url).pathname)&&!current.has(canonicalEntry(row.url)))row.sourceStatus='removed';
      }
      const report={sourceId:owner.id,sourceUrl:owner.url,sourceName:owner.name,channel:result.channel,needsAttention:result.needsAttention===true,adapter:result.adapter,networkMode:owner.networkMode,collectedAt:result.collectedAt,itemCount:ids.length,added,changed,unchanged,truncated:result.truncated===true,itemLimit:result.itemLimit||(owner.kind==='rss'?200:30),adapterVersion:result.adapterVersion,httpRequests:result.httpRequests,cacheHits:result.cacheHits,pageCount:result.pageCount,warnings:result.warnings||[],latestIds:ids,updatedIds};
      data.sources[owner.key]=report;return report;
    });
  }
  async search(input,config={}){
    const scope=sources(input?.sources),query=String(input.query||'').trim();if(query.length>200)throw new SearchError('INVALID_QUERY','关键词最多200字符',400);
    const offset=input.offset??0;if(!Number.isInteger(offset)||offset<0||offset>100000)throw new SearchError('INVALID_PAGE','页码无效',400);
    const dateScope=input.dateScope||'recent';if(!['recent','review'].includes(dateScope))throw new SearchError('INVALID_SCOPE','日期范围无效',400);
    const context=await this.context(input.preferences,config),window=monthWindow(this.now());await this.load();await this.writes;
    const scoped=Object.values(this.data.articles).filter(record=>scope.some(s=>record.sourceKeys.includes(s.key)));
    const related=scoped.filter(record=>localQueryMatches(record.title+'\n'+(record.feedText||'')+'\n'+(record.body||record.snippet||''),query));
    const recent=related.filter(record=>recordStatus(record,window)==='recent');
    const review=related.filter(record=>reviewStatuses.has(recordStatus(record,window)));
    const matching=dateScope==='recent'?recent:review;
    matching.sort((a,b)=>Number(Boolean(publicationDay(b.publishedAt)))-Number(Boolean(publicationDay(a.publishedAt)))||String(publicationDay(b.publishedAt)||b.firstSeenAt).localeCompare(String(publicationDay(a.publishedAt)||a.firstSeenAt)));
    const rows=matching.slice(offset,offset+20),results=rows.map(record=>this.present(record,scope,context));
    return {provider:'local',query,results,scope:scope.map(({id,name})=>({id,name})),window,dateScope,recentCount:recent.length,reviewCount:review.length,offset,nextOffset:offset+20<matching.length?offset+20:null,requestCount:0,rawCount:scoped.length,candidateCount:matching.length,outsideDateCount:scoped.filter(record=>['old','future'].includes(recordStatus(record,window))).length,inactiveCount:scoped.filter(record=>['ended','expired'].includes(recordStatus(record,window))).length,truncatedCount:Math.max(0,matching.length-offset-20),pendingCount:results.filter(row=>!row.aiFilter).length,cachedAICount:results.filter(row=>row.aiFilter).length,retrievedAt:this.now().toISOString()};
  }
  async readBody(record){
    const page=await this.fetchPage(record.url,{networkMode:record.sourceNetworkMode||'auto'});if(host(page.url)!==host(record.url))throw new SearchError('SOURCE_MOVED','原文跳转到其他网站，待核验',400);
    if(adaptedArticle(record.url)){
      const item=await this.siteAdapter.read(record.url,page.text);
      return this.write(data=>{const current=data.articles[record.id];if(!current)return;Object.assign(current,{title:item.title,...adapterFields(item,this.now().toISOString())});return current;});
    }
    const body=articleText(page.text),publication=articlePublication(page.text);
    return this.write(data=>{const current=data.articles[record.id];if(!current)return;current.body=body;current.bodyOrigin='article';current.bodyTruncated=body.length>=8000;current.dateChecked=true;current.bodyFetchedAt=this.now().toISOString();current.bodyAttemptedAt=current.bodyFetchedAt;mergePublication(current,publication);return current;});
  }
  async filter(input,config,callModel){
    const task=this.screening.then(()=>this.screen(input,config,callModel));this.screening=task.catch(()=>{});return task;
  }
  async screen(input,config,callModel){
    if(!Array.isArray(input?.ids)||!input.ids.length||input.ids.length>20||new Set(input.ids).size!==input.ids.length)throw new SearchError('INVALID_FILTER_INPUT','每次最多筛选20条缓存条目',400);
    const found=await this.search(input,config),allowed=new Set(found.results.map(row=>row.id));
    if(input.ids.some(id=>!allowed.has(id)))throw new SearchError('INVALID_FILTER_INPUT','条目不在本次网站、日期或关键词范围内，请重新检索',400);
    const scope=sources(input.sources),context=await this.context(input.preferences,config),window=found.window;
    let bodyReads=0;const warnings=[];
    for(const id of input.ids){const record=this.data.articles[id];
      if(this.saved(record,context)||record.bodyFetchedAt&&record.dateChecked||bodyReads>=4||record.bodyAttemptedAt&&+this.now()-Date.parse(record.bodyAttemptedAt)<1800000)continue;
      if(publicationDay(record.publishedAt)&&summary(record).length>=40)continue;
      bodyReads++;try{await this.readBody(record);}catch{await this.write(data=>{data.articles[id].bodyAttemptedAt=this.now().toISOString();});warnings.push('部分正文读取失败，保留待核验');}
    }
    const answers=new Map(),candidates=[];let reused=0;
    for(const id of input.ids){const record=this.data.articles[id],saved=this.saved(record,context);
      if(outside(record,window)){answers.set(id,{id,decision:'drop',reasonCode:'expired',reason:'原文发布日期不在最近30天范围内',evidence:record.publishedAt});continue;}
      if(recordStatus(record,window)!=='recent'){answers.set(id,pending(id,'日期、正文或活动状态未通过检查，未调用 AI'));continue;}
      if(saved){answers.set(id,{id,...saved,cached:true});reused++;continue;}
      if(!record.dateChecked&&!publicationDay(record.publishedAt)||!record.bodyFetchedAt&&(!publicationDay(record.publishedAt)||summary(record).length<40)){answers.set(id,pending(id,'等待读取正文：每次最多补读4篇，未调用 AI'));continue;}
      if(!localQueryMatches(record.title+'\n'+summary(record),input.query)){answers.set(id,pending(id,'正文与当前关键词不符，未调用 AI'));continue;}
      candidates.push(record);
    }
    let sent=0;
    if(candidates.length){
      if(!config.apiKey)throw new SearchError('AI_NOT_CONFIGURED','请先配置聊天模型；本地缓存与检索仍可使用',503);
      const prepared=prepareFilterInput({query:'',preferences:preferences(input.preferences),items:candidates.map(record=>({id:record.id,url:record.url,title:record.title,publishedAt:record.publishedAt,summary:summary(record)}))},this.now());
      const sentFingerprints=new Map(candidates.map(record=>[record.id,fingerprint(record)]));
      const result=await callModel(prepared,config),validated=validateFilterOutput(result,prepared);sent=candidates.length;
      const returned=new Set((result.items||[]).filter(row=>['keep','review','drop'].includes(row?.decision)&&typeof row.reason==='string').map(row=>row.id));
      await this.write(data=>{for(const answer of validated){const record=data.articles[answer.id];if(fingerprint(record)!==sentFingerprints.get(answer.id)){answers.set(answer.id,pending(answer.id,'文章已更新，等待重新筛选'));continue;}answers.set(answer.id,answer);if(!returned.has(answer.id))continue;record.screenings[context]={...answer,fingerprint:fingerprint(record),model:config.model,screenedAt:this.now().toISOString()};const contexts=Object.keys(record.screenings);if(contexts.length>10)delete record.screenings[contexts[0]];}});
    }
    return {items:input.ids.map(id=>answers.get(id)||pending(id,'尚未完成筛选')),results:input.ids.map(id=>this.present(this.data.articles[id],scope,context)),sent,reused,bodyReads,warnings:[...new Set(warnings)],requestCount:sent?1:0,window};
  }
  async status(){await this.load();await this.writes;return {articleCount:Object.keys(this.data.articles).length,sourceCount:Object.keys(this.data.sources).length};}
  async inbox(input={}){
    await this.load();await this.writes;
    const offset=Number(input.offset||0);if(!Number.isInteger(offset)||offset<0||offset>1000000)throw new SearchError('INVALID_PAGE','页码无效',400);
    const query=String(input.query||'').trim();if(query.length>200)throw new SearchError('INVALID_QUERY','关键词最多200字符',400);
    const stage=input.stage||'all';if(!['all','pending','complete','error'].includes(stage))throw new SearchError('INVALID_STAGE','提取状态无效',400);
    const period=input.period||'all';if(!['all','today','week','recent15','undated'].includes(period))throw new SearchError('INVALID_SCOPE','日期范围无效',400);
    const window=todayWindow(this.now()),today=window.endDate,start=new Date(today+'T00:00:00Z');start.setUTCDate(start.getUTCDate()-6);
    const all=Object.values(this.data.articles),cutoff=period==='today'?today:start.toISOString().slice(0,10);
    let rows=all.filter(row=>!input.sourceKey||row.sourceKeys.includes(input.sourceKey));
    rows=rows.filter(row=>{
      if(stage!=='all'&&extractionStatus(row)!==stage)return false;
      if(query&&!localQueryMatches(row.title+'\n'+contentOf(row),query))return false;
      if(period==='undated')return !confirmedPublication(row);
      if(period==='recent15'){
        const day=publicationDay(confirmedPublication(row));
        return !!day&&day>=window.startDate&&day<=today;
      }
      return period==='all'||(publicationDay(row.firstSeenAt)||'')>=cutoff;
    });
    rows.sort((a,b)=>String(b.firstSeenAt).localeCompare(String(a.firstSeenAt))||a.id.localeCompare(b.id));
    const items=rows.slice(offset,offset+20).map(row=>({id:row.id,title:row.title,url:row.url,snippet:contentOf(row).slice(0,400),extractionStatus:extractionStatus(row),sourceName:row.subscriptionSourceName||(row.manualImport?'手动导入':''),publishedAt:confirmedPublication(row),firstSeenAt:row.firstSeenAt,lastSeenAt:row.lastSeenAt,bodyAvailable:Boolean(row.body||row.feedContentComplete&&row.feedText),bodyOrigin:row.bodyOrigin||'article',contentStatus:row.contentStatus||null,sourceKeys:row.sourceKeys,sourceStatus:row.sourceStatus||'unknown'}));
    return {items,total:rows.length,totalStored:all.length,todayAdded:all.filter(row=>publicationDay(row.firstSeenAt)===today).length,offset,nextOffset:offset+20<rows.length?offset+20:null,query,period,stage};
  }
  async checkPublication(id){
    await this.load();await this.writes;
    const row=this.data.articles[id];
    if(!row||!row.url)throw new SearchError('NOT_FOUND','信息不存在',404);
    if(confirmedPublication(row))return 'known';
    // Recheck just this article. Do not overwrite full text, original source
    // status, expiry or the user's pasted copy with data from a second fetch.
    const url=row.url,fingerprint=contentKey(row);
    const page=await this.fetchPage(url,{networkMode:row.sourceNetworkMode||'auto'});
    if(canonicalEntry(page.url)!==canonicalEntry(url))throw new SearchError('SOURCE_MOVED','链接已跳转，无法确认是同一篇文章',400);
    const adapted=adaptedArticle(url);
    const result=adapted?await this.siteAdapter.read(url,page.text):articlePublication(page.text);
    if(result.dateConflict||result.dateWarnings?.some(m=>/conflict/i.test(m)))return 'conflict';
    if(!publicationDay(result.publishedAt))return 'unknown';
    return this.write(data=>{
      const current=data.articles[id];
      if(!current||current.url!==url||contentKey(current)!==fingerprint)
        throw new SearchError('CHANGED','文章已发生变化，请重新打开后核查',409);
      if(adapted&&current.adapterVersion!==ADAPTER_VERSION)return 'refresh';
      current.dateChecked=true;
      if(!adapted)return mergePublication(current,result);
      current.publishedAt=result.publishedAt;
      current.dateEvidence=result.dateEvidence||JSON.stringify(result.publicationEvidence||[]).slice(0,3000);
      current.dateWarnings=[];
      current.publicationEvidence=result.publicationEvidence;
      current.publicationCandidates=result.publicationCandidates;
      return 'confirmed';
    });
  }
  async inboxArticle(id){await this.load();await this.writes;const row=this.data.articles[id];if(!row)throw new SearchError('NOT_FOUND','信息不存在',404);return {id:row.id,title:row.title,url:row.url,body:row.body||'',snippet:row.snippet||'',publishedAt:confirmedPublication(row),verifiedAt:publicationDay(row.verifiedAt),firstCollectedAt:publicationDay(row.firstCollectedAt),firstSeenAt:row.firstSeenAt,deadline:publicationDay(row.expiresAt),bodyOrigin:row.bodyOrigin||'article',bodyTruncated:row.bodyTruncated===true,contentStatus:row.contentStatus||null,sourceStatus:row.sourceStatus||'unknown',sourceKeys:row.sourceKeys};}
  async readInboxBody(id){await this.load();const row=this.data.articles[id];if(!row)throw new SearchError('NOT_FOUND','信息不存在',404);if(!row.body||row.bodyOrigin==='feed')await this.readBody(row);return this.inboxArticle(id);}
  async cachedBody(url){await this.load();await this.writes;const record=Object.values(this.data.articles).find(row=>canonicalEntry(row.url)===canonicalEntry(url));if(record&&adaptedArticle(record.url)&&record.adapterVersion!==ADAPTER_VERSION)return null;return record?.bodyFetchedAt&&record.body?{body:record.body,engine:'本地缓存',cached:true,truncated:record.body.length>=(record.adapterVersion===ADAPTER_VERSION?20000:8000)}:null;}
  async readAdaptedArticle(url,page){
    if(!adaptedArticle(url))return null;
    if(host(page.url)!==host(url))throw new SearchError('SOURCE_MOVED','原文跳转到其他网站，待核验',400);
    const item=await this.siteAdapter.read(url,page.text);await this.rememberBody(url,item.body,{...item,adapterVersion:ADAPTER_VERSION});
    return {body:item.body,url,contentStatus:item.contentStatus,publicationStatus:recordStatus({...item,adapterVersion:ADAPTER_VERSION},monthWindow(this.now())),engine:'站点正文',cached:false};
  }
  async rememberBody(url,body,publication={}){await this.load();const record=Object.values(this.data.articles).find(row=>canonicalEntry(row.url)===canonicalEntry(url));if(!record)return;return this.write(data=>{const row=data.articles[record.id];if(publication.adapterVersion===ADAPTER_VERSION){Object.assign(row,adapterFields(publication,this.now().toISOString()));return;}row.body=String(body).slice(0,8000);row.dateChecked=true;row.bodyFetchedAt=this.now().toISOString();mergePublication(row,publication);});}
}
