import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {SearchError} from './bocha.mjs';
import {publicUrl} from './collector.mjs';
import {canonicalEntry} from './local-library.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
function clock(now){const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(x=>[x.type,x.value]));return {day:`${parts.year}-${parts.month}-${parts.day}`,minutes:Number(parts.hour)*60+Number(parts.minute)};}
export function dailyDue(schedule,now){const c=clock(now);return schedule.enabled&&c.minutes>=schedule.hour*60+schedule.minute&&schedule.lastStartedDay!==c.day;}
function normalized(input,old){
  const url=publicUrl(input.url??old?.url).href,name=String(input.name??old?.name??'').trim();
  if(!name||name.length>80)throw new SearchError('INVALID_SOURCE','来源名称为1—80个字符',400);
  const kind=input.kind??old?.kind??(input.channel==='RSS'?'rss':'website');if(!['rss','website'].includes(kind))throw new SearchError('INVALID_SOURCE','请选择网站或 RSS',400);
  const networkMode=input.networkMode??old?.networkMode??'auto';if(!['auto','direct','proxy'].includes(networkMode))throw new SearchError('INVALID_SOURCE','来源网络方式无效',400);
  const articleHosts=input.articleHosts??old?.articleHosts??[];
  if(!Array.isArray(articleHosts)||articleHosts.length>5||articleHosts.some(h=>typeof h!=='string'||!/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(h)))throw new SearchError('INVALID_SOURCE','额外文章域名无效',400);
  for(const host of articleHosts)publicUrl('https://'+host+'/');
  return {...old,id:old?.id||String(input.id||randomUUID()).slice(0,120),name,url,key:canonicalEntry(url),kind,networkMode,articleHosts,restrictArticleHosts:input.restrictArticleHosts??old?.restrictArticleHosts??false,type:input.type==='official'?'official':old?.type||'community',enabled:input.enabled===undefined?old?.enabled!==false:input.enabled===true,deletedAt:old?.deletedAt||null};
}

