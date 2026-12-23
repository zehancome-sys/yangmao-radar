import {monthWindow,publicationDay} from './dates.mjs';
import {contentOf,extractionStatus} from './article-content.mjs';
import {confirmedPublication,recordStatus,localQueryMatches} from './local-library.mjs';
import {excludedMatch} from './today.mjs';
import {matchOffer} from '../dist/offer-match.mjs';
import {splitTerms} from '../dist/preferences.mjs';

export const benefitReasons={
  permanent:'来源标注长期',renewable:'可按身份续期',revalidate:'需重新认证',cycle:'有周期性免费额度',
  unclear:'未找到长期开放依据',stale:'来源核验已超过 30 天',unverified:'来源可用状态或核验日待确认',
  incomplete:'原文不完整或需要更新',conflict:'期限或开放状态有冲突',limited:'有日期限制或促销信号',
  closed:'已结束、过期或下架',source:'来源已停用',excluded:'命中排除偏好',
  blocked:'已知条件不符',other:'未发现持续权益',duplicate:'重复链接'
};
const longTerm=/(?:长期(?:有效|开放|免费|提供|政策|接受申请|保留|校园项目)|永久(?:免费|有效|开放)|免费(?:档|版)?永久|常设(?:的)?免费|常年免费|常态免费开放|免费.{0,10}长期|free[ ,]+forever|\$0\s*forever|perpetually free|¥\s*0\s*\/?永久)/iu;
const revalidate=/学生身份验证有效期.{1,12}到期后需重新验证学生身份/u;
const renewable=/(?:在校|在读)期间(?:免费|有效)|(?:学生|在读|教育).{0,12}(?:每年|按年|到期)(?:可)?(?:续期|续订|续领|续费免费)/u;
const cadence=/(?:每(?:个自然)?[日天周月]|按[日天周月]|每\s*30\s*天|daily|monthly)/iu;
const freePlan=/(?:免费(?:档|版|层|套餐|账号|计划|方案|额度|积分|请求|调用|用户|会员)|零成本|Free\s*(?:plan|tier|档)|每[天日周月].{0,20}免费)/iu;
const quota=/额度|积分|点数|秒点|配额|次数|重置|刷新|发放|赠送|补全|credits?|tokens?|次(?:请求|调用|扫描)|\d+\s*(?:次|分钟|小时|万|点|张)/iu;
const hardDate=/(?:19|20)\d{2}\s*[-/.年]\s*\d{1,2}(?:\s*[-/.月]\s*\d{1,2}日?|月)|(?:截至?|限时至|开放至|免费至|有效期至|兑换至|申请至|优惠至|截止日为)\s*\d{1,2}\s*月|(?:through|until)\s+[a-z]+\s+20\d\d/iu;
const temporary=/限时|限免|公测期|内测期|预览期|测试期|先到先得|售完[即为]止|名额有限|秒杀|限量供应|短期促销|limited time|优惠期至/u;
const single=/常设免费试用|首次免费|一次性|限领\s*[1一]\s*次|只送一次|用完为止|受邀注册|邀请好友|首月|试用期|(?:新用户|新账号|注册)(?:专享|即送|赠送|送)|(?:免费|试用|有效期|激活后|获批后|领取后|最长)\s*[一二三六十\d]+\s*(?:个?月|年|天)/u;
const adverse=/已(?:结束|过期|下架|停售|关闭|失效|停止发放)|停止(?:申请|开放|注册)|不再(?:开放|接受|免费|提供)|暂停(?:申请|注册|领取)|已领完|已抢完/u;
const negated=/(?:并非|不保证|不承诺|不是|未承诺|非|不再|尚未确认|无法确认|取消|不支持|不确定)[^。；;！]{0,10}(?:长期|永久|常设|续期)|(?:长期|永久).{0,4}(?:未确认|待核验|不确定)|(?:积分|代金券|余额|额度|券|credits?)\s*(?:长期|永久)有效/iu;
const cut=(s,n)=>s.length>n?s.slice(0,n-1)+'…':s;
const plain=s=>String(s||'').replace(/\s+/gu,' ').trim();

