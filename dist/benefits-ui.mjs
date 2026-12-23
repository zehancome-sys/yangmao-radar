import {escapeHtml as e} from './views.mjs';
import {offerMatchLabels} from './offer-match.mjs';

const sections={long:'长期开放',cycle:'周期权益',review:'待核验'};
const instructions={
  long:'原文标明长期开放或可续期，且来源近 30 天标为可用。',
  cycle:'按周期发放或重新认证，申请入口可能随时调整。',
  review:'长期开放依据不足，或来源状态需要复核。'
};
const stages={saved:'已关注',claimed:'已领取',used:'已使用',received:'已到账'};

function benefitRow(row,status){
  let href='';
  try{
    const url=new URL(row.url);
    if(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password)href=url.href;
  }catch{}
  const evidence=row.evidence?'“'+row.evidence+'”':'';
  const progress=stages[status.stage];
  return `<article class="today-row benefit-row">
    <div class="today-row-main">
      <div class="today-meta"><span class="benefit-type is-${row.bucket}">${e(row.label)}</span>
        ${row.tags.map(x=>`<span>${e(x)}</span>`).join('')}
        <span>${e(row.sourceName)}</span><span>${row.verifiedDay?'来源核验 '+e(row.verifiedDay):'核验日未知'}</span>
      </div>
      <h3><button class="inbox-title" type="button" data-inbox-open="${e(row.id)}">${e(row.title)}</button></h3>
      ${row.benefit&&row.benefit!==row.title?`<p class="benefit-summary">${e(row.benefit)}</p>`:''}
      ${evidence?`<p class="today-reason benefit-evidence">期限依据　${e(evidence)}</p>`:''}
      ${row.conditions?`<details class="benefit-conditions"><summary>申请条件</summary><p>${e(row.conditions)}</p></details>`:''}
      <div class="today-meta"><span class="today-match is-${e(row.match)}">${e(offerMatchLabels[row.match])}</span>
        ${row.missing.length?`<span>${e(row.missing.join('、'))}</span>`:''}
        ${progress?`<span class="benefit-progress">${progress}</span>`:''}
        ${row.analyzed?'<span>AI 已提取</span>':''}
      </div>
    </div>
    <div class="today-row-actions">
      ${href?`<a class="text-link" href="${e(href)}" target="_blank" rel="noopener noreferrer">原文 ↗</a>`:''}
      ${status.collected?'<button class="btn btn-secondary btn-sm" type="button" data-nav="deals">已加入活动库</button>':`<button class="btn btn-secondary btn-sm" type="button" data-inbox-collect="${e(row.id)}">加入活动库</button>`}
    </div>
  </article>`;
}

export function renderBenefits(data,{bucket,query,limit},statusFor){
  const matches=data.items.map(row=>({row,status:statusFor(row)})).filter(({row,status})=>
    !status.ignored&&(!query||[row.title,row.benefit,row.conditions,row.sourceName,...row.tags].join(' ').toLowerCase().includes(query.trim().toLowerCase())));
  const groups=Object.fromEntries(Object.keys(sections).map(key=>[key,matches.filter(({row})=>row.bucket===key)]));
  const filtered=groups[bucket];
  return `<div class="today-filter benefit-tabs" role="group" aria-label="权益类型">
    ${Object.entries(sections).map(([key,label])=>`<button class="tab ${bucket===key?'active':''}" type="button" data-benefit-tab="${key}" aria-pressed="${bucket===key}">${label} <span>${groups[key].length}</span></button>`).join('')}
    </div>
    <section class="panel today-list benefit-list" aria-label="${sections[bucket]}">
      <div class="panel-header"><h2>${sections[bucket]}</h2><span class="small muted">${instructions[bucket]}</span></div>
      ${filtered.length?filtered.slice(0,limit).map(({row,status})=>benefitRow(row,status)).join(''):`<div class="empty-state"><p>${query?'当前分类没有匹配的权益。':'暂无此类权益。'}</p><button class="btn btn-secondary" type="button" ${query?'data-action="clear-benefit-search"':'data-nav="inbox"'}>${query?'清除搜索':'查看信息库'}</button></div>`}
      ${filtered.length>limit?`<div class="benefit-more"><button class="btn btn-secondary" type="button" data-action="benefits-more">查看更多（剩余 ${filtered.length-limit} 条）</button></div>`:''}
    </section>`;
}
