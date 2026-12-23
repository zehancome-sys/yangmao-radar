import {monthWindow,todayWindow,publicationDay} from './dates.mjs';
import {recordStatus,localQueryMatches,confirmedPublication} from './local-library.mjs';
import {contentOf,extractionStatus} from './article-content.mjs';
import {splitTerms,rankToday,dailyPicks} from '../dist/preferences.mjs';
import {matchOffer,offerActivity} from '../dist/offer-match.mjs';

const payments=/立减|支付优惠|消费券|支付红包|刷卡返现|满\s*\d+(?:元)?减\s*\d+/iu;
const banks={icbc:/工行|工商银行/u,cmb:/招行|招商银行/u,abc:/农行|农业银行/u,rcb:/农商/u};
const freeAccess=/免费|免付费|赠送|零成本|\bfree\b|[¥￥$]\s*0(?![.\d])|(?<![\d.])0\s*元(?:领|购|试)/iu;
const aiTools=/\bAI\b|人工智能|大模型|模型(?:调用|推理|免费|额度)|语音合成|视频生成|生图|OpenRouter|ChatGPT|Claude|Gemini|通义|千问|DeepSeek|魔搭|(?:tokens?|credits?)\b|(?:VLM|LLM)\b/iu;
const benefit=/会员|礼包|订阅|教育优惠|软件|权益|体验包|折扣|半价|优惠券|抵扣券|额度|积分|套餐|试用|代金券|API|credits?|tokens?|赠送|送\s*\d/iu;
const student=/学生|高校|在读|教育(?:优惠|计划)|校园/u;
const developer=/开发者|编程|开发工具|代码审查|\bAPI\b/iu;
const explicitFee=/\d+(?:\.\d+)?\s*(?:元|美元|日元)\s*(?:\/|每)\s*(?:月|年)|付费订阅/u;
const memberGift=/免费.{0,8}(?:大)?会员|会员(?:限时|可)?免费(?:领取|开通|使用|体验)|送.{0,6}会员/u;
const draw=/抽奖|抽卡|抽.{0,9}红包|抽现金|随机|非必中/u;
export const excludedMatch=(text,term)=>{
  if(term==='看广告')return /看.{0,5}广告|观看广告/u.test(text.replace(/(?:无需|不用|不需要|不必)(?:观看|看).{0,4}广告/gu,''));
  return text.toLowerCase().includes(term.toLowerCase());
};

// Only use the lead and grounded benefit evidence for broad topic detection.
// A related article or an affiliate link at the bottom is not the offer.
function signals(row,body,analysis,{wanted,profile,regions}){
  const title=row.title;
  const lead=body.slice(0,600).split(/相关推荐|相关阅读|猜你喜欢|更多线报|官方入口/u)[0];
  const quotes=(analysis?.entities||[]).filter(e=>e.kind==='benefit'&&e.quote&&body.includes(e.quote)).slice(0,4).map(e=>e.quote.slice(0,160));
  const text=[title,lead,...quotes].join('\n');
  const heldBank=(profile.banks||[]).some(key=>banks[key]?.test(title));
  const bankReward=heldBank&&/红包|礼包|返现|优惠|权益|消费金|刷卡|体验金/u.test(title)&&!/证券开户|开证券账户/u.test(title);
  const bank=payments.test(title)||bankReward||payments.test(lead)&&/支付|银行卡|银行|消费|云闪付/u.test(title);
  const isStudent=student.test(title);
  const isDeveloper=developer.test(title);
  const identity=(isStudent||isDeveloper)&&(benefit.test(title)||freeAccess.test(text));
  const free=freeAccess.test(text);
  const member=!explicitFee.test(title)&&(memberGift.test(title)||identity);
  const ai=aiTools.test(text)&&(free||/试用|体验包|赠送|返还|回归|抵扣券|新人|优惠券/u.test(title))
    &&!explicitFee.test(title)&&!/(?:提现|签到领红包|抽现金)/u.test(title);
  const keywords=wanted.filter(term=>{
    if(term==='免费会员')return member&&free&&/会员|订阅|教育优惠/u.test(text);
    if(term.toUpperCase()==='AI')return ai;
    if(term==='银行卡优惠')return bankReward;
    if(term==='支付立减')return payments.test(title);
    return localQueryMatches(text,term);
  });
  if(!bank&&!member&&!keywords.length)return null;
  const location=bank&&regions.find(region=>text.includes(region));
  const reasons=[];
  let score=0;
  if(location){score+=5;reasons.push('原文提到'+location);}
  if(bank&&heldBank){score+=5;reasons.push('标题提到已填写的持卡银行');}
  if(bank&&payments.test(title))score+=4;
  if(member&&isStudent&&profile.student==='yes'){score+=5;reasons.push('与在读身份相关');}
  else if(member&&isDeveloper&&profile.developer==='yes'){score+=4;reasons.push('符合开发者方向');}
  else if(member&&isStudent)reasons.push('标题提到学生权益');
  if(keywords.length){score+=Math.min(4,2*keywords.length);reasons.push('符合偏好「'+keywords.slice(0,2).join('、')+'」');}
  if(freeAccess.test(title))score+=2;
  if(!reasons.length)reasons.push(bank?'银行或支付优惠，门槛待核验':'会员与身份权益，门槛待核验');
  if(draw.test(title)){score-=3;reasons.push('奖励不固定');}
  if(/限新|新人|新客|受邀|邀请注册|仅限海外|指定高校|需申请|审核通过/u.test(title))score-=2;
  if(/需安装|专属邀请|付费套餐/u.test(text))score-=3;
  if(/(?:仅限|限参与|需为|只面向).{0,32}(?:指定高校|伙伴大学|合作院校|海外高校|美国|英国|日本|军人|维护者|企业客户)|教师专属|退伍军人/u.test(text)){
    score-=6;reasons.push('有额外身份或地区限制');
  }
  return {score,topic:bank?'payments':member?'memberships':'preferences',reasons};
}

