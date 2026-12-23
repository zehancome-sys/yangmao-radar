import {createHash} from 'node:crypto';
import {contentOf,contentKey,extractionStatus} from './article-content.mjs';
import {publicUrl, articleText, articlePublication, mergePublication} from './collector.mjs';
import {canonicalEntry} from './local-library.mjs';
import {SearchError} from './bocha.mjs';
import {monthWindow, publicationDay} from './dates.mjs';
import {sourceNetworkInfo} from './source-network.mjs';
import {explicitOfferTerms} from '../dist/portrait.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const dayClock = now => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(p=>[p.type,p.value]));
  return {day:`${parts.year}-${parts.month}-${parts.day}`,time:`${parts.hour}:${parts.minute}`};
};
export const defaultSubscriptions = () => ({
  enabled:true, dailyTime:'09:00', autoExtract:false, maxExtract:5, lastScheduledDay:null,
  sources:[
    {id:'sub-saibodan',name:'赛博鸡蛋 RSS',url:'https://saibodan.com/feed.xml',enabled:true,kind:'rss',articleHosts:[]},
    {id:'sub-abc',name:'农业银行优惠活动',url:'https://www.abchina.com/cn/personalservices/abcpromotion/',enabled:false,kind:'web',articleHosts:[]},
    {id:'sub-icbc',name:'工商银行信用卡优惠',url:'https://www.icbc.com.cn/column/1438058326469787985.html',enabled:false,kind:'web',articleHosts:[]},
  ], runs:[],
});

export function validateSubscriptionConfig(input, previous=defaultSubscriptions()) {
  if (!input || typeof input!=='object' || Array.isArray(input)) throw new SearchError('SUB_CONFIG','订阅设置格式无效',400);
  const result=structuredClone(previous);
  for (const key of ['enabled','autoExtract']) if (input[key]!==undefined) {
    if (typeof input[key]!=='boolean') throw new SearchError('SUB_CONFIG','订阅开关必须是布尔值',400);
    result[key]=input[key];
  }
  if(input.dailyTime!==undefined) {
    if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.dailyTime)) throw new SearchError('SUB_CONFIG','请填写有效的每日更新时间',400);
    result.dailyTime=input.dailyTime;
  }
  if(input.maxExtract!==undefined) {
    if(!Number.isInteger(input.maxExtract)||input.maxExtract<1||input.maxExtract>20) throw new SearchError('SUB_CONFIG','每次 AI 提取上限为1—20篇',400);
    result.maxExtract=input.maxExtract;
  }
  if(input.sources!==undefined) {
    if(!Array.isArray(input.sources)||input.sources.length>100) throw new SearchError('SUB_CONFIG','最多100个自动订阅来源',400);
    const seen=new Set();
    result.sources=input.sources.map(row=>{
      if(!row||!['rss','web'].includes(row.kind)) throw new SearchError('SUB_CONFIG','请选择 RSS 或公开网页',400);
      if(typeof row.url!=='string'||row.url.length>2048) throw new SearchError('SUB_CONFIG','来源地址过长或无效',400);
      const url=publicUrl(row.url).href, key=canonicalEntry(url);
      if(seen.has(key)) throw new SearchError('SUB_CONFIG','订阅地址重复',400);
      seen.add(key);
      const articleHosts=row.articleHosts??[];
      const networkMode=row.networkMode||'auto';
      if(!['auto','direct','proxy'].includes(networkMode))throw new SearchError('SUB_CONFIG','来源网络方式必须为自动、直连或代理',400);
      if(!Array.isArray(articleHosts)||articleHosts.length>5||articleHosts.some(h=>typeof h!=='string'||h.length>253||!/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(h))) throw new SearchError('SUB_CONFIG','文章域名必须是公开域名，最多5个',400);
      for(const host of articleHosts)publicUrl('https://'+host+'/');
      return {id:'sub-'+digest(key).slice(0,16),name:String(row.name||new URL(url).hostname).trim().slice(0,100),url,enabled:row.enabled!==false,kind:row.kind,networkMode,articleHosts:[...new Set(articleHosts.map(h=>h.toLowerCase()))]};
    });
  }
  return result;
}

