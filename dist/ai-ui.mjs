import {escapeHtml as e} from './views.mjs';
import {evaluateDeal} from './matching.mjs';

export function aiAssessment(analysis,profile,today){
  const requirements=[],unknown=[];let deadline=null;
  for(const entity of analysis?.entities||[]){
    const a=entity.attributes||{},label=entity.quote;
    if(entity.kind==='deadline'&&/^\d{4}-\d{2}-\d{2}$/.test(a.date||''))deadline=a.date;
    if(entity.kind!=='condition')continue;
    const add=(field,value,op='eq',extra={})=>requirements.push({field,value,op,label,...extra});
    if(['student','developer','schoolEmail','educationVerification','allowPaid','allowBinding','allowAutoRenew'].includes(a.field)&&['yes','no'].includes(a.value))add(a.field,a.value);
    else if(a.field==='currentCity'&&['南京','扬州'].includes(a.value))add('currentCity',a.value);
    else if(a.field==='bank'&&['icbc','cmb','abc','rcb'].includes(a.value)){
      if(a.value==='rcb'&&!a.bankName){unknown.push(label);continue;}
      add('bank',a.value,'includes',a.value==='rcb'?{bankName:a.bankName}:{});
      if(['debit','credit'].includes(a.cardType))add('cardType',a.cardType,'eq',{bank:a.value});
    }
    else if(a.field==='cardType'&&['icbc','cmb','abc','rcb'].includes(a.bank)&&['debit','credit'].includes(a.value))add('cardType',a.value,'eq',{bank:a.bank});
    else if(a.field==='paymentApp'&&['wechat','alipay','unionpay'].includes(a.value))add('paymentApp',({wechat:'微信',alipay:'支付宝',unionpay:'云闪付'})[a.value],'includes');
    else if(['platformNewUser','firstBinding','firstPayment','everSubscribed'].includes(a.field)&&typeof a.platform==='string'&&['yes','no'].includes(a.value))add(a.field,a.value,'eq',{platform:a.platform});
    else if(a.field==='membershipStatus'&&typeof a.platform==='string'&&['active','inactive'].includes(a.value))add(a.field,a.value,'eq',{platform:a.platform});
    else unknown.push(label);
  }
  const result=evaluateDeal({requirements,deadline,rulesVerified:true,quota:'unknown'},profile,today);
  if(unknown.length)result.missing.push(...unknown.map(s=>'需人工确认：'+s));
  result.label=result.status==='expired'?'原文所列日期已过':result.blocked.length?'已知条件不匹配':result.missing.length?'还需确认个人条件':requirements.length?'已知条件匹配，规则待核验':'未提取到可判断的参与条件';
  result.complete=false;
  return result;
}

