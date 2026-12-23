/** HTML-only secondary views. All persisted/user-provided values are escaped. */
import {normalizePlatformAccounts} from './profile.mjs';
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

const e = escapeHtml;
const checked = value => value ? ' checked' : '';
const selected = (a, b) => String(a ?? 'unknown') === String(b) ? ' selected' : '';
const yesNo = value => [['unknown', '暂不确定'], ['yes', '是'], ['no', '否']]
  .map(([key, label]) => `<option value="${key}"${selected(value, key)}>${label}</option>`).join('');
const safeHref = value => {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) ? e(url.href) : '#'; }
  catch { return '#'; }
};
const icon = name => {
  const paths = {
    shield: '<path d="M12 3 4 6v5c0 5 8 10 8 10s8-5 8-10V6l-8-3Z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a17 17 0 0 1 0 18 17 17 0 0 1 0-18Z"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    bookmark: '<path d="M6 4h12v17l-6-4-6 4V4Z"/>',
    download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
  };
  return `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.globe}</svg>`;
};
const checkbox = (name, value, label, values = []) => `<label class="choice-card"><input type="checkbox" name="${e(name)}" value="${e(value)}"${checked(values.includes(value))}><span>${e(label)}</span></label>`;

export function renderPlatformAccount(account){
  const r=normalizePlatformAccounts([account])[0];if(!r)return '';
  const field=key=>`account_${r.id}_${key}`;
  return `<section class="panel section-gap" data-platform-row="${e(r.id)}"><div class="panel-header"><h3>平台账号</h3><button type="button" class="btn btn-ghost btn-sm" data-remove-account="${e(r.id)}">移除</button></div><input type="hidden" name="account_id" value="${e(r.id)}"><div class="form-grid"><label class="field"><span class="field-label">平台名称</span><input class="input" name="${field('platform')}" maxlength="80" value="${e(r.platform)}" placeholder="例如：ChatGPT、支付宝、京东"></label><label class="field"><span class="field-label">当前会员状态</span><select class="select" name="${field('membershipStatus')}">${[['unknown','暂不确定'],['active','当前有会员'],['inactive','当前无会员']].map(([k,l])=>`<option value="${k}"${selected(r.membershipStatus,k)}>${l}</option>`).join('')}</select></label>${[['everSubscribed','是否曾订阅过会员']].map(([key,label])=>`<label class="field"><span class="field-label">${label}</span><select class="select" name="${field(key)}">${yesNo(r[key])}</select></label>`).join('')}<label class="field"><span class="field-label">已有会员名称</span><input class="input" name="${field('membershipName')}" maxlength="100" value="${e(r.membershipName)}" placeholder="例如：Plus、Pro，未知可留空"></label><label class="field"><span class="field-label">会员到期日</span><input class="input" type="date" name="${field('expiresAt')}" value="${e(r.expiresAt)}"></label></div></section>`;
}

