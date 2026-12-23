import {escapeHtml as e} from './views.mjs';
import {dailyPicks,rankToday} from './preferences.mjs';
import {offerMatchLabels} from './offer-match.mjs';

const topics={all:'全部',payments:'银行与支付',memberships:'会员与身份权益',preferences:'AI 与其他偏好'};

function originalHref(value) {
  try {
    const url=new URL(value);
    return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?e(url.href):'#';
  } catch { return '#'; }
}

function todayRow(row, status, day, featured) {
  const date = row.publishedDay===day ? '今天发布' : `发布 ${row.publishedDay}`;
  const deadline = row.deadline===day ? '今天截止' : row.deadline ? `截至 ${row.deadline}` : '截止未确认';
  const label = row.match==='eligible' ? '已知条件符合 · 规则待核验' : offerMatchLabels[row.match];
  return `<article class="today-row">
    <div class="today-row-main">
      <div class="today-meta"><span>${e(row.sourceName)}</span><span>${e(date)}</span>${deadline?`<span class="${row.deadline===day?'today-deadline':''}">${e(deadline)}</span>`:''}</div>
      <h3><button type="button" class="inbox-title" data-inbox-open="${e(row.id)}">${e(row.title)}</button></h3>
      <p class="today-reason">${e(row.reasons.join(' · '))}</p>
      <div class="today-meta"><span class="today-match is-${e(row.match)}">${e(label)}</span><span>${row.analyzed?'AI 已提取':'本地规则'}</span>${row.missing.length?`<span>${e(row.missing.join('；'))}</span>`:''}</div>
    </div>
    <div class="today-row-actions">
      ${row.match==='needs_info'&&featured?`<button type="button" class="text-link" data-nav="profile">查看待确认条件</button>`:''}
      <a class="text-link" href="${originalHref(row.url)}" target="_blank" rel="noopener noreferrer">原文</a>
      <button type="button" class="btn btn-secondary btn-sm" data-inbox-collect="${e(row.id)}" ${status.collected?'disabled':''}>${status.collected?'已加入':'加入活动库'}</button>
    </div>
  </article>`;
}

export function renderTodayResults(data, topic, statusFor, limit) {
  const all=data.recent.filter(row=>row.publishedDay&&row.publishedDay>=data.window.startDate&&row.publishedDay<=data.window.endDate&&!statusFor(row).ignored).sort(rankToday);
  const main=dailyPicks(all,data.limit);
  const rows=topic==='all'?all:all.filter(row=>row.topic===topic);
  const picks=topic==='all'?main:dailyPicks(rows,data.limit);
  const selected=new Set(picks.map(r=>r.id));
  const remaining=rows.filter(r=>!selected.has(r.id));
  const show=row=>todayRow(row,statusFor(row),data.day,main.includes(row));
  const tabs=Object.entries(topics).filter(([key])=>key!=='preferences'||topic===key||all.some(row=>row.topic===key));
  return `<div class="today-filter" aria-label="推荐方向" role="group">${tabs.map(([key,label])=>`<button type="button" class="tab ${topic===key?'active':''}" data-today-topic="${key}" aria-pressed="${topic===key}">${label}</button>`).join('')}</div>
    <section class="panel today-list" aria-label="今日精选"><div class="panel-header"><h2>今日精选</h2><span class="small muted">近 ${data.window.days} 天发布 · ${picks.length} 条</span></div>
      ${picks.length?picks.map(show).join(''):`<div class="empty-state"><p>${data.activeSources?'近 15 天暂无符合条件的精选。':'暂无启用的来源。添加网站或 RSS 后可更新。'}</p><button type="button" class="btn btn-secondary" data-nav="${data.activeSources?'inbox':'sources'}">${data.activeSources?'查看信息库':'管理来源'}</button></div>`}
      ${topic==='all'&&data.screening?`<details class="today-breakdown"><summary>为什么是这 ${picks.length} 条？</summary>
      <p>近 ${data.window.days} 天发布且通过状态检查 ${data.screening.considered} 条，命中排除偏好 ${data.screening.excluded} 条，未匹配关注主题 ${data.screening.topic} 条。通过画像和反馈筛选后剩 ${all.length} 条，最多精选 ${data.limit} 条。</p>
      <button type="button" class="text-link" data-nav="benefits">查看长期有效权益</button></details>`:''}
    </section>
    ${remaining.length?`<details class="panel today-review"><summary>更多候选 <span class="small muted">${remaining.length} 条 · 按相关性排序</span></summary>${remaining.slice(0,limit).map(show).join('')}${remaining.length>limit?'<div class="panel-body"><button type="button" class="btn btn-secondary" data-action="today-more">查看更多</button></div>':''}</details>`:''}`;
}
