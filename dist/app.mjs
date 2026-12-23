import { TODAY, defaultProfile, bankLabels, categoryLabels, initialSources, removeLegacyExamples } from './data.mjs';
import { evaluateDeal, rankDeals } from './matching.mjs';
import { escapeHtml as e, renderProfile, renderSources, renderSearch, renderRecords, renderSettings,renderPlatformAccount } from './views.mjs';
import {readProfileForm} from './profile.mjs';
import {feedbackRank,preferenceSignals,searchDirections,collectionCounts,collectionStatus,restoreCollectedDeal} from './preferences.mjs';
import {renderAISettings,renderAIMemory,renderAIAnalysis} from './ai-ui.mjs';
import {renderSubscriptionItem} from './subscriptions-ui.mjs';
import {renderCollectionSettings,renderCollectionRuns,renderImportForm,renderInboxRows,extractionLabels} from './collection-ui.mjs';
import {offerActivity,matchOffer,offerMatchLabels} from './offer-match.mjs';
import {installEvaluation} from './evaluation-ui.mjs';
import {renderBenefits} from './benefits-ui.mjs';
import {renderTodayResults} from './today-ui.mjs';
import {renderPortraitWorkspace} from './portrait-ui.mjs';
import {installPuppertino} from './puppertino-ui.mjs';
installPuppertino();

