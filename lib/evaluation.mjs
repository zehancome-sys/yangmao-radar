import {randomUUID,createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildToday,compareMonth} from './today.mjs';
import {todayWindow,publicationDay} from './dates.mjs';
import {contentOf,contentKey,extractionStatus} from './article-content.mjs';
import {analyzeSample,publicArticle,saveJson} from './evaluation-ai.mjs';
import {SearchError} from './bocha.mjs';
import {offerActivity,matchOffer,offerMatchLabels} from '../dist/offer-match.mjs';
import {makePortraitQuestions,portraitFields} from '../dist/portrait.mjs';

const root=fileURLToPath(new URL('../.runtime/evaluations/',import.meta.url));
const invalid=message=>new SearchError('EVALUATION',message,400);
const reasons={source:'来源已停用',ended:'已结束或下架',expired:'已过期',old:'超出发布时间范围',future:'发布日期在未来',
  date:'超出日期范围',unknown:'发布日期待核验',needs_refresh:'旧版缓存，发布日期待核验',
  missing_content:'正文不完整',excluded:'命中排除偏好',topic:'标题和正文未命中主题',ignored:'浏览器已标记不想要',
  ineligible:'画像条件不符',not_preferred:'参与偏好不符'};
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const norm=s=>s.normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
const count=(rows,predicate)=>rows.filter(predicate).length;
export function runFeed({records,sources,portrait,now,ignored=[]},useMonth=false){
  const decisions=new Map();
  const feed=(useMonth?compareMonth:buildToday)({records,sources,portrait,now,ignored,onFilter:(r,cause)=>decisions.set(r.id,{bucket:'out',cause,reason:reasons[cause]||'其他'})});
  const shown=[],slots=new Map(feed.featured.map((id,i)=>[id,i+1]));
  for(const bucket of ['recent','review']){
    let rank=0;
    for(const r of feed[bucket]){
      decisions.set(r.id,{bucket,rank:++rank,pick:slots.get(r.id)||null,reason:r.reasons.join(' · ')});
      shown.push(r.id);
    }
  }
  return {decisions,shown,window:feed.window,featured:feed.featured,shortlisted:feed.shortlisted};
}

// Include daily picks and the first five of each list before rotating through sources
// and rejection causes. Stable hashes give deterministic sampling for a seed.
export function selectSample(context,size=40,seed='1'){
  if(!Number.isInteger(size)||size<30||size>50)throw invalid('样本数量应为 30 至 50 条');
  const {records,sources,now}=context,active=new Set(sources.filter(s=>s.enabled&&!s.deletedAt).map(s=>s.key));
  const {decisions,shown}=runFeed(context),win=todayWindow(now);
  const candidates=new Map(),urls=new Set(),titles=new Set();
  const valid=records.filter(r=>publicArticle(r)&&r.sourceKeys?.some(k=>active.has(k)));
  const priority=r=>decisions.get(r.id)?.pick?0:decisions.get(r.id)?.rank||Infinity;
  for(const r of valid.sort((a,b)=>priority(a)-priority(b)||String(b.firstSeenAt).localeCompare(String(a.firstSeenAt))||a.id.localeCompare(b.id))){
    const title=norm(r.title),url=new URL(r.url);url.hash='';
    if(!title||titles.has(title)||urls.has(url.href))continue;
    candidates.set(r.id,r);titles.add(title);urls.add(url.href);
  }
  const chosen=[],groups=new Map();
  for(const id of shown)if(candidates.has(id)&&priority(candidates.get(id))<=5)chosen.push(candidates.get(id));
  for(const row of candidates.values()){
    if(chosen.includes(row))continue;
    const d=decisions.get(row.id),day=publicationDay(row.publishedAt);
    const group=[day>=win.startDate&&day<=win.endDate?'0':'1',d.cause||d.bucket,row.subscriptionSourceId].join(':');
    if(!groups.has(group))groups.set(group,[]);
    groups.get(group).push({row,order:digest([seed,row.id])});
  }
  for(const list of groups.values())list.sort((a,b)=>a.order.localeCompare(b.order));
  for(const tier of ['0','1']){
    const queues=[...groups].filter(([key])=>key.startsWith(tier)).sort(([a],[b])=>a.localeCompare(b)).map(([,q])=>q);
    while(chosen.length<size&&queues.some(q=>q.length)){
      for(const q of queues)if(q.length&&chosen.length<size)chosen.push(q.shift().row);
    }
  }
  if(chosen.length<30)throw invalid('启用来源中有正文的独立公开线报不足 30 条');
  return chosen;
}

