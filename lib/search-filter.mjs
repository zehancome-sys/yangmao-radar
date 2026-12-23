import {SearchError,safeArticleUrl} from './bocha.mjs';
import {monthWindow,publicationDay} from './scoped-search.mjs';

export function prepareFilterInput(input,now=new Date()){
  if(!input||!Array.isArray(input.items)||!input.items.length||input.items.length>20)throw new SearchError('INVALID_FILTER_INPUT','AI 筛选每次支持 1—20 条搜索结果',400);
  const seen=new Set();
  const items=input.items.map((hit,index)=>{
    const url=safeArticleUrl(hit?.url);if(!url)throw new SearchError('INVALID_FILTER_INPUT','条目原文地址无效',400);
    const id=String(hit.id||`item-${index}`).slice(0,120);if(seen.has(id))throw new SearchError('INVALID_FILTER_INPUT','条目编号重复',400);seen.add(id);
    return {id,url,title:String(hit.title||'').slice(0,500),publishedAt:typeof hit.publishedAt==='string'?hit.publishedAt.slice(0,100):null,text:String(hit.summary||hit.snippet||'').slice(0,3000)};
  });
  return {query:String(input.query||'').slice(0,200),preferences:{wanted:String(input.preferences?.wanted||'').slice(0,1000),excluded:String(input.preferences?.excluded||'').slice(0,1000)},items,window:monthWindow(now)};
}
export function validateFilterOutput(result,input){
  if(!Array.isArray(result?.items))throw new SearchError('AI_FILTER_FORMAT','AI 筛选返回格式有误，保留原始结果',502);
  const byId=new Map(),seen=new Set();
  for(const row of result.items){if(!row||typeof row.id!=='string')continue;if(seen.has(row.id)){byId.delete(row.id);continue;}seen.add(row.id);byId.set(row.id,row);}
  const ids=input.items.map(i=>i.id);
  return input.items.map((hit,index)=>{
    const row=byId.get(hit.id);let decision=['keep','review','drop'].includes(row?.decision)?row.decision:'review';
    let reason=typeof row?.reason==='string'?row.reason.slice(0,200):'AI 未给出完整判断，需人工核验';
    const evidence=typeof row?.evidence==='string'?row.evidence.slice(0,500):'';
    const grounded=Boolean(evidence)&&(hit.title+'\n'+hit.text+'\n'+(hit.publishedAt||'')).includes(evidence);
    if(!grounded&&decision!=='review'){decision='review';reason='AI 未提供可定位的原文依据，保留待核验';}
    if(row?.reasonCode==='duplicate'){
      const prior=ids.indexOf(row.duplicateOf);const original=input.items[prior];
      if(prior<0||prior>=index||!(hit.url===original.url||new URL(hit.url).hostname===new URL(original.url).hostname&&hit.title.trim()&&hit.title===original.title&&hit.text.trim()&&hit.text===original.text)){decision='review';reason='重复关系无法确认，保留待核验';}
    }
    const day=publicationDay(hit.publishedAt);
    if(decision==='drop'&&row?.reasonCode==='expired'&&!/已结束|已过期|已失效/.test(evidence)){
      const date=/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(evidence);
      const deadline=date?publicationDay(`${date[1]}-${date[2]}-${date[3]}`):null;
      if(!/截止|结束|有效期/.test(evidence)||!deadline||deadline>=input.window.endDate){decision='review';reason='结束时间证据不足，保留待核验';}
    }
    if(day&&(day<input.window.startDate||day>input.window.endDate)){decision='drop';reason='明确的发布日期不在最近一月范围内';}
    else if(!day&&decision==='keep'){decision='review';reason='发布日期尚未确认；'+reason;}
    return {id:hit.id,decision,reason,evidence:grounded?evidence:'',reasonCode:row?.reasonCode||'uncertain'};
  });
}