const KEY = 'yangmao-radar:v1';
const clone = value => JSON.parse(JSON.stringify(value));
const defaults = () => ({ profile: clone(defaultProfile), sources: clone(initialSources), deletedSources: [], records: [], collectedDeals: [], feedback:{},searchPreferences:{wanted:'免费会员，支付立减，AI',excluded:'看广告'},settings: { provider: 'bocha', timeRange: 'week', query: '' } });
let local = defaults();
let hasSavedProfile=false;
try {
  const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
  if (saved && typeof saved === 'object') {
    if(saved.feedback&&typeof saved.feedback==='object')local.feedback=saved.feedback;
    if(saved.searchPreferences)local.searchPreferences={...local.searchPreferences,...saved.searchPreferences};
    if (saved.profile && Array.isArray(saved.profile.banks)) {local.profile = {...local.profile, ...saved.profile, cardTypes: {...local.profile.cardTypes, ...saved.profile.cardTypes}};hasSavedProfile=true;}
    if (Array.isArray(saved.sources)) local.sources = saved.sources.filter(s => s && typeof s.id === 'string' && typeof s.url === 'string');
    if (Array.isArray(saved.deletedSources)) local.deletedSources = saved.deletedSources.filter(row => row?.source && typeof row.source.id === 'string' && typeof row.source.url === 'string' && !local.sources.some(source=>source.id===row.source.id));
    if (Array.isArray(saved.collectedDeals)) local.collectedDeals = saved.collectedDeals.filter(d => d && typeof d.id === 'string' && safeUrl(d.articleUrl)).map(d => ({...d,rulesVerified:false,requirements:[]}));
    if (Array.isArray(saved.records)) local.records = saved.records.filter(r => r && typeof r.dealId === 'string');
    if (saved.settings) local.settings = {...local.settings, ...saved.settings, provider: saved.settings.provider === 'bocha' ? 'bocha' : 'local'};
  }
} catch { /* Storage may be disabled. The application remains usable in memory. */ }
if(!local.settings.librarySearchVersion)local.settings={...local.settings,librarySearchVersion:1,timeRange:'month',query:'',sourceId:'all'};
local.settings.timeRange='month';
if(!local.settings.localLibraryVersion){local.settings.provider='local';local.settings.localLibraryVersion=1;}
const views = {evaluation:'线报评测',today:'今天值得看',benefits:'长期有效权益',inbox:'信息库',overview: '情报总览', deals: '活动库', discover: '高级检索', sources: '来源管理', preferences:'搜索偏好',profile: '个人画像', records: '参与记录', settings: '工作台设置'};
const titles = {...views};
const state = {view: views[location.hash.slice(1)] ? location.hash.slice(1) : 'today', status: 'all', category: 'all', query: '', sort: 'recommended'};
if(!local.settings.collectionFlowVersion){local.settings.collectionFlowVersion=1;local.settings.aiFilter=false;if(!views[location.hash.slice(1)]){state.view='today';location.hash='today';}}
const inboxState={data:null,query:'',sourceId:'',period:'all',stage:'all',offset:0,article:null,articleGeneration:0,loading:false,error:'',generation:0};
const feedState={loaded:false,error:'',data:null,settings:null,editing:null};
const articleJobs=new Set();
const benefitState={data:null,bucket:'long',query:'',limit:10,generation:0};
const todayState={data:null,topic:'all',limit:8,generation:0};
const portraitState={data:null,loading:false,busy:false,error:'',message:'',note:'',answers:{},tab:'overview'};
let portraitInitialization=null;
const apiState = {available:false,configured:false};
const aiState={offline:location.protocol==='file:',config:null,configLoaded:false,configError:'',packages:{},memories:[],memoriesLoaded:false,memoryError:'',memoryGeneration:0};
const aiBusy=new Set();
let searchResults = [];
let searchBusy = false;
let searchMeta=null;
let searchFilterBusy=false;
let searchFilterStatus='';
let showFilteredSearch=false;
let collectionBusy=false;
let collectionReport=[];
function safeUrl(value) {try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}catch{return null;}}
function catalog() {return local.collectedDeals;}
function originalLink(deal,button=false) {const href=safeUrl(deal.articleUrl);return href?`<a class="${button?'btn btn-secondary':'text-link original-link'}" href="${e(href)}" target="_blank" rel="noopener noreferrer">查看原文</a>`:`<span class="original-missing">原文待采集</span>`;}
function storedTime(value){if(!value)return '—';const date=new Date(value);return Number.isFinite(+date)?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'short'}).format(date):'—';}
function inboxSource(keys=[]){return [...local.sources,...local.deletedSources.map(r=>r.source)].filter(s=>keys.includes(s.key)).map(s=>s.name).join('、')||'原来源';}
function runStatusView(){
  if(feedState.error)return `<span role="status">${e(feedState.error)}</span> <button class="text-link" data-action="reload-feeds">重试</button>`;
  const run=feedState.data?.lastRun;if(!run)return '<span class="muted">尚未更新</span>';
  const names={running:'正在更新',done:'更新完成',partial:'部分来源失败',error:'更新未完成',interrupted:'上次更新已中断'};
  return `<span role="status">${e(names[run.status]||run.status)} · 新增 ${run.added||0} 条 · ${e(storedTime(run.finishedAt||run.startedAt))}</span>`;
}
function inboxView(){
  const sources=[...local.sources,...local.deletedSources.map(r=>({...r.source,archived:true}))];
  return `<section class="panel inbox-panel"><div class="panel-header"><h2 id="inbox-summary">已收集信息</h2><div class="inbox-actions"><button class="btn btn-ghost" data-action="export-inbox">导出全部</button><button class="btn btn-secondary" data-action="import-article">导入文章</button><button class="btn btn-primary" data-action="collect-enabled" ${feedState.data?.running?'disabled':''}>${feedState.data?.running?'正在更新…':'更新来源'}</button></div></div><div id="collection-run-status" class="panel-body small">${runStatusView()}</div><form id="inbox-form" class="inbox-toolbar panel-body"><input class="input" aria-label="搜索库存内容" name="query" maxlength="200" placeholder="搜索标题或正文" value="${e(inboxState.query)}"><select class="select" aria-label="信息来源" name="sourceId"><option value="">全部来源</option>${sources.map(s=>`<option value="${e(s.id)}" ${s.id===inboxState.sourceId?'selected':''}>${e(s.name)}${s.archived?'（已删除）':s.enabled?'':'（已暂停）'}</option>`).join('')}</select><select class="select" aria-label="日期筛选" name="period">${[['all','全部日期'],['recent15','近 15 天发布'],['undated','发布日期待核验'],['today','今天新增'],['week','近7天新增']].map(([id,label])=>`<option value="${id}" ${inboxState.period===id?'selected':''}>${label}</option>`).join('')}</select><select class="select" name="stage" aria-label="提取状态"><option value="all">全部提取状态</option>${Object.entries(extractionLabels).map(([key,label])=>`<option value="${key}" ${inboxState.stage===key?'selected':''}>${label}</option>`).join('')}</select><button class="btn btn-secondary" type="submit">查询</button></form><div id="inbox-results" aria-live="polite"><div class="empty-state">正在读取信息库…</div></div></section>${renderImportForm()}`;
}
function benefitsView(){
  const running=feedState.data?.running;
  return `<div class="benefit-tools">
    <form id="benefit-form" role="search"><input name="query" class="input" type="search" maxlength="150" value="${e(benefitState.query)}" placeholder="搜索权益、平台或申请条件" aria-label="搜索长期权益"><button type="submit" class="btn btn-secondary">查询</button></form>
    <button class="btn btn-primary" data-action="collect-enabled" ${running?'disabled':''}>${running?'正在更新…':'更新来源'}</button>
  </div><div id="benefit-results"><p role="status" class="muted">正在读取权益…</p></div>`;
}
function paintBenefits(){
  const target=document.querySelector('#benefit-results');
  if(!target||!benefitState.data)return;
  target.innerHTML=renderBenefits(benefitState.data,benefitState,row=>{
    const status=collectionStatus(local.collectedDeals,local.feedback,row.url);
    return {...status,stage:status.deal&&local.records.find(r=>r.dealId===status.deal.id)?.stage};
  });
}
async function loadBenefits(){
  const generation=++benefitState.generation;
  try{
    const data=await collectionRequest('benefits');
    if(state.view!=='benefits'||generation!==benefitState.generation)return;
    benefitState.data=data;paintBenefits();
  }catch(error){
    const target=document.querySelector('#benefit-results');
    if(generation===benefitState.generation)benefitState.data=null;
    if(target&&generation===benefitState.generation)target.innerHTML=`<div class="panel empty-state"><p role="status">${e(error.message)}</p><button class="btn btn-secondary" data-action="reload-benefits">重新读取</button></div>`;
  }
}
function todayView(){
  const running=feedState.data?.running;
  return `<div class="today-context"><span>${e(todayState.data?.day||'')} <span id="collection-run-status">${runStatusView()}</span></span><button class="btn btn-primary" data-action="collect-enabled" ${running?'disabled':''}>${running?'正在更新…':'更新来源'}</button></div><div id="today-results"><p role="status" class="muted">正在读取推荐…</p></div>`;
}
const loadEvaluation=installEvaluation({
  request:collectionRequest,download:downloadCollection,toast,
  ignored:()=>local.collectedDeals.filter(d=>d.articleUrl&&local.feedback[d.id]==='skip').map(d=>d.articleUrl)
});
function paintToday(){
  const target=document.querySelector('#today-results');
  if(!target||!todayState.data||todayState.data.day!==currentShanghaiDay())return;
  const expanded=target.querySelector('.today-review')?.open;
  target.innerHTML=renderTodayResults(todayState.data,todayState.topic,row=>collectionStatus(local.collectedDeals,local.feedback,row.url),todayState.limit);
  const review=target.querySelector('.today-review');if(review && expanded)review.open=true;
}
const dayFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});
const currentShanghaiDay=()=>dayFormat.format(new Date());
function refreshDay(){
  if(state.view==='benefits'&&benefitState.data&&benefitState.data.day!==currentShanghaiDay()){
    benefitState.data=null;
    const target=document.querySelector('#benefit-results');
    if(target)target.textContent='正在更新权益状态…';
    void loadBenefits();return;
  }
  if(state.view!=='today'||!todayState.data||todayState.data.day===currentShanghaiDay())return;
  todayState.data=null;
  const target=document.querySelector('#today-results');
  if(target)target.textContent='正在更新今日精选…';
  void loadToday();
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshDay();});
async function loadToday(){
  const generation=++todayState.generation;
  try{
    const data=await collectionRequest('today');
    if(state.view!=='today'||generation!==todayState.generation)return;
    todayState.data=data;
    const context=document.querySelector('.today-context>span');
    if(context)context.firstChild.textContent=data.day+' · ';
    paintToday();
  }catch(error){
    const target=document.querySelector('#today-results');
    if(target&&generation===todayState.generation)target.innerHTML=`<div class="panel empty-state"><p role="status">${e(error.message)}</p><button class="btn btn-secondary" data-action="reload-today">重新读取</button></div>`;
  }
}
async function collectionRequest(path,data){
  if(location.protocol==='file:')throw Error('请通过本地服务打开信息库');
  const response=await fetch('/api/'+path,{method:data===undefined?'GET':'POST',headers:data===undefined?{}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(/^(inbox\/(read|check-date)|subscriptions\/(extract|import))$/.test(path)?180000:20000)});
  const result=await response.json();if(!response.ok)throw Error(result.message||'操作未完成');return result;
}
let feedInitialization=null,feedRefreshBusy=false,lastFeedPoll=0;
async function refreshFeeds(){
  if(feedRefreshBusy)return;feedRefreshBusy=true;
  try{
    const previous=feedState.data?.lastRun?.status,previousId=feedState.data?.lastRun?.id;
    const [data,settings]=await Promise.all([collectionRequest('subscriptions/state'),collectionRequest('subscriptions')]);
    feedState.data=data;feedState.settings=settings;feedState.loaded=true;feedState.error='';
    local.sources=feedState.data.sources;local.deletedSources=feedState.data.deletedSources;persist();
    const status=document.querySelector('#collection-run-status');if(status)status.innerHTML=runStatusView();
    const completed=feedState.data.lastRun?.status!=='running'&&(previous==='running'||feedState.data.lastRun?.id!==previousId);
    if(completed&&state.view==='inbox')loadInbox();
    if(completed&&state.view==='today')loadToday();
    if(completed&&(previousId||previous==='running')&&state.view==='benefits')void loadBenefits();
    document.querySelectorAll('[data-action=collect-enabled],[data-collect-source]').forEach(button=>{button.disabled=data.running;if(['inbox','today','benefits'].includes(state.view)&&button.dataset.action==='collect-enabled')button.textContent=data.running?'正在更新…':'更新来源';});
    const history=document.querySelector('[data-collection-history]');if(history){const summary=history.parentElement.querySelector('summary .muted');if(summary)summary.textContent=storedTime(data.lastRun?.finishedAt||data.lastRun?.startedAt);const template=document.createElement('template');template.innerHTML=renderCollectionRuns(data);history.innerHTML=template.content.querySelector('[data-collection-history]').innerHTML;}
    if(state.view==='sources'&&!feedState.editing&&!document.querySelector('.collection-options[open]')&&previous==='running'&&feedState.data.lastRun?.status!=='running'&&!['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName))render();
  }catch(error){feedState.error=error.message;throw error;}finally{feedRefreshBusy=false;lastFeedPoll=Date.now();}
}
async function initializeFeeds(){
  if(feedInitialization)return feedInitialization;
  feedInitialization=(async()=>{
    const status=await collectionRequest('subscriptions/state');
    if(!status.legacyMigrationDone)await collectionRequest('subscriptions/migrate',{sources:local.sources,deletedSources:local.deletedSources});
    await refreshFeeds();if(['inbox','sources'].includes(state.view))render();
  })().catch(error=>{feedState.error=error.message;if(['inbox','sources'].includes(state.view))render();feedInitialization=null;});
  return feedInitialization;
}
async function loadInbox(){
  const generation=++inboxState.generation;
  try{
    const params=new URLSearchParams({query:inboxState.query,sourceId:inboxState.sourceId,period:inboxState.period,stage:inboxState.stage,offset:String(inboxState.offset)});
    const data=await collectionRequest('inbox?'+params);if(generation!==inboxState.generation||state.view!=='inbox')return;inboxState.data=data;
    const summary=document.querySelector('#inbox-summary');if(summary)summary.textContent=`已保存 ${data.totalStored} 条 · 今天新增 ${data.todayAdded} 条`;
    const target=document.querySelector('#inbox-results');if(!target)return;
    target.innerHTML=renderInboxRows(data,[...local.sources,...local.deletedSources.map(r=>r.source)],row=>collectionStatus(local.collectedDeals,local.feedback,row.url));
    target.insertAdjacentHTML('beforeend',`<div class="inbox-pagination"><span class="small muted">${data.total} 条 · 第 ${Math.floor(data.offset/20)+1} 页</span>${data.offset?'<button class="btn btn-secondary" data-action="inbox-prev">上一页</button>':''}${data.nextOffset!==null?'<button class="btn btn-secondary" data-action="inbox-next">下一页</button>':''}</div>`);
  }catch(error){const target=document.querySelector('#inbox-results');if(target&&generation===inboxState.generation)target.innerHTML=`<div class="empty-state"><p>${e(error.message)}</p><button class="btn btn-secondary" data-action="reload-feeds">重试</button></div>`;}
}
function factsForOffer(id){
  const data=portraitState.data;
  return data?[...data.facts,...(data.activityFacts||[]).filter(f=>f.activityId===id)]:[];
}
function showInboxArticle(row,message='',error=false){
  const same=inboxState.article?.id===row.id;const expanded=same?[...document.querySelectorAll('.subscription-item details[open]')].map(el=>el.querySelector('summary')?.textContent):[];
  inboxState.article=row;
  const sourceName=[...local.sources,...local.deletedSources.map(r=>r.source)].filter(source=>row.sourceKeys?.includes(source.key)).map(source=>source.name).join('、')||row.sourceName;
  const match=matchOffer(row,factsForOffer(row.id),new Date());
  const matching=match?`<div class="drawer-block"><h3>个人条件</h3><p>${e(offerMatchLabels[match.status])}${match.status==='eligible'&&match.reviewRequired?' · 完整规则待核验':''}</p>${match.missing.length?`<p class="small muted">${e(match.missing.map(r=>r.label).join('；'))}</p><button class="btn btn-ghost btn-sm" data-nav="profile" data-question-for="${e(row.id)}">查看待确认条件</button>`:''}</div>`:'';
  const dateInfo=!row.publishedAt?`<div class="drawer-block"><h3>发布日期待核验</h3>
    ${row.verifiedAt||row.firstCollectedAt?`<p class="small muted">${[row.firstCollectedAt&&'来源首次收录 '+e(row.firstCollectedAt),row.verifiedAt&&'来源核验 '+e(row.verifiedAt)].filter(Boolean).join(' · ')}</p>`:''}
    <button class="btn btn-secondary btn-sm" data-check-date="${e(row.id)}">核查原文日期</button></div>`:'';
  openDrawer(`${renderSubscriptionItem({...row,sourceName},0,{...collectionStatus(local.collectedDeals,local.feedback,row.url),extracting:articleJobs.has(row.id),message,error})}${dateInfo}${matching}${!row.body||row.bodyOrigin==='feed'?`<button class="btn btn-secondary section-gap" data-inbox-read="${e(row.id)}" ${articleJobs.has(row.id)?'disabled':''}>${row.body?'读取文章正文':'补采正文'}</button>`:''}${row.bodyTruncated?'<p class="small muted">正文较长，部分已截断，请查看原文。</p>':''}`,'信息详情');
  document.querySelectorAll('.subscription-item details').forEach(el=>{el.open=expanded.includes(el.querySelector('summary')?.textContent);});
}
async function verifyArticleDate(checkDate){
  const id=checkDate.dataset.checkDate,token=inboxState.articleGeneration;
  checkDate.disabled=true;checkDate.textContent='正在核查…';
  try{
    const {result,article}=await collectionRequest('inbox/check-date',{id});
    const notes={confirmed:'已确认发布日期',known:'发布日期已确认',conflict:'原文日期有冲突，仍待核验',unknown:'原文未提供可确认的发布日期，暂不推荐',refresh:'请先更新来源，再核查日期'};
    if(token===inboxState.articleGeneration&&inboxState.article?.id===id)showInboxArticle(article,notes[result]);
    if(state.view==='inbox'&&article.publishedAt)void loadInbox();
    if(state.view==='benefits'&&article.publishedAt)void loadBenefits();
  }catch(error){toast(error.message);}
  finally{if(checkDate.isConnected){checkDate.disabled=false;checkDate.textContent='核查原文日期';}}
}
async function openInboxArticle(id,read=false){
  const generation=++inboxState.articleGeneration;
  try{const row=await collectionRequest(read?'inbox/read':'inbox/article?id='+encodeURIComponent(id),read?{id}:undefined);
    if(generation===inboxState.articleGeneration&&['inbox','today','benefits'].includes(state.view))showInboxArticle(row);
    if(read&&state.view==='inbox')loadInbox();
    if(read&&state.view==='today')loadToday();
    if(read&&state.view==='benefits')void loadBenefits();
  }catch(error){toast(error.message);}
}
function downloadCollection(value,name){const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function handleArticle(id,action,button){
  if(articleJobs.has(id))return;
  articleJobs.add(id);button.disabled=true;
  const originalLabel=button.textContent;button.textContent=action==='extract'?'正在提取…':'处理中…';
  let row,failure='';
  try{
    row=await collectionRequest('inbox/article?id='+encodeURIComponent(id));
    if(action==='export'){downloadCollection(row,'羊毛雷达-文章.json');return;}
    if(action==='extract'){
      if(inboxState.article?.id===id)showInboxArticle(row,'正在读取原文并提取条款…');
      await collectionRequest('subscriptions/extract',{id});row=await collectionRequest('inbox/article?id='+encodeURIComponent(id));
      if(row.extractionStatus!=='complete')throw Error('文章内容已更新，请重新提取。');
      const deal=local.collectedDeals.find(d=>d.articleUrl===row.url);
      if(deal){const previous={...deal};Object.assign(deal,{body:row.body,bodyFetched:row.bodyFetched,description:row.summary,aiAnalysis:row.aiAnalysis});if(!persist()){Object.assign(deal,previous);throw Error('信息库已保存提取结果，但浏览器活动库保存失败，请重试。');}}
    }else{
      if(searchFilterBusy)throw Error('请等待搜索筛选完成后再加入活动库');
      const previousDeals=[...local.collectedDeals],previousFeedback={...local.feedback};
      if(collectSearchHit(row,false)&&!persist()){local.collectedDeals=previousDeals;local.feedback=previousFeedback;throw Error('浏览器保存失败，尚未加入活动库。可先导出文章备份。');}
    }
    updateCatalogCounts();if(portraitState.data)void initializePortrait();
    toast(action==='extract'?'提取完成，结果已保存':'已加入活动库');
  }catch(error){
    failure=error.message;if(inboxState.article?.id!==id)toast(failure);
  }finally{
    articleJobs.delete(id);if(button.isConnected){button.disabled=false;button.textContent=originalLabel;}
    const active=document.querySelector(`[data-sub-extract="${CSS.escape(id)}"]`);if(active){active.disabled=false;active.textContent='AI 提取条款（调用模型）';}
    const readButton=document.querySelector('[data-inbox-read]');if(readButton?.dataset.inboxRead===id)readButton.disabled=false;
  }
  if(inboxState.article?.id===id)showInboxArticle(row||inboxState.article,failure||(action==='extract'?'提取结果已保存':'已加入活动库'),Boolean(failure));
  if(state.view==='inbox')loadInbox();
  if(state.view==='today'){if(action==='extract')loadToday();else paintToday();}
  if(state.view==='benefits'){if(action==='extract')void loadBenefits();else paintBenefits();}
}
async function mutateSubscription(action,input){
  try{await collectionRequest('subscriptions/'+action,input);if(action==='save')feedState.editing=null;await refreshFeeds();searchResults=[];searchMeta=null;if(['inbox','sources'].includes(state.view))render();toast(action==='delete'?'已删除来源，已入库内容保留':action==='restore'?'来源已恢复':'已保存');}
  catch(error){toast(error.message);}
}
async function startSubscriptionRun(ids=null){
  try{if(!feedState.loaded){await initializeFeeds();if(!feedState.loaded)throw Error(feedState.error||'来源服务未连接');}
    await collectionRequest('subscriptions/run',{ids});await refreshFeeds();toast('正在更新来源，新内容会自动入库');
  }catch(error){toast(error.message);}
}
const paths = {
  gift:'<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v9h14v-9M12 8v13M12 8C11 2 5 1 5 5c0 3 4 3 7 3ZM12 8c1-6 7-7 7-3 0 3-4 3-7 3Z"/>',
  sheep: '<path d="M6 10a4 4 0 0 1 0-8 5 5 0 0 1 9-1 4 4 0 0 1 5 7v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4v-3" transform="translate(1 3) scale(.88)"/><path d="M8 20v2m8-2v2M9 11l3-1 3 1v5a3 3 0 0 1-6 0Z"/><path d="m9 12-3-1m9 1 3-1"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  layers: '<path d="m12 3 10 5-10 5L2 8l10-5Zm-10 9 10 5 10-5M2 16l10 5 10-5"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m16 8-3 5-5 3 3-5 5-3Z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a18 18 0 0 1 0 18 18 18 0 0 1 0-18Z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  bookmark: '<path d="M6 3h12v18l-6-4-6 4V3Z"/>',
  settings: '<path d="m9 3-1 3-3 1 1 3-2 2 2 3-1 3 3 1 1 3h5l1-3 3-1-1-3 2-3-2-2 1-3-3-1-1-3H9Z"/><circle cx="12" cy="12" r="3"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0v6l-2 3h16l-2-3V8Zm-8 12a2 2 0 0 0 4 0"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  sparkles: '<path d="m12 2 2.8 7.2L22 12l-7.2 2.8L12 22l-2.8-7.2L2 12l7.2-2.8L12 2Z"/>',
  pin: '<path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 0 1 14 0Z"/><circle cx="12" cy="10" r="2"/>',
  card: '<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M2 10h20m-15 5h3"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  money: '<rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="12" cy="12" r="3"/><path d="M6 12h.1M18 12h.1"/>',
  bot: '<rect x="4" y="7" width="16" height="14" rx="4"/><path d="M12 3v4M9 12h.1M15 12h.1M9 17h6M1 11v6M23 11v6"/>',
  cup: '<path d="M5 8h11v8a5.5 5.5 0 0 1-11 0V8Zm11 1h2a3 3 0 0 1 0 6h-2M8 3v2m5-2v2M3 22h16"/>',
};
function icon(name, cls='') {return `<svg ${cls ? `class="${cls}"` : ''} viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.info}</svg>`;}
let toastTimer;
function toast(message) {const element = document.querySelector('#toast');element.textContent=message;element.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>element.classList.remove('show'),3200);}
function persist() {try {localStorage.setItem(KEY, JSON.stringify(local));return true;}catch{toast('浏览器存储不可用，本次修改仅在当前页面保留');return false;}}
function matchCollected(deal){
  const fallback=evaluateDeal(deal,local.profile,TODAY);
  if(!portraitState.data)return fallback;
  const result=matchOffer(deal,factsForOffer(deal.id),new Date());
  if(!result)return fallback;
  const labels=items=>items.map(item=>item.label||item.field);
  return {...fallback,status:result.status,label:offerMatchLabels[result.status],
    matched:labels(result.matched),missing:labels(result.missing),blocked:labels([...result.blocked,...result.preferenceBlocked])};
}
function allDeals(includeSkipped=state.view==='preferences') {
  const priority=['eligible','needs_info','unverified','not_preferred','ineligible','expired'];
  const rows=rankDeals(catalog(),local.profile,TODAY).map(deal=>({...deal,match:matchCollected(deal)}));
  rows.sort((a,b)=>priority.indexOf(a.match.status)-priority.indexOf(b.match.status));
  return feedbackRank(rows,local.feedback,local.searchPreferences,includeSkipped);
}
function sourceName(id) {return local.sources.find(s => s.id === id)?.name || local.deletedSources.find(row=>row.source.id===id)?.source.name || initialSources.find(s => s.id === id)?.name || '来源待补充';}
function saved(id) {return local.records.some(r=>r.dealId===id);}
function voteControls(deal){const vote=local.feedback[deal.id];return `<div class="feedback-controls"><button type="button" class="btn btn-sm ${vote==='want'?'btn-primary':'btn-secondary'}" data-vote-id="${e(deal.id)}" data-vote="want" aria-pressed="${vote==='want'}">想要</button><button type="button" class="btn btn-sm ${vote==='skip'?'btn-primary':'btn-secondary'}" data-vote-id="${e(deal.id)}" data-vote="skip" aria-pressed="${vote==='skip'}">不想要</button>${vote?`<button class="btn btn-ghost btn-sm" data-vote-id="${e(deal.id)}" data-vote="clear">${vote==='skip'?'重新加入活动库':'撤销'}</button>`:''}</div>`;}
function preferenceView(){const signals=preferenceSignals(catalog(),local.feedback,local.searchPreferences);const directions=searchDirections(catalog(),local.feedback,local.searchPreferences,local.profile);const marked=catalog().filter(d=>['want','skip'].includes(local.feedback[d.id]));return `<section class="panel"><div class="panel-header"><h2>搜索偏好</h2><span class="badge badge-neutral">当前浏览器保存</span></div><form id="preferences-form" class="form-grid"><label class="field"><span class="field-label">想要的内容</span><textarea class="textarea" name="wanted">${e(local.searchPreferences.wanted)}</textarea></label><label class="field"><span class="field-label">排除关键词</span><textarea class="textarea" name="excluded">${e(local.searchPreferences.excluded)}</textarea></label><div class="field field-wide"><button class="btn btn-primary" type="submit">保存偏好</button></div></form><div class="panel-body small muted">按关键词和标注调整排序，不推断身份资格。</div></section><section class="panel section-gap"><div class="panel-header"><h2>搜索方向</h2></div><div class="panel-body"><div class="check-group">${directions.queries.map(q=>`<button class="btn btn-secondary" data-focus-query="${e(q)}">${e(q)}</button>`).join('')}</div><p class="drawer-note">排除：${e(signals.excluded.join('、')||'未设置')}。标注可随时撤销。</p></div></section><section class="panel section-gap"><div class="panel-header"><h2>已标注 ${marked.length} 条</h2><button class="btn btn-ghost" data-nav="profile">编辑身份条件</button></div>${marked.map(d=>`<div class="panel-body"><h3>${e(d.title)}</h3>${voteControls(d)}</div>`).join('')||'<div class="panel-body muted">在活动卡片上选择“想要”或“不想要”。</div>'}</section>`;}
function decoratePreferences(){
  if(state.view==='settings')document.querySelector('#view-content').insertAdjacentHTML('afterbegin',renderAISettings(aiState));
  if(state.view==='profile')document.querySelector('#portrait-vector-slot')?.insertAdjacentHTML('afterbegin',renderAIMemory(aiState));
  document.querySelector('.advanced-nav nav')?.insertAdjacentHTML('beforeend',nav('preferences','sparkles'));
  if(state.view==='preferences')document.querySelector('#view-content').innerHTML=preferenceView();
  decorateDealRows();
  if(state.view==='discover'){const directions=searchDirections(catalog(),local.feedback,local.searchPreferences,local.profile);const form=document.querySelector('#search-form');if(form&&directions.queries.length){const input=form.querySelector('[name=query]');if(!local.settings.query)input.value=directions.queries[0];form.insertAdjacentHTML('beforeend',`<div class="field field-wide"><span class="field-label">按偏好搜索</span><div class="check-group">${directions.queries.map(q=>`<button type="button" class="btn btn-secondary" data-query="${e(q)}">${e(q)}</button>`).join('')}<button type="button" class="btn btn-ghost" data-nav="preferences">编辑偏好</button></div></div>`);}}
}
function badge(match) {const style = match.status==='eligible'?'success':['needs_info','unverified'].includes(match.status)?'warning':match.status==='ineligible'?'danger':'neutral';return `<span class="badge badge-${style}">${match.status==='eligible'?icon('check'):''}${e(match.label)}</span>`;}
const catIcons={bank:'card',cash:'money',ai:'bot',life:'cup'};
function benefit(deal) {
  if (Number.isFinite(deal.amount)) return `<span class="benefit"><small>¥</small>${e(deal.amount)}</span><span class="benefit-detail">${deal.benefitKind==='cash'?'现金':'优惠'}</span>`;
  if (deal.benefitKind==='cash'||deal.benefitKind==='coupon') return '<span class="benefit" style="font-size:16px">待核验</span><span class="benefit-detail">金额尚未确认</span>';
  if (deal.benefitKind==='unknown') return '<span class="benefit" style="font-size:16px">待分析</span>';
  if (deal.benefitKind==='quota') return '<span class="benefit" style="font-size:16px">待核验</span><span class="benefit-detail">额度尚未确认</span>';
  return `<span class="benefit" style="font-size:16px">${e(deal.benefitLabel||'待分析')}</span>`;
}
function dealRow(deal) {return `<article class="deal-row"><div class="deal-icon ${e(deal.category)}">${icon(catIcons[deal.category])}</div><div class="deal-body"><button class="deal-title" data-open-deal="${e(deal.id)}">${e(deal.title)}</button><p class="deal-description">${e(deal.description)}</p><div class="deal-meta"><span class="tag violet">${e(categoryLabels[deal.category])}</span><span class="tag">待核验</span>${deal.minutes?`<span>${icon('clock')}${e(deal.minutes)} 分钟</span>`:''}<span class="source-meta">${e(deal.platform||sourceName(deal.sourceIds[0]))}</span>${originalLink(deal)}</div></div><div class="deal-right">${benefit(deal)}${badge(deal.match)}<div class="deal-actions"><button class="text-link" data-open-deal="${e(deal.id)}">分析</button><button class="save-btn ${saved(deal.id)?'saved':''}" data-save-deal="${e(deal.id)}" aria-label="${saved(deal.id)?'取消关注':'关注'}${e(deal.title)}" aria-pressed="${saved(deal.id)}">${icon('bookmark')}</button></div></div></article>`;}
function statusTabs(compact=false) {const entries=compact?[['all','全部'],['eligible','已知条件符合'],['needs_info','待补条件']]:[['all','全部'],['eligible','已知条件符合'],['needs_info','待补条件'],['unverified','待核验'],['ineligible','条件不符'],['expired','已过期'],['skipped','不想要']];return `<div class="filter-tabs">${entries.map(([key,label])=>`<button class="tab ${state.status===key?'active':''}" data-status="${key}" aria-pressed="${state.status===key}">${label}${key==='eligible'?`<small>${allDeals(false).filter(d=>d.match.status==='eligible').length}</small>`:key==='skipped'?`<small>${collectionCounts(catalog(),local.feedback).ignored}</small>`:''}</button>`).join('')}</div>`;}
function filteredDeals() {
  let result=allDeals(state.status==='skipped').filter(d=>(state.status==='skipped'?local.feedback[d.id]==='skip':state.status==='all'||d.match.status===state.status)&&(state.category==='all'||d.category===state.category)&&(!state.query||[d.title,d.platform,d.description,...d.tags,categoryLabels[d.category]].join(' ').toLowerCase().includes(state.query.toLowerCase())));
  if(state.sort==='deadline') result.sort((a,b)=>(a.deadline||'9999').localeCompare(b.deadline||'9999'));
  if(state.sort==='minutes') result.sort((a,b)=>a.minutes-b.minutes);
  return result;
}
function emptyDeals() {
  const counts=collectionCounts(catalog(),local.feedback),allIgnored=state.status!=='skipped'&&counts.active===0&&counts.ignored>0;
  return `<div class="empty-state">${icon('search')}<h3>${allIgnored?'活动库暂无活动':state.status==='skipped'?'暂无符合筛选的不想要活动':'暂时没有符合筛选的活动'}</h3><p>${allIgnored?`已将 ${counts.ignored} 条活动标记为不想要，可在“不想要”列表或信息库重新加入。`:'换个关键词，或调整上方筛选条件。'}</p>${allIgnored?'<button class="btn btn-secondary" data-status="skipped">查看不想要的活动</button>':'<button class="btn btn-secondary" data-action="clear-filters">清除筛选</button>'}</div>`;
}
function renderStats() {const ds=allDeals();const counts=[['layers','情报',ds.length,'条',''],['checkCircle','条件符合',ds.filter(d=>d.match.status==='eligible').length,'条','green'],['clock','待确认',ds.filter(d=>['needs_info','unverified'].includes(d.match.status)).length,'条','orange'],['globe','启用来源',local.sources.filter(s=>s.enabled).length,'个','blue']];return `<div class="stats-grid">${counts.map(([ico,label,value,unit,cls])=>`<div class="stat-card"><div class="stat-top">${label}<span class="stat-icon ${cls}">${icon(ico)}</span></div><div class="stat-value">${value}<small>${unit}</small></div></div>`).join('')}</div>`;}
function profileSummary() {return `<section class="panel profile-summary"><div class="aside-title"><h2>个人条件</h2>${icon('user')}</div><div class="profile-section-label">${icon('pin')} 关注地区</div><div class="chip-group">${local.profile.regions.map(c=>`<span class="chip primary">${e(c==='江苏'?'江苏省内':c)}</span>`).join('')||'<span class="chip">未填写</span>'}</div><div class="profile-section-label" style="margin-top:19px">${icon('card')} 持有银行</div><div class="chip-group">${local.profile.banks.map(b=>`<span class="chip">${e(bankLabels[b]||b)}</span>`).join('')||'<span class="chip">未填写</span>'}</div><p class="profile-note">所在地：${e(local.profile.currentCity==='unknown'?'未填写':local.profile.currentCity)}</p><button class="btn btn-secondary btn-full" data-nav="profile">编辑条件</button></section>`;}
function sourcesSummary() {const sources=local.sources.filter(s=>s.enabled).slice(0,3);return `<section class="panel"><div class="panel-header"><h2 style="font-size:15px">信息来源</h2><span class="count-label">${local.sources.length} 个</span></div><div class="source-list">${sources.map(s=>`<div class="source-mini"><span class="source-initial">${e(s.name.slice(0,1))}</span><div><div class="source-mini-title">${e(s.name)}</div><div class="source-mini-meta">${e(s.channel)}</div></div><span class="badge badge-neutral">${s.lastCollectedAt?'已采集':'已启用'}</span></div>`).join('')||'<p class="muted">暂无来源</p>'}</div><div class="source-foot"><button class="text-link" data-nav="sources">管理来源</button></div></section>`;}
function overview() {return `${renderStats()}<div class="dashboard-grid"><section class="panel"><div class="panel-header"><h2>活动推荐</h2><button class="text-link" data-nav="deals">全部活动</button></div>${statusTabs(true)}<div id="deal-results">${(state.status==='all'?allDeals():allDeals().filter(d=>d.match.status===state.status)).slice(0,5).map(dealRow).join('')||emptyDeals()}</div></section><aside class="aside-stack">${profileSummary()}${sourcesSummary()}</aside></div>`;}
function dealsView() {return `<section class="panel"><div class="toolbar"><label class="search-input">${icon('search')}<input id="deal-query" aria-label="搜索活动" placeholder="活动、银行或关键词" value="${e(state.query)}"></label><select class="select" id="deal-category" aria-label="活动类型"><option value="all">所有类型</option>${Object.entries(categoryLabels).map(([k,v])=>`<option value="${k}" ${state.category===k?'selected':''}>${v}</option>`).join('')}</select><select class="select" id="deal-sort" aria-label="排序方式"><option value="recommended" ${state.sort==='recommended'?'selected':''}>推荐排序</option><option value="deadline" ${state.sort==='deadline'?'selected':''}>截止时间</option><option value="minutes" ${state.sort==='minutes'?'selected':''}>省时优先</option></select></div>${statusTabs()}<div id="deal-results">${filteredDeals().map(dealRow).join('')||emptyDeals()}</div><div class="panel-footer"><span id="result-count">${filteredDeals().length}</span> 条 · 真实情报</div></section>`;}
function shell() {return `<aside class="sidebar p-sidebar p-sidebar-attached" aria-label="主要导航"><a class="brand" href="#today" aria-label="羊毛雷达"><span class="brand-mark">${icon('sheep')}</span><span class="brand-name"><span class="brand-title">羊毛雷达</span><span class="brand-caption">个人情报工作台</span></span></a><nav>${nav('today','sparkles')}${nav('benefits','gift')}${nav('inbox','layers')}${nav('sources','globe')}${nav('deals','bookmark')}${nav('profile','user')}</nav><details class="advanced-nav" ${!['today','benefits','inbox','sources','deals','profile'].includes(state.view)?'open':''}><summary>分析与工具</summary><nav>${[['evaluation','layers'],['discover','compass'],['overview','grid'],['records','bookmark']].map(([v,i])=>nav(v,i)).join('')}</nav></details><div class="sidebar-bottom">${nav('settings','settings')}<div class="user-chip"><span class="avatar">我</span><div><div class="user-name">个人工作台</div><div class="user-meta">本机保存</div></div></div></div></aside><div class="workspace"><header class="topbar p-toolbar"><div class="topbar-left"><button class="icon-btn mobile-menu" data-action="toggle-menu" aria-label="展开导航" aria-expanded="false">${icon('menu')}</button><div class="breadcrumb"><span>工作台</span>${icon('chevron')}<span>${views[state.view]}</span></div></div><div class="topbar-right"><span class="private-label" data-connection-status>本机信息库</span><span class="top-avatar">我</span></div></header><main class="page ${state.view==='profile'?'portrait-page':''}" id="main"><div class="page-heading"><h1>${titles[state.view]}</h1>${headingActions()}</div><div id="view-content">${viewContent()}</div></main></div>`;}

function nav(v,i) {return `<a href="#${v}" class="nav-item p-sidebar-row ${state.view===v?'active p-selected':''}" ${state.view===v?'aria-current="page"':''}><span class="p-sidebar-icon">${icon(i)}</span><span>${views[v]}</span>${v==='deals'?`<span class="nav-count">${collectionCounts(catalog(),local.feedback).active}</span>`:''}</a>`;}
function headingActions() {if(state.view==='overview')return `<div class="heading-actions"><button class="btn btn-secondary" data-nav="profile">${icon('user')} 个人条件</button><button class="btn btn-primary" data-nav="discover">${icon('search')} 搜索情报</button></div>`;if(state.view==='deals')return `<div class="heading-actions"><button class="btn btn-secondary" data-nav="profile">${icon('user')} 调整匹配条件</button></div>`;if(state.view==='sources')return `<div class="heading-actions"><button class="btn btn-secondary" data-nav="inbox">查看信息库</button></div>`;return '';}
function viewContent() {switch(state.view){case'evaluation':return '<div id="eval-results">正在读取评测报告…</div>';case'today':return todayView();case'benefits':return benefitsView();case'inbox':return inboxView();case'overview':return overview();case'deals':return dealsView();case'discover':return renderSearch(local.settings,local.sources);case'sources':return `<div id="collection-run-status" class="collection-run-status small">${runStatusView()}</div>`+renderSources(local.sources,local.deletedSources,feedState)+renderCollectionSettings(feedState.settings,feedState.data?.schedule)+renderCollectionRuns(feedState.data);case'profile':return renderPortraitWorkspace(portraitState,local.profile,bankLabels,local.searchPreferences);case'records':return renderRecords(local.records,catalog());default:return renderSettings(local.settings);}}
function render() {document.body.classList.add('puppertino-app','p-light-mode');document.body.classList.remove('app-theme','apple-profile','p-type');document.querySelector('meta[name=theme-color]')?.setAttribute('content','#f5f5f7');document.querySelector('#app').innerHTML=shell();document.title=`${views[state.view]} · 羊毛雷达`;updateCatalogCounts();updateConnectionStatus();if(state.view==='discover'&&searchMeta)showSearchResults();showCollectionReport();decoratePreferences();if(state.view==='inbox')loadInbox();if(state.view==='evaluation')void loadEvaluation();if(state.view==='today'){paintToday();loadToday();}if(state.view==='benefits')void loadBenefits();if(state.view==='settings'&&!aiState.configLoaded&&!aiState.configLoading)checkAIStatus();if(state.view==='profile'&&!portraitState.data&&!portraitState.loading&&!portraitState.error)initializePortrait();}
function updateCatalogCounts(){
  const counts=collectionCounts(catalog(),local.feedback);
  const count=document.querySelector('.nav-item[href="#deals"] .nav-count');if(count)count.textContent=counts.active;
  }
function navigate(view) {if(!views[view])return;if(location.hash===`#${view}`){state.view=view;state.status='all';render();}else location.hash=view;document.body.classList.remove('nav-open');}
window.addEventListener('hashchange',()=>{closeDrawer();state.view=views[location.hash.slice(1)]?location.hash.slice(1):'today';state.status='all';document.body.classList.remove('nav-open');render();window.scrollTo(0,0);});

let returnFocus;
function openDrawer(content,label) {if(!document.querySelector('.drawer'))returnFocus=document.activeElement;document.querySelector('#overlay-root').innerHTML=`<div class="overlay" data-action="close-backdrop"><section class="drawer p-modal p-dialog active" role="dialog" aria-modal="true" aria-label="${e(label)}" tabindex="-1"><div class="drawer-top"><span class="eyebrow">${e(label)}</span><button class="icon-btn" data-action="close-drawer" aria-label="关闭详情">${icon('close')}</button></div>${content}</section></div>`;document.body.classList.add('dialog-open');document.querySelector('#app').inert=true;document.querySelector('.drawer').focus();}
function closeDrawer(){inboxState.article=null;inboxState.articleGeneration++;document.querySelector('#overlay-root').innerHTML='';document.querySelector('#app').inert=false;document.body.classList.remove('dialog-open');if(returnFocus?.isConnected)returnFocus.focus();}
function reasons(title,items,cls,ico) {return items.length?`<div class="drawer-block"><h3>${title}</h3><ul class="reason-list ${cls}">${items.map(s=>`<li>${icon(ico)}<span>${e(s)}</span></li>`).join('')}</ul></div>`:'';}
function openDeal(id) {
  const deal=catalog().find(d=>d.id===id);if(!deal)return;const match=matchCollected(deal);
  const money=Number.isFinite(match.netValue)?`¥${match.netValue}`:'不折算现金';
  openDrawer(`<h2>${e(deal.title)}</h2>${badge(match)} <span class="badge badge-neutral">${e(match.availabilityLabel)}</span><p class="lead">${e(deal.description)}</p><div class="drawer-metrics"><div class="drawer-metric"><small>权益</small><strong>${e(deal.benefitLabel)}</strong></div><div class="drawer-metric"><small>操作时间</small><strong>${deal.minutes?`${deal.minutes} 分钟`:'待分析'}</strong></div><div class="drawer-metric"><small>潜在节省</small><strong>${e(money)}</strong></div></div>${reasons('符合',match.matched,'','checkCircle')}${reasons('待确认',match.missing,'missing','info')}${reasons('不符合',match.blocked,'blocked','close')}${match.missing.length?'<button class="btn btn-secondary btn-sm section-gap" data-action="edit-from-drawer">编辑个人条件</button>':''}<div class="drawer-block"><h3>原文</h3>${originalLink(deal,true)}${deal.articleUrl?`<p class="original-url">${e(deal.articleUrl)}</p>`:'<p class="drawer-note">原文链接待补充。</p>'}${deal.isLive?'<p class="drawer-note">当前仅收录搜索线索，参与条件待核验。</p>':''}</div><div class="drawer-actions"><button class="btn btn-primary" data-add-record="${e(id)}">${icon('bookmark')}${saved(id)?'查看参与记录':'加入参与记录'}</button></div>`,'情报详情');
  document.querySelector('.drawer').dataset.dealId=id;
  if(deal.isLive)document.querySelector('.drawer').insertAdjacentHTML('beforeend',renderAIAnalysis(deal,local.profile,TODAY,aiState,portraitState.data?match:undefined));
}

function updateConnectionStatus() {
  const label=['today','benefits','inbox','sources'].includes(state.view)?(apiState.available?'本机信息库':'本地服务未连接'):local.settings.provider==='local'?(apiState.available?'本地缓存就绪':'本地服务未连接'):(apiState.configured?'博查已配置':apiState.available?'API 未配置':'搜索未连接');
  document.querySelectorAll('[data-connection-status]').forEach(el=>{el.textContent=label;});
  const hint=document.querySelector('[data-search-mode-hint]');if(hint)hint.textContent=apiState.configured?'仅检索网站库中的网站。':'请先连接本地搜索服务。';
}
async function checkApiStatus() {
  if(!['http:','https:'].includes(location.protocol)||!['localhost','127.0.0.1','[::1]'].includes(location.hostname)){updateConnectionStatus();return;}
  try{const response=await fetch('/api/status',{signal:AbortSignal.timeout(4000),cache:'no-store'});if(!response.ok)throw Error();const data=await response.json();apiState.available=true;apiState.configured=data.configured===true;}catch{apiState.available=false;apiState.configured=false;}updateConnectionStatus();
}
function visibleSearchResults(){return feedbackRank(searchResults.filter(hit=>hit.aiFilter?.decision!=='drop'||hit.aiRestored).map((hit,index)=>({...hit,_searchIndex:searchResults.indexOf(hit),id:local.collectedDeals.find(d=>d.articleUrl===hit.url)?.id||hit.id,sourceIds:hit.sourceId?[hit.sourceId]:[]})),local.feedback,local.searchPreferences,true);}
function showSearchResults() {
  const container=document.querySelector('#search-preview');if(!container)return;
  const visible=visibleSearchResults(),dropped=searchResults.filter(hit=>hit.aiFilter?.decision==='drop'&&!hit.aiRestored);
  const added=hit=>collectionStatus(local.collectedDeals,local.feedback,hit.url).collected;
  const badgeFor=hit=>hit.aiRestored?'已恢复，待核验':hit.publicationStatus==='missing_content'?'正文待核验':hit.publicationStatus==='needs_refresh'?'需更新网站':hit.publicationStatus==='unknown'?'日期待核验':hit.aiFilter?.decision==='keep'?'值得核验':hit.aiFilter?'待核验':'待分析';
  const isLocal=searchMeta?.provider==='local';
  const meta=isLocal?`<div class="panel-body small muted">${searchMeta.scope.map(s=>e(s.name)).join('、')} · ${e(searchMeta.query)} · ${e(searchMeta.window.startDate)} 至 ${e(searchMeta.window.endDate)}<br>站内缓存 ${searchMeta.rawCount} 条 · 搜索 API 0 次${searchMeta.outsideDateCount?' · 范围外日期 '+searchMeta.outsideDateCount+' 条':''}${searchMeta.inactiveCount?' · 已结束 '+searchMeta.inactiveCount+' 条':''} · 第 ${Math.floor((searchMeta.offset||0)/20)+1} 页</div><div class="panel-body form-actions"><button class="btn ${searchMeta.dateScope==='review'?'btn-secondary':'btn-primary'}" data-search-date-scope="recent" aria-pressed="${searchMeta.dateScope!=='review'}" ${searchFilterBusy?'disabled':''}>最近30天 ${searchMeta.recentCount||0}</button><button class="btn ${searchMeta.dateScope==='review'?'btn-primary':'btn-secondary'}" data-search-date-scope="review" aria-pressed="${searchMeta.dateScope==='review'}" ${searchFilterBusy?'disabled':''}>待核验 ${searchMeta.reviewCount||0}</button></div>`:searchMeta?`<div class="panel-body small muted">范围：${searchMeta.scope.map(s=>e(s.name)).join('、')} · ${e(searchMeta.query)}${searchMeta.window?` · ${e(searchMeta.window.startDate)} 至 ${e(searchMeta.window.endDate)}`:''}<br>博查返回 ${searchMeta.rawCount} 条 → 站内近月候选 ${searchMeta.candidateCount} 条 · 博查调用 ${searchMeta.requestCount} 次${searchMeta.truncatedCount?' · 本次选取前 '+searchResults.length+' 条，余 '+searchMeta.truncatedCount+' 条未送审':''}${searchMeta.outsideDateCount?' · 过滤范围外日期 '+searchMeta.outsideDateCount+' 条':''}${searchMeta.excludedCount?' · 过滤范围外或非条目 '+searchMeta.excludedCount+' 条':''}</div>`:'';
  const reports=searchMeta?.searchMode==='per-site'?`<div class="panel-body small muted">${searchMeta.reports.map(report=>e(report.names.join('、'))+'：'+(report.status==='ok'?report.rawCount+' 条返回，'+report.candidateCount+' 条近月候选':e(report.message))).join('；')}</div>`:'';
  const emptyMessage=isLocal&&!searchResults.length?(searchMeta.rawCount?'本地缓存暂无符合关键词和时间范围的条目，可更新列表或调整关键词。':'本地缓存为空，请先更新网站列表。'):!searchResults.length?(searchMeta?.rawCount===0?'博查未返回结果，AI 未运行。可切换逐站检索、简化关键词或直接采集网站。':'返回结果均未通过网站范围或日期检查，AI 未运行。'):'本次候选均被 AI 过滤，可展开查看并恢复。';
  const rows=visible.map(hit=>`<article class="search-hit"><div><a class="deal-title" href="${e(hit.url)}" target="_blank" rel="noopener noreferrer">${e(hit.title)}</a><div class="deal-meta">${e(hit.sourceName)} · ${e(hit.publishedAt||'发布时间未注明')} <span class="tag">${e(badgeFor(hit))}</span></div><p class="source-description">${e((hit.summary||hit.snippet||'').slice(0,450))}</p>${hit.aiFilter?`<p class="small">AI：${hit.aiFilter.cached?'已复用 · ':''}${e(hit.aiFilter.reason)}</p>${hit.aiFilter.evidence?`<blockquote class="small muted">原文依据：${e(hit.aiFilter.evidence)}</blockquote>`:''}`:''}<a class="text-link" href="${e(hit.url)}" target="_blank" rel="noopener noreferrer">查看原文</a></div><button class="btn btn-primary btn-sm" data-collect-result="${hit._searchIndex}" ${added(hit)||searchFilterBusy?'disabled':''}>${added(hit)?'已收录':'收录情报'}</button></article>`).join('');
  const hidden=dropped.length?`<div class="panel-body"><button class="btn btn-ghost" data-action="toggle-filtered-search">${showFilteredSearch?'收起':'查看'} AI 已过滤 ${dropped.length} 条</button></div>${showFilteredSearch?dropped.map(hit=>`<article class="search-hit"><div><a class="deal-title" href="${e(hit.url)}" target="_blank" rel="noopener noreferrer">${e(hit.title)}</a><p class="small">${hit.aiFilter.cached?'已复用 · ':''}${e(hit.aiFilter.reason)}</p><blockquote class="small muted">原文依据：${e(hit.aiFilter.evidence||hit.publishedAt||'待确认')}</blockquote></div><button class="btn btn-secondary btn-sm" data-restore-search="${searchResults.indexOf(hit)}">恢复为待核验</button></article>`).join(''):''}`:'';
  container.innerHTML=`<div class="panel-header"><h2>情报条目 <span class="count-label">${visible.length} 条</span></h2><div class="check-group">${searchResults.length?`<button class="btn btn-secondary btn-sm" data-action="retry-search-filter" ${searchFilterBusy?'disabled':''}>${searchFilterBusy?'AI 筛选中…':'AI 筛选'}</button>`:''}${visible.some(hit=>!added(hit))?`<button class="btn btn-secondary btn-sm" data-action="collect-search-all" ${searchFilterBusy?'disabled':''}>收录全部</button>`:''}</div></div>${meta}${reports}${searchFilterStatus?`<p class="panel-body small" role="status">${e(searchFilterStatus)}</p>`:''}${rows||`<div class="empty-state"><p>${emptyMessage}</p></div>`}${hidden}${isLocal&&(searchMeta.offset||searchMeta.nextOffset!==null)?`<div class="panel-body form-actions">${searchMeta.offset?`<button class="btn btn-secondary" data-action="local-prev-page" ${searchFilterBusy?'disabled':''}>上一页</button>`:''}${searchMeta.nextOffset!==null?`<button class="btn btn-secondary" data-action="local-next-page" ${searchFilterBusy?'disabled':''}>下一页</button>`:''}</div>`:''}`;
}
async function filterSearchResults(){
  if(searchFilterBusy||!searchResults.length)return;
  const isLocal=searchMeta?.provider==='local';if(!isLocal)for(const hit of searchResults)delete hit.aiFilter;
  searchFilterBusy=true;searchFilterStatus=isLocal?'正在复用已有判断，并筛选未处理条目…':'正在用 AI 核对时效、权益和排除条件…';
  const batch=searchResults,submit=document.querySelector('#search-form button[type=submit]');if(submit)submit.disabled=true;
  if(state.view==='discover')showSearchResults();
  try{
    const result=isLocal?await libraryRequest('filter',{query:searchMeta.query,dateScope:searchMeta.dateScope,offset:searchMeta.offset||0,sources:searchMeta.sources,preferences:local.searchPreferences,ids:batch.map(hit=>hit.id)}):await aiRequest('filter-search',{query:searchMeta?.query||local.settings.query,preferences:local.searchPreferences,items:batch.map(hit=>({id:hit.id,url:hit.url,title:hit.title,publishedAt:hit.publishedAt,summary:String(hit.summary||hit.snippet||'').slice(0,3000)}))});
    if(searchResults!==batch)return;
    const refreshed=new Map((result.results||[]).map(row=>[row.id,row])),byId=new Map(result.items.map(row=>[row.id,row]));
    for(const hit of batch){Object.assign(hit,refreshed.get(hit.id)||{});hit.aiFilter=byId.get(hit.id)||{decision:'review',reason:'缺少 AI 判断，保留待核验',evidence:''};}
    const count=decision=>batch.filter(hit=>hit.aiFilter.decision===decision).length;
    searchFilterStatus=isLocal?`本次 AI 处理 ${result.sent} 条，复用 ${result.reused} 条，补读 ${result.bodyReads} 篇正文。${result.warnings?.join('；')||''}`:`AI 筛选完成：值得核验 ${count('keep')} 条、待核验 ${count('review')} 条、过滤 ${count('drop')} 条。判断仅基于搜索摘要。`;
  }catch(error){if(searchResults===batch)searchFilterStatus='筛选未完成：'+error.message+'。原始候选仍可查看。';}
  finally{searchFilterBusy=false;if(state.view==='discover'){showSearchResults();const current=document.querySelector('#search-form button[type=submit]');if(current)current.disabled=false;}}
}

function collectSearchResult(index,refresh=true) {
  return collectSearchHit(searchResults[index],refresh);
}
function collectSearchHit(hit,refresh=true) {
  if(searchFilterBusy||!hit||!safeUrl(hit.url))return false;
  const existing=collectionStatus(local.collectedDeals,local.feedback,hit.url);
  if(existing.deal){
    if(!restoreCollectedDeal(local.collectedDeals,local.feedback,hit.url))return false;
    if(refresh){persist();render();toast('已重新加入活动库，保留原有正文和分析结果');}return true;
  }
  const content=hit.title+' '+(hit.snippet||'');const category=/银行|信用卡|支付|立减/.test(content)?'bank':/AI|API|软件|会员|学生/i.test(content)?'ai':/红包|现金/.test(content)?'cash':'life';
  local.collectedDeals.unshift({id:hit.id||`search-${crypto.randomUUID?.()||Date.now()}`,title:hit.title,category,sourceIds:hit.sourceId?[hit.sourceId]:[],sourceUrl:hit.url,articleUrl:hit.url,platform:hit.sourceName||hit.siteName||new URL(hit.url).hostname,benefitLabel:'待分析',benefitKind:'unknown',amount:null,spend:0,minutes:null,deadline:hit.deadline||null,tags:[],description:hit.summary||hit.snippet||'',body:hit.body||'',bodyFetched:hit.bodyFetched===true,steps:[],evidence:'网站库搜索线索，规则待核验',requirements:[],rulesVerified:false,quota:'unknown',isLive:true,retrievedAt:searchMeta?.retrievedAt||new Date().toISOString(),publishedAt:hit.publishedAt||null});
  const deal=local.collectedDeals[0];
  if(hit.aiAnalysis?.status==='complete')deal.aiAnalysis=hit.aiAnalysis;
  if(refresh){persist();render();toast('已收录到活动库，可继续读取正文和分析');}return true;
}
async function libraryRequest(action,data){
  const response=await fetch('/api/local/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(action==='collect'?660000:180000)});
  const result=await response.json();if(!response.ok)throw Error(result.message||'本地操作未完成');return result;
}
let cacheImportJob;
async function ensureLocalImport(){
  if(local.settings.cacheImportVersion)return;
  if(!cacheImportJob)cacheImportJob=(async()=>{
    const items=local.collectedDeals.map(deal=>{
      const owner=local.sources.find(source=>(deal.sourceIds||[]).includes(source.id));if(!owner)return null;
      return {url:deal.articleUrl,title:deal.title,snippet:deal.description||'',body:deal.bodyFetched?String(deal.body||'').slice(0,8000):'',publishedAt:deal.publishedAt||null,source:{id:owner.id,name:owner.name,url:owner.url}};
    }).filter(Boolean);
    for(let index=0;index<items.length;index+=20)await libraryRequest('import',{items:items.slice(index,index+20)});
    local.settings.cacheImportVersion=1;persist();
  })().catch(error=>{cacheImportJob=null;throw error;});
  await cacheImportJob;
}
async function runSearch({offset=0}={}) {
  if(searchBusy||searchFilterBusy||collectionBusy)return;
  const container=document.querySelector('#search-preview');if(!container)return;
  const sites=local.sources.filter(s=>s.enabled&&(local.settings.sourceId==='all'||!local.settings.sourceId||s.id===local.settings.sourceId));
  if(!sites.length){container.innerHTML='<div class="empty-state"><p>请先在网站库添加并启用网站。</p></div>';return;}
  const isLocal=local.settings.provider!=='bocha';
  if(!apiState.available||!isLocal&&!apiState.configured){container.innerHTML='<div class="empty-state"><p>'+(!apiState.available?'请连接本地服务。':'请先配置博查 API Key。')+'</p></div>';return;}
  searchBusy=true;searchResults=[];searchMeta=null;searchFilterStatus='';showFilteredSearch=false;
  const submit=document.querySelector('#search-form button[type=submit]');if(submit){submit.disabled=true;submit.textContent='检索中…';}
  container.innerHTML='<div class="empty-state"><h3>'+ (isLocal?'正在检索本地缓存…':'正在检索网站库…')+'</h3></div>';
  try{
    const sourceRows=sites.map(({id,name,url})=>({id,name,url,enabled:true}));let data;
    if(isLocal){await ensureLocalImport();data=await libraryRequest('search',{query:local.settings.query,dateScope:local.settings.dateScope||'recent',offset,sources:sourceRows,preferences:local.searchPreferences});}
    else{const response=await fetch('/api/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query:local.settings.query,timeRange:'month',searchMode:local.settings.searchMode||'combined',count:20,sources:sourceRows}),signal:AbortSignal.timeout(35000)});data=await response.json();if(!response.ok)throw Error(data.message||'搜索失败');}
    searchResults=(data.results||[]).filter(hit=>safeUrl(hit.url));searchMeta={...data,results:undefined,sources:sourceRows};
    if(state.view==='discover')showSearchResults();
    if(local.settings.aiFilter!==false&&searchResults.length&&(!isLocal||data.dateScope==='recent')){
      if(!isLocal||data.pendingCount>0)await filterSearchResults();
      else{searchFilterStatus=`复用已有 AI 判断 ${data.cachedAICount} 条，本次未调用模型。`;if(state.view==='discover')showSearchResults();}
    }
  }catch(error){if(state.view==='discover')document.querySelector('#search-preview').innerHTML=`<div class="empty-state"><h3>检索未完成</h3><p>${e(error.name==='TimeoutError'?'请求超时，请重试':error.message)}</p></div>`;}
  finally{searchBusy=false;const current=document.querySelector('#search-form button[type=submit]');if(current){current.disabled=false;current.textContent='搜索情报';}}
}

function showCollectionReport(){const el=document.querySelector('#collection-report');if(!el)return;el.innerHTML=collectionReport.map(report=>`<section class="panel section-gap"><div class="panel-header"><h2>${e(report.name)}</h2><span class="badge badge-neutral">${e(report.status)}</span></div>${report.error?`<div class="panel-body muted">${e(report.error)}</div>`:''}${report.message?`<p class="panel-body small">${e(report.message)}</p>`:''}${report.warnings?.length?`<div class="panel-body small muted">${report.warnings.map(e).join('<br>')}</div>`:''}</section>`).join('');}
async function collectOne(source){
  const report={name:source.name,status:'更新中…'};collectionReport.push(report);showCollectionReport();
  try{
    const result=await libraryRequest('collect',{id:source.id,url:source.url,name:source.name});
    Object.assign(source,{lastCollectedAt:result.collectedAt,lastItemCount:result.itemCount,lastError:'',channel:result.channel});
    Object.assign(report,{status:`${result.itemCount} 条 · 新增 ${result.added} · 更新 ${result.changed}`,message:result.reusedList?'刚刚已更新，复用缓存。':`复用 ${result.unchanged} 条${result.httpRequests!==undefined?' · 公开网页请求 '+result.httpRequests+' 次 · HTTP 缓存复用 '+result.cacheHits+' 次':''}；未调用搜索或模型 API。`+(result.truncated?'部分目录未遍历完整。':''),warnings:result.warnings});
  }catch(error){source.lastError=error.name==='TimeoutError'?'读取超时':error.message;Object.assign(report,{status:'未完成',error:source.lastError});}
  persist();if(state.view==='sources')render();
}
async function collectSources(sources,{returnToSearch=false}={}){
  if(!sources.length){toast('请先添加并启用来源');return;}
  await startSubscriptionRun(sources.map(s=>s.id));
}

document.addEventListener('keydown',event=>{if(!document.querySelector('.drawer'))return;if(event.key==='Escape')closeDrawer();if(event.key==='Tab'){const focusable=[...document.querySelectorAll('.drawer button,.drawer a,.drawer select,.drawer input,.drawer textarea')].filter(el=>!el.disabled);const first=focusable[0],last=focusable.at(-1);if(!focusable.length){event.preventDefault();return;}if(event.shiftKey&&(document.activeElement===first||document.activeElement.classList.contains('drawer'))){event.preventDefault();last.focus();}else if(!event.shiftKey&&(document.activeElement===last||document.activeElement.classList.contains('drawer'))){event.preventDefault();first.focus();}}});
document.addEventListener('click',event=>{
  const articleAction=event.target.closest('[data-sub-extract],[data-sub-collect],[data-sub-json],[data-inbox-collect]');
  if(articleAction){handleArticle(articleAction.dataset.subExtract||articleAction.dataset.subCollect||articleAction.dataset.subJson||articleAction.dataset.inboxCollect,articleAction.hasAttribute('data-sub-extract')?'extract':articleAction.hasAttribute('data-sub-json')?'export':'collect',articleAction);return;}
  const editSource=event.target.closest('[data-edit-source]');if(editSource){feedState.editing=editSource.dataset.editSource;render();document.querySelector('#source-form input:not([type=hidden])')?.focus();return;}
  const inboxOpen=event.target.closest('[data-inbox-open]');if(inboxOpen){openInboxArticle(inboxOpen.dataset.inboxOpen);return;}
  const checkDate=event.target.closest('[data-check-date]');
  if(checkDate){void verifyArticleDate(checkDate);return;}
  const inboxRead=event.target.closest('[data-inbox-read]');if(inboxRead){inboxRead.disabled=true;openInboxArticle(inboxRead.dataset.inboxRead,true).finally(()=>{if(inboxRead.isConnected)inboxRead.disabled=false;});return;}
  const removeAccount=event.target.closest('[data-remove-account]');if(removeAccount){removeAccount.closest('[data-platform-row]')?.remove();return;}
  const voteButton=event.target.closest('[data-vote-id]');if(voteButton){
    const id=voteButton.dataset.voteId,vote=voteButton.dataset.vote,previous=local.feedback[id];
    if(vote==='clear')delete local.feedback[id];else local.feedback[id]=vote;
    if(!persist()){if(previous===undefined)delete local.feedback[id];else local.feedback[id]=previous;return;}
    render();toast(vote==='skip'?'已移至“不想要”，不再计入活动库；可随时重新加入':previous==='skip'?'已重新加入活动库，原有正文和分析已保留':'标注已保存，排序与搜索方向已更新');initializePortrait();return;
  }
  const focusQuery=event.target.closest('[data-focus-query]');if(focusQuery){local.settings.query=focusQuery.dataset.focusQuery;persist();navigate('discover');return;}
  if(event.target.closest('.skip-link')){event.preventDefault();const main=document.querySelector('#main');main.tabIndex=-1;main.focus();return;}
  const deleteSourceButton=event.target.closest('[data-delete-source]');
  if(deleteSourceButton){
    if(!feedState.loaded){toast('请先连接来源服务');return;}
    mutateSubscription('delete',{id:deleteSourceButton.dataset.deleteSource});return;
  }
  const restoreSourceButton=event.target.closest('[data-restore-source]');
  if(restoreSourceButton){
    mutateSubscription('restore',{id:restoreSourceButton.dataset.restoreSource});return;
  }
  const sourceButton=event.target.closest('[data-collect-source]');if(sourceButton){const source=local.sources.find(s=>s.id===sourceButton.dataset.collectSource);if(source)collectSources([source]);return;}
  const restore=event.target.closest('[data-restore-search]');if(restore){const hit=searchResults[Number(restore.dataset.restoreSearch)];if(hit)hit.aiRestored=true;showSearchResults();return;}
  const dateScopeButton=event.target.closest('[data-search-date-scope]');if(dateScopeButton){if(searchBusy||searchFilterBusy)return;local.settings.dateScope=dateScopeButton.dataset.searchDateScope;persist();runSearch();return;}
  const collectEl=event.target.closest('[data-collect-result]');if(collectEl){collectSearchResult(Number(collectEl.dataset.collectResult));return;}
  const navEl=event.target.closest('[data-nav]');if(navEl){
    if(state.view==='benefits'&&navEl.dataset.questionFor&&inboxState.article?.id===navEl.dataset.questionFor){
      void openBenefitQuestion(navEl);return;
    }
    if(navEl.dataset.questionFor){
      portraitState.tab='overview';
      const data=portraitState.data;
      const question=data?.questions.find(q=>q.activities.some(a=>a.id===navEl.dataset.questionFor));
      if(question&&data.interview.question)data.interview.question=question;
    }
    closeDrawer();navigate(navEl.dataset.nav);return;
  }
  const dealEl=event.target.closest('[data-open-deal]');if(dealEl){openDeal(dealEl.dataset.openDeal);return;}
  const statusEl=event.target.closest('[data-status]');if(statusEl){state.status=statusEl.dataset.status;render();return;}
  const saveEl=event.target.closest('[data-save-deal]');if(saveEl){const id=saveEl.dataset.saveDeal;if(saved(id)){local.records=local.records.filter(r=>r.dealId!==id);toast('已取消关注');}else{local.records.push({dealId:id,stage:'saved',updatedAt:new Date().toISOString()});toast('已加入参与记录');}persist();render();return;}
  const addEl=event.target.closest('[data-add-record]');if(addEl){const id=addEl.dataset.addRecord;if(!saved(id)){local.records.push({dealId:id,stage:'saved',updatedAt:new Date().toISOString()});persist();toast('已加入参与记录，可继续更新进度');}closeDrawer();navigate('records');return;}
  const removeEl=event.target.closest('[data-remove-record]');if(removeEl){local.records=local.records.filter(r=>r.dealId!==removeEl.dataset.removeRecord);persist();render();toast('已移除这条参与记录');return;}
  const queryEl=event.target.closest('[data-query]');if(queryEl){const input=document.querySelector('#search-form [name=query]');input.value=queryEl.dataset.query;input.focus();return;}
  const benefitTab=event.target.closest('[data-benefit-tab]');
  if(benefitTab){
    benefitState.bucket=benefitTab.dataset.benefitTab;benefitState.limit=10;paintBenefits();
    document.querySelector('[data-benefit-tab][aria-pressed="true"]')?.focus();return;
  }
  const todayTopic=event.target.closest('[data-today-topic]');
  if(todayTopic){todayState.topic=todayTopic.dataset.todayTopic;todayState.limit=8;paintToday();document.querySelector(`[data-today-topic="${todayState.topic}"]`)?.focus();return;}
  const actionEl=event.target.closest('[data-action]');if(!actionEl)return;
  const action=actionEl.dataset.action;
  if(action==='reload-benefits'){void loadBenefits();return;}
  if(action==='benefits-more'){benefitState.limit+=10;paintBenefits();return;}
  if(action==='clear-benefit-search'){document.querySelector('#benefit-form input').value='';benefitState.query='';benefitState.limit=10;paintBenefits();return;}
  if(action==='reload-today'){loadToday();return;}
  if(action==='today-more'){todayState.limit+=8;paintToday();return;}
  if(action==='new-source'||action==='cancel-source'){feedState.editing=action==='new-source'?'new':null;render();document.querySelector('#source-form input:not([type=hidden])')?.focus();return;}
  if(action==='import-article'){const section=document.querySelector('#collection-import');section.open=true;section.scrollIntoView({block:'start'});section.querySelector('input')?.focus();return;}
  if(action==='clear-inbox-filters'){Object.assign(inboxState,{query:'',sourceId:'',period:'all',stage:'all',offset:0});render();return;}
  if(action==='export-inbox'){actionEl.disabled=true;collectionRequest('inbox/export').then(data=>downloadCollection(data,'羊毛雷达-信息库.json')).catch(error=>toast(error.message)).finally(()=>actionEl.disabled=false);return;}
  if(action==='reload-feeds'){feedInitialization=null;initializeFeeds().then(()=>{if(state.view==='inbox')loadInbox();});return;}
  if(action==='inbox-next'||action==='inbox-prev'){inboxState.offset=action==='inbox-next'?inboxState.data.nextOffset:Math.max(0,inboxState.offset-20);loadInbox();return;}
  if(action==='local-next-page'||action==='local-prev-page'){runSearch({offset:action==='local-next-page'?searchMeta.nextOffset:Math.max(0,(searchMeta.offset||0)-20)});return;}
  if(action==='refresh-local'){const form=document.querySelector('#search-form'),fd=new FormData(form);local.settings={...local.settings,provider:'local',query:String(fd.get('query')||'').trim(),sourceId:fd.get('sourceId')||'all',aiFilter:fd.has('aiFilter')};persist();collectSources(local.sources.filter(s=>s.enabled&&(local.settings.sourceId==='all'||s.id===local.settings.sourceId)),{returnToSearch:true});return;}
  if(action==='toggle-filtered-search'){showFilteredSearch=!showFilteredSearch;showSearchResults();return;}
  if(action==='retry-search-filter'){filterSearchResults();return;}
  if(action==='add-platform-account'){const list=document.querySelector('#platform-accounts');if(list.querySelectorAll('[data-platform-row]').length>=15){toast('最多添加15个平台');return;}list.insertAdjacentHTML('beforeend',renderPlatformAccount({id:crypto.randomUUID()}));list.lastElementChild.querySelector('input:not([type=hidden])')?.focus();return;}
  if(action==='collect-search-all'){let added=0;visibleSearchResults().forEach(hit=>{if(collectSearchResult(hit._searchIndex,false))added++;});persist();render();toast(`已收录 ${added} 条情报`);return;}
  if(action==='collect-enabled'){collectSources(local.sources.filter(s=>s.enabled));return;}
  if(action==='close-drawer'||action==='close-backdrop'&&event.target===actionEl)closeDrawer();
  if(action==='edit-from-drawer'){closeDrawer();navigate('profile');}
  if(action==='toggle-menu'){document.body.classList.toggle('nav-open');actionEl.setAttribute('aria-expanded',document.body.classList.contains('nav-open'));}
  if(action==='reset-profile'){local.profile=clone(defaultProfile);persist();render();toast('已恢复默认个人条件');}
  if(action==='reset-data'&&confirm('清空此浏览器内的个人条件、已收录情报、来源修改和参与记录？')){local=defaults();searchResults=[];persist();state.status='all';render();toast('已恢复初始数据');}
  if(action==='export-data'){const blob=new Blob([JSON.stringify({product:'羊毛雷达',version:1,exportedAt:new Date().toISOString(),...local},null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='羊毛雷达-本地数据.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('已导出个人条件、来源和参与记录');}
  if(action==='clear-filters'){state.status='all';state.category='all';state.query='';render();}
  if(action==='reminders'){const watched=catalog().filter(d=>saved(d.id)&&d.deadline&&d.deadline>=TODAY).sort((a,b)=>a.deadline.localeCompare(b.deadline));openDrawer(`<h2>即将截止</h2><p class="drawer-note">预览 · 不发送后台提醒</p>${watched.length?watched.slice(0,5).map(d=>`<div class="drawer-block"><h3>${e(d.title)}</h3><p class="muted small">${e(d.deadline)}</p><button class="btn btn-ghost" data-open-deal="${e(d.id)}">查看分析</button></div>`).join(''):'<div class="empty-state"><p>暂无提醒</p></div>'}`,'提醒');}
});
document.addEventListener('input',event=>{if(event.target.id==='deal-query'){state.query=event.target.value;updateDealResults();}});
document.addEventListener('change',event=>{
  const target=event.target;
  if(target.dataset.portraitView){if(portraitState.busy)return;portraitState.tab=target.dataset.portraitView;if(portraitState.tab==='activity')void loadActivityRecords();portraitState.message='';render();document.querySelector('.portrait-tab.active input')?.focus({preventScroll:true});return;}
  if(target.name==='aiFilter'&&target.closest('#search-form')){local.settings.aiFilter=target.checked;persist();}
  if(target.id==='deal-category'){state.category=target.value;updateDealResults();}
  if(target.id==='deal-sort'){state.sort=target.value;updateDealResults();}
  if(target.name==='provider'&&target.closest('#search-form')){if(searchBusy||searchFilterBusy||collectionBusy){toast('请等待当前任务完成后切换');render();return;}const fd=new FormData(target.closest('form'));local.settings={...local.settings,provider:target.value==='bocha'?'bocha':'local',query:String(fd.get('query')||''),sourceId:fd.get('sourceId')||'all',aiFilter:fd.has('aiFilter')};searchResults=[];searchMeta=null;persist();render();return;}
  if(target.id==='search-provider'){local.settings.provider=target.value==='bocha'?'bocha':'local';persist();updateConnectionStatus();toast('已更新搜索服务');}
  if(target.dataset.sourceToggle){mutateSubscription('save',{id:target.dataset.sourceToggle,enabled:target.checked});}
  if(target.dataset.recordStage){const record=local.records.find(r=>r.dealId===target.dataset.recordStage);if(record){record.stage=target.value;record.updatedAt=new Date().toISOString();persist();render();toast('参与进度已更新');}}
});
function decorateDealRows(){document.querySelectorAll('.deal-row').forEach(row=>{if(row.querySelector('.feedback-controls'))return;const id=row.querySelector('[data-open-deal]')?.dataset.openDeal;const deal=catalog().find(d=>d.id===id);if(deal)row.querySelector('.deal-body').insertAdjacentHTML('beforeend',voteControls(deal));});}
function updateDealResults(){const results=filteredDeals();document.querySelector('#deal-results').innerHTML=results.map(dealRow).join('')||emptyDeals();const count=document.querySelector('#result-count');if(count)count.textContent=results.length;decorateDealRows();}
document.addEventListener('submit',async event=>{
  const form=event.target;if(!['profile-form','source-form','search-form','preferences-form','benefit-form','inbox-form','collection-config-form','collection-import-form'].includes(form.id))return;event.preventDefault();const fd=new FormData(form);
  if(form.id==='benefit-form'){
    benefitState.query=String(fd.get('query')||'').trim();benefitState.limit=10;paintBenefits();return;
  }
  if(form.id==='inbox-form'){Object.assign(inboxState,{query:String(fd.get('query')||'').trim(),sourceId:fd.get('sourceId')||'',period:fd.get('period')||'all',stage:fd.get('stage')||'all',offset:0});loadInbox();return;}
  if(form.id==='collection-config-form'){
    const button=form.querySelector('[type=submit]');button.disabled=true;
    try{await collectionRequest('subscriptions/config',{enabled:fd.has('enabled'),dailyTime:fd.get('dailyTime'),autoExtract:fd.has('autoExtract'),maxExtract:Number(fd.get('maxExtract'))});await refreshFeeds();render();toast('更新设置已保存');}catch(error){toast(error.message);}finally{button.disabled=false;}return;
  }
  if(form.id==='collection-import-form'){
    const button=form.querySelector('[type=submit]'),message=form.querySelector('[role=status]');if(button.disabled)return;button.disabled=true;message.textContent='正在导入…';
    try{const row=await collectionRequest('subscriptions/import',Object.fromEntries(fd));form.reset();message.textContent='已保存到信息库';Object.assign(inboxState,{query:'',sourceId:'',period:'all',stage:'all',offset:0});const filter=document.querySelector('#inbox-form');if(filter)for(const [key,value] of Object.entries({query:'',sourceId:'',period:'all',stage:'all'}))filter.elements[key].value=value;await loadInbox();if(state.view==='inbox')showInboxArticle(row);}catch(error){message.textContent=error.message;}finally{button.disabled=false;}return;
  }
  if(form.id==='preferences-form'){await mutatePortrait('preferences',{wanted:String(fd.get('wanted')||'').slice(0,1000),excluded:String(fd.get('excluded')||'').slice(0,1000)},'搜索偏好已保存');if(!portraitState.error)render();return;}
  if(form.id==='profile-form'){
    const profile=readProfileForm(fd,local.profile,Object.keys(bankLabels));const preferences={wanted:String(fd.get('preferredContent')||'').trim().slice(0,1000),excluded:String(fd.get('excludedContent')||'').trim().slice(0,1000)};await mutatePortrait('save',{profile,preferences},'个人条件已保存，匹配已更新');
  }
  if(form.id==='source-form'){
    const name=String(fd.get('sourceName')||'').trim();let url;try{url=new URL(String(fd.get('sourceUrl')));if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error();}catch{toast('请输入有效的 http 或 https 网站地址');return;}
    if(!name){toast('请填写来源名称');return;}if(local.sources.some(s=>s.id!==fd.get('sourceId')&&s.url.replace(/\/$/,'')===url.href.replace(/\/$/,''))){toast('这个地址已经在网站库中');return;}
    const button=form.querySelector('[type=submit]');button.disabled=true;await mutateSubscription('save',{id:fd.get('sourceId')||undefined,name,url:url.href,kind:fd.get('sourceChannel')==='RSS'?'rss':'website',enabled:fd.has('enabled'),networkMode:fd.get('networkMode'),articleHosts:String(fd.get('articleHosts')||'').split(/[，,\s]+/).filter(Boolean),restrictArticleHosts:fd.has('restrictArticleHosts')});button.disabled=false;return;
  }
  if(form.id==='search-form'){
    if(searchBusy||searchFilterBusy||collectionBusy){toast('请等待当前更新、搜索或筛选完成');return;}
    local.settings={...local.settings,provider:fd.get('provider')==='bocha'?'bocha':'local',timeRange:'month',searchMode:fd.get('searchMode')||'combined',aiFilter:fd.has('aiFilter'),sourceId:fd.get('sourceId')||'all',query:String(fd.get('query')||'').trim()};if(!local.settings.query)return;persist();await checkApiStatus();await runSearch();
  }
});
async function portraitRequest(action,input){
  if(!['http:','https:'].includes(location.protocol))throw Error('请通过本地服务打开个人画像');
  const response=await fetch('/api/portrait/'+action,{method:input===undefined?'GET':'POST',headers:input===undefined?{}:{'Content-Type':'application/json'},body:input===undefined?undefined:JSON.stringify(input),signal:AbortSignal.timeout(90000)});
  const result=await response.json();if(!response.ok)throw Error(result.message||'画像操作未完成');return result;
}
let activityPageRequest=0;
async function loadActivityRecords(offset=0){
  const request=++activityPageRequest;
  portraitState.activityPage=null;
  try{
    const page=await portraitRequest('activity-records?offset='+encodeURIComponent(offset));
    if(request===activityPageRequest)portraitState.activityPage=page;
  }catch(error){
    if(request===activityPageRequest)portraitState.activityPage={error:error.message};
  }
  if(request===activityPageRequest&&state.view==='profile'&&portraitState.tab==='activity')render();
}
function applyPortrait(data){
  if(portraitState.tab==='activity')void loadActivityRecords(portraitState.activityPage?.offset||0);
  portraitState.data=data;local.profile=data.profile;local.searchPreferences={...local.searchPreferences,...data.preferences};persist();
}
async function evaluateCurrentOffers(selected){
  const deals=catalog(),ignoredUrls=deals.filter(d=>local.feedback[d.id]==='skip').map(d=>d.articleUrl);
  const activities=deals.map(d=>offerActivity({...d,feedback:local.feedback[d.id]})).filter(Boolean);
  if(selected){
    const existing=activities.findIndex(a=>a.id===selected.id||a.url===selected.url);
    if(existing>=0)activities.splice(existing,1);
    activities.unshift(selected);
  }
  return portraitRequest('evaluate',{activities:activities.slice(0,100),includeToday:true,ignoredUrls});
}
async function openBenefitQuestion(button){
  const selected=offerActivity(inboxState.article);
  if(!selected){toast('这条权益暂无可确认的问题');return;}
  const generation=inboxState.articleGeneration;
  button.disabled=true;
  try{
    // Only the explicitly opened offer joins the portrait question queue.
    // Browsing the benefits page must not add all its candidates to memory.
    if(portraitInitialization)await portraitInitialization;
    if(generation!==inboxState.articleGeneration)return;
    const data=await evaluateCurrentOffers(selected);
    if(generation!==inboxState.articleGeneration)return;
    applyPortrait(data);
    const question=data.questions.find(q=>q.activities.some(a=>a.id===selected.id));
    if(!question){toast('这条权益目前没有待回答的问题，已确认或暂缓的条件不会重复询问');return;}
    if(data.interview.question)data.interview.question=question;
    portraitState.tab='overview';portraitState.message='';
    closeDrawer();navigate('profile');
  }catch(error){toast(error.message);}
  finally{if(button.isConnected)button.disabled=false;}
}
async function initializePortrait(){
  if(portraitInitialization)return portraitInitialization;
  portraitState.loading=true;portraitState.error='';
  portraitInitialization=(async()=>{
    try{
      let data=await portraitRequest('state');
      if(!data.legacyImported)data=await portraitRequest('migrate',{profile:hasSavedProfile?local.profile:{},preferences:local.searchPreferences});
      applyPortrait(data);
      applyPortrait(await evaluateCurrentOffers());
    }catch(error){portraitState.error=error.message;}
    finally{portraitState.loading=false;portraitInitialization=null;if(['profile','deals','overview'].includes(state.view))render();if(state.view==='today')loadToday();}
  })();return portraitInitialization;
}
async function mutatePortrait(action,input,message){
  if(portraitState.busy)return;
  portraitState.busy=true;portraitState.error='';portraitState.message='';
  if(portraitState.tab!=='edit')render();
  const saveButtons=[...document.querySelectorAll('#profile-form button[type=submit]')];saveButtons.forEach(b=>b.disabled=true);
  try{
    const result=await portraitRequest(action,{...input,revision:portraitState.data?.revision});applyPortrait(result);
    portraitState.message=result.notice||result.feedback?.message||(action==='extract'?(result.drafts.length?`已整理 ${result.drafts.length} 条草稿，请逐条确认`:'未找到可明确记录的条件，请补充具体情况或使用表单'):message||'画像已更新，匹配已重新计算');
    if(action==='extract')portraitState.note='';
    if(action==='interpret-answer'&&result.drafts.some(d=>d.questionKey===input.key))delete portraitState.answers[input.key];
    if(action==='answer')delete portraitState.answers[input.key];
    if(state.view==='profile')render();
  }catch(error){
    portraitState.error=error.name==='TimeoutError'?'整理超时，已有条件未修改，请稍后重试':error.message;
    const status=document.querySelector('.portrait-message');if(status){status.textContent=portraitState.error;status.classList.add('is-error');}
    else toast(portraitState.error);
  }finally{
    portraitState.busy=false;saveButtons.forEach(b=>b.disabled=false);
    if(state.view==='profile'&&portraitState.tab!=='edit')render();
  }
}
document.addEventListener('input',event=>{const free=event.target.closest('[data-portrait-free]');if(free&&event.target.name==='text')portraitState.answers[free.dataset.portraitFree]=event.target.value;if(event.target.closest('#portrait-note-form')&&event.target.name==='text')portraitState.note=event.target.value;});
document.addEventListener('submit',async event=>{
  const form=event.target;
  if(form.id==='portrait-note-form'){event.preventDefault();await mutatePortrait('extract',{text:new FormData(form).get('text')},'');}
  if(form.matches('[data-portrait-free]')){event.preventDefault();await mutatePortrait('interpret-answer',{key:form.dataset.portraitFree,text:new FormData(form).get('text')},'已生成回答草稿，请确认后记住');}
  if(form.matches('[data-portrait-question]')){event.preventDefault();await mutatePortrait('answer',{key:form.dataset.portraitQuestion,value:new FormData(form).get('answer')},'回答已记住，相关活动已重新判断');}
  if(form.matches('[data-portrait-renew]')){event.preventDefault();await mutatePortrait('fact',{id:form.dataset.portraitRenew,action:'renew',value:new FormData(form).get('value')??undefined,validUntil:new FormData(form).get('validUntil')},'条件已重新确认');}
});
document.addEventListener('click',async event=>{
  const page=event.target.closest('[data-memory-offset]');
  if(page&&!portraitState.busy){void loadActivityRecords(Number(page.dataset.memoryOffset));render();return;}
  const button=event.target.closest('[data-portrait-select],[data-portrait-round],[data-portrait-restore],[data-portrait-unknown],[data-portrait-dismiss],[data-portrait-tab],[data-portrait-refresh],[data-portrait-skip],[data-portrait-confirm],[data-portrait-reject],[data-portrait-fact],[data-portrait-edit]');
  if(!button||portraitState.busy)return;
  if(button.hasAttribute('data-portrait-select')){await mutatePortrait('select-question',{},'AI 已根据活动原文生成追问');return;}
  if(button.hasAttribute('data-portrait-round')){await mutatePortrait('round',{},'已开始新一轮，每轮最多两题');return;}
  if(button.hasAttribute('data-portrait-restore')){await mutatePortrait('restore-activities',{},'已恢复这些活动的追问');return;}
  if(button.dataset.portraitUnknown||button.dataset.portraitDismiss){await mutatePortrait('answer',{key:button.dataset.portraitUnknown||button.dataset.portraitDismiss,value:button.dataset.portraitUnknown?'unknown':'dismiss'});return;}
  if(button.hasAttribute('data-portrait-refresh')){await initializePortrait();return;}
  if(button.dataset.portraitTab){portraitState.tab=button.dataset.portraitTab;if(portraitState.tab==='activity')void loadActivityRecords();portraitState.message='';render();window.scrollTo(0,0);document.querySelector('.portrait-tab.active input')?.focus({preventScroll:true});return;}
  if(button.dataset.portraitEdit){portraitState.tab='edit';render();const field=button.dataset.portraitEdit;const name=field==='bank'?'banks':field==='paymentApp'?'paymentApps':field==='cardType'?'cardType_cmb':field;document.querySelector(`#profile-form [name="${name}"]`)?.focus();return;}
  if(button.dataset.portraitSkip){await mutatePortrait('answer',{key:button.dataset.portraitSkip,value:'skip'},'已暂缓七天，不会记成不满足');return;}
  if(button.dataset.portraitConfirm||button.dataset.portraitReject){await mutatePortrait('confirm',{id:button.dataset.portraitConfirm||button.dataset.portraitReject,reject:!!button.dataset.portraitReject},button.dataset.portraitReject?'草稿已忽略':'已确认并写入个人画像');return;}
  if(button.dataset.portraitFact)await mutatePortrait('fact',{id:button.dataset.portraitFact,action:button.dataset.operation},button.dataset.operation==='restore'?'记录已恢复':'记录已删除，可在原记录页恢复');
});
document.addEventListener('toggle',event=>{if(event.target.matches?.('.portrait-vector')&&event.target.open)checkAIStatus();},true);
async function aiRequest(action,data){
  if(!['http:','https:'].includes(location.protocol))throw Error('请使用本地服务地址连接 AI 组件');
  const response=await fetch('/api/ai/'+action,{method:data===undefined?'GET':'POST',headers:data===undefined?{}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(180000)});
  const result=await response.json();if(!response.ok)throw Error(result.message||'AI 请求失败');return result;
}
async function checkAIStatus(){
  if(aiState.configLoading)return;aiState.configLoading=true;
  try{aiState.config=await aiRequest('config');aiState.configLoaded=true;aiState.configError='';}
  catch(error){aiState.configLoaded=true;aiState.configError=error.message;}
  aiState.configLoading=false;
  const panel=document.querySelector('#ai-settings');if(panel)panel.outerHTML=renderAISettings(aiState);
  loadSavedMemory();
  // Package checks must not replace an editable form or overwrite a newer save.
  try{const status=await aiRequest('status');aiState.packages=status.packages||{};
    for(const [id,label]of [['crawl4ai','Crawl4AI'],['langextract','LangExtract'],['mem0ai','Mem0']]){
      const element=document.querySelector(`[data-ai-package="${id}"]`);if(element)element.textContent=label+'：'+(aiState.packages[id]?.installed?'已安装 '+aiState.packages[id].version:'未安装');
    }
  }catch{/* Configuration remains usable even if optional Python components fail. */}
}
async function loadSavedMemory(){
  const generation=aiState.memoryGeneration;
  try{const result=await aiRequest('memory');if(generation!==aiState.memoryGeneration)return;aiState.memories=result.memories||[];aiState.memoriesLoaded=true;aiState.memoryError='';}
  catch(error){if(generation!==aiState.memoryGeneration)return;aiState.memoriesLoaded=true;aiState.memoryError=error.message;}
  const panel=document.querySelector('#ai-memory');if(panel)panel.outerHTML=renderAIMemory(aiState);
  const dealId=document.querySelector('.drawer')?.dataset.dealId;if(dealId&&document.querySelector('#ai-use-memory')?.disabled)openDeal(dealId);
}
document.addEventListener('submit',async event=>{
  if(event.target.id!=='ai-config-form')return;event.preventDefault();const form=event.target,button=form.querySelector('[type=submit]');button.disabled=true;
  try{const fd=new FormData(form);const input={...Object.fromEntries(fd),embeddingEnabled:fd.has('embeddingEnabled'),sendEmbeddingDimensions:fd.has('sendEmbeddingDimensions')};aiState.config=await aiRequest('config',input);form.querySelector('[name=apiKey]').value='';form.querySelector('[name=embeddingApiKey]').value='';aiState.message='已保存到本地服务，请测试连接';document.querySelector('#ai-settings').outerHTML=renderAISettings(aiState);toast('模型配置已保存');}
  catch(error){document.querySelector('#ai-config-message').textContent=error.message;}finally{button.disabled=false;}
});
document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-ai-action],[data-ai-read],[data-ai-analyze]');if(!button||button.disabled)return;
  const action=button.dataset.aiAction;
  if(action==='reload-config'){await checkAIStatus();return;}
  const key=action||button.dataset.aiRead||button.dataset.aiAnalyze;if(aiBusy.has(key))return;aiBusy.add(key);button.disabled=true;
  if(action==='sync'||action==='clear')aiState.memoryGeneration++;
  const message=document.querySelector(action==='test'?'#ai-config-message':button.closest('.drawer')?'#ai-analysis-message':action?'#ai-memory-message':'#ai-analysis-message');if(message)message.textContent='处理中…';
  try{
    if(action==='test'){
      const result=await aiRequest('test',{});aiState.message=result.chat&&result.embedding?'聊天模型、向量模型均连接成功':result.message;document.querySelector('#ai-config-message').textContent=aiState.message;
    }else if(action){
      let result;
      if(action==='sync')result=await aiRequest('memory/sync',{profile:local.profile,preferences:local.searchPreferences,feedback:catalog().filter(d=>local.feedback[d.id]).map(d=>({title:d.title,vote:local.feedback[d.id]}))});
      if(action==='memory')result=await aiRequest('memory');
      if(action==='clear'){
        if(!confirm('清空本机 Mem0 画像记忆？浏览器中的个人条件和标注会保留。'))return;
        result=await aiRequest('memory/clear',{});
      }
      aiState.memories=result.memories||[];aiState.memoriesLoaded=true;aiState.memoryError='';aiState.memoryMessage=action==='sync'?`已同步 ${aiState.memories.length} 条记忆；下次修改后请再次同步`:action==='clear'?'画像记忆已清空':`已保存 ${aiState.memories.length} 条记忆`;
      const panel=document.querySelector('#ai-memory');if(panel)panel.outerHTML=renderAIMemory(aiState);
      const dealId=document.querySelector('.drawer')?.dataset.dealId;if(dealId)openDeal(dealId);
    }else{
      const id=button.dataset.aiRead||button.dataset.aiAnalyze,deal=local.collectedDeals.find(d=>d.id===id);if(!deal)return;
      if(button.dataset.aiRead){const result=await aiRequest('read',{url:deal.articleUrl});Object.assign(deal,{body:result.body,bodyFetched:true,bodyEngine:result.engine||'Crawl4AI',bodyTruncated:result.truncated,bodyRetrievedAt:result.retrievedAt,description:result.body.slice(0,600)});delete deal.aiAnalysis;}
      else deal.aiAnalysis=await aiRequest('analyze',{url:deal.articleUrl,title:deal.title,body:deal.body.slice(0,20000),useMemory:document.querySelector('#ai-use-memory')?.checked===true});
      persist();if(button.dataset.aiAnalyze&&portraitState.data)await initializePortrait();if(document.querySelector('.drawer')?.dataset.dealId===id)openDeal(id);toast(button.dataset.aiRead?'正文已读取':'分析已保存，原文证据可查看');
    }
  }catch(error){if(message?.isConnected)message.textContent=error.name==='TimeoutError'?'处理超时，请重试':error.message;else toast(error.message);}
  finally{aiBusy.delete(key);if(button.isConnected)button.disabled=false;}
});
local=removeLegacyExamples(local);
if(!local.settings.realActivitiesOnlyVersion){local.settings.realActivitiesOnlyVersion=1;persist();}
render();
checkApiStatus();
persist();
initializeFeeds();
initializePortrait();
if(!['today','benefits','inbox','sources','deals','profile'].includes(state.view))checkAIStatus();
setInterval(()=>{refreshDay();if(location.protocol==='file:'||!feedState.loaded)return;const due=feedState.data?.running?1800:60000;if(Date.now()-lastFeedPoll>=due)refreshFeeds().catch(()=>{});},2000);
