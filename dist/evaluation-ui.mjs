import {escapeHtml as e} from './views.mjs';
import {offerMatchLabels} from './offer-match.mjs';
import {portraitFields} from './portrait.mjs';

const targets={keep:'值得看',drop:'可过滤',uncertain:'待判断'};
const kindNames={benefit:'权益',condition:'条件',caution:'限制',step:'步骤',deadline:'期限'};
const ratio=(n,d)=>d?Math.round(n/d*100)+'%':'—';
const fraction=(n,d)=>d?n+' / '+d:'暂无评分';
const option=(value,label,current)=>`<option value="${e(value)}" ${value===current?'selected':''}>${e(label)}</option>`;
const target=r=>r.review.target||r.reference?.target;
const missed=r=>target(r)==='keep'&&r.after.bucket==='out';
const noise=r=>target(r)==='drop'&&r.after.bucket!=='out';
const different=r=>r.before.status!==r.after.status||r.before.bucket!==r.after.bucket;
const problem=r=>r.anchorHit===false||r.askHit===false||r.expected.status&&r.expected.status!==r.after.status;
const link=url=>{
  try{
    const u=new URL(url);
    if(['http:','https:'].includes(u.protocol)&&!u.username&&!u.password)return `<a class="text-link" href="${e(u.href)}" target="_blank" rel="noopener noreferrer">原文 ↗</a>`;
  }catch{}
  return '';
};
const bucket=d=>d.bucket==='out'?'已过滤':(d.pick?'精选 #'+d.pick+' · ':'')+(d.bucket==='review'?'待核验':'近期')+(d.pick?'':' #'+d.rank);
const stat=(title,value,hint)=>`<div><span>${e(title)}</span><strong>${e(value)}</strong><small>${e(hint)}</small></div>`;
const bins=[
  ['all','全部',()=>true],['top','首页前五',r=>r.before.pick?r.before.pick<=5:r.before.pick===undefined&&r.before.bucket==='recent'&&r.before.rank<=5],
  ['featured','评测精选',r=>!!r.after.pick],
  ['show','候选',r=>r.after.bucket!=='out'],['miss','漏选',missed],['noise','误推',noise],
  ['recovered','时效影响',r=>r.trial&&(r.trial.bucket==='out')!==(r.after.bucket==='out')],['difference','判断变化',different],['problem','需复核',problem],['noai','未提取',r=>!r.ai],
  ['label','待标注',r=>!['keep','drop'].includes(target(r))]
];

