import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {isIP} from 'node:net';
import {SearchError} from './bocha.mjs';
import {publicAddress} from './collector.mjs';
import {normalizePlatformAccounts} from '../dist/profile.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const configPath=path.join(root,'.env.ai');
export const aiDefaults={baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen-plus',embeddingEnabled:true,embeddingBaseUrl:'',embeddingModel:'text-embedding-v3',embeddingDimensions:1024,sendEmbeddingDimensions:true};
function modelBase(value){
  let u;try{u=new URL(value);}catch{throw new SearchError('AI_CONFIG','模型地址无效',400);}
  const host=u.hostname.replace(/\.$/,'');
  if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||host.includes(':')||isIP(host)&&!publicAddress(host)||!host.includes('.'))throw new SearchError('AI_CONFIG','请填写公开服务的 HTTPS Base URL，不带密钥、查询参数或接口末尾路径',400);
  if(/\/(chat\/completions|embeddings|responses)\/?$/.test(u.pathname))throw new SearchError('AI_CONFIG','请填写 Base URL（通常以 /v1 结尾），不要填写 /chat/completions 或 /embeddings',400);
  return u.href.replace(/\/$/,'');
}
export function validateAIConfig(input,previous={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new SearchError('AI_CONFIG','模型配置格式无效',400);
  const c={...aiDefaults,...previous};
  for(const key of ['baseUrl','model','embeddingModel','embeddingBaseUrl'])if(input[key]!==undefined)c[key]=String(input[key]).trim();
  if(input.apiKey)c.apiKey=String(input.apiKey).trim();
  if(input.embeddingApiKey)c.embeddingApiKey=String(input.embeddingApiKey).trim();
  for(const key of ['embeddingEnabled','sendEmbeddingDimensions'])if(input[key]!==undefined){if(typeof input[key]!=='boolean')throw new SearchError('AI_CONFIG','模型开关配置无效',400);c[key]=input[key];}
  if(input.embeddingDimensions!==undefined)c.embeddingDimensions=Number(input.embeddingDimensions);
  c.baseUrl=modelBase(c.baseUrl);
  if(c.embeddingBaseUrl)c.embeddingBaseUrl=modelBase(c.embeddingBaseUrl);
  if(previous.apiKey&&c.baseUrl!==previous.baseUrl&&!String(input.apiKey||'').trim())throw new SearchError('AI_CONFIG','更换聊天接口地址时请重新填写该服务的密钥',400);
  if(previous.embeddingApiKey&&c.embeddingBaseUrl!==previous.embeddingBaseUrl&&!String(input.embeddingApiKey||'').trim()&&c.embeddingBaseUrl)throw new SearchError('AI_CONFIG','更换向量接口地址时请重新填写该服务的密钥',400);
  if(c.embeddingEnabled&&c.embeddingBaseUrl&&c.embeddingBaseUrl!==c.baseUrl&&!c.embeddingApiKey)throw new SearchError('AI_CONFIG','单独的向量服务需要填写它自己的 API Key',400);
  for(const key of ['model','embeddingModel'])if(!/^[\w./:-]{1,120}$/.test(c[key]))throw new SearchError('AI_CONFIG','模型名称无效',400);
  if(![64,128,256,512,768,1024,1536,2048,3072,4096].includes(c.embeddingDimensions))throw new SearchError('AI_CONFIG','向量维度无效',400);
  for(const key of ['apiKey','embeddingApiKey'])if(c[key]&&!/^[\x21-\x7e]{8,1024}$/.test(c[key]))throw new SearchError('AI_CONFIG','密钥格式无效',400);
  return c;
}
export async function loadAIConfig(filePath=configPath){
  let saved={};try{saved=JSON.parse(await fs.readFile(filePath,'utf8'));}catch(error){if(error.code!=='ENOENT')throw new SearchError('AI_CONFIG','无法读取本地模型配置',503);}
  return validateAIConfig(saved);
}
export async function saveAIConfig(input,filePath=configPath){
  const c=validateAIConfig(input,await loadAIConfig(filePath));
  if(!c.apiKey)throw new SearchError('AI_CONFIG','请填写模型密钥',400);
  await fs.writeFile(filePath,JSON.stringify(c,null,2),{mode:0o600});
  return publicAIConfig(c);
}
export function publicAIConfig(c){return {baseUrl:c.baseUrl,model:c.model,embeddingEnabled:c.embeddingEnabled,embeddingBaseUrl:c.embeddingBaseUrl,embeddingModel:c.embeddingModel,embeddingDimensions:c.embeddingDimensions,sendEmbeddingDimensions:c.sendEmbeddingDimensions,embeddingKeyConfigured:Boolean(c.embeddingApiKey),configured:Boolean(c.apiKey),authenticated:null};}

// One serial worker owns the on-disk vector database; secrets travel over stdin only.
export class AIWorker{
  constructor(){this.child=null;this.pending=null;this.queue=Promise.resolve();this.queued=0;this.sequence=0;}
  start(){
    if(this.child)return;
    const executable=path.join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
    const child=spawn(executable,['-u',path.join(root,'python','worker.py')],{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONUTF8:'1',MEM0_TELEMETRY:'false',ANONYMIZED_TELEMETRY:'false',CRAWL4AI_BASE_DIRECTORY:path.join(root,'.runtime')}});
    this.child=child;let buffer='';
    const fail=()=>{if(this.child===child)this.child=null;if(this.pending?.child===child){const p=this.pending;this.pending=null;clearTimeout(p.timer);p.reject(new SearchError('AI_WORKER','本地 AI 组件未就绪，请检查 Python 依赖',503));}};
    child.on('error',fail);child.on('exit',fail);
    child.stderr.on('data',()=>{}); // SDK diagnostics can include payloads; never relay them.
    child.stdin.on('error',fail);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      buffer+=chunk;if(Buffer.byteLength(buffer)>4_000_000){child.kill();fail();return;}
      let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);let msg;try{msg=JSON.parse(line);}catch{continue;}const p=this.pending;if(!p||p.child!==child||msg.id!==p.id)continue;this.pending=null;clearTimeout(p.timer);if(msg.ok)p.resolve(msg.result);else p.reject(new SearchError(msg.code||'AI_FAILED',msg.message||'AI 处理失败',msg.status||502));}
    });
  }
  call(action,data={},config={},timeout=150000){
    if(this.queued>=8)return Promise.reject(new SearchError('AI_BUSY','已有多个 AI 任务，请稍后重试',429));
    this.queued++;
    const result=this.queue.then(()=>new Promise((resolve,reject)=>{
      this.start();const child=this.child;const id=++this.sequence;
      const timer=setTimeout(()=>{if(this.pending?.id===id){this.pending=null;this.child=null;child.kill();reject(new SearchError('AI_TIMEOUT','AI 处理超时，请重试',504));}},timeout);
      this.pending={id,child,resolve,reject,timer};child.stdin.write(JSON.stringify({id,action,data,config})+'\n');
    }));
    this.queue=result.catch(()=>{}).finally(()=>this.queued--);return result;
  }
  close(){this.child?.kill();this.child=null;}
}

