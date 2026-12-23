import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {searchBocha, SearchError} from './lib/bocha.mjs';
import {collectSource,fetchPublic,publicUrl,articlePublication} from './lib/collector.mjs';
import {LocalLibrary} from './lib/local-library.mjs';
import {SubscriptionService} from './lib/subscriptions.mjs';
import {IntegratedSubscriptions} from './lib/subscription-integration.mjs';
import {PortraitStore} from './lib/portrait-store.mjs';
import {searchLibrary} from './lib/scoped-search.mjs';
import {buildToday} from './lib/today.mjs';
import {buildBenefits} from './lib/benefits.mjs';
import {EvaluationService} from './lib/evaluation.mjs';
import {prepareFilterInput,validateFilterOutput} from './lib/search-filter.mjs';
import {AIWorker,loadAIConfig,saveAIConfig,publicAIConfig,profileFacts} from './lib/ai.mjs';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const staticRoot = path.join(projectRoot, 'dist');
const types = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.png':'image/png'};

export function parseLocalEnv(text = '') {
  const result = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(BOCHA_API_KEY|BOCHA_API_BASE)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '').trim();
    result[match[1]] = value;
  }
  return result;
}

export async function loadServerConfig(env = process.env, envPath = path.join(projectRoot, '.env')) {
  let file = {};
  try { file = parseLocalEnv(await fs.readFile(envPath, 'utf8')); } catch (error) {
    if (error.code !== 'ENOENT') throw new SearchError('INVALID_API_CONFIG', '无法读取本地 API 配置', 503);
  }
  return {apiKey: env.BOCHA_API_KEY ?? file.BOCHA_API_KEY ?? '', apiBase: env.BOCHA_API_BASE ?? file.BOCHA_API_BASE ?? 'https://api.bocha.cn'};
}

export function isLocalRequest(headers = {}) {
  const host = headers.host;
  if (typeof host !== 'string' || !host || /[\s\/@\\]/.test(host)) return false;
  let origin;
  try {
    const address = new URL(`http://${host}`);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname)) return false;
    origin = address.origin;
  } catch { return false; }
  if (headers.origin !== undefined && headers.origin !== origin) return false;
  if (headers['sec-fetch-site'] === 'cross-site') return false;
  return true;
}

function json(res, status, value) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(value));
}

export function readJsonBody(req, {limit = 16384, timeoutMs = 10000} = {}) {
  if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] || ''))) return Promise.reject(new SearchError('INVALID_CONTENT_TYPE', '请求内容必须为 JSON', 415));
  if (Number(req.headers['content-length']) > limit) { req.resume();return Promise.reject(new SearchError('BODY_TOO_LARGE', '搜索请求过大', 413)); }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let complete = false;
    const timer = setTimeout(() => finish(new SearchError('REQUEST_TIMEOUT', '搜索请求超时', 408)), timeoutMs);
    const finish = (error, result) => {
      if (complete) return;
      complete = true;
      clearTimeout(timer);
      req.off('data', onData);req.off('end', onEnd);req.off('error', onError);req.off('aborted', onAbort);
      if (error) { req.resume();reject(error); } else resolve(result);
    };
    const onData = chunk => {
      size += chunk.length;
      if (size > limit) return finish(new SearchError('BODY_TOO_LARGE', '搜索请求过大', 413));
      chunks.push(chunk);
    };
    const onEnd = () => {
      try { finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { finish(new SearchError('INVALID_JSON', '搜索请求格式错误', 400)); }
    };
    const onError = () => finish(new SearchError('INVALID_REQUEST', '搜索请求中断', 400));
    const onAbort = () => finish(new SearchError('INVALID_REQUEST', '搜索请求中断', 400));
    req.on('data', onData);req.on('end', onEnd);req.on('error', onError);req.on('aborted', onAbort);
  });
}