export function renderProfile(profile = {}, bankLabels = {}, searchPreferences = {}) {
  const banks = ['icbc', 'cmb', 'abc', 'rcb'];
  const labels = {icbc: '工商银行', cmb: '招商银行', abc: '农业银行', rcb: '农商银行', ...bankLabels};
  return `
    <form id="profile-form">
      <section class="panel section-gap">
        <div class="panel-header"><h2>地区与银行</h2></div>
        <div class="form-grid">
          <div class="field"><span class="field-label">关注地区</span><div class="check-group">${['南京', '扬州', '江苏'].map(city => checkbox('regions', city, city === '江苏' ? '江苏省内' : city, profile.regions || [])).join('')}</div><span class="muted">关注地区不等于实际定位。</span></div>
          <label class="field"><span class="field-label">当前所在地</span><input class="input" name="currentCity" list="profile-cities" maxlength="60" value="${e(profile.currentCity&&profile.currentCity!=='unknown'?profile.currentCity:'')}" placeholder="不确定可留空"><datalist id="profile-cities"><option value="南京"><option value="扬州"></datalist><span class="muted">当前所在地仅在今天用于匹配。</span></label>
          <div class="field field-wide"><span class="field-label">持有的银行卡</span><div class="check-group">${banks.map(bank => checkbox('banks', bank, labels[bank], profile.banks || [])).join('')}</div></div>
          ${banks.map(bank => `<label class="field"><span class="field-label">${e(labels[bank])} · 卡片类型</span><select class="select" name="cardType_${bank}">${[['unknown', '暂不确定'], ['debit', '借记卡'], ['credit', '信用卡'], ['both', '借记卡与信用卡都有'], ['none', '没有该行银行卡']].map(([key, label]) => `<option value="${key}"${selected(profile.cardTypes?.[bank], key)}>${label}</option>`).join('')}</select></label>`).join('')}
          <label class="field field-wide"><span class="field-label">农商行具体名称 <span class="muted">选填</span></span><input class="input" name="rcbName" value="${e(profile.rcbName)}" maxlength="60" placeholder="银行全称"><span class="muted">不同农商行的活动不通用。</span></label>
        </div>
      </section>
      <section class="panel section-gap">
        <div class="panel-header"><h2>支付与身份</h2></div>
        <div class="form-grid">
          <div class="field field-wide"><span class="field-label">可用的支付 App</span><div class="check-group">${['微信', '支付宝', '云闪付'].map(app => checkbox('paymentApps', app, app, profile.paymentApps || [])).join('')}</div><span class="muted">全空视为未知；开始选择后请勾选全部可用 App。</span></div>
          <label class="field"><span class="field-label">目前是否在读学生</span><select class="select" name="student">${yesNo(profile.student)}</select></label>
          <label class="field"><span class="field-label">是否具备开发者身份或认证</span><select class="select" name="developer">${yesNo(profile.developer)}</select></label>
          <label class="field"><span class="field-label">是否有可使用的学校邮箱</span><select class="select" name="schoolEmail">${yesNo(profile.schoolEmail)}</select></label>
          <label class="field"><span class="field-label">是否可完成在读身份认证</span><select class="select" name="educationVerification">${yesNo(profile.educationVerification)}</select></label>
          <label class="field field-wide"><span class="field-label">学校名称（选填）</span><input class="input" name="schoolName" maxlength="100" value="${e(profile.schoolName||'')}" placeholder="仅在指定学校优惠需要时填写"></label>
        </div>
      </section>
      <section class="panel section-gap"><div class="panel-header"><h2>账号与会员</h2><button type="button" class="btn btn-secondary" data-action="add-platform-account">添加平台</button></div><div class="panel-body"><p class="drawer-note">新客、首绑、首付会按具体活动追问，不作为平台通用资格。最多15个平台。</p><div id="platform-accounts">${normalizePlatformAccounts(profile.platformAccounts).map(renderPlatformAccount).join('')}</div></div></section>
      <section class="panel section-gap"><div class="panel-header"><h2>常用消费场景</h2></div><div class="form-grid"><div class="field field-wide"><span class="field-label">经常使用的场景</span><div class="check-group">${['外卖','商超','餐饮','出行','加油','网购','话费','AI与软件'].map(scene=>checkbox('consumptionScenes',scene,scene,profile.consumptionScenes||[])).join('')}</div></div><label class="field field-wide"><span class="field-label">近期原本计划的消费（选填）</span><textarea class="textarea" name="plannedPurchases" maxlength="500" rows="3" placeholder="例如：每周点外卖两次；下月准备续费某软件。">${e(profile.plannedPurchases||'')}</textarea></label></div></section>
      <section class="panel section-gap">
        <div class="panel-header"><h2>参与偏好</h2></div>
        <div class="form-grid">
          <div class="field field-wide"><span class="field-label">感兴趣的活动</span><div class="check-group">${[['bank', '银行支付'], ['cash', '现金红包'], ['ai', 'AI 与软件'], ['life', '生活优惠']].map(([key, label]) => checkbox('interests', key, label, profile.interests || [])).join('')}</div></div>
          <label class="field"><span class="field-label">想要的内容</span><textarea class="textarea" name="preferredContent" maxlength="1000" rows="3" placeholder="例如：免费会员、支付立减、AI">${e(searchPreferences.wanted||'')}</textarea></label>
          <label class="field"><span class="field-label">排除的内容</span><textarea class="textarea" name="excludedContent" maxlength="1000" rows="3" placeholder="例如：看广告">${e(searchPreferences.excluded||'')}</textarea></label>
          <label class="field"><span class="field-label">是否接受额外付费</span><select class="select" name="allowPaid">${yesNo(profile.allowPaid)}</select></label>
          <label class="field"><span class="field-label">是否接受绑定支付方式</span><select class="select" name="allowBinding">${yesNo(profile.allowBinding)}</select></label>
          <label class="field"><span class="field-label">是否接受自动续费</span><select class="select" name="allowAutoRenew">${yesNo(profile.allowAutoRenew)}</select></label>
          <label class="field"><span class="field-label">单项活动额外付费上限（元，选填）</span><input class="input" type="number" name="maxExtraSpend" min="0" max="1000000" step="0.01" value="${profile.maxExtraSpend===null||profile.maxExtraSpend===undefined?'':e(profile.maxExtraSpend)}" placeholder="留空表示未设置"></label>
          <label class="field"><span class="field-label">单个活动愿意投入的时间</span><select class="select" name="maxMinutes">${[5, 15, 30, 60].map(minutes => `<option value="${minutes}"${selected(profile.maxMinutes || 15, minutes)}>${minutes} 分钟以内</option>`).join('')}</select></label>
          <div class="field"><span class="field-label">内容偏好</span><button class="btn btn-secondary" type="button" data-nav="preferences">编辑想要与排除的内容</button></div>
        </div>
      </section>
      <section class="panel section-gap">
        <div class="panel-header"><h2>补充说明</h2><span class="badge badge-neutral">选填</span></div>
        <div class="form-grid"><label class="field field-wide"><span class="field-label">自由填写</span><textarea class="textarea" name="additionalConditions" maxlength="2000" rows="6" placeholder="例如：本科在读，有学校邮箱；某平台从未订阅过会员；主要消费是外卖和商超；不接受自动续费。">${e(profile.additionalConditions||'')}</textarea><span class="muted small">补充原话会保留；可在画像概览中交给 AI 整理后逐条确认。</span></label><div class="field field-wide"><button class="btn btn-primary" type="submit">保存个人条件</button></div></div>
      </section>
      <div class="form-actions"><button class="btn btn-primary" type="submit">保存并重新匹配</button></div>
    </form>`;
}