export function groundedEntities(body, entities=[]) {
  const points=Array.from(body), allowed=new Set(['benefit','condition','deadline','caution','step']);
  return (Array.isArray(entities)?entities:[]).slice(0,200).filter(e=>e&&allowed.has(e.kind)&&Number.isInteger(e.start)&&Number.isInteger(e.end)&&e.start>=0&&e.end>e.start&&e.end<=points.length&&typeof e.quote==='string'&&points.slice(e.start,e.end).join('')===e.quote).map(e=>({kind:e.kind,quote:e.quote,start:e.start,end:e.end,attributes:e.attributes&&typeof e.attributes==='object'&&!Array.isArray(e.attributes)&&JSON.stringify(e.attributes).length<2000?e.attributes:{}}));
}

const modelKey = config => digest([config.baseUrl,config.model,'subscription-extract-v1']);
const ownerOf = record => ({id:record.subscriptionSourceId,name:record.subscriptionSourceName||new URL(record.url).hostname});

export class SubscriptionService {
  constructor({library,configLoader=async()=>({}),analyze,now=()=>new Date(),pollMs=60000}={}) {
    Object.assign(this,{library,configLoader,analyze,now,pollMs});
    this.initializing=null;this.job=null;this.timer=null;this.stopped=false;this.schedulerError='';this.extractions=new Map();
  }
  async init() {
    if(!this.initializing)this.initializing=(async()=>{
      await this.library.load();
      if(!this.library.data.subscriptions)await this.library.write(data=>{data.subscriptions=defaultSubscriptions();});
    })().catch(error=>{this.initializing=null;throw error;});
    await this.initializing;
  }
  async status() {
    await this.init();await this.library.writes;
    let network;try{network=await sourceNetworkInfo();}catch(error){network={mode:'error',message:error instanceof SearchError?error.message:'采集网络设置读取失败'};}
    return {...structuredClone(this.library.data.subscriptions),running:Boolean(this.job),schedulerError:this.schedulerError,timeZone:'Asia/Shanghai',serverRequired:true,network};
  }
  async configure(input) {
    await this.init();
    await this.library.write(data=>{data.subscriptions=validateSubscriptionConfig(input,data.subscriptions);});
    return this.status();
  }
  start() {
    if(this.timer)return;
    this.stopped=false;
    const check=()=>this.tick().catch(error=>{this.schedulerError=error instanceof SearchError?error.message:'自动订阅检查失败，请查看本地缓存和设置';});
    this.timer=setInterval(check,this.pollMs);this.timer.unref?.();void check();
  }
  stop() {this.stopped=true;clearInterval(this.timer);this.timer=null;}
  async tick() {
    await this.init();if(this.stopped)return;
    const clock=dayClock(this.now()),s=this.library.data.subscriptions;
    if(!s.enabled||clock.time<s.dailyTime||s.lastScheduledDay===clock.day||this.job)return;
    // Persist the attempt before fetching: a restart never repeats the day's paid work.
    await this.library.write(data=>{data.subscriptions.lastScheduledDay=clock.day;});
    this.schedulerError='';return this.run('scheduled');
  }
  run(trigger='manual') {
    if(this.job)return this.job;
    this.job=this.execute(trigger).finally(()=>{this.job=null;});return this.job;
  }
  async execute(trigger) {
    await this.init();const settings=structuredClone(this.library.data.subscriptions),startedAt=this.now().toISOString();
    const reports=[];
    for(const source of settings.sources.filter(s=>s.enabled)) {
      if(this.stopped)break;
      try {const report=await this.collect(source);reports.push({...report,name:source.name,status:report.needsAttention?'attention':'ok'});}
      catch(error){reports.push({name:source.name,sourceUrl:source.url,networkMode:source.networkMode||'auto',status:'error',message:error instanceof SearchError?error.message:'来源读取失败，已有数据保留'});}
    }
    const {attempted,extracted,extractionMessage}=await this.extractBatch(settings);
    const result={startedAt,finishedAt:this.now().toISOString(),trigger,reports,attempted,extracted,extractionMessage};
    await this.library.write(data=>{data.subscriptions.runs.unshift(result);data.subscriptions.runs=data.subscriptions.runs.slice(0,20);});
    return result;
  }
  async extractBatch(settings,queue=null) {
    let attempted=0,extracted=0;
    let extractionMessage='仅整理标题、来源、日期和正文；AI 提取未启用';
    if(settings.autoExtract&&!this.stopped) {
      try {
        const config=await this.configLoader();
        if(!config.apiKey)extractionMessage='未配置聊天模型：已保存订阅内容，AI 提取待配置';
        else {
          const scope=new Set(settings.sources.filter(s=>s.enabled).map(s=>canonicalEntry(s.url)));
          const window=monthWindow(this.now());
          const records=queue?queue.map(id=>this.library.data.articles[id]).filter(r=>r&&!r.manualImport&&r.inputKind!=='pasted'&&r.sourceKeys?.some(k=>scope.has(k))):
            Object.values(this.library.data.articles).filter(r=>r.subscriptionSourceId&&(r.manualImport||r.sourceKeys.some(k=>scope.has(k)))).sort((a,b)=>b.lastSeenAt.localeCompare(a.lastSeenAt));
          for(const record of records) {
            if(attempted>=settings.maxExtract||this.stopped)break;
            const day=publicationDay(record.publishedAt);
            if(day&&(day<window.startDate||day>window.endDate))continue;
            if(record.extraction?.fingerprint===contentKey(record)&&(queue||record.extraction.modelKey===modelKey(config))&&record.extraction.status==='complete')continue;
            if(record.extraction?.status==='error'&&record.extraction.retryAfter>this.now().toISOString())continue;
            attempted++;try{const result=await this.extract(record.id,config);if(result.extractionStatus==='complete')extracted++;}catch{/* Per-article errors are persisted without discarding the content. */}
          }
          extractionMessage=`${queue?'相关候选 '+queue.length+' 篇，':''}本次尝试 ${attempted} 篇，完成 ${extracted} 篇；单次上限 ${settings.maxExtract} 篇`;
        }
      } catch {extractionMessage='模型配置读取失败；订阅内容已保留';}
    }
    return {attempted,extracted,extractionMessage};
  }
  async collect(source) {
    const result=await this.library.collector(source,{fetchPage:this.library.fetchPage,listOnly:true,maxItems:30});
    if(source.kind==='rss'&&result.channel!=='RSS')throw new SearchError('SUB_FEED','该地址未识别为 RSS/Atom，请检查订阅源',422);
    const allowed=new Set([new URL(source.url).hostname.replace(/^www\./,''),...(source.articleHosts||[]).map(h=>h.replace(/^www\./,''))]);
    return this.library.write(data=>{
      let added=0,changed=0,skipped=0;const latestIds=[];
      for(const item of result.items) {
        try {
          const url=publicUrl(item.url),host=url.hostname.replace(/^www\./,'');
          if(!allowed.has(host)){skipped++;continue;}
          const change=this.library.upsert(data,item,{...source,url:url.origin+'/'});
          if(!change.id){skipped++;continue;}
          const record=data.articles[change.id],key=canonicalEntry(source.url);
          if(!record.sourceKeys.includes(key))record.sourceKeys.push(key);
          record.subscriptionSourceId=source.id;record.subscriptionSourceName=source.name;
          record.sourceNetworkMode=source.networkMode||'auto';
          const feedText=String(item.feedText||'').slice(0,20000);
          record.feedText=feedText;record.feedContentComplete=item.feedContentComplete===true;
          record.inputKind=result.channel==='RSS'?'rss':'web';
          if(change.added)added++;if(change.changed)changed++;latestIds.push(record.id);
        }catch{skipped++;}
      }
      const report={sourceId:source.id,sourceName:source.name,sourceUrl:source.url,resolvedSourceUrl:result.resolvedSourceUrl,adapter:result.adapter,networkMode:source.networkMode||'auto',needsAttention:result.needsAttention===true,collectedAt:this.now().toISOString(),itemCount:latestIds.length,added,changed,skipped,channel:result.channel,warnings:result.warnings||[],truncated:result.truncated===true,latestIds};
      data.sources[canonicalEntry(source.url)]=report;return report;
    });
  }
  async importArticle(input) {
    await this.init();
    if(!input||typeof input.url!=='string'||input.url.length>2048)throw new SearchError('SUB_IMPORT','请填写原文链接',400);
    const url=publicUrl(input.url),title=String(input.title||'').trim().slice(0,500);
    const text=typeof input.text==='string'?input.text.trim():'';
    if(!title||text.length>20000||text&&text.length<30)throw new SearchError('SUB_IMPORT','请填写标题；粘贴正文需为30—20000字符，也可留空后读取公开网页',400);
    if(input.publishedAt&&!publicationDay(input.publishedAt))throw new SearchError('SUB_IMPORT','发布日期无效，未知时请留空',400);
    let body=text,publication={publishedAt:input.publishedAt||null};
    if(!body) {
      const page=await this.library.fetchPage(url.href);
      if(new URL(page.url).hostname!==url.hostname)throw new SearchError('SUB_IMPORT','原文跳转到其他域名，请填写最终原文地址',400);
      body=articleText(page.text);publication=input.publishedAt?publication:articlePublication(page.text);
      if(body.length<30)throw new SearchError('SUB_IMPORT','未取得正文，请复制公众号文章正文后粘贴导入',422);
    }
    return this.library.write(data=>{
      const owner={id:'manual-'+url.hostname,name:url.hostname,url:url.origin+'/'};
      const change=this.library.upsert(data,{url:url.href,title,snippet:body.slice(0,4000),publishedAt:publication.publishedAt},owner);
      const record=data.articles[change.id];
      Object.assign(record,{body,bodyFetchedAt:this.now().toISOString(),dateChecked:Boolean(publicationDay(publication.publishedAt)),manualImport:true,subscriptionSourceId:owner.id,subscriptionSourceName:owner.name,inputKind:text?'pasted':'web',feedText:''});
      return this.present(record);
    });
  }
  extract(id, config) {
    if(this.extractions.has(id))return this.extractions.get(id);
    const job=this.extractOne(id,config).finally(()=>this.extractions.delete(id));this.extractions.set(id,job);return job;
  }
  async extractOne(id, config) {
    await this.init();
    const original=this.library.data.articles[id];
    if(!original)throw new SearchError('SUB_ITEM','信息不存在',404);
    if(!config)config=await this.configLoader();
    if(!config.apiKey)throw new SearchError('AI_NOT_CONFIGURED','请先在工作台设置聊天模型',503);
    let body=contentOf(original),record=structuredClone(original);
    try {
      if(!record.manualImport&&(!record.body||record.bodyOrigin==='feed'&&!record.feedContentComplete)&&(!record.feedContentComplete||body.length<30)) {
        const beforeRead=contentKey(record);
        const page=await this.library.fetchPage(record.url,{networkMode:record.sourceNetworkMode||'auto'});
        if(new URL(page.url).hostname!==new URL(record.url).hostname)throw new SearchError('SUB_ITEM','正文跳转到其他域名，请手动导入',422);
        body=articleText(page.text);const publication=articlePublication(page.text);
        const applied=await this.library.write(data=>{const row=data.articles[id];if(contentKey(row)!==beforeRead)return false;row.body=body;row.bodyFetchedAt=this.now().toISOString();mergePublication(row,publication);return true;});
        if(!applied)throw new SearchError('SUB_CHANGED','文章已更新，请重新提取',409);
        record=structuredClone(this.library.data.articles[id]);
      }
      body=contentOf(record);
      if(body.length<30)throw new SearchError('SUB_TEXT','正文或订阅摘要不足30字，请补充原文',422);
      const fingerprint=contentKey(record),key=modelKey(config);
      if(record.extraction?.status==='complete'&&record.extraction.fingerprint===fingerprint&&record.extraction.modelKey===key)return this.present(record);
      const result=await this.analyze({body,title:record.title,useMemory:false},config);
      if(!Array.isArray(result?.entities))throw new SearchError('SUB_AI','模型返回的结构无效，稍后可重试',502);
      const entities=groundedEntities(body,result.entities);
      await this.library.write(data=>{
        const current=data.articles[id];if(contentKey(current)!==fingerprint)return;
        current.extraction={status:'complete',fingerprint,modelKey:key,model:config.model,engine:result.engine||'LangExtract',entities,discarded:(Number(result.discarded)||0)+result.entities.length-entities.length,extractedAt:this.now().toISOString(),rulesVerified:false};
      });
      return this.present(this.library.data.articles[id]);
    } catch(error) {
      await this.library.write(data=>{const current=data.articles[id];if(contentKey(current)===contentKey(record))current.extraction={status:'error',message:error instanceof SearchError?error.message:'提取失败，请检查 Python 依赖、模型配置或余额后重试',retryAfter:new Date(+this.now()+1800000).toISOString()};});
      throw error;
    }
  }
  present(record) {
    const body=contentOf(record),extraction=record.extraction?.fingerprint===contentKey(record)?record.extraction:null;
    const groups={benefits:[],conditions:[],deadlines:[],costsAndLimits:[],steps:[]},names={benefit:'benefits',condition:'conditions',deadline:'deadlines',caution:'costsAndLimits',step:'steps'};
    const terms=explicitOfferTerms({title:record.title,body}).terms;
    for(const entity of extraction?.entities||[]){
      if(entity.kind==='caution'&&terms.some(t=>t.field==='participated'&&t.evidence===entity.quote))continue;
      groups[names[entity.kind]]?.push(entity);
    }
    for(const {evidence,field,value,cycle,op} of terms){
      if(groups.conditions.some(c=>c.quote===evidence&&c.attributes?.field===field))continue;
      const start=Array.from(body.slice(0,body.indexOf(evidence))).length;
      groups.conditions.push({kind:'condition',quote:evidence,start,end:start+Array.from(evidence).length,attributes:{field,value,cycle,op},origin:'local'});
    }
    return {id:record.id,title:record.title,url:record.url,sourceId:ownerOf(record).id,sourceName:ownerOf(record).name,inputKind:record.inputKind,publishedAt:record.publishedAt||null,publicationStatus:publicationDay(record.publishedAt)?'provided':'unknown',body,bodyFetched:Boolean(body),summary:body.slice(0,600),retrievedAt:record.lastSeenAt,rulesVerified:false,
      structured:{...groups,title:record.title,sourceUrl:record.url,publishedAt:record.publishedAt||null,scope:'article',notice:'一篇文章可能包含多个优惠；尚未逐活动分组，不能混用条件和权益。'},
      extractionStatus:extractionStatus(record),extractionError:record.extraction?.status==='error'?record.extraction.message:'',
      aiAnalysis:extraction?{...extraction,analyzedAt:extraction.extractedAt}:null};
  }
  async article(id) {
    await this.init();
    const metadata=await this.library.inboxArticle(id);
    return {...this.present(this.library.data.articles[id]),...metadata,body:contentOf(this.library.data.articles[id])};
  }
  async exportInbox() {
    await this.init();await this.library.writes;
    const records=Object.values(this.library.data.articles).sort((a,b)=>String(b.firstSeenAt).localeCompare(String(a.firstSeenAt))||a.id.localeCompare(b.id));
    return {exportedAt:this.now().toISOString(),total:records.length,items:records.map(row=>({...this.present(row),sourceKeys:row.sourceKeys,firstSeenAt:row.firstSeenAt}))};
  }
  async items({offset=0,all=false}={}) {
    await this.init();await this.library.writes;
    if(!Number.isInteger(offset)||offset<0)throw new SearchError('SUB_PAGE','分页参数无效',400);
    const sources=(await this.status()).sources,keys=new Set(sources.map(s=>canonicalEntry(s.url)));
    const records=Object.values(this.library.data.articles).filter(r=>r.subscriptionSourceId&&(r.manualImport||r.sourceKeys.some(k=>keys.has(k)))).sort((a,b)=>b.lastSeenAt.localeCompare(a.lastSeenAt));
    return {total:records.length,offset,nextOffset:offset+20<records.length?offset+20:null,items:(all?records:records.slice(offset,offset+20)).map(r=>this.present(r))};
  }
}