function diagnose(row,portrait,now,decision){
  const ai=extractionStatus(row)==='complete'?row.extraction:null;
  const deal={id:row.id,url:row.url,title:row.title,body:contentOf(row),aiAnalysis:ai,deadline:publicationDay(row.expiresAt)};
  const facts=(portrait.facts||[]).filter(r=>!r.activityId||r.activityId===row.id);
  const match=matchOffer(deal,facts,now),activity=offerActivity(deal);
  const questions=activity?makePortraitQuestions([activity],facts,{},now).map(q=>({field:q.field,text:q.text})):[];
  const fields=key=>(match?.[key]||[]).map(r=>({field:r.field,label:r.label||r.field}));
  return {...decision,status:match?.status||'unverified',questions,
    matched:fields('matched'),missing:fields('missing'),blocked:fields('blocked').concat(fields('preferenceBlocked')),unverified:fields('unverified')};
}

export function calculateMetrics(report,mode='after'){
  const rows=report.items.map(r=>({...r,decision:r[mode],target:r.review?.target||r.reference?.target}));
  const visible=r=>r.decision.bucket!=='out';
  const judged=rows.filter(r=>['keep','drop'].includes(r.target));
  const tp=count(judged,r=>visible(r)&&r.target==='keep');
  const fp=count(judged,r=>visible(r)&&r.target==='drop');
  const fn=count(judged,r=>!visible(r)&&r.target==='keep');
  const position=r=>report.policy==='daily'?r.decision.pick:r.decision.bucket==='recent'?r.decision.rank:null;
  const picks=rows.filter(r=>position(r)>0&&(report.policy==='daily'||position(r)<=5)).sort((a,b)=>position(a)-position(b));
  const first=picks.filter(r=>position(r)<=5);
  const statuses=rows.filter(r=>r.expected?.status);
  const asks=rows.filter(r=>Array.isArray(r.expected?.ask));
  const hasAI=r=>mode==='before'?r.libraryAI:r.ai;
  const evidence=rows.filter(r=>r.expected?.anchor&&hasAI(r));
  const shouldAsk=asks.filter(r=>r.expected.ask.length>0);
  const correctAsk=r=>sameQuestions(r.expected.ask,r.decision.questions);
  const misses={};
  for(const r of judged.filter(r=>r.target==='keep'&&!visible(r))){
    misses[r.decision.reason]=(misses[r.decision.reason]||0)+1;
  }
  const timeExcluded=count(judged,r=>r.target==='keep'&&['old','future','ended','expired','date','unknown','needs_refresh'].includes(r.decision.cause));
  return {tp,fp,fn,timeExcluded,tn:judged.length-tp-fp-fn,judged:judged.length,misses,
    picked:picks.length,pickHits:count(picks,r=>r.target==='keep'),pickNoise:count(picks,r=>r.target==='drop'),
    pickedQuestions:count(shouldAsk,r=>position(r)>0&&(report.policy==='daily'||position(r)<=5)&&correctAsk(r)),
    firstHits:count(first,r=>r.target==='keep'),firstNoise:count(first,r=>r.target==='drop'),
    recent:count(rows,r=>r.decision.bucket==='recent'),review:count(rows,r=>r.decision.bucket==='review'),
    analyzed:count(rows,hasAI),failed:mode==='before'?0:count(rows,r=>r.origin==='error'),verified:count(rows,r=>r.decision.status!=='unverified'),
    matchChecks:statuses.length,matchHits:count(statuses,r=>r.decision.status===r.expected.status),
    askChecks:asks.length,askHits:count(asks,correctAsk),
    shouldAsk:shouldAsk.length,askedCorrectly:count(shouldAsk,correctAsk),
    unnecessary:count(asks,r=>!r.expected.ask.length&&r.decision.questions.length>0),
    reachable:count(shouldAsk,r=>visible(r)&&correctAsk(r)),
    questions:rows.reduce((n,r)=>n+r.decision.questions.length,0),
    anchors:evidence.length,anchorHits:count(evidence,r=>r.anchorHit),
    top:first.map(r=>r.id),willing:count(first,r=>r.review?.willing==='yes'),voted:count(first,r=>['yes','no'].includes(r.review?.willing))};
}
function scoreReference(item){
  const {review={},reference,after,analysis}=item;
  const status=review.status||reference?.status;
  const ask=review.ask??reference?.ask;
  const anchor=review.anchor||reference?.anchor;
  const kinds=review.anchor?null:reference?.kinds;
  const anchorHit=anchor&&analysis?analysis.entities.some(x=>(!kinds||kinds.includes(x.kind))&&norm(x.quote).includes(norm(anchor))):null;
  const askHit=ask?sameQuestions(ask,after.questions):null;
  return {...item,expected:{status,ask,anchor},anchorHit,askHit};
}

function sameQuestions(expected,actual){
  const fields=new Set(actual.map(q=>q.field));
  return expected.length===fields.size&&expected.every(f=>fields.has(f));
}