// Only use the actual offer. Many catalog pages append unrelated offers,
// navigation, changelogs and old promotions below the official link.
function terms(row){
  const body=contentOf(row),text=plain(body).split(/官方入口|相关推荐|相关阅读|猜你喜欢|更多线报|推荐阅读|类似活动/u)[0];
  const fields=text.match(/权益与条件\s*能拿到\s*(.*?)\s*条件与限制\s*(.*?)\s*截止\s+(.+)$/u);
  const analysis=extractionStatus(row)==='complete'?row.extraction:null;
  const quotes=(analysis?.entities||[]).filter(x=>x.quote&&body.includes(x.quote)&&text.includes(plain(x.quote)));
  const fromAI=kind=>quotes.filter(q=>q.kind===kind).map(q=>plain(q.quote)).join('；');
  const benefit=fields?.[1]||fromAI('benefit')||text.slice(0,650);
  const conditions=fields?.[2]||fromAI('condition');
  const deadline=plain(fields?.[3]||row.expiryText||fromAI('deadline'));
  const main=fields?[row.title,benefit,conditions,deadline].join('；'):[row.title,text.slice(0,3000),deadline].join(' ');
  return {body,main,analysis,benefit,conditions,deadline,quotedDeadline:fromAI('deadline')};
}

function evidenceFor(text,pattern){
  const phrase=text.split(/[。；;\n]/u).find(part=>pattern.test(part))?.trim();
  if(!phrase)return '';
  const index=phrase.search(pattern);
  return cut(phrase.slice(Math.max(0,index-36)),135);
}

function identify(row,info){
  const {deadline,benefit,conditions,main,quotedDeadline}=info;
  const offer=[row.title,benefit].join(' ');
  const scope=[deadline,benefit,row.title,conditions].join('；');
  // Distinguish the application window from the time a credit lasts after issue.
  const renewal=evidenceFor(scope,renewable);
  const recertification=evidenceFor(scope,revalidate);
  const stable=evidenceFor(scope,longTerm)||(/^长期$/u.test(deadline)?deadline:'');
  const cycle=evidenceFor([deadline,benefit,row.title].join('；'),cadence);
  const cue=renewal||stable||cycle;
  const fixed=publicationDay(row.expiresAt)||hardDate.test(deadline+' '+quotedDeadline)
    ||/(?:截止|截至|申请至|限时至|免费至|有效期|活动时间|活动期限|开放至|优惠至|活动至|领取至|兑换至).{0,12}(?:20\d{2}[-/.年]|\d{1,2}月\d{1,2}日)/u.test(main);
  if(fixed||temporary.test(row.title+' '+deadline)||(!stable&&!renewal&&temporary.test(offer)))
    return {reason:'limited',evidence:cut(deadline||row.expiresAt||row.title,135)};
  if(negated.test(main)||adverse.test(main)||/无法核到|暂停发放|暂未开放|限时活动/u.test(main))
    return {reason:'conflict',evidence:cut(deadline||cue||row.title,135)};
  const recurring=cycle&&freePlan.test(offer)&&quota.test(offer+' '+deadline)&&!/(?:限时|试用期|一次性|免费一年|免费半年|最长\s*\d+\s*(?:个?月|年)|重置按优惠|速率限制|按每日限速|名额有限)/u.test(offer+' '+deadline);
  if(recertification)return {reason:'revalidate',evidence:recertification};
  if((single.test(offer+' '+deadline)&&!renewal&&!(recurring&&stable))||/常设免费试用|未使用的重置按优惠/u.test(deadline))
    return {reason:'unclear',evidence:cut(deadline||row.title,135)};
  if(renewal)return {reason:'renewable',evidence:renewal};
  const inferred=/按长期.{0,16}处理|按常态免费开放|按常年.{0,10}处理/u.test(stable);
  if(stable&&/(?:仅限|仅为|并非|不保证|本次).{0,6}(?:限时|试用|临时)|限时免费|限量抢购|活动期间限定|仅供试用/u.test(main))
    return {reason:'conflict',evidence:cut(deadline||stable,135)};
  if(stable&&!inferred&&/免费|赠送|零成本|免付费|优惠|折扣|权益|额度|积分|会员|抵扣|代金券|学生|Free|credits?|\$0/iu.test(main))
    return {reason:'permanent',evidence:stable};
  if(recurring&&!temporary.test(offer+' '+deadline))
    return {reason:'cycle',evidence:cycle};
  if(/免费|长期|续期|学生|会员|教育|额度|赠送|福利|积分|试用|活动|Free|credits?/iu.test(main))
    return {reason:'unclear',evidence:cut(deadline,135)};
  return {reason:'other'};
}

