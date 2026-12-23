import {escapeHtml as e} from './views.mjs';

const safeLink=value=>{try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password?u.href:'#';}catch{return '#';}};
const labels={benefits:'权益',conditions:'参与条件',deadlines:'期限',costsAndLimits:'费用与限制',steps:'步骤'};
export function formatBeijingTime(value) {
  if(value===undefined||value===null||value==='')return '未知';
  let input=value instanceof Date?value:String(value).trim();
  if(typeof input==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(input))return input+'（仅日期）';
  // Publication times without an explicit zone follow the app's Beijing policy.
  if(typeof input==='string'&&/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(input))input=input.replace(' ','T')+'+08:00';
  const date=input instanceof Date?input:new Date(input);
  if(!Number.isFinite(+date))return String(value);
  const parts=Object.fromEntries(new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(date).map(part=>[part.type,part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}（北京时间）`;
}
export function renderSubscriptionReport(report) {
  const route=({direct:'直连',proxy:'代理',auto:'默认网络'})[report.networkMode]||'默认网络';
  const outcome=report.status==='running'?'正在读取…':['pending','queued'].includes(report.status)?'等待更新':report.status==='skipped'?'已跳过':report.status==='ok'?`收到 ${Number(report.itemCount)||0} 条，新增 ${Number(report.added)||0} 条，更新 ${Number(report.changed)||0} 条，跳过 ${Number(report.skipped)||0} 条`:report.status==='attention'?'需要检查：页面已读取，但未识别到活动，不能据此判断官网没有优惠':'失败：'+e(report.message);
  const adapter=({'abc-public-html':'农行全行活动列表','icbc-public-api':'工行官网公开活动数据','icbc-public-api-windows':'工行官网公开活动数据（Windows网络）','icbc-public-html':'工行官网活动页面'})[report.adapter];
  return `<p class="small">${e(report.name)}（${route}）：${outcome}${adapter?' · '+e(adapter):''}${report.warnings?.length?' · '+e(report.warnings.join('；')):''}${report.sourceUrl?` · <a href="${e(safeLink(report.sourceUrl))}" target="_blank" rel="noopener noreferrer">打开官网</a>`:''}</p>`;
}
export function renderSubscriptionItem(item,index,{collected=false,ignored=false,extracting=false,message='',error=false,modelError=false}={}) {
  const status=item.extractionStatus==='complete'?(item.aiAnalysis?.entities?.length?'已提取条款':'未找到可定位的条款'):item.extractionStatus==='error'?'提取失败':'待提取条款';
  return `<article class="subscription-item" data-sub-item="${e(item.id||String(index))}" aria-busy="${extracting}"><h2><a href="${e(safeLink(item.url))}" target="_blank" rel="noopener noreferrer">${e(item.title)}</a></h2>
    <p class="small muted">${e(item.sourceName)} · 发布：${e(item.publishedAt?formatBeijingTime(item.publishedAt):'未知（不作为今日新活动的依据）')} · ${e(status)}</p>
    <p class="drawer-note">提取结果以文章为单位；汇总文章中的不同活动需分别核验。</p>
    <details><summary>查看正文 / 订阅摘要</summary><pre class="subscription-text">${e(item.body||'仅有标题，提取时将尝试读取原文')}</pre></details>
    ${Object.entries(labels).map(([key,label])=>item.structured?.[key]?.length?`<details><summary>${label}（${item.structured[key].length}）</summary><ul>${item.structured[key].map(x=>`<li>${e(x.quote)}</li>`).join('')}</ul></details>`:'').join('')}
    <div class="check-group section-gap"><button type="button" class="btn btn-secondary btn-sm" data-sub-extract="${e(item.id||String(index))}" ${extracting?'disabled':''}>${extracting?'正在读取原文并提取…':item.extractionStatus==='complete'?'重新提取（调用模型）':'AI 提取条款（调用模型）'}</button><button type="button" class="btn btn-secondary btn-sm" data-sub-collect="${e(item.id||String(index))}" ${collected?'disabled':''}>${collected?'已收录到活动库':ignored?'重新收录到活动库':'加入活动库'}</button><button type="button" class="btn btn-ghost btn-sm" data-sub-json="${e(item.id||String(index))}">导出文章</button>${collected?'<a class="text-link" href="#deals">查看活动库</a>':''}</div>
    ${ignored?'<p class="small muted">已标记为不想要，未计入活动库数量；可重新收录。</p>':''}
    <p class="subscription-action-status small ${(error||(!message&&item.extractionError))?'subscription-action-error':''}" data-sub-item-message role="status" aria-live="polite">${e(message||item.extractionError||'')}${(modelError||(!message&&item.extractionError))?' <a class="text-link" href="#settings">检查模型设置</a>':''}</p>
  </article>`;
}