export const dailyLimit=8;

function shortlist({records,sources,portrait={},now=new Date(),onFilter=()=>{}},window=todayWindow(now)){
  const day=window.endDate;
  const active=new Map(sources.filter(s=>s.enabled&&!s.deletedAt).map(s=>[s.key,s]));
  const wanted=splitTerms(portrait.preferences?.wanted),excluded=splitTerms(portrait.preferences?.excluded);
  const profile=portrait.profile||{};
  const regions=[...new Set([...(profile.regions||[]),profile.currentCity].filter(x=>x&&x!=='unknown'))];
  const candidates=[],screening={considered:0,excluded:0,topic:0};
  for(const row of records){
    const owner=row.sourceKeys?.map(key=>active.get(key)).find(Boolean);
    if(!owner&&!row.manualImport){onFilter(row,'source');continue;}
    const publication=recordStatus(row,window);
    if(['ended','expired','old','future'].includes(publication)){onFilter(row,publication);continue;}
    if(/^(?:\[|【)?(?:已结束|已过期|已领完)/u.test(row.title)){onFilter(row,'ended');continue;}
    // Publication is independent of collection, source verification and expiry.
    // Apply the same gate to every topic, overflow rows and the extraction queue.
    const publishedDay=publicationDay(confirmedPublication(row));
    if(!publishedDay){onFilter(row,publication==='needs_refresh'?'needs_refresh':'unknown');continue;}
    if(publishedDay<window.startDate||publishedDay>day){onFilter(row,'date');continue;}
    if(publication==='missing_content'){onFilter(row,'missing_content');continue;}
    screening.considered++;
    const body=contentOf(row);
    if(excluded.some(term=>excludedMatch(row.title+'\n'+body,term))){screening.excluded++;onFilter(row,'excluded');continue;}
    const analysis=extractionStatus(row)==='complete'?row.extraction:null;
    const topic=signals(row,body,analysis,{wanted,profile,regions});
    if(!topic){screening.topic++;onFilter(row,'topic');continue;}
    const deadline=publicationDay(row.expiresAt);
    const score=topic.score+(deadline===day?4:0)+(publishedDay===day?3:0)+2;
    const item={...topic,id:row.id,title:row.title,url:row.url,sourceName:owner?.name||row.subscriptionSourceName||'手动导入',
      publishedDay,deadline,score,analyzed:!!analysis};
    candidates.push({row,body,analysis,item});
  }
  return {day,activeSources:active.size,candidates,screening};
}

// Before spending model quota, prioritize new or updated public offers. Only
// the subscription worker invokes the model, never a dashboard or profile read.
export function extractionQueue(context){
  const {candidates}=shortlist(context);
  return candidates.filter(({row})=>!row.manualImport&&row.inputKind!=='pasted'&&row.subscriptionSourceId)
    .sort((a,b)=>b.item.score-a.item.score||String(b.row.lastSeenAt).localeCompare(String(a.row.lastSeenAt)))
    .map(({row})=>row.id);
}

export function buildToday(context){
  return rankedFeed(context,todayWindow(context.now));
}

// The longer window is an offline control only, never an option on /api/today.
export function compareMonth(context){
  return rankedFeed(context,monthWindow(context.now));
}

function rankedFeed(context,window){
  const {portrait={},now=new Date(),includeActivities=false,onFilter=()=>{},ignored=[]}=context;
  const {day,activeSources,candidates,screening}=shortlist({...context,now},window);
  const hidden=new Set(ignored);
  const personal=[],byActivity=new Map();
  for(const fact of portrait.facts||[]){
    if(!fact.activityId){personal.push(fact);continue;}
    if(!byActivity.has(fact.activityId))byActivity.set(fact.activityId,[]);
    byActivity.get(fact.activityId).push(fact);
  }
  const ranked=[];
  for(const {row,body,analysis,item} of candidates){
    if(hidden.has(row.url)){onFilter(row,'ignored');continue;}
    const deal={id:row.id,title:row.title,url:row.url,body,aiAnalysis:analysis,deadline:item.deadline};
    const facts=byActivity.has(row.id)?personal.concat(byActivity.get(row.id)):personal;
    const match=matchOffer(deal,facts,now);
    if(match&&['expired','ineligible','not_preferred'].includes(match.status)){onFilter(row,match.status);continue;}
    item.match=match?.status||'unverified';
    item.missing=match?.missing?.slice(0,2).map(r=>r.label)||[];
    if(item.match==='eligible')item.score+=6;
    if(item.match==='needs_info')item.score+=item.missing.length===1?4:2;
    if(includeActivities&&item.match!=='unverified')item.activity=offerActivity(deal);
    ranked.push(item);
  }
  ranked.sort(rankToday);
  const picks=dailyPicks(ranked,dailyLimit);
  return {day,window,activeSources,screening,limit:dailyLimit,shortlisted:candidates.length,
    featured:picks.map(r=>r.id),recent:ranked,review:[]};
}
