import {activityFromAnalysis,evaluatePortraitActivity,explicitOfferTerms} from './portrait.mjs';

const explicitRequirements = [
  [/(?:^|[\s，：])(?:仅限在读学生|须为在读学生|必须是(?:全日制)?在读学生)(?=$|[\s，])/u, 'student', 'yes'],
  [/(?:^|[\s，：])(?:须|必须)(?:使用|提供)(?:有效的?)?学校邮箱/u, 'schoolEmail', 'yes'],
  [/(?:^|[\s，：])(?:仅限已认证开发者|须完成开发者认证)/u, 'developer', 'yes'],
];
const cardRule=/(?:^|[\s，：])(?:仅限|须|必须)持有(工商银行|招商银行|农业银行)(信用卡|借记卡)(?:的用户|用户)?(?=$|[\s，])/u;
const bankCodes={'工商银行':'icbc','招商银行':'cmb','农业银行':'abc'};

export const offerMatchLabels = {
  eligible:'已知条件符合', needs_info:'待补条件', unverified:'规则待核验',
  ineligible:'条件不符', expired:'已过期', not_preferred:'不符合参与偏好',
};

export function offerActivity(deal) {
  if (deal.aiAnalysis?.status==='complete') return activityFromAnalysis(deal);
  if (deal.requirements?.length) return activityFromAnalysis(deal);
  const text = `${deal.title || ''}\n${deal.body || ''}`.slice(0, 4500);
  const {digest,terms:requirements}=explicitOfferTerms(deal);
  if(digest)return null;
  const sentences=text.split(/[。；！？\n]/u).filter(line=>!/或|任选|也可|不限|除外|不再/u.test(line));
  for (const [pattern, field, value] of explicitRequirements) {
    const evidence = sentences.map(line=>line.match(pattern)?.[0]).find(Boolean)?.trim().replace(/^[，：]/u,'');
    if (evidence) requirements.push({field, value, op:'eq', evidence, label:evidence});
  }
  const card=sentences.map(line=>line.match(cardRule)).find(Boolean);
  if(card)requirements.push({field:'cardType',bank:bankCodes[card[1]],value:card[2]==='信用卡'?'credit':'debit',op:'eq',evidence:card[0].trim(),label:card[0].trim()});
  if (!requirements.length) return null;
  return {...activityFromAnalysis({...deal, requirements, rulesVerified:true}), reviewRequired:true};
}

export function matchOffer(deal, facts, now) {
  const activity = offerActivity(deal);
  return activity ? {...evaluatePortraitActivity(activity, facts, now), reviewRequired:activity.reviewRequired===true} : null;
}
