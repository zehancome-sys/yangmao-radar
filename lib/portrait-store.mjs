import {compactMemory,PortraitFiles} from './portrait-memory.mjs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {SearchError} from './bocha.mjs';
import {feedbackRank} from '../dist/preferences.mjs';
import {factKey,factIsCurrent,snapshotFacts,materializeProfile,portraitFields,portraitBanks,validPortraitValue,portraitDay,normalizeActivity,evaluatePortraitActivity,makePortraitQuestions} from '../dist/portrait.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const clean=value=>String(value||'').trim().slice(0,2000);
function validateFact(input){
  if(!portraitFields[input.field]||!validPortraitValue(input.field,input.value))throw new SearchError('INVALID_FACT','条件内容无效，请检查后重试',400);
  if(input.field==='cardType'&&!portraitBanks[input.bank])throw new SearchError('INVALID_FACT','请指定持卡银行',400);
  if(['platformNewUser','firstBinding','firstPayment','everSubscribed','membershipStatus'].includes(input.field)&&!clean(input.platform))throw new SearchError('INVALID_FACT','请指定平台名称',400);
  if(portraitFields[input.field].activityScoped&&!clean(input.activityId))throw new SearchError('INVALID_FACT','此条件须绑定具体活动',400);
  if(input.validUntil&&(!/^\d{4}-\d{2}-\d{2}$/.test(input.validUntil)||!Number.isFinite(+new Date(input.validUntil))))throw new SearchError('INVALID_FACT','有效期日期无效',400);
  return {field:input.field,value:structuredClone(input.value),bank:input.bank,platform:input.platform?clean(input.platform).slice(0,80):undefined,activityId:input.activityId?clean(input.activityId).slice(0,150):undefined,period:input.period?clean(input.period).slice(0,60):undefined,validUntil:input.validUntil||null};
}
export function validatePortraitDrafts(result,text){
  const rows=[];
  for(const input of Array.isArray(result?.facts)?result.facts.slice(0,30):[]){
    try{const row=validateFact(input);if(typeof input.evidence!=='string'||!input.evidence.trim()||!text.includes(input.evidence))continue;rows.push({...row,evidence:input.evidence.slice(0,500)});}catch{/* Unsupported model guesses are not memories. */}
  }
  return rows.filter((r,i)=>rows.findIndex(x=>factKey(x)===factKey(r))===i);
}
// Never let model prose redefine an answer. For participation, constrain the
// predicate, polarity and period; the short name must be copied from the title.
function validatedQuestion(q,raw){
  if(typeof raw!=='string')return null;
  const text=raw.trim().replace(/\?$/u,'？');
  if(text===q.text)return text;
  if(text.length>80||/[\r\n<>]|https?:|密码|验证码|卡号|身份证|密钥/iu.test(text))return null;
  if(q.field==='participated'){
    const match=text.match(/^(?:你)?(本月|这个月|今天|今日|之前|此前)(?:你)?(?:已经|是否已经|是否|有)?(?:参加|参与)过(?:「([^「」？]{2,22})」(?:这项活动|活动)?|这项活动|这个活动)(?:了吗|吗|了)?？$/u);
    if(!match)return null;
    const periods=q.cycle==='month'?['本月','这个月']:q.cycle==='day'?['今天','今日']:q.period?[]:['之前','此前'];
    if(!periods.includes(match[1]))return null;
    if(match[2]&&!q.activities[0].title.includes(match[2]))return null;
    return text;
  }
  const variants={
    schoolEmail:/^你(?:现在|目前)?有(?:一个)?(?:能用|可用|可以使用|能正常使用|可正常使用)的(?:学校|校园)邮箱吗？$/u,
    student:/^你(?:现在|目前)?(?:还)?是(?:一名)?在读学生吗？$/u,
    educationVerification:/^你(?:现在|目前)?(?:可以|能)完成(?:学生|在读)(?:身份)?认证吗？$/u,
    currentCity:/^你(?:现在|目前)(?:在|位于)哪个城市？$/u,
    allowPaid:/^你(?:愿意|能接受|可以接受)为(?:参加)?(?:这项|这个)?活动额外(?:付费|花钱|支付费用)吗？$/u,
    allowBinding:/^你(?:愿意|可以接受|能接受)绑定支付方式吗？$/u,
    allowAutoRenew:/^你(?:愿意开启|可以接受|能接受)自动续费吗？$/u,
    maxExtraSpend:/^你(?:每次|为一项活动)最多(?:愿意|能接受)额外(?:支付|花)多少元？$/u,
    maxMinutes:/^你(?:每次|为一项活动)最多(?:愿意|能接受)花多少分钟？$/u,
  };
  if(variants[q.field]?.test(text))return text;
  // For bank, platform and other scoped fields keep the complete predicate.
  const prefix=text.match(/^关于「([^「」？]{2,22})」，/u);
  if(prefix&&q.activities.length===1&&q.activities[0].title.includes(prefix[1])&&text.slice(prefix[0].length)===q.text)return text;
  return null;
}
export class PortraitStore{
  constructor({filePath=path.join(root,'.runtime','portrait.json'),now=()=>new Date()}={}){
    this.filePath=filePath;this.files=new PortraitFiles(filePath);this.now=now;
    this.data=null;this.loading=null;this.writes=Promise.resolve();
  }
  async load(){
    if(!this.loading)this.loading=(async()=>{
      const data=await this.files.load(),now=this.now();
      const before=JSON.stringify(data);
      data.version=2;
      compactMemory(data,now);
      if(before!==JSON.stringify(data))await this.files.save(data);
      this.data=data;this.cleanDay=portraitDay(now);
    })();
    await this.loading;
  }
  enqueue(fn){
    const task=this.writes.then(async()=>{await this.load();return fn();});
    this.writes=task.catch(()=>{});
    return task;
  }
  async cleanup(){
    await this.load();
    if(this.cleanDay===portraitDay(this.now()))return;
    await this.enqueue(async()=>{
      const now=this.now(),day=portraitDay(now);
      if(this.cleanDay===day)return;
      const data=structuredClone(this.data);
      compactMemory(data,now);
      if(JSON.stringify(data)!==JSON.stringify(this.data)){
        data.revision++;
        await this.files.save(data);
        this.data=data;
      }
      this.cleanDay=day;
    });
  }
  async change(input,fn){
    await this.cleanup();
    await this.enqueue(async()=>{
      if(input.revision!==undefined&&input.revision!==this.data.revision)throw new SearchError('PORTRAIT_CONFLICT','画像已在另一处更新，请刷新后再保存',409);
      const data=structuredClone(this.data);
      fn(data);
      compactMemory(data,this.now());
      if(JSON.stringify(data)===JSON.stringify(this.data))return;
      data.revision++;
      await this.files.save(data);
      this.data=data;
    });
    return this.state();
  }
  async activityRecords(offset=0){
    if(!Number.isSafeInteger(offset)||offset<0)throw new SearchError('ACTIVITY_PAGE','活动记录页码无效',400);
    await this.cleanup();await this.writes;
    const all=this.data.facts.filter(f=>f.activityId).reverse();
    const start=Math.min(offset,Math.max(0,Math.floor((all.length-1)/20)*20));
    return {offset:start,total:all.length,limit:20,rows:all.slice(start,start+20).map(f=>({...f,current:factIsCurrent(f,this.now())}))};
  }
  put(d,input,source){
    const row=validateFact(input),key=factKey(row),existing=d.facts.find(f=>f.key===key&&f.status==='confirmed');
    if(existing&&JSON.stringify(existing.value)===JSON.stringify(row.value)&&existing.validUntil===(row.validUntil||null))return existing;
    if(existing)existing.status='superseded';
    const saved={...row,id:randomUUID(),key,kind:portraitFields[row.field].preference?'preference':'fact',status:'confirmed',source,confirmedAt:this.now().toISOString()};d.facts.push(saved);
    delete d.suppressed[key];
    return saved;
  }
  activeFacts(d){
    const ids=new Set(d.activities.map(a=>a.id));
    return d.facts.filter(f=>!f.activityId||ids.has(f.activityId));
  }
  candidates(d=this.data,active=this.activeFacts(d)){
    const feedback=Object.fromEntries(d.activities.map(a=>[a.id,d.dismissed?.[a.id]?'skip':a.feedback]));
    const activities=feedbackRank(d.activities,feedback,d.preferences||{});
    const pending=new Set(d.drafts.filter(r=>r.status==='pending'&&r.questionKey&&(!r.validUntil||r.validUntil>=portraitDay(this.now()))).map(r=>r.questionKey));
    return makePortraitQuestions(activities,active,d.suppressed,this.now()).filter(q=>!pending.has(q.key));
  }
  round(d=this.data){return d.interview?.day===portraitDay(this.now())?d.interview:{day:portraitDay(this.now()),used:0};}
  spend(d){const round=this.round(d);if(round.used>=2)throw new SearchError('ROUND_COMPLETE','本轮已完成两题，请主动开始下一轮',409);d.interview={...round,used:round.used+1};d.selection=null;}
  question(d,key){
    if(this.round(d).used>=2)throw new SearchError('ROUND_COMPLETE','本轮已完成两题，请主动开始下一轮',409);
    const candidates=this.candidates(d),q=candidates.find(q=>q.key===key);
    if(q&&d.selection?.key===key&&d.selection.text&&d.selection.signature===this.selectionSignature(candidates,d))q.text=d.selection.text;
    if(!q)throw new SearchError('QUESTION_CHANGED','该问题已更新，请刷新画像后重试',409);return q;
  }
  answerValue(q,value){
    const typed=q.inputType==='number'&&typeof value==='string'&&value.trim()?Number(value):value;
    if(q.options.length?!q.options.some(([v])=>v===typed):!validPortraitValue(q.field,typed))throw new SearchError('INVALID_ANSWER','请选择或填写有效答案',400);
    return typed;
  }
  selectionSignature(questions,d=this.data){return createHash('sha256').update(JSON.stringify([questions,d.preferences,this.round(d)])).digest('hex');}
  async state({allForMatching=false}={}){
    await this.cleanup();await this.writes;const now=this.now(),data=this.data;
    const relevant=this.activeFacts(data);
    const questions=this.candidates(data,relevant),round=this.round(data),selection=data.selection?.signature===this.selectionSignature(questions)?data.selection:null;
    const pending=data.drafts.some(r=>r.status==='pending'&&r.questionKey&&(!r.validUntil||r.validUntil>=portraitDay(now)));
    const selected=questions.find(q=>q.key===selection?.key)||questions[0];
    if(selected&&selection?.text)selected.text=selection.text;
    const personal=relevant.filter(f=>!f.activityId);
    const facts=(allForMatching?data.facts:relevant)
      .map(f=>({...f,current:factIsCurrent(f,now)}));
    return {revision:data.revision,legacyImported:data.legacyImported,profile:materializeProfile(data.profile,personal,now),preferences:data.preferences,
      memory:{day:this.cleanDay,activityCount:data.facts.length-personal.length},
      facts,drafts:data.drafts.filter(d=>d.status==='pending'&&(!d.validUntil||d.validUntil>=portraitDay(now))),
      questions,interview:{...round,limit:2,complete:round.used>=2,pending,question:round.used<2&&!pending?selected||null:null,selection:selection?'ai':'rules',aiWording:Boolean(selection?.text),dismissedCount:Object.keys(data.dismissed||{}).length},matches:data.activities.map(a=>({...evaluatePortraitActivity(a,relevant,now),reviewRequired:a.reviewRequired===true})),
      updatedAt:personal.at(-1)?.confirmedAt||null};
  }
  async migrate(input){return this.change({},d=>{
    if(d.legacyImported)return;d.legacyImported=true;
    if(input.profile&&typeof input.profile==='object'&&!Array.isArray(input.profile)){
      d.profile=structuredClone(input.profile);d.preferences=input.preferences||{};
      for(const row of snapshotFacts(d.profile))this.put(d,{...row,...(row.field==='currentCity'?{validUntil:portraitDay(this.now())}:{})},{kind:'legacy',text:'迁移自已保存的个人条件'});
    }
  });}
  async saveProfile(input){return this.change(input,d=>{
    if(!input.profile||typeof input.profile!=='object'||Array.isArray(input.profile))throw new SearchError('INVALID_PROFILE','请填写有效的个人条件',400);
    const rows=snapshotFacts(input.profile),keys=new Set(rows.map(factKey));
    for(const row of d.facts)if(row.status==='confirmed'&&factIsCurrent(row,this.now())&&!row.activityId&&!keys.has(row.key))row.status='superseded';
    for(const row of rows){
      const old=d.facts.find(f=>f.key===factKey(row)&&f.status==='confirmed');
      // Editing another field must not renew an expired condition.
      if(old&&JSON.stringify(old.value)===JSON.stringify(row.value)&&row.validUntil===undefined)row.validUntil=old.validUntil;
      if(row.field==='currentCity'&&row.validUntil===undefined)row.validUntil=portraitDay(this.now());
      this.put(d,row,{kind:'form',text:'本人在个人条件中填写'});
    }
    d.profile=structuredClone(input.profile);d.preferences=input.preferences||d.preferences;
  });}
  async setActivities(input){return this.change({},d=>{
    if(!Array.isArray(input.activities)||input.activities.length>100)throw new SearchError('INVALID_ACTIVITIES','每次最多匹配100条活动',400);
    d.activities=input.activities.map(a=>{const row=normalizeActivity(a);if(row)row.reviewRequired=a.reviewRequired===true;return row;}).filter(Boolean);
  });}
  async savePreferences(input){return this.change(input,d=>{
    d.preferences={wanted:clean(input.wanted).slice(0,1000),excluded:clean(input.excluded).slice(0,1000)};
  });}
  async answer(input){
    let feedback;const state=await this.change(input,d=>{
      const question=this.question(d,input.key),before=d.activities.map(a=>evaluatePortraitActivity(a,d.facts,this.now()));
      this.spend(d);
      if(input.value==='dismiss'){
        d.dismissed||={};for(const a of question.activities)d.dismissed[a.id]=this.now().toISOString();
        feedback={message:'已隐藏这些活动的追问，没有修改个人条件'};return;
      }
      if(['skip','unknown'].includes(input.value)){
        d.suppressed[question.key]=new Date(+this.now()+(input.value==='skip'?7:1)*86400000).toISOString();
        feedback={message:input.value==='skip'?'已暂缓七天，没有记成不满足':'已暂缓一天，没有记成不满足'};return;
      }
      const value=this.answerValue(question,input.value);
      const fact=this.put(d,{...question,value,...(question.field==='currentCity'?{validUntil:portraitDay(this.now())}:{})},{kind:'answer',text:question.text+' '+(question.options.find(([v])=>v===value)?.[1]??value),activities:question.activities});
      const changed=d.activities.map(a=>evaluatePortraitActivity(a,d.facts,this.now())).filter((a,i)=>a.status!==before[i].status).map(a=>({id:a.id,title:a.title,status:a.status}));
      feedback={message:`已记住「${question.label}」，${changed.length} 条活动的判断已更新`,factId:fact.id,changed};
    });return {...state,feedback};
  }
  async nextRound(input){return this.change(input,d=>{d.interview={day:portraitDay(this.now()),used:0};d.selection=null;});}
  async restoreDismissed(input){return this.change(input,d=>{d.dismissed={};});}
  async selectQuestion(input,run){
    if(this.selecting)return this.selecting;
    this.selecting=(async()=>{
      const state=await this.state();if(input.revision!==undefined&&input.revision!==state.revision)throw new SearchError('PORTRAIT_CONFLICT','画像已更新，请刷新后再选题',409);
      if(!state.interview.question||state.interview.selection==='ai')return state;
      const candidates=state.questions.map((q,i)=>({
        id:String(i),field:q.field,question:q.text,scope:q.scope,cycle:q.cycle,resolves:q.resolves,
        activities:q.activities.slice(0,3).map(({title,evidence})=>({title,evidence})),options:q.options
      }));
      let result;try{result=await run({candidates});}catch{return {...await this.state(),notice:'AI 选题暂不可用，继续使用本地排序；个人条件未修改'};}
      const index=candidates.findIndex(q=>q.id===result?.candidateId);
      if(index<0)return {...await this.state(),notice:'AI 未选出有效问题，继续使用本地排序'};
      const signature=this.selectionSignature(state.questions);
      const selected=state.questions[index],text=validatedQuestion(selected,result.question);
      const updated=await this.change({revision:state.revision},d=>{
        if(signature!==this.selectionSignature(this.candidates(d),d))throw new SearchError('QUESTION_CHANGED','可选问题已变化，请重新选题',409);
        d.selection={signature,key:selected.key,text};
      });
      return text?updated:{...updated,notice:'AI 已选题，问法沿用本地版本以保持选项含义一致'};
    })();try{return await this.selecting;}finally{this.selecting=null;}
  }
  async interpretAnswer(input,run){
    const state=await this.state();if(input.revision!==undefined&&input.revision!==state.revision)throw new SearchError('PORTRAIT_CONFLICT','画像已更新，请刷新后再回答',409);
    const question=this.question(this.data,input.key);
    if(typeof input.text!=='string'||!input.text.trim()||input.text.length>1000)throw new SearchError('INVALID_ANSWER','请填写1—1000字的回答',400);
    const result=await run({question:{text:question.text,field:question.field,scope:question.scope,options:question.options,inputType:question.inputType,activities:question.activities},text:input.text});
    let value;try{value=this.answerValue(question,result?.value);}catch{/* Never coerce an unsupported answer into a fact. */}
    if(result?.clear!==true||value===undefined||typeof result.evidence!=='string'||!result.evidence.trim()||!input.text.includes(result.evidence))return {...await this.state(),notice:'回答还不能明确对应一个选项，请补充说明或直接选择；没有写入画像'};
    return this.change({revision:state.revision},d=>{
      this.question(d,input.key);this.spend(d);
      const row=validateFact({...question,value,...(question.field==='currentCity'?{validUntil:portraitDay(this.now())}:{})});
      d.drafts.push({...row,id:randomUUID(),questionKey:question.key,questionText:question.text,scope:question.scope,activities:question.activities,evidence:result.evidence.slice(0,1000),answerText:input.text,status:'pending',createdAt:this.now().toISOString()});
    });
  }
  async saveDrafts(input,result){
    const rows=validatePortraitDrafts(result,input.text);return this.change(input,d=>{
      for(const row of d.drafts)if(row.status==='pending'&&!row.questionKey)row.status='replaced';
      for(const row of rows)d.drafts.push({...row,id:randomUUID(),status:'pending',createdAt:this.now().toISOString()});
    });
  }
  async confirmDraft(input){let feedback;const state=await this.change(input,d=>{
    const row=d.drafts.find(r=>r.id===input.id&&r.status==='pending');if(!row)throw new SearchError('DRAFT_CHANGED','这条待确认信息已更新',409);
    if(input.reject){row.status='rejected';if(row.questionKey)d.suppressed[row.questionKey]=new Date(+this.now()+86400000).toISOString();return;}
    if(row.validUntil&&row.validUntil<portraitDay(this.now()))throw new SearchError('DRAFT_EXPIRED','这条草稿已过有效期，请重新回答',409);
    const before=d.activities.map(a=>evaluatePortraitActivity(a,d.facts,this.now()));
    const fact=this.put(d,{...row,...(row.field==='currentCity'&&!row.validUntil?{validUntil:portraitDay(this.now())}:{})},{kind:'confirmed_draft',text:row.questionText?row.questionText+' 回答：'+row.answerText:row.evidence,activities:row.activities});row.status='confirmed';
    const changed=d.activities.map(a=>evaluatePortraitActivity(a,d.facts,this.now())).filter((a,i)=>a.status!==before[i].status).map(a=>({id:a.id,title:a.title,status:a.status}));
    feedback={message:`已确认并记住，${changed.length} 条活动的判断已更新`,factId:fact.id,changed};
  });return {...state,feedback};}
  async updateFact(input){return this.change(input,d=>{
    const row=d.facts.find(r=>r.id===input.id);if(!row||row.status==='superseded')throw new SearchError('FACT_CHANGED','这条信息已更新，请刷新后重试',409);
    if(input.action==='delete'){row.status='deleted';row.deletedAt=this.now().toISOString();return;}
    if(input.action==='restore'){if(d.facts.some(r=>r.key===row.key&&r.status==='confirmed'))throw new SearchError('FACT_CHANGED','已有更新的信息，请先修改当前记录',409);row.status='confirmed';delete row.deletedAt;return;}
    if(input.action==='renew'){
      row.status='superseded';this.put(d,{...row,value:input.value??row.value,validUntil:row.activityId?row.validUntil:row.field==='currentCity'?portraitDay(this.now()):input.validUntil||null},{kind:'reconfirmed',text:'本人修改或重新确认当前条件',activities:row.source?.activities});return;
    }
    throw new SearchError('INVALID_FACT_ACTION','不支持的画像操作',400);
  });}
}
