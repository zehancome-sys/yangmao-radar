import {normalizePlatformAccounts} from './profile.mjs';

export const portraitFields={
  currentCity:{label:'当前所在地',group:'地区',type:'city'},
  bank:{label:'持卡银行',group:'银行与支付',type:'banks'},
  cardType:{label:'卡片类型',group:'银行与支付',type:'card'},
  paymentApp:{label:'可用支付方式',group:'银行与支付',type:'payments'},
  student:{label:'在读学生',group:'身份',type:'bool'},
  developer:{label:'开发者身份',group:'身份',type:'bool'},
  schoolEmail:{label:'可用学校邮箱',group:'身份',type:'bool'},
  educationVerification:{label:'可完成在读认证',group:'身份',type:'bool'},
  schoolName:{label:'学校名称',group:'身份',type:'text'},
  rcbName:{label:'农商行名称',group:'银行与支付',type:'text'},
  platformNewUser:{label:'活动新客资格',group:'账号与会员',type:'bool',activityScoped:true},
  firstBinding:{label:'活动首绑资格',group:'账号与会员',type:'bool',activityScoped:true},
  firstPayment:{label:'活动首付资格',group:'账号与会员',type:'bool',activityScoped:true},
  everSubscribed:{label:'曾订阅会员',group:'账号与会员',type:'bool'},
  membershipStatus:{label:'当前会员',group:'账号与会员',type:'membership'},
  allowPaid:{label:'接受额外付费',group:'参与偏好',type:'bool',preference:true},
  allowBinding:{label:'接受绑定支付方式',group:'参与偏好',type:'bool',preference:true},
  allowAutoRenew:{label:'接受自动续费',group:'参与偏好',type:'bool',preference:true},
  maxExtraSpend:{label:'额外付费上限',group:'参与偏好',type:'number',preference:true},
  maxMinutes:{label:'单项操作时间上限',group:'参与偏好',type:'number',preference:true},
  participated:{label:'已参与活动',group:'参与记录',type:'bool',activityScoped:true},
};
export const portraitBanks={icbc:'工商银行',cmb:'招商银行',abc:'农业银行',rcb:'农商行'};
const platformFields=['platformNewUser','firstBinding','firstPayment','everSubscribed','membershipStatus'];
const unknown=value=>value===undefined||value===null||value===''||value==='unknown';
export const portraitDay=now=>new Date(now).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
export function factKey(row){return JSON.stringify([row.field,row.bank||'',String(row.platform||'').trim().toLowerCase(),row.activityId||'',row.period||'']);}
export function validPortraitValue(field,value){
  const type=portraitFields[field]?.type;
  if(type==='bool')return ['yes','no'].includes(value);
  if(type==='city')return typeof value==='string'&&value.trim().length>0&&value.length<=60&&value!=='unknown';
  if(type==='text')return typeof value==='string'&&value.trim().length>0&&value.length<=100;
  if(type==='card')return ['debit','credit','both','none'].includes(value);
  if(type==='membership')return ['active','inactive'].includes(value);
  if(type==='banks'||type==='payments')return Array.isArray(value)&&value.length>0&&value.length<=8&&value.every(v=>(type==='banks'?Object.keys(portraitBanks):['微信','支付宝','云闪付']).includes(v));
  return type==='number'&&typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1000000;
}
export function factLabel(row){
  if(row.field==='participated')return [row.source?.activities?.[0]?.title,row.period,'参与记录'].filter(Boolean).join(' · ');
  return [row.bank?portraitBanks[row.bank]||row.bank:'',row.platform||'',portraitFields[row.field]?.label||row.field].filter(Boolean).join(' · ');}
