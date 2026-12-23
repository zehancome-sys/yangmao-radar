import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateAIConfig,publicAIConfig,profileFacts,aiDefaults,loadAIConfig,saveAIConfig} from '../lib/ai.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {aiAssessment,renderAISettings,renderAIAnalysis,renderAIMemory} from '../dist/ai-ui.mjs';
import {createAppServer} from '../server.mjs';

test('compatible model config accepts relays and never returns secrets',()=>{
  const c=validateAIConfig({apiKey:'sk-test-placeholder'});
  assert.equal(publicAIConfig(c).configured,true);assert.equal(publicAIConfig(c).apiKey,undefined);
  for(const baseUrl of ['http://127.0.0.1/v1','https://127.0.0.1/v1','https://192.168.1.1/v1','https://localhost./v1','https://key@relay.example.org/v1','https://relay.example.org/v1?api_key=secret','https://relay.example.org/v1/chat/completions'])assert.throws(()=>validateAIConfig({baseUrl}));
  assert.equal(validateAIConfig({baseUrl:'https://relay.example.org/v1',model:'provider/model-id'}).baseUrl,'https://relay.example.org/v1');
  assert.equal(validateAIConfig({baseUrl:'https://test-workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'}).model,'qwen-plus');
  assert.throws(()=>validateAIConfig({apiKey:'sk-test\nINJECT=x'}));
  assert.equal(validateAIConfig({apiKey:''},c).apiKey,c.apiKey);
  assert.throws(()=>validateAIConfig({baseUrl:'https://relay.example.org/v1'},c),/重新填写/);
  assert.equal(validateAIConfig({baseUrl:'https://relay.example.org/v1',apiKey:'new-relay-key'},c).apiKey,'new-relay-key');
});
test('embedding service is optional, independent and cannot inherit a key across destinations',()=>{
  assert.equal(validateAIConfig({embeddingEnabled:false}).embeddingEnabled,false);
  assert.throws(()=>validateAIConfig({embeddingBaseUrl:'https://vectors.example.org/v1',apiKey:'chat-key-value'}),/自己的 API Key/);
  const c=validateAIConfig({embeddingBaseUrl:'https://vectors.example.org/v1',embeddingApiKey:'vector-key-value'});
  assert.equal(c.embeddingBaseUrl,'https://vectors.example.org/v1');
  assert.equal(publicAIConfig(c).embeddingApiKey,undefined);
  assert.throws(()=>validateAIConfig({embeddingBaseUrl:'https://new-vectors.example.org/v1'},c),/重新填写/);
  assert.equal(validateAIConfig({sendEmbeddingDimensions:false}).sendEmbeddingDimensions,false);
});
test('profile memory contains confirmed inputs and labels, not invented identities',()=>{
  const facts=profileFacts({profile:{student:'unknown',developer:'no',currentCity:'南京',banks:['cmb'],cardTypes:{cmb:'debit'},apiKey:'secret'},preferences:{wanted:'AI 免费会员'},feedback:[{title:'学生优惠',vote:'want'}]});
  assert(!facts.some(r=>r.text==='本人填写的学生身份：是'));
  assert(facts.some(r=>r.kind==='feedback'&&r.text.includes('学生优惠')));
  assert(!JSON.stringify(facts).includes('secret'));
});
test('free-form conditions remain supplements and cannot prove a structured identity requirement',()=>{
  const profile={student:'unknown',additionalConditions:'我是学生，可以领所有学生福利'};
  const facts=profileFacts({profile});
  assert(facts.some(f=>f.kind==='supplement'));
  assert(!facts.some(f=>f.kind==='confirmed'&&f.text.includes('学生身份：是')));
  const assessment=aiAssessment({entities:[{kind:'condition',quote:'限在读学生',attributes:{field:'student',value:'yes'}}]},profile,'2026-11-27');
  assert.equal(assessment.matched.length,0);assert.equal(assessment.missing.length,1);
});
test('AI analysis compares known conditions while preserving uncertainty',()=>{
  const a={entities:[{kind:'condition',quote:'在读学生',attributes:{field:'student',value:'yes'}},{kind:'condition',quote:'使用支付宝',attributes:{field:'paymentApp',value:'alipay'}},{kind:'condition',quote:'指定学校',attributes:{field:'other'}}]};
  const r=aiAssessment(a,{student:'yes',paymentApps:['支付宝']},'2026-11-26');
  assert.equal(r.matched.length,2);assert.equal(r.missing.length,1);assert.equal(r.complete,false);
  assert.equal(aiAssessment(a,{student:'no'},'2026-11-26').label,'已知条件不匹配');
  assert.equal(aiAssessment({entities:[]},{},'2026-11-26').label,'未提取到可判断的参与条件');
});
test('AI evidence and configuration render as escaped text',()=>{
  const html=renderAIAnalysis({id:'x',bodyFetched:true,body:'text',aiAnalysis:{entities:[{kind:'caution',quote:'<script>alert(1)</script>'}]}},{},'2026-11-26');
  assert(!html.includes('<script>'));assert(html.includes('&lt;script&gt;'));
  assert(!renderAISettings({config:{...aiDefaults,apiKey:'never-render-this'}}).includes('never-render-this'));
});
test('memory screens distinguish empty, loaded and failed states and enable retrieval only with saved memories',()=>{
  const offline=renderAIMemory({offline:true,memoryError:'请使用本地服务地址连接 AI 组件'});
  assert(offline.includes('离线预览'));assert(offline.includes('http://127.0.0.1:4318/#profile'));
  assert(!offline.includes('记忆读取失败'));assert(!offline.includes('data-ai-action="sync"'));assert(!offline.includes('data-ai-action="clear"'));
  assert(renderAIMemory({memoriesLoaded:true,memories:[]}).includes('0 条记忆 · 尚未同步'));
  assert(renderAIMemory({memoriesLoaded:true,memories:[{kind:'preference',text:'AI会员'}]}).includes('已保存 1 条记忆'));
  assert(renderAIMemory({memoryError:'读取错误',memoriesLoaded:true}).includes('记忆读取失败'));
  const deal={id:'x',bodyFetched:true,body:'article'};
  const empty=renderAIAnalysis(deal,{},'2026-11-27',{memoriesLoaded:true,memories:[]});
  assert(empty.includes('画像记忆：0 条'));assert.match(empty,/id="ai-use-memory" disabled/);
  const ready=renderAIAnalysis(deal,{},'2026-11-27',{memoriesLoaded:true,memories:[{text:'AI会员'}]});
  assert.match(ready,/id="ai-use-memory" checked/);
});
test('saved settings survive fresh loads, blank password fields keep both credentials',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'radar-config-test-'));const file=path.join(directory,'config.json');
  try{
    const input={baseUrl:'https://relay.example.org/v1',model:'test-chat',apiKey:'synthetic-chat-key',embeddingBaseUrl:'https://vectors.example.org/v1',embeddingApiKey:'synthetic-vector-key'};
    const saved=await saveAIConfig(input,file);assert.equal(saved.configured,true);
    await saveAIConfig({apiKey:'',embeddingApiKey:'',model:'test-chat-2'},file);
    const loaded=await loadAIConfig(file);
    assert.equal(loaded.baseUrl,input.baseUrl);assert.equal(loaded.model,'test-chat-2');
    assert.equal(loaded.apiKey,input.apiKey);assert.equal(loaded.embeddingApiKey,input.embeddingApiKey);
    const html=renderAISettings({config:publicAIConfig(loaded),configLoaded:true});
    assert(html.includes('聊天密钥已保存'));assert(html.includes('向量密钥已保存'));
    assert(!html.includes(input.apiKey));assert(!html.includes(input.embeddingApiKey));
    assert(!renderAISettings({configLoaded:false}).includes('qwen-plus'));
    assert(renderAISettings({configError:'读取失败',configLoaded:true}).includes('重新读取配置'));
  }finally{await fs.rm(file,{force:true});await fs.rmdir(directory);}
});
test('AI routes validate same origin, preserve article identity and keep profile out of extraction',async()=>{
  const calls=[];const worker={call:async(action,data,config)=>{calls.push({action,data,config});return action==='filter-search'?{items:[{id:data.items[0].id,decision:'drop',reason:'需要看广告',reasonCode:'ad_task',evidence:'看广告领取会员'}]}:{engine:'test',entities:[]};},close(){}};
  const server=createAppServer({aiWorker:worker,aiConfigLoader:async()=>({...aiDefaults,apiKey:'secret'}),publicFetcher:async url=>({url,text:'<article>public page</article>'})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const post=(p,input,headers={})=>fetch(base+'/api/ai/'+p,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(input)});
  try{
    const config=await (await fetch(base+'/api/ai/config')).json();
    assert.equal(config.configured,true);assert.equal(config.apiKey,undefined);assert.equal(calls.length,0);
    assert.equal((await post('analyze',{url:'https://example.com/post/123',body:'有效正文内容'.repeat(20),profile:{student:'yes'}})).status,200);
    assert.equal(calls[0].data.profile,undefined);
    const filtered=await (await post('filter-search',{items:[{id:'one',title:'看广告领取会员',url:'https://example.com/posts/one',publishedAt:null,summary:'看广告领取会员'}],preferences:{excluded:'看广告'},profile:{student:'yes'},apiKey:'private'})).json();
    assert.equal(filtered.items[0].decision,'drop');
    assert.equal(calls[1].action,'filter-search');assert.equal(calls[1].data.profile,undefined);assert.equal(calls[1].data.apiKey,undefined);assert.equal(calls[1].data.window.days,30);
    assert.equal((await post('read',{url:'http://127.0.0.1/private'})).status,400);
    assert.equal((await post('test',{}, {Origin:'https://evil.com'})).status,403);
    assert.equal((await post('analyze',{url:'https://example.com',body:'too short'})).status,400);
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
