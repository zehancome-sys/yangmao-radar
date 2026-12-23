import test from 'node:test';
import assert from 'node:assert/strict';
import {readProfileForm,normalizePlatformAccounts} from '../dist/profile.mjs';
import {evaluateDeal} from '../dist/matching.mjs';
import {renderProfile,renderPlatformAccount} from '../dist/views.mjs';
import {profileFacts} from '../lib/ai.mjs';
import {aiAssessment} from '../dist/ai-ui.mjs';

test('profile form preserves core conditions and distinguishes zero extra cost from an unknown limit',()=>{
  const fd=new FormData();for(const [key,value]of Object.entries({currentCity:'南京',student:'yes',developer:'no',cardType_cmb:'debit',schoolEmail:'no',educationVerification:'unknown',allowAutoRenew:'no',maxExtraSpend:'0',schoolName:'学校测试值'}))fd.set(key,value);
  fd.append('banks','cmb');fd.append('regions','南京');fd.append('paymentApps','支付宝');fd.append('consumptionScenes','商超');
  const p=readProfileForm(fd,{additionalConditions:'old'});
  assert.deepEqual(p.banks,['cmb']);assert.equal(p.cardTypes.cmb,'debit');assert.equal(p.student,'yes');
  assert.equal(p.maxExtraSpend,0);assert.equal(p.schoolEmail,'no');assert.equal(p.educationVerification,'unknown');
  assert.deepEqual(p.consumptionScenes,['商超']);
  fd.set('maxExtraSpend','');assert.equal(readProfileForm(fd,p).maxExtraSpend,null);
  assert.deepEqual(JSON.parse(JSON.stringify(p)).consumptionScenes,['商超']);
});
test('per-platform statuses remain independent and account removal does not leave stale submitted records',()=>{
  const fd=new FormData();fd.append('account_id','a');fd.set('account_a_platform','AI平台');fd.set('account_a_firstBinding','yes');fd.set('account_a_everSubscribed','no');
  const p=readProfileForm(fd,{platformAccounts:[{id:'old',platform:'旧平台'}]});
  assert.equal(p.platformAccounts.length,1);assert.equal(p.platformAccounts[0].isNewUser,'unknown');assert.equal(p.platformAccounts[0].firstBinding,'yes');
  const deal={rulesVerified:true,requirements:[{field:'platformNewUser',platform:'AI平台',op:'eq',value:'yes'}]};
  assert.equal(evaluateDeal(deal,p,'2026-11-27').status,'needs_info');
  fd.delete('account_id');assert.deepEqual(readProfileForm(fd,p).platformAccounts,[]);
});
test('AI analysis uses exact platform fields and unknown educational evidence stays missing',()=>{
  const p={student:'yes',schoolEmail:'unknown',educationVerification:'no',platformAccounts:[{platform:'ChatGPT',isNewUser:'no',firstBinding:'yes',everSubscribed:'no'}]};
  const entity=(field,value,platform)=>({kind:'condition',quote:field,attributes:{field,value,platform}});
  const a=aiAssessment({entities:[entity('schoolEmail','yes'),entity('educationVerification','yes'),entity('firstBinding','yes','chatgpt'),entity('everSubscribed','no','ChatGPT')]},p,'2026-11-27');
  assert.equal(a.matched.length,2);assert.equal(a.blocked.length,1);assert.equal(a.missing.length,1);
  assert.equal(aiAssessment({entities:[entity('firstBinding','yes','另一个平台')]},p,'2026-11-27').missing.length,1);
});
test('memory includes explicit new conditions but leaves unknown eligibility unclaimed',()=>{
  const p={schoolEmail:'unknown',educationVerification:'yes',allowAutoRenew:'no',maxExtraSpend:0,consumptionScenes:['外卖'],platformAccounts:[{id:'a',platform:'AI平台',firstPayment:'yes',isNewUser:'unknown',membershipName:'Pro',expiresAt:'2027-01-01'}]};
  const facts=profileFacts({profile:p});const all=facts.map(f=>f.text).join('\n');
  assert(all.includes('在读认证：是'));assert(!all.includes('学校邮箱：是'));assert(!all.includes('符合新客条件：是'));
  assert(all.includes('符合首付条件：是'));assert(all.includes('2027-01-01'));assert(all.includes('自动续费：否'));assert(all.includes('0 元'));
});
test('profile rendering escapes platform names and exposes education, consumption and cost controls',()=>{
  const html=renderProfile({platformAccounts:[{id:'a',platform:'<script>alert(1)</script>'}]});
  assert(!html.includes('<script>'));assert(html.includes('&lt;script&gt;'));
  for(const name of ['schoolEmail','educationVerification','schoolName','consumptionScenes','plannedPurchases','allowAutoRenew','maxExtraSpend'])assert(html.includes(`name="${name}"`));
  assert(renderPlatformAccount({id:'new'}).includes('暂不确定'));
  assert.equal(normalizePlatformAccounts([]).length,0);
});