function rowView(r){
  const d=r.after,ref=r.reference,expected=r.expected;
  const askMode=Array.isArray(r.review.ask)?r.review.ask.length?'fields':'none':'';
  const verdict=missed(r)?'漏选':noise(r)?'误推':target(r)==='keep'?'命中':target(r)==='drop'?'过滤正确':'待判断';
  const fieldNames=rows=>rows.map(x=>x.label).join('、');
  const qtext=d.questions.map(q=>q.text).join(' ');
  const note=ref?.note||'';
  return `<details class="ev-row" data-ev-item="${e(r.id)}">
    <summary><span class="ev-tag ${missed(r)||noise(r)?'ev-warn':target(r)==='keep'?'ev-good':''}">${verdict}</span>
    <span class="ev-title"><strong>${e(r.title)}</strong><small>${e(r.source)} · ${e(r.published||'发布日期未知')} · ${e(d.reason)}</small></span>
    <span class="ev-side">${e(bucket(d))}<small>${e(offerMatchLabels[d.status])}</small></span></summary>
    <div class="ev-detail">
      <div class="ev-bar"><span>${e(r.firstSeen||'未知日期')} 入库 · ${r.ai?e(r.model||'已提取'):r.origin==='error'?'模型调用失败':'未提取'}</span>${link(r.url)}</div>
      <div class="ev-compare">
        <div><small>原始结果</small>${e(bucket(r.before))} · ${e(offerMatchLabels[r.before.status])}</div>
        <div><small>评测结果</small>${e(bucket(d))} · ${e(offerMatchLabels[d.status])}</div>
      </div>
      ${r.trial?.bucket==='recent'&&d.bucket==='out'?'<p>若放宽到近 30 天发布，此条会进入候选。</p>':''}
      ${r.trial?.bucket==='review'&&d.bucket==='out'?`<p><b>离线对照</b>　来源标记可用，核验日期 ${e(r.snapshot.verifiedAt)}，按对照规则将进入待核验。</p>`:''}
      ${r.trial?.bucket==='out'&&d.bucket==='review'?`<p><b>按核验日纳入</b>　来源核验 ${e(r.snapshot.verifiedAt)}，发布日期仍未知。</p>`:''}
      ${note?`<p><b>参考判断 · ${e(targets[ref.target])}</b>　${e(note)}</p>`:''}
      ${expected.anchor?`<p><b>关键原文</b>　${e(expected.anchor)}　<span class="${r.anchorHit===false?'ev-warning':''}">${r.anchorHit===null?'无提取结果':r.anchorHit?'已覆盖':'未覆盖'}</span></p>`:''}
      ${expected.status?`<p><b>预期匹配</b>　${e(offerMatchLabels[expected.status])}${expected.status===d.status?'':' · 待复核'}</p>`:''}
      ${[['符合',d.matched],['缺少',d.missing],['冲突',d.blocked],['待核验',d.unverified]].filter(([,v])=>v.length).map(([k,v])=>`<p><b>${k}</b>　${e(fieldNames(v))}</p>`).join('')}
      ${expected.ask?`<p><b>预期追问</b>　${e(expected.ask.map(f=>portraitFields[f]?.label||f).join('、')||'无需追问')}</p>`:''}
      <p><b>单条模拟追问</b>　${e(qtext||'无')}${r.askHit===false?' · 与参考问题不一致':''}</p>
      ${r.ai?`<details><summary>提取证据（${r.analysis.entities.length}）</summary>${r.analysis.entities.map(x=>`<p>${e(kindNames[x.kind]||x.kind)} · ${e(x.quote)}</p>`).join('')}</details>`:''}
      <details><summary>信息库正文</summary><p class="ev-body">${e(r.body)}</p></details>
      <form data-ev-review="${e(r.id)}"><label>我的判断<select name="target" class="select">${option('',ref?'沿用参考':'未标注',r.review.target)}${Object.entries(targets).map(([v,label])=>option(v,label,r.review.target)).join('')}</select></label>
        <label>愿意参加吗<select name="willing" class="select">${[['','未回答'],['yes','愿意'],['no','不愿意'],['unknown','不确定']].map(([v,label])=>option(v,label,r.review.willing)).join('')}</select></label>
        <label>备注<input class="input" maxlength="300" name="note" value="${e(r.review.note||'')}" placeholder="可选"></label>
        <button class="btn btn-secondary" type="submit">保存标注</button>
        <details class="ev-extra"><summary>校对提取、画像和追问</summary>
          <label>关键原文<input class="input" name="anchor" maxlength="160" value="${e(r.review.anchor||'')}" placeholder="粘贴正文中的短句，留空沿用参考"></label>
          <label>预期匹配<select class="select" name="status">${option('','沿用参考或不评分',r.review.status)}${Object.entries(offerMatchLabels).map(([v,label])=>option(v,label,r.review.status)).join('')}</select></label>
          <label>预期追问<select class="select" name="askMode">${option('','沿用参考或不评分',askMode)}${option('none','无需追问',askMode)}${option('fields','选择应追问的字段',askMode)}</select></label>
          <div class="ev-fields" ${askMode==='fields'?'':'hidden'}>${Object.entries(portraitFields).map(([field,spec])=>`<label><input type="checkbox" name="field" value="${e(field)}" ${r.review.ask?.includes(field)?'checked':''}>${e(spec.label)}</label>`).join('')}</div>
        </details>
      </form>
    </div></details>`;
}