export class SubscriptionService{
  constructor({library,filePath=path.join(root,'.runtime','subscriptions.json'),now=()=>new Date()}={}){
    Object.assign(this,{library,filePath,now});this.data=null;this.loading=null;this.writes=Promise.resolve();this.launchPromise=null;this.workPromise=null;this.timer=null;this.startTimer=null;
  }
  async load(){
    if(this.data)return;if(!this.loading)this.loading=(async()=>{
      try{const d=JSON.parse(await fs.readFile(this.filePath,'utf8'));if(d.version!==1||!Array.isArray(d.sources)||!d.schedule||!Array.isArray(d.runs))throw Error();this.data=d;
        for(const run of d.runs)if(run.status==='running'){run.status='interrupted';run.finishedAt=this.now().toISOString();}
      }catch(error){if(error.code!=='ENOENT')throw new SearchError('SUBSCRIPTIONS_READ','来源配置无法读取，未覆盖原文件',500);this.data={version:1,sources:[],legacyMigrationDone:false,schedule:{enabled:true,hour:9,minute:0,timeZone:'Asia/Shanghai',lastStartedDay:null},runs:[]};}
    })();await this.loading;
  }
  async change(fn){const task=this.writes.then(async()=>{
    await this.load();const backup=structuredClone(this.data),temp=this.filePath+'.'+randomUUID()+'.tmp';
    try{const value=fn(this.data);await fs.mkdir(path.dirname(this.filePath),{recursive:true});await fs.writeFile(temp,JSON.stringify(this.data,null,2),{encoding:'utf8',mode:0o600,flag:'wx'});await fs.rename(temp,this.filePath);return structuredClone(value);}
    catch(error){this.data=backup;throw error;}finally{await fs.unlink(temp).catch(()=>{});}
  });this.writes=task.catch(()=>{});return task;}
  async state(){
    await this.load();await this.writes;await this.library.load();await this.library.writes;
    const rows=this.data.sources.map(s=>{const report=this.library.data.sources[s.key];return {...s,channel:s.kind==='rss'?'RSS':report?.channel||'网页',lastCollectedAt:report?.collectedAt||null,lastItemCount:report?.itemCount??0,lastError:s.lastError||''};});
    const {schedule}=this.data,c=clock(this.now()),next=new Date(`${c.day}T${String(schedule.hour).padStart(2,'0')}:${String(schedule.minute).padStart(2,'0')}:00+08:00`);
    if(schedule.lastStartedDay===c.day)next.setUTCDate(next.getUTCDate()+1);
    else if(+next<+this.now())next.setTime(+this.now());
    return {sources:rows.filter(s=>!s.deletedAt),deletedSources:rows.filter(s=>s.deletedAt).map(source=>({source,deletedAt:source.deletedAt})),schedule:{...schedule,nextRunAt:schedule.enabled?next.toISOString():null},running:Boolean(this.workPromise),lastRun:this.data.runs[0]||null,runs:this.data.runs.slice(0,10),legacyMigrationDone:this.data.legacyMigrationDone};
  }
  async migrate(input){
    return this.change(d=>{
      if(d.legacyMigrationDone)return {migrated:0};
      if(!Array.isArray(input.sources)||input.sources.length>100||(input.deletedSources||[]).length>100)throw new SearchError('INVALID_SOURCES','来源列表无效',400);
      let migrated=0;for(const entry of [...input.sources.map(source=>({source})),...(input.deletedSources||[])]){
        const row=normalized(entry.source);if(d.sources.some(s=>s.key===row.key))continue;
        if(entry.deletedAt){row.deletedAt=entry.deletedAt;row.enabledBeforeDelete=row.enabled;row.enabled=false;}
        d.sources.push(row);migrated++;
      }
      d.legacyMigrationDone=true;return {migrated};
    });
  }
  async save(input){return this.change(d=>{
    const old=input.id?d.sources.find(s=>s.id===input.id):null;
    if(input.id&&!old)throw new SearchError('NOT_FOUND','来源不存在',404);
    if(old?.deletedAt)throw new SearchError('SOURCE_DELETED','请先恢复该来源',400);
    const row=normalized(input,old);
    if(d.sources.some(s=>s.id!==row.id&&s.key===row.key))throw new SearchError('DUPLICATE_SOURCE','该来源已添加，请检查来源列表或已删除来源',409);
    if(!old&&d.sources.filter(s=>!s.deletedAt).length>=100)throw new SearchError('SOURCE_LIMIT','最多添加100个来源',400);
    if(old)Object.assign(old,row);else d.sources.push(row);return row;
  });}
  async applyArticleSettings(settings,{seed=false}={}){return this.change(d=>{
    if(seed&&d.sources.length)return;
    const activeKeys=new Set();
    for(const input of settings.sources){
      const key=canonicalEntry(input.url),old=d.sources.find(row=>row.key===key);
      const row=normalized({...input,restrictArticleHosts:true,kind:input.kind==='rss'?'rss':'website'},old);
      row.deletedAt=null;activeKeys.add(key);
      if(old)Object.assign(old,row);else d.sources.push(row);
    }
    if(!seed)for(const row of d.sources)if(!row.deletedAt&&!activeKeys.has(row.key)){row.enabledBeforeDelete=row.enabled;row.enabled=false;row.deletedAt=this.now().toISOString();}
    const [hour,minute]=settings.dailyTime.split(':').map(Number);
    Object.assign(d.schedule,{enabled:settings.enabled,hour,minute});
    if(seed)d.schedule.lastStartedDay=settings.lastScheduledDay||null;
  });}
  async remove(id,restore=false){return this.change(d=>{
    const row=d.sources.find(s=>s.id===id);if(!row)throw new SearchError('NOT_FOUND','来源不存在',404);
    if(restore){row.deletedAt=null;row.enabled=row.enabledBeforeDelete!==false;}
    else{if(!row.deletedAt)row.enabledBeforeDelete=row.enabled;row.deletedAt=this.now().toISOString();row.enabled=false;}
    return row;
  });}
  async setSchedule(input){return this.change(d=>{
    if(typeof input.enabled!=='boolean'||!Number.isInteger(input.hour)||input.hour<0||input.hour>23||!Number.isInteger(input.minute)||input.minute<0||input.minute>59)throw new SearchError('INVALID_SCHEDULE','请填写有效的每日更新时间',400);
    Object.assign(d.schedule,{enabled:input.enabled,hour:input.hour,minute:input.minute});return d.schedule;
  });}
  async startRun(ids=null,reason='manual'){
    if(this.launchPromise)return this.launchPromise;
    this.launchPromise=this.launch(ids,reason).finally(()=>{this.launchPromise=null;});return this.launchPromise;
  }
  async launch(ids,reason){
    await this.load();if(this.workPromise)return structuredClone(this.data.runs[0]);
    if(ids!==null&&(!Array.isArray(ids)||!ids.length||ids.length>100||ids.some(id=>typeof id!=='string')))throw new SearchError('INVALID_SOURCES','请选择有效来源',400);
    const enabled=this.data.sources.filter(s=>!s.deletedAt&&s.enabled);
    const selected=ids===null?enabled:enabled.filter(s=>ids.includes(s.id));
    if(!selected.length)throw new SearchError('EMPTY_SCOPE','请先添加并启用来源',400);
    const run=await this.change(d=>{
      const job={id:randomUUID(),reason,status:'running',startedAt:this.now().toISOString(),finishedAt:null,added:0,changed:0,reports:selected.map(s=>({id:s.id,name:s.name,status:'queued'}))};
      if(selected.length===enabled.length)d.schedule.lastStartedDay=clock(this.now()).day;
      d.runs.unshift(job);d.runs=d.runs.slice(0,20);return job;
    });
    const work=this.execute(run.id,selected).catch(async()=>{await this.change(d=>{const r=d.runs.find(x=>x.id===run.id);r.status='error';r.finishedAt=this.now().toISOString();}).catch(()=>{});});
    this.workPromise=work;work.finally(()=>{if(this.workPromise===work)this.workPromise=null;});return run;
  }
  async execute(id,selected){
    for(const snapshot of selected){
      const source=this.data.sources.find(s=>s.id===snapshot.id);
      if(!source||source.deletedAt||!source.enabled){await this.change(d=>{d.runs.find(r=>r.id===id).reports.find(r=>r.id===snapshot.id).status='skipped';});continue;}
      await this.change(d=>{d.runs.find(r=>r.id===id).reports.find(r=>r.id===source.id).status='running';});
      try{
        const report=await this.library.collect(source);
        await this.change(d=>{const run=d.runs.find(r=>r.id===id);Object.assign(run.reports.find(r=>r.id===source.id),report,{status:report.needsAttention?'attention':'ok',name:source.name,itemCount:report.itemCount,added:report.added,changed:report.changed,warnings:report.warnings||[],truncated:report.truncated});run.added+=report.added;run.changed+=report.changed;const current=d.sources.find(s=>s.id===source.id);current.lastError='';});
      }catch(error){await this.change(d=>{const message=error instanceof SearchError?error.message:'更新未完成，已有内容已保留';Object.assign(d.runs.find(r=>r.id===id).reports.find(r=>r.id===source.id),{status:'error',message});d.sources.find(s=>s.id===source.id).lastError=message;});}
    }
    const run=this.data.runs.find(r=>r.id===id);
    const extraction=await this.afterRun?.(run.reports.flatMap(r=>r.updatedIds||[]));
    await this.change(d=>{const run=d.runs.find(r=>r.id===id);Object.assign(run,extraction||{});run.status=run.reports.some(r=>['error','attention'].includes(r.status))?'partial':'done';run.finishedAt=this.now().toISOString();});
  }
  async tick(){await this.load();await this.writes;if(!this.data.sources.some(s=>s.enabled&&!s.deletedAt)||!dailyDue(this.data.schedule,this.now()))return;await this.startRun(null,'daily');}
  start(){if(this.timer)return;const tick=()=>this.tick().catch(()=>{});this.startTimer=setTimeout(tick,1500);this.startTimer.unref();this.timer=setInterval(tick,60000);this.timer.unref();}
  stop(){clearTimeout(this.startTimer);clearInterval(this.timer);this.timer=null;}
  async idle(){if(this.launchPromise)await this.launchPromise;if(this.workPromise)await this.workPromise;}
}