export function renderAISettings(state={}){
  if(state.configLoaded===false)return '<section class="panel section-gap" id="ai-settings"><div class="panel-header"><h2>AI 组件</h2><span class="badge badge-neutral">读取配置中</span></div><p class="panel-body" role="status">正在读取本机已保存的模型配置…</p></section>';
  if(state.configError)return `<section class="panel section-gap" id="ai-settings"><div class="panel-header"><h2>AI 组件</h2><span class="badge badge-warning">配置读取失败</span></div><div class="panel-body"><p role="status">${e(state.configError)}</p><button class="btn btn-secondary" data-ai-action="reload-config">重新读取配置</button></div></section>`;

  const c=state.config||{baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen-plus',embeddingModel:'text-embedding-v3',embeddingDimensions:1024};
  return `<section class="panel section-gap" id="ai-settings"><div class="panel-header"><h2>AI 组件</h2><span class="badge badge-${c.configured?'success':'warning'}">${c.configured?'已保存配置 · 尚需测试':'待配置模型'}</span></div><div class="panel-body"><div class="chip-group">${[['crawl4ai','Crawl4AI'],['langextract','LangExtract'],['mem0ai','Mem0']].map(([id,label])=>`<span class="chip" data-ai-package="${id}">${label}：${state.packages?.[id]?.installed?'已安装 '+e(state.packages[id].version):'待检测'}</span>`).join('')}</div><p class="drawer-note">支持官方服务和第三方 OpenAI 兼容接口。正文发给聊天服务；同步画像发给向量服务。密钥仅保存在本地服务。</p></div><form id="ai-config-form" class="form-grid"><label class="field field-wide"><span class="field-label">聊天 API 地址（Base URL）</span><input class="input" name="baseUrl" value="${e(c.baseUrl)}" placeholder="https://你的服务地址/v1" required><span class="muted small">填写服务商提供的 Base URL，不带 /chat/completions。</span></label><label class="field field-wide"><span class="field-label">聊天 API Key${c.configured?'（地址不变时留空保留）':''}</span><input class="input" type="password" name="apiKey" autocomplete="new-password" placeholder="${c.configured?'密钥已保存，刷新后隐藏；留空可继续使用':'填写该服务商的 API Key'}" ${c.configured?'':'required'}><span class="small muted">${c.configured?'聊天密钥已保存 · 为保护密钥不回显，无需重新填写':'聊天密钥尚未保存'}</span></label><label class="field field-wide"><span class="field-label">聊天模型名称</span><input class="input" name="model" value="${e(c.model)}" required><span class="muted small">使用服务商提供的模型标识，支持 Chat Completions 和 JSON 输出。</span></label><div class="field field-wide"><label><input type="checkbox" name="embeddingEnabled" ${c.embeddingEnabled!==false?'checked':''}> 启用画像记忆（需要向量接口）</label></div><details class="field field-wide"><summary>向量接口配置</summary><div class="form-grid"><label class="field field-wide"><span class="field-label">向量 API 地址（留空使用聊天地址）</span><input class="input" name="embeddingBaseUrl" value="${e(c.embeddingBaseUrl||'')}" placeholder="https://向量服务地址/v1"></label><label class="field field-wide"><span class="field-label">向量 API Key（同一地址可留空共用）</span><input class="input" type="password" name="embeddingApiKey" autocomplete="new-password" placeholder="${c.embeddingKeyConfigured?'已保存，地址不变时留空保留':'不同服务请填写对应密钥'}"><span class="small muted">${c.embeddingKeyConfigured?'向量密钥已保存 · 刷新后不回显':!c.embeddingBaseUrl||c.embeddingBaseUrl===c.baseUrl?'同一地址可使用已保存的聊天密钥':'尚未保存向量密钥'}</span></label><label class="field"><span class="field-label">向量模型</span><input class="input" name="embeddingModel" value="${e(c.embeddingModel)}"></label><label class="field"><span class="field-label">实际向量维度</span><input class="input" name="embeddingDimensions" type="number" value="${e(c.embeddingDimensions)}"></label><label class="field field-wide"><span><input type="checkbox" name="sendEmbeddingDimensions" ${c.sendEmbeddingDimensions!==false?'checked':''}> 向接口发送 dimensions 参数</span><span class="muted small">接口不支持该参数时取消勾选，实际维度仍须与模型一致。</span></label></div></details><div class="field field-wide"><div class="check-group"><button class="btn btn-primary" type="submit">保存模型配置</button><button class="btn btn-secondary" type="button" data-ai-action="test">测试连接</button></div><p class="drawer-note" id="ai-config-message" role="status">${e(state.message||'保存不会调用模型。测试使用已保存配置，可能产生接口费用；关闭画像记忆后只测试聊天。')}</p></div></form></section>`;
}

export function renderAIMemory(state={}){
  if(state.offline)return `<section class="panel section-gap" id="ai-memory"><div class="panel-header"><h2>个人画像记忆</h2><span class="badge badge-neutral">离线预览</span></div><div class="panel-body"><p class="drawer-note" role="status">此页面无法连接本机记忆库，请启动本地服务后打开工作台查看。</p><a class="btn btn-primary" href="http://127.0.0.1:4318/#profile" target="_blank" rel="noopener noreferrer">打开本地工作台</a></div></section>`;
  const labels={confirmed:'本人填写',preference:'明确偏好',feedback:'条目标注',supplement:'补充条件'};
  let destination='已配置的向量服务';try{destination=new URL(state.config?.embeddingBaseUrl||state.config?.baseUrl).hostname;}catch{}
  const status=state.memoryError?'记忆读取失败':!state.memoriesLoaded?'正在读取记忆':state.memories?.length?`已保存 ${state.memories.length} 条记忆`:'0 条记忆 · 尚未同步';
  return `<section class="panel section-gap" id="ai-memory"><div class="panel-header"><h2>个人画像记忆</h2><span class="badge badge-neutral">${e(status)}</span></div><div class="panel-body"><p class="drawer-note">点击同步会把当前地区、身份、持卡银行和偏好发送至 ${e(destination)} 生成向量，记忆保存在本机。修改后请再次同步。</p><div class="check-group"><button class="btn btn-primary" data-ai-action="sync">同步当前条件与偏好</button><button class="btn btn-secondary" data-ai-action="memory">查看已保存记忆</button><button class="btn btn-ghost" data-ai-action="clear">清空当前画像记忆</button></div><p class="drawer-note" id="ai-memory-message" role="status">${e(state.memoryError||state.memoryMessage||(state.memoriesLoaded&&!state.memories?.length?'尚未生成画像记忆，请同步当前条件与偏好。':'同步需要调用向量模型；不影响浏览器中已保存的个人条件。'))}</p>${state.memories?.length?`<details><summary>展开查看 ${state.memories.length} 条记忆</summary>`:''}${(state.memories||[]).map(row=>`<p class="memory-row"><span class="tag">${e(labels[row.kind]||'记忆')}</span> ${e(row.text)}</p>`).join('')}${state.memories?.length?'</details>':''}</div></section>`;
}

export function renderAIAnalysis(deal,profile,today,memoryState={},portraitMatch){
  const memoryCount=memoryState.memories?.length||0;
  const a=deal.aiAnalysis;
  const summary=a?(portraitMatch||aiAssessment(a,profile,today)):null;
  const supplement=String(profile.additionalConditions||'').trim();
  return `<div class="drawer-block"><h3>AI 分析</h3>${supplement?`<div class="ai-evidence"><span class="tag">你的补充条件 · 需人工核对</span><blockquote>${e(supplement)}</blockquote></div>`:''}<div class="check-group"><button class="btn btn-secondary btn-sm" data-ai-read="${e(deal.id)}">${deal.bodyFetched?'重新读取正文':'读取正文'}</button><button class="btn btn-primary btn-sm" data-ai-analyze="${e(deal.id)}" ${deal.bodyFetched&&deal.body?'':'disabled'}>${a?'重新分析':'提取条件并分析'}</button></div><p class="drawer-note">画像记忆：${memoryState.memoriesLoaded?memoryCount+' 条':'读取中'}${memoryState.memoriesLoaded&&!memoryCount?' · 尚未同步':''}</p><div class="check-group"><button class="btn btn-secondary btn-sm" data-nav="profile">查看与同步画像记忆</button></div><label class="drawer-note"><input type="checkbox" id="ai-use-memory" ${memoryCount?'checked':'disabled'}> 分析时检索相关记忆</label><p class="drawer-note" id="ai-analysis-message" role="status">${deal.bodyFetched?'分析仅发送该条正文；个人条件在本机比对。':'先用 Crawl4AI 读取正文，再分析。'} ${e(deal.bodyEngine||'')}</p>${a?`<h3>${e(summary.label)}</h3>${summary.matched.map(x=>`<p class="small">已知匹配：${e(x)}</p>`).join('')}${summary.blocked.map(x=>`<p class="small">已知不匹配：${e(x)}</p>`).join('')}${summary.missing.map(x=>`<p class="small">待确认：${e(x)}</p>`).join('')}<p class="drawer-note">${e(a.model)} · ${e(a.analyzedAt||'')} · 名额及完整规则仍需核验</p>${(a.entities||[]).map(item=>`<div class="ai-evidence"><span class="tag">${e(({condition:'参与条件',benefit:'权益',deadline:'期限',caution:'限制与成本',step:'步骤'})[item.kind]||item.kind)}</span><blockquote>${e(item.quote)}</blockquote></div>`).join('')||'<p class="muted">未找到可定位到原文的条件。</p>'}${a.discarded?`<p class="drawer-note">已剔除 ${e(a.discarded)} 条无法精确定位到原文的结果。</p>`:''}${a.memoryWarning?`<p class="drawer-note">${e(a.memoryWarning)}</p>`:''}${a.relatedMemories?.length?`<h3>相关画像记忆</h3>${a.relatedMemories.map(r=>`<p class="small">${e(r.text)}</p>`).join('')}`:''}`:''}</div>`;
}