function results(report,filter){
  const {items,metrics:m,baseline:b}=report;
  const uncertainPicks=m.recent+m.review-m.tp-m.fp;
  const issues=Object.entries(m.misses).sort((a,b)=>b[1]-a[1]);
  const visible=items.filter((bins.find(x=>x[0]===filter)||bins[0])[2]);
  const score=x=>x.after.pick?x.after.pick:x.after.bucket==='recent'?100+x.after.rank:x.after.bucket==='review'?1000+x.after.rank:missed(x)?2000:3000;
  const compare=report.comparison,trial=report.experiment,daily=report.policy==='daily';
  const recall=metric=>ratio(metric.tp,metric.tp+metric.fn);
  const pending=items.filter(r=>r.expected.status==='unverified'&&r.after.status==='unverified').length;
  const concrete=items.filter(r=>r.expected.status&&r.expected.status!=='unverified');
  return `<div class="ev-bar ev-sub"><span>评测日 ${e(report.day)} · ${e(report.method)} · 从 ${report.population} 条中选取 ${items.length} 条</span>
    <button class="text-link" data-ev-export>导出 JSON</button></div>
    <section class="panel ev-stats">
      ${stat('候选准确率',ratio(m.tp,m.tp+m.fp),fraction(m.tp,m.tp+m.fp)+' 入选且相关')}
      ${stat('候选召回率',ratio(m.tp,m.tp+m.fn),fraction(m.tp,m.tp+m.fn)+' 相关且入选')}
      ${stat('关键原文覆盖',fraction(m.anchorHits,m.anchors),'有提取结果 '+m.analyzed+' 条')}
      ${stat('画像判断一致',fraction(m.matchHits,m.matchChecks),'追问字段一致 '+fraction(m.askHits,m.askChecks))}
    </section>
    <section class="panel ev-summary">
      <div class="ev-bar"><h2>筛选结果</h2><span>${m.judged} 条可评分 · ${items.length-m.judged} 条待判断</span></div>
      <div class="ev-track" aria-hidden="true">${[m.tp,m.fn,m.fp,m.tn].map(n=>`<span style="flex:${n}"></span>`).join('')}</div>
      <div class="ev-counts">${[['命中',m.tp],['漏选',m.fn],['误推',m.fp],['过滤正确',m.tn]].map(([k,v])=>`<span>${k} <b>${v}</b></span>`).join('')}</div>
      ${uncertainPicks?`<p>样本中另有 ${uncertainPicks} 条候选相关性未定，未计入准确率。</p>`:''}
      ${report.window?`<p>近 ${e(report.window.days)} 天发布 · ${e(report.window.startDate)} 至 ${e(report.window.endDate)}。漏选中有 ${m.timeExcluded} 条因日期不符、无法核验或活动结束被排除。</p>`:''}
      ${issues.length?`<p>漏选原因　${issues.map(([k,n])=>e(k)+' × '+n).join('　')}</p>`:''}
      ${daily?`<div class="ev-trial"><b>全库初筛 ${report.shortlisted} 条 · 匹配后 ${report.shownAfter} 条 · 精选 ${report.featured.length} 条</b>
      <p>精选中有 ${m.picked} 条来自本批样本，相关 ${m.pickHits} 条，可过滤 ${m.pickNoise} 条，待判断 ${m.picked-m.pickHits-m.pickNoise} 条。前五中已评分 ${m.firstHits+m.firstNoise} 条，相关 ${m.firstHits} 条。</p>
      <p>本机原有提取结果下，精选中已标相关 ${b.pickHits} 条。复用或补充评测提取后，精选中已标相关 ${m.pickHits} 条。</p></div>`:''}
      <p>近期 ${b.recent} → ${m.recent}　时效待核验 ${b.review} → ${m.review}　有匹配结论 ${b.verified} → ${m.verified}</p>
      ${m.matchChecks?`<p>画像判断一致的 ${m.matchHits} 条中，${pending} 条双方均待核验。预期能给出结论的 ${concrete.length} 条中，判断正确 ${concrete.filter(r=>r.expected.status===r.after.status).length} 条。</p>`:''}
      ${m.askChecks?`<p>应追问的 ${m.shouldAsk} 条中，单条模拟问对 ${m.askedCorrectly} 条，进入候选且问对 ${m.reachable} 条${daily?'，进入精选且问对 '+m.pickedQuestions+' 条':''}。无需追问却提问 ${m.unnecessary} 条。</p>`:''}
      ${compare?.originalFailures?`<p>上次模型失败 ${compare.originalFailures} 条。本次未提取的条目保留本地规则判断。</p>`:''}
      <p>提取结果 ${m.analyzed} 条（本次新提取 ${items.filter(r=>r.origin==='model').length} 条） · 调用失败 ${m.failed} 条 · 未调用且无缓存 ${items.length-m.analyzed-m.failed} 条</p>
      <p>本机原始前五实际入样 ${b.top.length} 条 · ${b.voted?'本人愿参加 '+b.willing+' / '+b.voted:'本人意愿未评分'}</p>
      ${compare?`<p><b>与上次同批对比</b>　候选召回 ${recall(compare.metrics)} → ${recall(m)}，漏选 ${compare.metrics.fn} → ${m.fn}，误推 ${compare.metrics.fp} → ${m.fp}。进入候选且追问正确 ${compare.metrics.reachable} → ${m.reachable} 条。上次全库候选 ${compare.shown} 条${compare.profileChanged?' · 画像已变化':''}${compare.day!==report.day?' · 日期已变化':''}。</p>`:''}
      ${report.trialWindow&&trial?`<details><summary>对照 · 放宽到近 ${e(report.trialWindow.days)} 天发布</summary><p>两组都排除发布日期不明的活动。全库候选 ${report.shownAfter} → ${report.shownTrial} 条，样本命中 ${m.tp} → ${trial.tp} 条，误推 ${m.fp} → ${trial.fp} 条。</p></details>`:daily&&trial?`<details><summary>对照 · 只保留近 7 天入库的待核验条目</summary><p>采用严格时限，全库候选 ${report.shownAfter} → ${report.shownTrial} 条，样本命中 ${m.tp} → ${trial.tp} 条。</p></details>`:trial?`<div class="ev-trial"><b>离线对照 · 延长待核验期限</b>
      <p>无发布日期且来源标注可用的线报，如果近 30 天核验过，允许进入待核验。全库入选 ${report.shownAfter} → ${report.shownTrial} 条，样本命中 ${m.tp} → ${trial.tp} 条，误推 ${m.fp} → ${trial.fp} 条。首页未改动。</p></div>`:''}
      <details><summary>评分口径</summary><p>箭头左侧为原始筛选，右侧为评测快照，指标按右侧计算。入选包含近期与时效待核验的所有候选，首页默认仅展示精选。未抽中的候选不参与评分。准确率为命中占已评分入选数的比例，召回率为命中占全部已标相关条数的比例。</p>
      ${report.note?`<p>${e(report.note)}</p>`:''}
      <p>首批定向样本的参考标签由助手依据正文和偏好整理，本人标注优先。新建评测需自行标注。相关性未标注和待判断不进筛选分母。定向样本不代表全库，入选不保证可以领取。</p>
      <p>关键原文按预先选定的短语与提取证据逐字比对，忽略空格和大小写，指定类别时也须一致。匹配和追问仅统计有对应参考项的条目。追问按单条活动模拟，不计个人暂缓和每日限额，比较的是字段集合。</p><p>同批复测保留样本正文和标注，默认沿用原报告日期。取消「沿用原日期」后按复测日筛选。两种方式均使用当前画像与来源状态。未勾选 AI 时复用原提取结果。日期或画像改变后，请检查参考判断是否仍适用。</p></details>
    </section>
    <div class="ev-tabs" role="group" aria-label="评测筛选">${bins.map(([id,label,fn])=>`<button class="tab ${id===filter?'active':''}" data-ev-filter="${id}" aria-pressed="${id===filter}">${label} ${items.filter(fn).length}</button>`).join('')}</div>
    <section class="panel ev-list">${visible.sort((a,b)=>score(a)-score(b)).map(rowView).join('')||'<p class="empty-state">本组暂无样本</p>'}</section>`;
}
export function renderEvaluation({runs=[],report,filter='all',progress,error}={}){
  const running=progress?.status==='running';
  return `<div class="ev-page">
    <form class="ev-bar ev-controls" id="ev-start">
      ${runs.length?`<select class="select" aria-label="历史报告" id="ev-history">${runs.map(r=>option(r.id,r.day+' · '+(r.method.includes('定向')?'定向':r.method.includes('复测')?'复测':'抽样')+' '+new Date(r.createdAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+' · '+r.count+' 条',report?.id)).join('')}</select>`:''}
      <select class="select" name="size" aria-label="评测样本数">${[30,40,50].map(n=>option(String(n),n+' 条','40')).join('')}</select>
      <label><input type="checkbox" name="ai"> AI 提取</label>
      ${report?`<label><input type="checkbox" name="useParentDate" checked> 沿用原日期</label><button class="btn btn-secondary" type="submit" value="repeat" ${running?'disabled':''}>同批复测</button>`:''}
      <button class="btn btn-primary" type="submit" value="sample" ${running?'disabled':''}>新建评测</button>
    </form>
    <p class="ev-sub">默认本机运行，标注仅用于评测。勾选 AI 后向已配置模型发送样本的公开标题与正文，未缓存条目可能计费。</p>
    <p role="status" class="ev-progress">${running?'评测中 '+progress.done+' / '+progress.total:''}</p>
    ${error?`<p class="ev-warning" role="alert">${e(error)}</p>`:''}
    ${report?results(report,filter):'<section class="panel empty-state">从信息库抽取近期、待核验和被过滤的真实线报。展开条目标注后生成评分。</section>'}</div>`;
}

export function installEvaluation({request,ignored,download,toast}){
  let state={},timer,sequence=0,busy=false;
  const root=()=>document.querySelector('#eval-results');
  function draw(){
    const el=root();
    if(el)el.innerHTML=renderEvaluation(state);
  }
  function poll(token){
    clearTimeout(timer);
    if(state.progress?.status!=='running')return;
    timer=setTimeout(async()=>{
      if(!root()||sequence!==token)return;
      try{
        const {progress}=await request('evaluations/progress');
        if(!root()||sequence!==token)return;
        state.progress=progress;
        if(progress?.status!=='running')return load(progress?.id);
        root().querySelector('.ev-progress').textContent='评测中 '+progress.done+' / '+progress.total;
        poll(token);
      }catch(error){
        if(sequence===token){state.error=error.message;state.progress=null;draw();}
      }
    },1800);
  }
  async function load(id){
    const token=++sequence;
    clearTimeout(timer);
    try{
      const data=await request('evaluations/report'+(id?'?id='+encodeURIComponent(id):''));
      if(!root()||token!==sequence)return;
      state={...data,filter:'all',error:data.progress?.message};
      draw();poll(token);
    }catch(error){
      if(token===sequence){state={error:error.message};draw();}
    }
  }
  document.addEventListener('change',event=>{
    if(event.target.matches('[data-ev-review] select[name=askMode]'))event.target.form.querySelector('.ev-fields').hidden=event.target.value!=='fields';
    if(event.target.id==='ev-history')void load(event.target.value);
  });
  document.addEventListener('click',event=>{
    const button=event.target.closest('#eval-results button');
    if(!button||!state.report)return;
    if(button.hasAttribute('data-ev-export'))download(state.report,'线报评测-'+state.report.day+'-'+state.report.id.slice(0,8)+'.json');
    if(button.dataset.evFilter){
      state.filter=button.dataset.evFilter;draw();
      root().querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
    }
  });
  document.addEventListener('submit',async event=>{
    const form=event.target;
    if(!form.matches('#ev-start,[data-ev-review]'))return;
    event.preventDefault();
    if(busy)return;
    const data=new FormData(form),itemId=form.dataset.evReview,token=sequence;
    busy=true;
    if(event.submitter)event.submitter.disabled=true;
    try{
      if(itemId){
        const id=state.report.id;
        const mode=data.get('askMode'),ask=mode==='fields'?data.getAll('field'):mode==='none'?[]:null;
        if(mode==='fields'&&!ask.length)throw Error('请至少选择一个应追问的字段');
        const report=await request('evaluations/review',{id,itemId,target:data.get('target'),willing:data.get('willing'),
          note:data.get('note'),anchor:data.get('anchor'),status:data.get('status'),ask});
        if(token!==sequence||!root())return;
        const offset=form.closest('details').getBoundingClientRect().top;
        state.report=report;draw();
        const row=Array.from(root().querySelectorAll('[data-ev-item]')).find(el=>el.dataset.evItem===itemId);
        if(row){row.open=true;window.scrollBy(0,row.getBoundingClientRect().top-offset);}
        toast('标注已保存，评分已更新');
      }else{
        const parent=event.submitter?.value==='repeat'?state.report?.id:undefined;
        const progress=await request('evaluations/start',{size:Number(data.get('size')),parent,useParentDate:!!parent&&data.has('useParentDate'),mode:data.has('ai')?'ai':'local',ignored:ignored()});
        if(!root()||token!==sequence)return;
        if(progress.status!=='running')return load(progress.id);
        state.progress=progress;state.error='';draw();poll(token);
      }
    }catch(error){toast(error.message);}
    finally{busy=false;if(event.submitter)event.submitter.disabled=false;}
  });
  return load;
}