// Save only the inputs needed to replay screening, never the whole source row
// (which can include prior screenings). The original article text is stored once.
function snapshotFields(row){
  const keys=['sourceKeys','subscriptionSourceId','subscriptionSourceName','publishedAt','firstSeenAt',
    'expiresAt','verifiedAt','dateWarnings','contentStatus','sourceStatus','adapterVersion','inputKind'];
  return Object.fromEntries(keys.map(key=>[key,row[key]]));
}

export function evaluate(context,sample,results=new Map(),references={},options={}){
  const {portrait,records,now,sources}=context;
  const before=runFeed(context);
  const enriched=records.map(row=>{
    const ext=results.get(row.id)?.extraction;
    return ext?.fingerprint===contentKey(row)?{...row,extraction:ext}:row;
  });
  const after=runFeed({...context,records:enriched});
  const trial=runFeed({...context,records:enriched},true);
  const items=sample.map(input=>{
    const index=records.findIndex(r=>r.id===input.id);
    if(index<0||contentKey(input)!==contentKey(records[index]))throw invalid('样本已发生变化');
    const row=enriched[index],body=contentOf(row),ref=references[row.id]||null;
    if(ref?.anchor&&!norm(body).includes(norm(ref.anchor)))throw invalid('评测依据未在原文中找到 · '+row.title);
    const ai=extractionStatus(row)==='complete'?row.extraction:null;
    const entities=(ai?.entities||[]).filter(x=>x.quote&&body.includes(x.quote));
    const baseline=diagnose(input,portrait,now,before.decisions.get(row.id));
    const decision=diagnose(row,portrait,now,after.decisions.get(row.id));
    return {id:row.id,title:row.title,url:row.url,source:row.subscriptionSourceName||new URL(row.url).hostname,
      published:publicationDay(row.publishedAt),firstSeen:publicationDay(row.firstSeenAt),body,
      snapshot:snapshotFields(input),libraryAI:extractionStatus(input)==='complete',fingerprint:contentKey(row),reference:ref,review:options.reviews?.[row.id]||{},
      before:baseline,after:decision,trial:trial.decisions.get(row.id),ai:!!ai,origin:results.get(row.id)?.origin||(ai?'library':'skipped'),
      model:ai?.model||null,analysis:ai?{status:'complete',fingerprint:contentKey(row),model:ai.model,entities}:null};
  });
  const report={id:randomUUID(),policy:'daily',window:after.window,trialWindow:trial.window,shortlisted:after.shortlisted,featured:after.featured,originalPicks:before.featured,createdAt:new Date().toISOString(),day:after.window.endDate,
    population:records.length,sourceCount:sources.filter(s=>s.enabled).length,method:options.method||'分层抽样',
    parent:options.parent||null,items,shownBefore:before.shown.length,shownAfter:after.shown.length,shownTrial:trial.shown.length,
    profileKey:digest([portrait.preferences,portrait.profile,portrait.facts?.map(f=>[f.key,f.value,f.validUntil,f.status])])};
  return summarize(report);
}
export function summarize(report){
  const scored={...report,items:report.items.map(scoreReference)};
  const trial={policy:scored.policy,items:scored.items.map(r=>({...r,after:{...r.after,pick:null,...r.trial}}))};
  return {...scored,baseline:calculateMetrics(scored,'before'),metrics:calculateMetrics(scored),experiment:calculateMetrics(trial)};
}

const idPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function reportFile(dir,id){
  if(typeof id!=='string'||!idPattern.test(id))throw invalid('评测编号无效');
  return path.join(dir,id+'.json');
}
export class EvaluationService{
  constructor({dir=root,snapshot,loadConfig,analyze}={}){
    Object.assign(this,{dir,snapshot,loadConfig,analyze});
    this.job=null;this.progress=null;this.writes=Promise.resolve();
  }
  async list(){
    await fs.mkdir(this.dir,{recursive:true});
    const files=(await fs.readdir(this.dir)).filter(s=>s.endsWith('.json')&&idPattern.test(s.slice(0,-5)));
    return (await Promise.all(files.map(async name=>{
      const id=name.slice(0,-5),data=await this.read(id);
      return {id,createdAt:data.createdAt,day:data.day,count:data.items.length,method:data.method};
    }))).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  }
  async read(id){
    try{return JSON.parse(await fs.readFile(reportFile(this.dir,id),'utf8'));}
    catch(e){if(e.code==='ENOENT')throw invalid('未找到评测记录');throw e;}
  }
  async save(report){
    await saveJson(reportFile(this.dir,report.id),report);
    return report;
  }
  async get(id){
    const runs=await this.list();
    return {runs,progress:this.progress,report:id||runs.length?await this.read(id||runs[0].id):null};
  }
  review(input){
    const task=this.writes.then(async()=>{
      const report=await this.read(input.id);
      const item=report.items.find(r=>r.id===input.itemId);
      if(!item)throw invalid('这条线报不在评测集中');
      const {target,willing,note}=input;
      if(!['','keep','drop','uncertain'].includes(target)||!['','yes','no','unknown'].includes(willing)||typeof note!=='string'||note.length>300)
        throw invalid('请选择有效标签，备注最多 300 字');
      const {status='',ask=null,anchor=''}=input;
      if(typeof status!=='string'||status&&!Object.hasOwn(offerMatchLabels,status))throw invalid('预期匹配无效');
      if(ask!==null&&(!Array.isArray(ask)||ask.length>24||ask.some(f=>typeof f!=='string'||!Object.hasOwn(portraitFields,f))))
        throw invalid('预期追问字段无效');
      if(typeof anchor!=='string'||anchor.length>160||!norm(item.body).includes(norm(anchor)))
        throw invalid('关键原文须取自本条信息库正文，最多 160 字');
      item.review={target,willing,note:note.trim(),status,ask:ask&&[...new Set(ask)],anchor:anchor.trim()};
      return this.save(summarize(report));
    });
    this.writes=task.catch(()=>{});
    return task;
  }
  async start({size=40,mode='local',parent,ignored=[],useParentDate=false}={}){
    if(this.job)throw new SearchError('EVAL_BUSY','已有评测在运行',409);
    if(typeof useParentDate!=='boolean'||!['local','ai'].includes(mode)||!Array.isArray(ignored)||ignored.length>1000||ignored.some(x=>typeof x!=='string'))throw invalid('评测参数无效');
    if(!parent&&(!Number.isInteger(size)||size<30||size>50))throw invalid('请选择 30 至 50 条');
    const progress={status:'running',done:0,total:0};
    this.progress=progress;
    this.job=this.run({size,mode,parent,ignored,useParentDate},progress).then(report=>{
      Object.assign(progress,{status:'done',id:report.id,done:report.items.length});
    }).catch(error=>{
      Object.assign(progress,{status:'error',message:error instanceof SearchError?error.message:'评测失败，请检查本机数据，历史报告已保留'});
    }).finally(()=>{this.job=null;});
    return progress;
  }
  async run({size,mode,parent,ignored,useParentDate},progress){
    const context={...await this.snapshot(),ignored};
    const previous=parent?await this.read(parent):null;
    const references={},reviews={};
    let sample;
    if(previous){
      // Use the report's calendar day, even when it is itself a replay.
      // No historical profile is reconstructed or copied into the report.
      if(useParentDate)context.now=new Date(previous.day+'T12:00:00+08:00');
      const index=new Map(context.records.map(r=>[r.id,r])),frozen=new Map();
      sample=previous.items.map(item=>{
        const current=index.get(item.id);
        if(!current||current.url!==item.url||!publicArticle(current))throw invalid('原样本已移除或不再是公开条目，请重新抽样');
        const row={...item.snapshot,id:item.id,title:item.title,url:item.url,body:item.body,
          extraction:item.libraryAI?item.analysis:undefined};
        if(contentKey(row)!==item.fingerprint||!publicArticle(row))throw invalid('评测原文快照不完整，请重新抽样');
        frozen.set(row.id,row);
        if(item.reference)references[row.id]=item.reference;
        reviews[row.id]=item.review;
        return row;
      });
      context.records=context.records.map(row=>frozen.get(row.id)||row);
    }else sample=selectSample(context,size,randomUUID());
    progress.total=sample.length;
    let results=new Map();
    if(mode==='ai'){
      const config=await this.loadConfig();
      if(!config.apiKey)throw invalid('请先配置聊天模型，或使用本地评测');
      results=await analyzeSample({rows:sample,dir:this.dir,config,analyze:this.analyze,onProgress:p=>Object.assign(progress,p)});
    }else if(previous){
      // Reuse the exact original structured evidence for a free replay.
      for(const item of previous.items)results.set(item.id,item.ai?
        {origin:'replay',extraction:item.analysis}:{origin:'skipped'});
    }
    const report=evaluate(context,sample,results,references,{reviews,parent,method:previous?(useParentDate?'同批复测 · 沿用原日期':'同批复测'):'分层抽样'});
    if(previous){
      const old=summarize(previous);
      report.useParentDate=useParentDate;
      report.note='复测保留原文和标注，'+(useParentDate?'沿用原报告日期':'按当前日期')+'。使用当前画像与来源，'+(mode==='local'?'仅复用已有提取，未调用模型。':'按当前模型和缓存提取。');
      report.comparison={day:previous.day,profileChanged:previous.profileKey!==report.profileKey,metrics:old.metrics,
        shown:old.shownAfter,policy:previous.policy||'recent',originalFailures:old.metrics.failed};
    }
    return this.save(report);
  }
}