export function renderSources(sources = [], deletedSources = [], state = {}) {
  const enabled=sources.filter(source=>source.enabled).length;
  const editing=state.editing==='new'?{name:'',url:'',enabled:true,networkMode:'auto',articleHosts:[]}:sources.find(row=>row.id===state.editing);
  return `<section class="panel collection-sources">
    <div class="panel-header"><h2>我的来源 <span class="muted">${sources.length}</span></h2><div class="inbox-actions"><button class="btn btn-secondary" data-action="collect-enabled" ${state.data?.running||!enabled?'disabled':''}>更新全部</button><button class="btn btn-primary" data-action="new-source">添加来源</button></div></div>
    ${editing?`<form id="source-form" class="form-grid collection-source-form"><input type="hidden" name="sourceId" value="${e(editing.id||'')}">
      <h3 class="field-wide">${editing.id?'编辑来源':'添加来源'}</h3>
      <label class="field"><span class="field-label">来源名称</span><input class="input" name="sourceName" value="${e(editing.name)}" maxlength="80" required></label>
      <label class="field"><span class="field-label">采集方式</span><select class="select" name="sourceChannel"><option value="网页" ${editing.kind!=='rss'?'selected':''}>网页</option><option value="RSS" ${editing.kind==='rss'?'selected':''}>RSS</option></select></label>
      <label class="field field-wide"><span class="field-label">网站或 RSS 地址</span><input class="input" type="url" name="sourceUrl" value="${e(editing.url)}" placeholder="https://" required></label>
      <label class="field-wide check-label"><input type="checkbox" name="enabled" ${checked(editing.enabled)}> 启用采集</label>
      <details class="field-wide collection-source-advanced"><summary>网络与文章范围</summary><div class="form-grid">
        <label class="field"><span class="field-label">网络方式</span><select class="select" name="networkMode">${[['auto','使用默认网络'],['direct','直连'],['proxy','代理']].map(([key,label])=>`<option value="${key}" ${selected(editing.networkMode||'auto',key)}>${label}</option>`).join('')}</select></label>
        <label class="field"><span class="field-label">额外文章域名（选填）</span><input class="input" name="articleHosts" value="${e((editing.articleHosts||[]).join(', '))}" placeholder="mp.weixin.qq.com"><span class="small muted">最多 5 个，用逗号分隔。</span></label>
        <label class="field-wide check-label"><input type="checkbox" name="restrictArticleHosts" ${checked(editing.restrictArticleHosts)}> 仅采集所填域名下的文章</label>
      </div></details>
      <div class="field-wide form-actions"><button class="btn btn-primary" type="submit">保存来源</button><button class="btn btn-ghost" type="button" data-action="cancel-source">取消</button></div>
    </form>`:''}
    ${sources.length?`<div class="table-wrap"><table class="data-table source-table"><thead><tr><th>启用</th><th>信息来源</th><th>采集方式</th><th>最近结果</th><th>操作</th></tr></thead><tbody>${sources.map(source=>`<tr><td><label class="source-switch"><input type="checkbox" data-source-toggle="${e(source.id)}" aria-label="${source.enabled?'暂停':'启用'}${e(source.name)}" ${checked(source.enabled)}></label></td><td><a class="source-title" href="${safeHref(source.url)}" target="_blank" rel="noopener noreferrer">${e(source.name)}</a><div class="muted source-description">${e(source.url)}</div></td><td>${source.kind==='rss'?'RSS':'网页'}</td><td><span class="badge ${source.lastError?'badge-warning':'badge-neutral'}">${e(source.lastError?'采集失败':source.lastCollectedAt?`${source.lastItemCount??0} 条`:'尚未更新')}</span>${source.lastError?`<details class="small source-error"><summary>查看原因</summary><p>${e(source.lastError)}</p></details>`:''}</td><td><div class="source-row-actions"><button class="btn btn-secondary btn-sm" data-collect-source="${e(source.id)}" ${state.data?.running?'disabled':''}>更新</button><button class="btn btn-ghost btn-sm" data-edit-source="${e(source.id)}">编辑</button><button class="btn btn-ghost btn-sm source-delete" data-delete-source="${e(source.id)}" aria-label="删除${e(source.name)}">删除</button></div></td></tr>`).join('')}</tbody></table></div>`:'<div class="empty-state"><p>添加网站或 RSS，开始收集每日更新。</p></div>'}
    </section>
    ${deletedSources.length?`<details class="panel section-gap deleted-sources"><summary>已删除来源（${deletedSources.length}）</summary>${deletedSources.map(({source})=>`<div class="source-trash-row"><span>${e(source.name)}</span><button class="btn btn-secondary btn-sm" data-restore-source="${e(source.id)}" aria-label="恢复${e(source.name)}">恢复</button></div>`).join('')}</details>`:''}`;
}