export function createAppServer({configLoader = loadServerConfig, search = searchBocha, aiWorker = new AIWorker(), aiConfigLoader=loadAIConfig, aiConfigSaver=saveAIConfig, publicFetcher=fetchPublic, localLibrary=new LocalLibrary({fetchPage:publicFetcher}),subscriptions=new SubscriptionService({library:localLibrary}),portrait=new PortraitStore(),startScheduler=false,enableScheduler=false,subscriptionService,evaluationService} = {}) {
  const articles=subscriptionService||new IntegratedSubscriptions({sourceService:subscriptions,library:localLibrary,portraitState:()=>portrait.state({allForMatching:true}),configLoader:aiConfigLoader,analyze:(data,config)=>aiWorker.call('analyze',data,config)});
  async function evaluationContext(){
    const [sourceState,profileState]=await Promise.all([subscriptions.state(),portrait.state({allForMatching:true})]);
    await localLibrary.load();await localLibrary.writes;
    return {records:Object.values(localLibrary.data.articles),sources:sourceState.sources,portrait:profileState,now:localLibrary.now()};
  }
  const evaluations=evaluationService||new EvaluationService({
    snapshot:async()=>structuredClone(await evaluationContext()),loadConfig:aiConfigLoader,
    analyze:(data,config)=>aiWorker.call('analyze',data,config)
  });
  async function todaySnapshot(includeActivities=false,ignored=[]){
    return buildToday({...await evaluationContext(),includeActivities,ignored});
  }
  const server = http.createServer(async (req, res) => {
    try {
      if (!isLocalRequest(req.headers)) return json(res, 403, {code:'LOCAL_ACCESS_ONLY',message:'仅允许同源本地访问'});
      const url = new URL(req.url, `http://${req.headers.host}`);
      if(url.pathname.startsWith('/api/subscriptions')||url.pathname.startsWith('/api/inbox'))await articles.init();
      if(url.pathname==='/api/subscriptions'||['/status','/items','/export','/config','/import','/extract'].some(action=>url.pathname==='/api/subscriptions'+action)||(subscriptionService&&url.pathname==='/api/subscriptions/run')){
        const action=url.pathname.slice('/api/subscriptions'.length)||'/status';
        if(req.method==='GET'){
          if(action==='/status')return json(res,200,await articles.status());
          if(action==='/items')return json(res,200,await articles.items({offset:Number(url.searchParams.get('offset')||0)}));
          if(action==='/export')return json(res,200,await articles.items({all:true}));
        }
        if(req.method!=='POST')return json(res,405,{message:'请求方式不支持'});
        if(!['/config','/run','/import','/extract'].includes(action))return json(res,404,{message:'订阅接口不存在'});
        const input=await readJsonBody(req,{limit:150000});
        if(action==='/config')return json(res,200,await articles.configure(input));
        // Return immediately: a daily batch may take longer than an HTTP request.
        if(action==='/run'){
          void articles.run().catch(()=>{});
          return json(res,202,{running:true});
        }
        if(action==='/import')return json(res,200,await articles.importArticle(input));
        if(typeof input.id!=='string'||input.id.length>120)return json(res,400,{message:'条目标识无效'});
        return json(res,200,await articles.extract(input.id));
      }
      if(url.pathname.startsWith('/api/evaluations/')){
        const action=url.pathname.slice('/api/evaluations/'.length);
        if(action==='report'&&req.method==='GET')return json(res,200,await evaluations.get(url.searchParams.get('id')));
        if(action==='progress'&&req.method==='GET')return json(res,200,{progress:evaluations.progress});
        if(req.method!=='POST')return json(res,405,{message:'请求方式不支持'});
        const input=await readJsonBody(req,{limit:150000});
        if(action==='start')return json(res,202,await evaluations.start(input));
        if(action==='review')return json(res,200,await evaluations.review(input));
        return json(res,404,{message:'评测接口不存在'});
      }
      if(url.pathname.startsWith('/api/portrait/')){
        const action=url.pathname.slice('/api/portrait/'.length);
        const reply=state=>{
          const personal=[],activityFacts=[];
          for(const f of state.facts){
            if(!f.activityId)personal.push(f);
            else if(f.current)activityFacts.push({field:f.field,value:f.value,activityId:f.activityId,
              platform:f.platform,bank:f.bank,period:f.period,validUntil:f.validUntil,status:f.status});
          }
          return json(res,200,{...state,facts:personal,activityFacts});
        };
        if(action==='activity-records'&&req.method==='GET')return json(res,200,await portrait.activityRecords(Number(url.searchParams.get('offset')||0)));
        if(action==='state'&&req.method==='GET')return reply(await portrait.state());
        if(req.method!=='POST')return json(res,405,{message:'请求方式不支持'});
        const input=await readJsonBody(req,{limit:250000});
        if(action==='migrate')return reply(await portrait.migrate(input));
        if(action==='save')return reply(await portrait.saveProfile(input));
        if(action==='preferences')return reply(await portrait.savePreferences(input));
        if(action==='evaluate'){
          if(input.includeToday===true&&Array.isArray(input.activities)&&input.activities.length<=100){
            const feed=await todaySnapshot(true,Array.isArray(input.ignoredUrls)?input.ignoredUrls:[]);
            const rows=[...input.activities];
            const candidates=new Map([...feed.recent,...feed.review].map(row=>[row.id,row]));
            for(const id of feed.featured){
              const {activity}=candidates.get(id);
              if(!activity)continue;
              const index=rows.findIndex(a=>a&&(a.id===activity.id||a.url===activity.url));
              if(index<0){
                if(rows.length<100)rows.push(activity);
              }else if(activity.extracted){
                rows[index]={...activity,feedback:rows[index].feedback};
              }
            }
            input.activities=rows;
          }
          return reply(await portrait.setActivities(input));
        }
        if(action==='answer')return reply(await portrait.answer(input));
        if(action==='round')return reply(await portrait.nextRound(input));
        if(action==='restore-activities')return reply(await portrait.restoreDismissed(input));
        if(action==='select-question')return reply(await portrait.selectQuestion(input,async data=>aiWorker.call('portrait-question',data,await aiConfigLoader())));
        if(action==='interpret-answer')return reply(await portrait.interpretAnswer(input,async data=>aiWorker.call('portrait-answer',data,await aiConfigLoader())));
        if(action==='fact')return reply(await portrait.updateFact(input));
        if(action==='confirm')return reply(await portrait.confirmDraft(input));
        if(action==='extract'){
          if(typeof input.text!=='string'||!input.text.trim()||input.text.length>2000)throw new SearchError('INVALID_PROFILE_TEXT','请填写1—2000字的个人条件',400);
          const config=await aiConfigLoader();
          const result=await aiWorker.call('portrait-extract',{text:input.text},config);
          return reply(await portrait.saveDrafts(input,result));
        }
        return json(res,404,{message:'接口不存在'});
      }
      if(url.pathname==='/api/subscriptions/state'){
        if(req.method!=='GET')return json(res,405,{message:'请求方式不支持'});
        return json(res,200,await subscriptions.state());
      }
      if(url.pathname.startsWith('/api/subscriptions/')){
        if(req.method!=='POST')return json(res,405,{message:'请求方式不支持'});
        const action=url.pathname.slice('/api/subscriptions/'.length),input=await readJsonBody(req,{limit:250000});
        if(action==='migrate'){const result=await subscriptions.migrate(input);if(startScheduler)subscriptions.tick().catch(()=>{});return json(res,200,result);}
        if(action==='save')return json(res,200,await subscriptions.save(input));
        if(action==='delete')return json(res,200,await subscriptions.remove(input.id));
        if(action==='restore')return json(res,200,await subscriptions.remove(input.id,true));
        if(action==='schedule')return json(res,200,await subscriptions.setSchedule(input));
        if(action==='run')return json(res,202,await subscriptions.startRun(input.ids??null));
        return json(res,404,{message:'接口不存在'});
      }
      if(url.pathname==='/api/benefits'){
        if(req.method!=='GET')return json(res,405,{message:'请求方式不支持'});
        return json(res,200,buildBenefits(await evaluationContext()));
      }
      if(url.pathname==='/api/today'){
        if(req.method!=='GET')return json(res,405,{message:'请求方式不支持'});
        return json(res,200,await todaySnapshot());
      }
      if(url.pathname==='/api/inbox'){
        if(req.method!=='GET')return json(res,405,{message:'请求方式不支持'});
        let sourceKey;const id=url.searchParams.get('sourceId');if(id){const s=await subscriptions.state();sourceKey=[...s.sources,...s.deletedSources.map(x=>x.source)].find(s=>s.id===id)?.key||'missing-source';}
        return json(res,200,await localLibrary.inbox({query:url.searchParams.get('query')||'',period:url.searchParams.get('period')||'all',stage:url.searchParams.get('stage')||'all',offset:url.searchParams.get('offset')||0,sourceKey}));
      }
      if(url.pathname==='/api/inbox/export'){
        if(req.method!=='GET')return json(res,405,{message:'请求方式不支持'});
        return json(res,200,await articles.exportInbox());
      }
      if(url.pathname==='/api/inbox/article'){
        if(req.method!=='GET')return json(res,405,{message:'请求方式不支持'});
        return json(res,200,await articles.article(url.searchParams.get('id')));
      }
      if(url.pathname==='/api/inbox/check-date'){
        if(req.method!=='POST')return json(res,405,{message:'请求方式不支持'});
        const {id}=await readJsonBody(req);
        if(typeof id!=='string'||!id||id.length>150)return json(res,400,{message:'条目标识无效'});
        const result=await localLibrary.checkPublication(id);
        return json(res,200,{result,article:await articles.article(id)});
      }
      if(url.pathname==='/api/inbox/read'){
        if(req.method!=='POST')return json(res,405,{message:'请求方式不支持'});
        const {id}=await readJsonBody(req);await localLibrary.readInboxBody(id);return json(res,200,await articles.article(id));
      }
      if(url.pathname.startsWith('/api/local/')){
        const action=url.pathname.slice('/api/local/'.length);
        if(action==='status'&&req.method==='GET')return json(res,200,await localLibrary.status());
        if(!['collect','search','filter','import'].includes(action))return json(res,404,{message:'接口不存在'});
        if(req.method!=='POST')return json(res,405,{message:'请求方式不支持'});
        const input=await readJsonBody(req,{limit:1000000});
        if(action==='collect')return json(res,200,await localLibrary.collect(input));
        if(action==='import')return json(res,200,await localLibrary.importBrowser(input));
        const config=await aiConfigLoader();
        if(action==='search')return json(res,200,await localLibrary.search(input,config));
        return json(res,200,await localLibrary.filter(input,config,(data,c)=>aiWorker.call('filter-search',data,c)));
      }
      if(url.pathname.startsWith('/api/ai/')){
        const action=url.pathname.slice('/api/ai/'.length);
        const methods={status:['GET'],config:['GET','POST'],test:['POST'],read:['POST'],analyze:['POST'],'filter-search':['POST'],memory:['GET'],'memory/sync':['POST'],'memory/clear':['POST']};
        if(!methods[action])return json(res,404,{message:'接口不存在'});
        if(!methods[action].includes(req.method))return json(res,405,{message:'请求方式不支持'});
        const config=await aiConfigLoader();
        if(action==='config'&&req.method==='GET')return json(res,200,publicAIConfig(config));
        if(action==='status')return json(res,200,{...await aiWorker.call('status',{},{}),config:publicAIConfig(config)});
        if(action==='memory')return json(res,200,await aiWorker.call('memory-list',{},config));
        const input=await readJsonBody(req,{limit:250000});
        if(action==='filter-search'){
          const prepared=prepareFilterInput(input);
          const result=await aiWorker.call('filter-search',prepared,config);
          return json(res,200,{items:validateFilterOutput(result,prepared),window:prepared.window,model:config.model,filteredAt:new Date().toISOString()});
        }
        if(action==='config')return json(res,200,await aiConfigSaver(input));
        if(action==='test')return json(res,200,await aiWorker.call('test',{},config));
        if(action==='memory/sync')return json(res,200,await aiWorker.call('memory-sync',{facts:profileFacts(input)},config));
        if(action==='memory/clear')return json(res,200,await aiWorker.call('memory-clear',{},config));
        if(action==='read'){
          const target=publicUrl(input.url).href;
          const cached=await localLibrary.cachedBody(target);if(cached)return json(res,200,{...cached,url:target,retrievedAt:new Date().toISOString()});
          const page=await publicFetcher(target);
          const adapted=await localLibrary.readAdaptedArticle(target,page);if(adapted)return json(res,200,{...adapted,retrievedAt:new Date().toISOString()});
          const result=await aiWorker.call('read',{url:page.url,html:page.text},{});
          await localLibrary.rememberBody(target,result.body,articlePublication(page.text));
          return json(res,200,{...result,url:page.url,retrievedAt:new Date().toISOString()});
        }
        if(action==='analyze'){
          if(typeof input.body!=='string'||input.body.trim().length<30||input.body.length>20000)return json(res,400,{message:'请先读取正文（30—20000 字符）'});
          const articleUrl=publicUrl(input.url).href;
          const result=await aiWorker.call('analyze',{body:input.body,title:String(input.title||'').slice(0,180),useMemory:input.useMemory===true},config);
          return json(res,200,{...result,articleUrl,analyzedAt:new Date().toISOString()});
        }
      }
      if (url.pathname === '/api/status') {
        if (req.method !== 'GET') return json(res,405,{code:'METHOD_NOT_ALLOWED',message:'请求方式不支持'});
        const config = await configLoader();
        const configured = Boolean(config.apiKey?.trim());
        return json(res,200,{provider:'bocha',configured,authenticated:null,mode:configured?'live':'demo'});
      }
      if (url.pathname === '/api/search') {
        if (req.method !== 'POST') return json(res,405,{code:'METHOD_NOT_ALLOWED',message:'请求方式不支持'});
        const input = await readJsonBody(req,{limit:65536});
        const config = await configLoader();
        return json(res,200,await searchLibrary(input,config,{search}));
      }
      if(url.pathname==='/api/discover'){
        return json(res,410,{message:'网站发现已停用，请使用网站库检索情报'});
      }
      if(url.pathname==='/api/collect'){
        if(req.method!=='POST')return json(res,405,{message:'请求方式不支持'});
        return json(res,200,await collectSource(await readJsonBody(req)));
      }
      if (url.pathname.startsWith('/api/')) return json(res,404,{code:'NOT_FOUND',message:'接口不存在'});
      if (url.pathname === '/health') return json(res,200,{ok:true,mode:'prototype',localSearchVersion:2,inboxVersion:1});
      if (!['GET','HEAD'].includes(req.method)) return json(res,405,{code:'METHOD_NOT_ALLOWED',message:'请求方式不支持'});
      const name = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const target = path.resolve(staticRoot, '.' + name);
      if (!target.startsWith(staticRoot + path.sep)) return json(res,403,{code:'FORBIDDEN',message:'禁止访问'});
      let data;
      try { data = await fs.readFile(target); } catch { return json(res,404,{code:'NOT_FOUND',message:'文件不存在'}); }
      res.writeHead(200,{'Content-Type':types[path.extname(target)]||'application/octet-stream','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (error) {
      if (!res.headersSent) json(res,error instanceof SearchError?error.status:500,{code:error instanceof SearchError?error.code:'SERVER_ERROR',message:error instanceof SearchError?error.message:'服务暂不可用'});
      else res.end();
    }
  });
  server.requestTimeout = 20000;
  server.headersTimeout = 10000;
  let memoryTimer;
  server.on('listening',()=>{
    if(!startScheduler&&!enableScheduler)return;
    articles.init().then(()=>subscriptions.start()).catch(()=>{});
    if(portrait.cleanup){
      const maintain=()=>portrait.cleanup().catch(()=>console.warn('画像清理未完成，请检查画像与活动记录文件'));
      maintain();
      memoryTimer=setInterval(maintain,60000);
      memoryTimer.unref();
    }
  });
  server.on('close',()=>{clearInterval(memoryTimer);aiWorker.close();subscriptions.stop();articles.stop();});
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] || process.env.PORT) || 4318;
  const server=createAppServer({startScheduler:true});
  server.on('error',error=>{console.error(error.code==='EADDRINUSE'?'端口 '+port+' 已被占用，请关闭旧服务或更换端口。':'本地服务启动失败：'+error.code);process.exitCode=1;});
  server.listen(port,'127.0.0.1',()=>console.log('Local: http://127.0.0.1:'+port));
}