function assess(row,source,context){
  const {portrait,now,window,excluded,wanted}=context;
  const status=recordStatus(row,window);
  if(['ended','expired'].includes(status)||adverse.test(row.title))return {reason:'closed'};
  if(!source&&!row.manualImport)return {reason:'source'};
  if(status==='future'||publicationDay(row.publishedAt)>window.endDate)return {reason:'limited'};
  const info=terms(row);
  if(excluded.some(term=>excludedMatch(info.main,term)||term==='看广告'&&/广告支持|广告换|含广告|需观看视频/u.test(info.main)))
    return {reason:'excluded'};
  let {reason,evidence}=identify(row,info);
  if(['limited','closed','other'].includes(reason))return {reason,evidence};
  if(confirmedPublication(row)&&['unclear','conflict'].includes(reason)&&!/(?:长期|常设|永久|续期|免费档|免费层|免费版|每[天日周月].{0,10}免费额度)/u.test(info.main))return {reason:'other'};
  const facts=(portrait.facts||[]).filter(f=>!f.activityId||f.activityId===row.id);
  const deal={id:row.id,title:row.title,url:row.url,body:info.body,aiAnalysis:info.analysis,deadline:publicationDay(row.expiresAt)};
  const match=matchOffer(deal,facts,now);
  if(match?.status==='expired')return {reason:'closed'};
  if(['ineligible','not_preferred'].includes(match?.status))return {reason:'blocked'};
  const verified=publicationDay(row.verifiedAt);
  if(!info.body||(!row.body&&!row.feedContentComplete)||status==='needs_refresh'||['short','stale','empty'].includes(row.contentStatus))reason='incomplete';
  else if(row.sourceStatus!=='active'||!verified||verified>window.endDate)reason='unverified';
  else if(verified<window.startDate)reason='stale';
  const bucket=['permanent','renewable'].includes(reason)?'long':['cycle','revalidate'].includes(reason)?'cycle':'review';
  const tags=[];
  const focus=row.title+' '+info.benefit;
  if(portrait.profile?.student==='yes'&&/学生|在读|高校|教育|Student|校园/iu.test(focus))tags.push('学生权益');
  if(portrait.profile?.developer==='yes'&&/开发者|代码|编程|API/iu.test(focus))tags.push('开发者权益');
  const preferred=wanted.find(term=>term.toUpperCase()==='AI'?/\bAI\b|大模型|模型|人工智能|代码审查|编程助手|Gemini|Copilot|ChatGPT|Claude|tokens?/iu.test(focus):localQueryMatches(focus,term));
  if(preferred)tags.push(preferred);
  const score=(tags.includes('学生权益')?8:0)+tags.length*2+(match?.status==='eligible'?5:match?.status==='needs_info'?3:0);
  return {bucket,reason,score,item:{id:row.id,title:row.title,url:row.url,sourceName:source?.name||row.subscriptionSourceName||'手动导入',
    verifiedDay:verified,reason,label:benefitReasons[reason],evidence:evidence||'',benefit:cut(info.benefit,155),conditions:cut(info.conditions,140),
    match:match?.status||'unverified',missing:(match?.missing||[]).map(x=>x.label).slice(0,2),tags,analyzed:!!info.analysis}};
}

// Rebuild from the current library each time, without rewriting article dates,
// calling a model, fetching external URLs or creating personal memories.
export function buildBenefits({records,sources,portrait={},now=new Date(),onDecision=()=>{}}){
  const window=monthWindow(now);
  const context={portrait,now,window,excluded:splitTerms(portrait.preferences?.excluded),wanted:splitTerms(portrait.preferences?.wanted)};
  const active=new Map(sources.filter(s=>s.enabled&&!s.deletedAt).map(s=>[s.key,s]));
  const rows=[],seen=new Set(),counts={long:0,cycle:0,review:0,out:0},reasons={};
  let undated=0;
  for(const row of records){
    const source=row.sourceKeys?.map(k=>active.get(k)).find(Boolean);
    if(!confirmedPublication(row))undated++;
    let result=assess(row,source,context);
    if(result.item){
      if(seen.has(row.url))result={reason:'duplicate'};
      else{seen.add(row.url);rows.push(result);}
    }
    const bucket=result.bucket||'out';
    counts[bucket]++;
    reasons[result.reason]=(reasons[result.reason]||0)+1;
    onDecision(row,{bucket,reason:result.reason,label:benefitReasons[result.reason],evidence:result.item?.evidence||result.evidence||''});
  }
  rows.sort((a,b)=>b.score-a.score||(b.item.verifiedDay||'').localeCompare(a.item.verifiedDay||'')||a.item.title.localeCompare(b.item.title,'zh-CN'));
  return {day:window.endDate,window,total:records.length,undated,counts,reasons,items:rows.map(({bucket,item})=>({...item,bucket}))};
}
