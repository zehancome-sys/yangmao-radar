import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareFilterInput,validateFilterOutput} from '../lib/search-filter.mjs';
const now=new Date('2026-11-27T04:00:00Z');
const input=()=>prepareFilterInput({query:'免费会员',profile:{bank:'private'},apiKey:'private-key',preferences:{wanted:'AI',excluded:'看广告'},window:{startDate:'1900-01-01'},items:[{id:'a',url:'https://a.com/post/1',title:'AI 会员',publishedAt:'2026-11-26',summary:'看广告领取会员。'},{id:'b',url:'https://a.com/post/2',title:'学生优惠',summary:'学生免费会员，规则待确认。'}]},now);

test('filter payload contains only public search content, explicit preferences and a server controlled window',()=>{
  const p=input();assert.equal(p.profile,undefined);assert(!JSON.stringify(p).includes('private'));assert.equal(p.window.startDate,'2026-10-29');
  assert.throws(()=>prepareFilterInput({items:[]},now));
});
test('ungrounded rejection cannot hide a result and missing dates cannot become confirmed recent offers',()=>{
  const p=input(),rows=validateFilterOutput({items:[{id:'a',decision:'drop',reason:'不喜欢',evidence:'编造依据'},{id:'b',decision:'keep',reason:'有权益',evidence:'学生免费会员'}]},p);
  assert.equal(rows[0].decision,'review');assert.equal(rows[1].decision,'review');
  assert(rows[1].reason.includes('发布日期'));
});
test('grounded ad rejection is reversible in the UI and the model cannot add links or IDs',()=>{
  const rows=validateFilterOutput({items:[{id:'a',decision:'drop',reasonCode:'ad_task',reason:'依赖看广告',evidence:'看广告领取会员'},{id:'invented',url:'https://evil.com',decision:'keep'}]},input());
  assert.equal(rows.length,2);assert.equal(rows[0].decision,'drop');assert.equal(rows[1].decision,'review');assert(!JSON.stringify(rows).includes('evil.com'));
});
test('duplicate and expiry claims without sufficient evidence stay pending',()=>{
  const p=input();
  const rows=validateFilterOutput({items:[{id:'a',decision:'drop',reasonCode:'expired',reason:'已过期',evidence:'AI 会员'},{id:'b',decision:'drop',reasonCode:'duplicate',duplicateOf:'a',reason:'重复',evidence:'学生免费会员'}]},p);
  assert.equal(rows[0].decision,'review');assert.equal(rows[1].decision,'review');
  assert.throws(()=>validateFilterOutput({invalid:true},p));
});

test('identical generic titles do not merge different benefits or sites',()=>{
  const p=prepareFilterInput({query:'免费会员',items:[{id:'a',url:'https://a.com/one',title:'免费领会员',summary:'甲平台一年会员'},{id:'b',url:'https://b.com/two',title:'免费领会员',summary:'乙平台三个月会员'}]},now);
  const result=validateFilterOutput({items:[{id:'b',decision:'drop',reasonCode:'duplicate',duplicateOf:'a',reason:'同名重复',evidence:'免费领会员'}]},p);
  assert.equal(result[1].decision,'review');
});