export function renderSearch(settings = {}, sources = []) {
  const enabled=sources.filter(s=>s.enabled),provider=settings.provider==='bocha'?'bocha':'local';
  return `<section class="panel section-gap"><div class="panel-header"><h2>${provider==='local'?'检索本地情报':'博查补充搜索'}</h2><span class="badge badge-neutral">${provider==='local'?'本地缓存':'按次计费'}</span></div><form id="search-form" class="form-grid">
    <label class="field"><span class="field-label">检索来源</span><select class="select" name="provider"><option value="local"${selected(provider,'local')}>本地缓存（免费检索）</option><option value="bocha"${selected(provider,'bocha')}>博查补充搜索</option></select></label>
    <label class="field"><span class="field-label">网站范围</span><select class="select" name="sourceId"><option value="all">全部启用网站（${enabled.length}）</option>${enabled.map(s=>`<option value="${e(s.id)}"${selected(settings.sourceId,s.id)}>${e(s.name)}</option>`).join('')}</select></label>
    <div class="field"><span class="field-label">发布时间</span><span class="chip">最近30天 · 日期不明待核验</span><input type="hidden" name="timeRange" value="month"></div>
    ${provider==='bocha'?`<label class="field"><span class="field-label">检索方式</span><select class="select" name="searchMode"><option value="combined"${selected(settings.searchMode||'combined','combined')}>合并检索（1次博查）</option><option value="per-site"${selected(settings.searchMode,'per-site')}>逐站检索（每站1次，最多6站）</option></select></label>`:''}
    <label class="field field-wide"><span class="field-label">搜索内容</span><input class="input search-query" name="query" placeholder="免费会员、支付立减、AI" value="${e(settings.query||'')}" maxlength="200" required></label>
    <div class="field field-wide"><div class="form-actions"><button class="btn btn-primary" type="submit" ${enabled.length?'':'disabled'}>${icon('search')} 搜索情报</button>${provider==='local'?`<button class="btn btn-secondary" type="button" data-action="refresh-local" ${enabled.length?'':'disabled'}>更新网站列表</button>`:''}<button class="btn btn-ghost" type="button" data-nav="sources">网站库</button></div>
    <label class="drawer-note"><input type="checkbox" name="aiFilter" ${settings.aiFilter!==false?'checked':''}> ${provider==='local'?'仅对命中且未处理的条目用 AI 筛选，复用已有结果':'搜索后用 AI 筛选（发送标题、摘要和内容偏好）'}</label>
    <p class="drawer-note">${provider==='local'?'检索标题、摘要及已缓存正文。更新列表不调用模型；筛选时每次最多补读4篇正文。逗号分开多个方向。':'仅查网站库近30天内容，每次最多20条候选。空结果不代表站内没有活动；未被博查收录的内容需直接采集网站。'}</p>${enabled.length?'':'<p class="drawer-note">请先添加并启用网站。</p>'}</div></form></section>
    <section id="search-preview" class="panel section-gap" aria-live="polite"><div class="empty-state"><p>${provider==='local'?'先更新网站列表，再搜索本地缓存。':'输入关键词，在网站库中查找活动信息'}</p></div></section>`;
}

