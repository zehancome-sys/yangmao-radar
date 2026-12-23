// Explicit feedback + transparent keyword rules, not model training.
export const feedbackVocabulary=['微信立减金','支付宝立减金','话费','现金红包','消费券','免费会员','学生','API','AI','看广告','开户','证券','代充','抽奖','任务','流量'];
const aliases={'支付立减':['立减','支付优惠'],'免费会员':['免费会员','会员免费','会员','学生专享'],'AI':['AI','API','人工智能','开发者','软件工具']};
const matches=(text,term)=>term==='看广告'?!/(?:无需|不用|不需要|不必)看.{0,3}广告/.test(text)&&/看.{0,6}广告|观看广告/.test(text):(aliases[term]||[term]).some(t=>text.toLowerCase().includes(t.toLowerCase()));
export function splitTerms(text=''){return [...new Set(String(text).split(/[\n,，;；、]+/).map(s=>s.trim()).filter(Boolean))].slice(0,20);}
// Keep ignored articles for undo, but use active membership for counts and collection buttons.
export function collectionCounts(deals,feedback={}){
  const ignored=deals.filter(deal=>feedback[deal.id]==='skip').length;
  return {active:deals.length-ignored,ignored,total:deals.length};
}
export function collectionStatus(deals,feedback={},url){
  const deal=deals.find(row=>row.articleUrl===url),ignored=Boolean(deal&&feedback[deal.id]==='skip');
  return {deal,ignored,collected:Boolean(deal&&!ignored)};
}
export function restoreCollectedDeal(deals,feedback,url){
  const {deal,ignored}=collectionStatus(deals,feedback,url);
  if(!ignored)return false;
  delete feedback[deal.id];return true;
}
export function preferenceSignals(deals,feedback={},settings={}){
  const votes=new Map();const sources={};
  for(const deal of deals){const vote=feedback[deal.id];if(!['want','skip'].includes(vote))continue;const sign=vote==='want'?1:-1;for(const term of feedbackVocabulary)if(deal.title.toLowerCase().includes(term.toLowerCase()))votes.set(term,(votes.get(term)||0)+sign);for(const id of deal.sourceIds||[])sources[id]=(sources[id]||0)+sign;}
  const wanted=[...new Set([...splitTerms(settings.wanted),...[...votes].filter(([,v])=>v>0).map(([k])=>k)])];
  // A disliked article does not prove that every topic in its title is unwanted.
  const excluded=splitTerms(settings.excluded);
  return {wanted,excluded,sources};
}
export function feedbackRank(deals,feedback,settings,includeSkipped=false){
  const signals=preferenceSignals(deals,feedback,settings);const contains=matches;
  return deals.map((deal,index)=>{const text=deal.title;const reasons=signals.wanted.filter(t=>contains(text,t));const excluded=signals.excluded.filter(t=>contains(text,t));const vote=feedback[deal.id];const sourceScore=(deal.sourceIds||[]).reduce((n,id)=>n+(signals.sources[id]||0),0);return {...deal,preference:{vote,reasons,excluded,score:(vote==='want'?100:0)+reasons.length*10+Math.min(3,Math.max(-3,sourceScore))-(vote==='skip'?100:0)-excluded.length*20},_index:index};}).filter(d=>includeSkipped||d.preference.vote!=='skip'&&!d.preference.excluded.length).sort((a,b)=>b.preference.score-a.preference.score||a._index-b._index).map(({_index,...d})=>d);
}
export function searchDirections(deals,feedback,settings,profile={}){const {wanted,excluded}=preferenceSignals(deals,feedback,settings);const identity=[];if(profile.student==='yes'||profile.student===true)identity.push('学生 免费会员');if(profile.developer==='yes'||profile.developer===true)identity.push('开发者 软件优惠');return {queries:[...new Set([...wanted.slice(0,5),...identity])],excluded};}

// Shared by the server, evaluation and browser so that hiding an article
// backfills the same daily slots as a fresh recommendation request.
export function rankToday(a,b){
  return b.score-a.score
    ||(b.publishedDay||'').localeCompare(a.publishedDay||'')
    ||a.id.localeCompare(b.id);
}

export function dailyPicks(ranked,limit){
  const picks=[],titles=new Set(),urls=new Set(),counts=new Map();
  for(const cap of [Math.ceil(limit/2),Infinity]){
    for(const row of ranked){
      if(picks.length>=limit)return picks;
      if(row.score<=0||!row.publishedDay||(counts.get(row.topic)||0)>=cap)continue;
      const key=row.title.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
      if(!key||titles.has(key)||urls.has(row.url))continue;
      titles.add(key);urls.add(row.url);
      counts.set(row.topic,(counts.get(row.topic)||0)+1);
      picks.push(row);
    }
  }
  return picks;
}