export function factValue(row){
  if(row.field==='participated')return row.value==='yes'?'参加过':'没参加过';
  if(Array.isArray(row.value))return row.value.map(v=>portraitBanks[v]||v).join('、');
  return ({yes:'是',no:'否',debit:'借记卡',credit:'信用卡',both:'借记卡和信用卡',none:'没有该行银行卡',active:'有会员',inactive:'无会员'})[row.value]??String(row.value);
}
export function factIsCurrent(row,now=new Date()){
  return row.status==='confirmed'&&(!row.validUntil||row.validUntil>=portraitDay(now));
}
export function snapshotFacts(profile={}){
  const rows=[];const add=(field,value,extra={})=>{if(validPortraitValue(field,value))rows.push({field,value,...extra});};
  for(const field of Object.keys(portraitFields))if(!['bank','cardType','paymentApp',...platformFields,'participated'].includes(field))add(field,profile[field]);
  add('bank',profile.banks);add('paymentApp',profile.paymentApps);
  for(const bank of Object.keys(portraitBanks))if(profile.banks?.includes(bank)||profile.cardTypes?.[bank]==='none')add('cardType',profile.cardTypes?.[bank],{bank});
  for(const r of normalizePlatformAccounts(profile.platformAccounts)){
    // Activity eligibility is not a platform-wide personal attribute.
    for(const field of ['everSubscribed','membershipStatus'])add(field,r[field],{platform:r.platform,...(field==='membershipStatus'&&r.expiresAt?{validUntil:r.expiresAt}:{})});
  }
  return rows;
}
export function materializeProfile(snapshot={},facts=[],now=new Date()){
  const profile=structuredClone(snapshot);profile.cardTypes={};profile.platformAccounts=normalizePlatformAccounts(profile.platformAccounts).map(a=>({...a,isNewUser:'unknown',firstBinding:'unknown',firstPayment:'unknown',everSubscribed:'unknown',membershipStatus:'unknown'}));
  for(const key of Object.keys(portraitFields))if(!['cardType',...platformFields,'participated'].includes(key))profile[key]=undefined;
  profile.banks=[];profile.paymentApps=[];
  for(const row of facts.filter(r=>factIsCurrent(r,now))){
    if(row.activityId)continue;
    if(row.field==='bank')profile.banks=structuredClone(row.value);
    else if(row.field==='paymentApp')profile.paymentApps=structuredClone(row.value);
    else if(row.field==='cardType')profile.cardTypes[row.bank]=row.value;
    else if(platformFields.includes(row.field)){
      let account=profile.platformAccounts.find(a=>a.platform.toLowerCase()===row.platform.toLowerCase());
      if(!account){account={id:'portrait-'+profile.platformAccounts.length,platform:row.platform};profile.platformAccounts.push(account);}account[row.field]=row.value;
    }else profile[row.field]=row.value;
  }
  profile.banks=profile.banks.filter(bank=>profile.cardTypes[bank]!=='none');
  return profile;
}
export function normalizeActivity(input){
  const id=String(input?.id||'').slice(0,150);if(!id)return null;
  const atom=r=>({field:String(r?.field||'').slice(0,50),op:r?.op||'eq',value:r?.value,bank:r?.bank,platform:typeof r?.platform==='string'?r.platform.trim().slice(0,80):undefined,bankName:r?.bankName,label:String(r?.label||r?.evidence||r?.field||'').slice(0,400),evidence:String(r?.evidence||r?.label||'').slice(0,400),period:r?.period,cycle:['day','month'].includes(r?.cycle)?r.cycle:undefined});
  const requirements=Array.isArray(input.requirements)?input.requirements.slice(0,40).map(r=>Array.isArray(r?.anyOf)?r.anyOf.length>8?atom({field:'other',label:'组合条件超出可处理范围'}):{anyOf:r.anyOf.map(atom),label:String(r.label||r.evidence||'任选其一').slice(0,400)}:atom(r)):[];
  if(input.requirements?.length>40)requirements.push(atom({field:'other',label:'条件超出可处理范围'}));
  return {id,title:String(input.title||'未命名活动').slice(0,180),url:typeof input.url==='string'?input.url.slice(0,1500):'',deadline:input.deadline||null,rulesVerified:input.rulesVerified===true,feedback:['want','skip'].includes(input.feedback)?input.feedback:undefined,requirements};
}
function requirementFact(requirement,activity){
  const spec=portraitFields[requirement.field];
  return {...requirement,...(spec?.activityScoped?{activityId:activity.id}:{})};
}
function currentRequirement(r,now){
  if(r.field!=='participated'||!r.cycle)return r;
  const day=portraitDay(now);
  return {...r,period:r.cycle==='month'?day.slice(0,7):day};
}
function scopeEnd(r,deadline){
  const dates=[deadline];
  if(r.cycle==='day')dates.push(r.period);
  if(r.cycle==='month'){
    const [year,month]=r.period.split('-').map(Number);
    dates.push(new Date(Date.UTC(year,month,0)).toISOString().slice(0,10));
  }
  return dates.filter(Boolean).sort()[0]||null;
}
export function evaluatePortraitActivity(activity,facts,now=new Date()){
  const matched=[],missing=[],blocked=[],unverified=[],preferenceBlocked=[];
  for(const raw of activity.requirements||[]){
    const requirement=currentRequirement(raw,now);
    if(Array.isArray(requirement.anyOf)){
      const results=requirement.anyOf.map(r=>evaluatePortraitActivity({...activity,requirements:[r],rulesVerified:true},facts,now));
      if(results.some(r=>r.status==='eligible'))matched.push(requirement);
      else if(!results.length||results.some(r=>r.unverified.length))unverified.push(requirement);
      else if(results.some(r=>r.missing.length))missing.push(...results.flatMap(r=>r.missing));
      else if(results.some(r=>r.preferenceBlocked.length))preferenceBlocked.push(requirement);
      else blocked.push(requirement);
      continue;
    }
    const spec=portraitFields[requirement.field];
    const expectedValid=['bank','paymentApp'].includes(requirement.field)?validPortraitValue(requirement.field,[requirement.value]):validPortraitValue(requirement.field,requirement.value);
    const numeric=spec?.type==='number'&&['gte','lte'].includes(requirement.op);
    if(!spec||!expectedValid||!['eq','includes'].includes(requirement.op)&&!numeric||requirement.field==='cardType'&&!portraitBanks[requirement.bank]||platformFields.includes(requirement.field)&&!requirement.platform){unverified.push(requirement);continue;}
    const key=factKey(requirementFact(requirement,activity));
    let row=facts.find(r=>factKey(r)===key&&factIsCurrent(r,now));
    if(requirement.field==='bank'){
      const card=facts.find(r=>r.field==='cardType'&&r.bank===requirement.value&&factIsCurrent(r,now));
      if(card?.value==='none'){blocked.push(requirement);continue;}
      if(['debit','credit','both'].includes(card?.value))row={value:[requirement.value]};
    }
    if(!row){missing.push({...requirement,key});continue;}
    // A partial list confirms possession, not absence of every unlisted item.
    if(Array.isArray(row.value)&&!row.value.includes(requirement.value)){missing.push({...requirement,key});continue;}
    let pass=Array.isArray(row.value)?row.value.includes(requirement.value):row.value===requirement.value;
    if(numeric)pass=requirement.op==='gte'?row.value>=requirement.value:row.value<=requirement.value;
    if(requirement.field==='cardType'&&row.value==='both'&&['debit','credit','both'].includes(requirement.value))pass=true;
    if(pass&&requirement.field==='bank'&&requirement.value==='rcb'&&requirement.bankName){
      const issuer=facts.find(r=>r.field==='rcbName'&&factIsCurrent(r,now));if(!issuer){missing.push({...requirement,field:'rcbName',value:requirement.bankName,key:factKey({field:'rcbName'})});continue;}pass=issuer.value===requirement.bankName;
    }
    (pass?matched:spec.preference?preferenceBlocked:blocked).push(requirement);
  }
  const expired=/^\d{4}-\d{2}-\d{2}$/.test(activity.deadline||'')&&activity.deadline<portraitDay(now);
  const status=expired?'expired':blocked.length?'ineligible':unverified.length||!activity.rulesVerified||!activity.requirements?.length?'unverified':preferenceBlocked.length?'not_preferred':missing.length?'needs_info':'eligible';
  return {id:activity.id,title:activity.title,url:activity.url,status,matched,missing,blocked,unverified,preferenceBlocked};
}
export function questionOptions(row){
  if(row.field==='participated')return [['yes','参加过'],['no','没参加过']];
  const type=portraitFields[row.field]?.type;
  if(type==='bool')return [['yes','是'],['no','否']];
  if(type==='card')return [['debit','只有借记卡'],['credit','只有信用卡'],['both','两种都有'],['none','没有该行银行卡']];
  if(type==='membership')return [['active','当前有会员'],['inactive','当前无会员']];
  return [];
}
function participationQuestion(r,title){
  const when=r.cycle==='month'?'这个月':r.cycle==='day'?'今天':r.period?r.period+'期间':'之前';
  const name=String(title||'').replace(/^(?:新一期|最新一期|本期|最新)/u,'').split(/最低|限时|[，：:！!]|\d+(?:\.\d+)?元/u)[0].trim();
  const subject=name.length>=2&&name.length<=18&&!/[？?<>]/u.test(name)?'「'+name+'」':'这项活动';
  return '你'+when+'参加过'+subject+'吗？';
}
export function makePortraitQuestions(activities,facts,suppressed={},now=new Date()){
  const grouped=new Map();
  const texts={schoolEmail:'你有可使用的学校邮箱吗？',educationVerification:'你目前能完成在读身份认证吗？',student:'你目前是在读学生吗？',developer:'你具备活动要求的开发者身份或认证吗？',allowPaid:'你接受为活动额外付费吗？',allowBinding:'你接受绑定支付方式吗？',allowAutoRenew:'你接受自动续费吗？'};
  for(const activity of activities){
    const result=evaluatePortraitActivity(activity,facts,now);
    if(result.status!=='needs_info')continue;
    for(const r of result.missing){
      const spec=portraitFields[r.field];
      if((!questionOptions(r).length&&!['number','text','city'].includes(spec?.type))||!(r.evidence||r.label)||new Date(suppressed[r.key]||0)>new Date(now))continue;
      const scoped=spec.activityScoped;
      const platform=r.platform||'该平台';
      const specific={
        participated:participationQuestion(r,activity.title),
        platformNewUser:`按这次活动的规则，你算是${platform}的新用户吗？`,
        firstBinding:`你符合${platform}这次活动的首次绑卡要求吗？`,
        firstPayment:`你符合${platform}这次活动的首次支付要求吗？`,
        everSubscribed:`你以前订阅过${platform}的会员吗？`,
        membershipStatus:`你现在是${platform}的会员吗？`,
        maxMinutes:'你愿意为一项活动最多花多少分钟？',
        maxExtraSpend:'你愿意为一项活动最多额外支付多少元？',
        cardType:`你持有哪种${portraitBanks[r.bank]}卡？`,currentCity:'你目前在哪个城市？',
        rcbName:'你持有的农商行卡由哪家银行发行？',schoolName:'你现在就读的学校叫什么名字？'
      };
      const q=grouped.get(r.key)||{key:r.key,field:r.field,bank:r.bank,platform:r.platform,...(scoped?{activityId:activity.id,validUntil:scopeEnd(r,activity.deadline)}:{}),period:r.period,cycle:r.cycle,label:factLabel(r),text:specific[r.field]||texts[r.field]||`你的${spec.label}是什么？`,options:questionOptions(r),inputType:spec.type,scope:scoped?'只用于这条活动'+(r.period?' · '+r.period:''):spec.preference?'保存为参与偏好，可随时修改':r.field==='currentCity'?'所在地仅在今天有效':'保存为已确认条件，同类活动可复用',activities:[],resolves:0};
      if(!q.activities.some(a=>a.id===activity.id)){
        q.activities.push({id:activity.id,title:activity.title,url:activity.url,evidence:r.evidence||r.label});
        if(new Set(result.missing.map(m=>m.key)).size===1)q.resolves++;
      }
      grouped.set(r.key,q);
    }
  }
  return [...grouped.values()].map(q=>({...q,reason:q.resolves?`回答后可进一步判断 ${q.resolves} 条活动`:q.activities.length>1?`这个条件可用于 ${q.activities.length} 条活动`:'补充这条活动需要的条件'})).sort((a,b)=>b.resolves-a.resolves||b.activities.length-a.activities.length||b.options.length-a.options.length).slice(0,20);
}
// Use complete clauses, including their subject and negations. An isolated model
// quote such as “每月一次” could also describe stock, a draw or a merchant.
export function explicitOfferTerms(deal){
  const body=String(deal.body||'').slice(0,20000);
  const digest=/汇总|福利合集|每日线报|不少于.*活动|(?:活动|优惠)[一二三四1-4][：:]/u.test((deal.title||'')+'\n'+body);
  if(digest)return {digest,terms:[]};
  const terms=new Map();
  const add=(field,value,label,evidence,extra={})=>{
    const key=[field,extra.cycle,value].join('|');
    if(!terms.has(key))terms.set(key,{field,value,label,evidence,op:'eq',...extra});
  };
  for(const sentence of body.split(/[。；;！!？?\n]/u)){
    // Avoid lifting one branch of a conditional/exception into a universal rule.
    if(/(?:除外|例外|不受.{0,12}限制|或(?:者|可|使用|通过|每)|不限次数)/u.test(sentence))continue;
    const clauses=sentence.split(/[，,]/u);
    for(const [index,part] of clauses.entries()){
      if(/若|假如|如果|仅限.*用户|(?:会员|客户|用户)专享/u.test(clauses[index-1]||''))continue;
      const evidence=part.trim();
      if(!evidence)continue;
      if(evidence.length>90&&!evidence.includes('条件与限制'))continue;
      const line=evidence.replace(/\s/g,'');
      const limit=line.match(/^(?:(?:每位|每个|每名|每一位)(?:用户|客户|会员)|每人|同一(?:用户|客户|会员))?(每个自然月|每自然月|每个月|每月|每日|每天|活动期间|本活动期间)?(?:每人|每位用户|每个用户|每名客户|同一用户)?(?:都可以|可以|最多可?|仅可|只能|仅能|只可|仅限|限|可)?(?:参加|参与)(?:本活动|该活动|本次活动)?(?:最多|仅限|限)?[1一]次$/u);
      // A standalone claim limit is scoped to the offer and the stated cycle.
      // Do not turn quotas for shops, draws or stock into personal limits.
      const claim=line.match(/^(?:每人|每位用户|每名用户|同一用户)?(每个自然月|每自然月|每个月|每月|每日|每天)(?:每人|每位用户|同一用户)?(?:最多可?|仅可|只能|限|可以|可)(?:领取|领)[一1]次$/u);
      const shortLimit=line.match(/^(?:每人|每位用户|每名用户|同一用户)(每个自然月|每自然月|每个月|每月|每日|每天|活动期间)?(?:仅限|限|最多)[一1]次$/u);
      if(claim||shortLimit||limit&&(limit[1]||/^(?:每人|每位|每个|每名|同一)/u.test(line)&&/限|最多|仅可|只能|只可/u.test(line))){
        const scope=(claim||shortLimit||limit)[1];
        const cycle=scope?.endsWith('月')?'month':/[日天]$/u.test(scope)?'day':undefined;
        add('participated','no',cycle==='month'?'本月是否已参加':cycle==='day'?'今天是否已参加':'是否已参加过本活动',evidence,{cycle});
      }
      // Some catalogues prepend their full summary before the first rule.
      const rule=evidence.split('条件与限制').at(-1).split(/\s+截止\s+/u)[0].trim();
      if(/^(?:需|须|必须|需要)(?:完成|通过)(?:在读|学生)(?:身份)?(?:验证|认证)(?:（[^）]{1,50}）)?$/u.test(rule)
          ||/^(?:需|须|必须)学生验证[：:].{1,70}(?:三选一|任选其一)$/u.test(rule)
          ||/^需就读学位或文凭类项目（[^）]{1,45}）并提交在读证明(?:——|$)/u.test(rule))
        add('educationVerification','yes','可完成在读认证',rule);
      // Only a required, fixed extra cost is comparable to the user's budget.
      const fee=line.match(/^(?:必须|须|需要|需)(?:额外|另行|另)(?:支付|付费|付)(\d+(?:\.\d{1,2})?)元(?:方可参加|才能参加|即可参与|才能领取)?$/u);
      if(fee&&Number(fee[1])>0){
        add('allowPaid','yes','接受额外付费',evidence);
        add('maxExtraSpend',Number(fee[1]),'需额外支付 '+fee[1]+' 元',evidence,{op:'gte'});
      }
      const app=line.match(/^(?:须|必须|需|仅限)(?:使用|通过)(微信|支付宝|云闪付)(?:支付|付款)$/u);
      if(app)add('paymentApp',app[1],'可使用'+app[1]+'支付',evidence,{op:'includes'});
    }
  }
  return {digest,terms:[...terms.values()]};
}
export function activityFromAnalysis(deal){
  const a=deal.aiAnalysis;if(!a)return normalizeActivity({...deal,url:deal.articleUrl||deal.url});
  const {digest,terms}=explicitOfferTerms(deal);
  const requirements=[];let deadline=deal.deadline||null,unsupported=false;
  if(digest)return normalizeActivity({id:deal.id,title:deal.title,url:deal.articleUrl||deal.url,rulesVerified:false,requirements:[]});
  for(const entity of a.entities||[]){
    const attr=entity.attributes||{};if(entity.quote&&deal.body?.includes(entity.quote)&&!deal.deadline&&entity.kind==='deadline'&&/^\d{4}-\d{2}-\d{2}$/.test(attr.date||''))deadline=attr.date;
    if(entity.kind!=='condition')continue;
    if(!entity.quote||!deal.body?.includes(entity.quote)){unsupported=true;continue;}
    // Do not trust guessed calendar periods or prices, even from a valid quote.
    if(!attr.anyOf&&['participated','maxExtraSpend','other'].includes(attr.field)){
      const supported=terms.some(t=>(attr.field==='other'||t.field===attr.field)&&t.evidence.includes(entity.quote));
      if(supported)continue;
      if(attr.field!=='other'){unsupported=true;continue;}
    }
    const add=(field,value,op='eq',extra={})=>requirements.push({field,value,op,label:entity.quote,evidence:entity.quote,...extra});
    if(attr.anyOf){
      // Only explicit, flat alternatives can be evaluated; nested logic remains unverified.
      if(!Array.isArray(attr.anyOf)||attr.anyOf.length<2||attr.anyOf.length>8){unsupported=true;continue;}
      if(attr.anyOf.some(r=>!r||r.anyOf||r.allOf||['participated','maxExtraSpend'].includes(r.field)||r.field==='bank'&&r.cardType)){unsupported=true;continue;}
      requirements.push({anyOf:attr.anyOf.map(r=>({...r,field:r.field,value:r.field==='paymentApp'?({wechat:'微信',alipay:'支付宝',unionpay:'云闪付'})[r.value]||r.value:r.value,op:r.op||(['bank','paymentApp'].includes(r.field)?'includes':'eq'),label:entity.quote,evidence:entity.quote})),label:entity.quote});continue;
    }
    if(attr.field==='bank'){add('bank',attr.value,'includes',{bankName:attr.bankName});if(attr.cardType)add('cardType',attr.cardType,'eq',{bank:attr.value});}
    else if(attr.field==='paymentApp')add(attr.field,({wechat:'微信',alipay:'支付宝',unionpay:'云闪付'})[attr.value]||attr.value,'includes');
    else add(attr.field,attr.value,'eq',{bank:attr.bank,platform:attr.platform});
  }
  for(const term of terms){
    if(!requirements.some(r=>r.field===term.field&&r.value===term.value&&r.cycle===term.cycle))requirements.push(term);
  }
  // A condition can be used to ask for a missing fact; eligibility still needs a rules review.
  const output=normalizeActivity({id:deal.id,title:deal.title,url:deal.articleUrl||deal.url,feedback:deal.feedback,requirements,deadline,rulesVerified:true});
  output.extracted=true;output.reviewRequired=true;
  if(unsupported)output.requirements.push({field:'other',label:'部分规则无法定位原文',op:'eq'});
  return output;
}