export function renderRecords(records = [], deals = []) {
  if (!records.length) return `<section class="panel"><div class="empty-state"><div class="empty-icon">${icon('bookmark')}</div><p class="muted">暂无参与记录</p><button type="button" class="btn btn-primary" data-nav="deals">浏览活动库</button></div></section>`;
  const stageLabels = {saved: '已关注', claimed: '已领取', used: '已使用', received: '已到账'};
  return `<section class="panel section-gap"><div class="panel-header"><h2>参与记录</h2><span class="badge badge-neutral">${records.length} 条</span></div><div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">活动</th><th scope="col">进度</th><th scope="col">最近更新</th><th scope="col">操作</th></tr></thead><tbody>${records.map(record => {
    const deal = deals.find(item => item.id === record.dealId);
    let dateLabel = '刚刚';
    if (record.updatedAt) { const date = new Date(record.updatedAt); dateLabel = Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleDateString('zh-CN', {timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit'}); }
    return `<tr><td><div class="source-title">${e(deal?.title || '未找到的活动')}</div><span class="muted">${e(deal?.benefitLabel || '权益待分析')}</span></td><td><select class="select record-stage" data-record-stage="${e(record.dealId)}" aria-label="${e(deal?.title || '活动')}的参与进度">${Object.entries(stageLabels).map(([key, label]) => `<option value="${key}"${selected(record.stage || 'saved', key)}>${label}</option>`).join('')}</select></td><td>${e(dateLabel)}</td><td><button class="btn btn-ghost" type="button" data-remove-record="${e(record.dealId)}">移除</button></td></tr>`;
  }).join('')}</tbody></table></div></section>`;
}

export function renderSettings(settings = {}) {
  const provider = settings.provider === 'bocha' ? 'bocha' : 'local';
  return `
    <section class="panel section-gap">
      <div class="panel-header"><h2>搜索 API</h2><span class="badge badge-warning" data-connection-status>未连接</span></div>
      <div class="form-grid"><label class="field"><span class="field-label">默认搜索服务</span><select class="select" id="search-provider" name="provider"><option value="local"${selected(provider, 'local')}>本地缓存（免费检索）</option><option value="bocha"${selected(provider, 'bocha')}>博查 Web Search</option></select></label><div class="field"><span class="field-label">API Key</span><p class="muted">由服务端配置，不保存在浏览器。</p></div></div>
      <p class="muted source-footnote"><a href="https://docs.bocha.cn/api/web-search" target="_blank" rel="noopener noreferrer">博查文档</a> · <a href="https://cloud.tencent.com/document/product/1806/130615" target="_blank" rel="noopener noreferrer">腾讯云文档</a></p>
    </section>
    <section class="panel section-gap">
      <div class="panel-header"><h2>本地数据</h2><span class="muted">保存在当前浏览器</span></div>
      <div class="form-actions"><button class="btn btn-secondary" type="button" data-action="export-data">${icon('download')} 导出数据</button><button class="btn btn-ghost" type="button" data-action="reset-data">重置数据</button></div>
    </section>`;
}