export function profileFacts(input={}){
  const p=input.profile||{},prefs=input.preferences||{},facts=[];
  const add=(kind,text)=>facts.push({kind,text:String(text).slice(0,600)});
  const banks={icbc:'工商银行',cmb:'招商银行',abc:'农业银行',rcb:'农商行'};
  if(p.currentCity&&p.currentCity!=='unknown')add('confirmed','本人填写的所在地：'+String(p.currentCity).slice(0,60));
  if(['yes','no'].includes(p.student))add('confirmed','本人填写的学生身份：'+(p.student==='yes'?'是':'否'));
  if(['yes','no'].includes(p.developer))add('confirmed','本人填写的开发者身份：'+(p.developer==='yes'?'是':'否'));
  for(const [field,label]of [['schoolEmail','是否有可用学校邮箱'],['educationVerification','是否可完成在读认证']])if(['yes','no'].includes(p[field]))add('confirmed',`本人填写的${label}：${p[field]==='yes'?'是':'否'}`);
  if(p.schoolName)add('confirmed','本人填写的学校：'+String(p.schoolName).slice(0,100));
  for(const account of normalizePlatformAccounts(p.platformAccounts)){
    if(!account.platform)continue;
    const parts=[`本人填写的平台：${account.platform}`];
    for(const [field,label]of [['isNewUser','符合新客条件'],['firstBinding','符合首绑条件'],['firstPayment','符合首付条件'],['everSubscribed','曾订阅会员']])if(['yes','no'].includes(account[field]))parts.push(`${label}：${account[field]==='yes'?'是':'否'}`);
    if(account.membershipStatus!=='unknown')parts.push('当前会员：'+(account.membershipStatus==='active'?'有':'无'));
    if(account.membershipName)parts.push('会员名称：'+account.membershipName);
    if(account.expiresAt)parts.push('填写的到期日：'+account.expiresAt);
    if(parts.length>1)add('confirmed',parts.join('；'));
  }
  if(Array.isArray(p.regions)&&p.regions.length)add('preference','本人关注的地区（不代表现居地）：'+p.regions.slice(0,8).map(x=>String(x).slice(0,40)).join('、'));
  if(Array.isArray(p.banks))for(const bank of p.banks.slice(0,8)){if(banks[bank])add('confirmed',`本人填写的持卡银行：${banks[bank]}；卡种：${({debit:'借记卡',credit:'信用卡',both:'借记卡和信用卡'})[p.cardTypes?.[bank]]||'未知'}`);}
  if(p.banks?.includes('rcb')&&p.rcbName)add('confirmed','本人填写的农商行名称（具体发卡行仍需核实）：'+String(p.rcbName).slice(0,80));
  if(Array.isArray(p.paymentApps)&&p.paymentApps.length)add('confirmed','本人填写的可用支付 App：'+p.paymentApps.filter(x=>['微信','支付宝','云闪付'].includes(x)).join('、'));
  if(['yes','no'].includes(p.allowPaid))add('preference','本人是否接受额外支出：'+(p.allowPaid==='yes'?'是':'否'));
  if(['yes','no'].includes(p.allowBinding))add('preference','本人是否接受绑卡：'+(p.allowBinding==='yes'?'是':'否'));
  if(['yes','no'].includes(p.allowAutoRenew))add('preference','本人是否接受自动续费：'+(p.allowAutoRenew==='yes'?'是':'否'));
  if(Number.isFinite(p.maxExtraSpend)&&p.maxExtraSpend>=0)add('preference','本人单项活动额外付费上限：'+p.maxExtraSpend+' 元');
  if(Array.isArray(p.consumptionScenes)&&p.consumptionScenes.length)add('preference','本人常用消费场景：'+p.consumptionScenes.slice(0,12).map(x=>String(x).slice(0,30)).join('、'));
  if(p.plannedPurchases)add('supplement','本人填写的原计划消费（需按活动核对）：'+String(p.plannedPurchases).slice(0,500));
  if(Number.isFinite(p.maxMinutes)&&p.maxMinutes>0)add('preference','本人期望单项操作不超过 '+Math.min(240,p.maxMinutes)+' 分钟');
  const supplement=typeof p.additionalConditions==='string'?p.additionalConditions.trim().slice(0,2000):'';
  for(let start=0;start<supplement.length;start+=500)add('supplement','本人补充（未结构化，参与资格需核验）：'+supplement.slice(start,start+500));
  for(const [key,label]of [['wanted','偏好'],['excluded','排除']])if(prefs[key])add('preference',`本人设置的${label}：${String(prefs[key]).slice(0,600)}`);
  if(Array.isArray(input.feedback))for(const row of input.feedback.slice(0,40)){if(['want','skip'].includes(row.vote)&&typeof row.title==='string')add('feedback',`本人标注${row.vote==='want'?'想要':'不想要'}：${row.title.slice(0,160)}`);}
  return facts;
}
