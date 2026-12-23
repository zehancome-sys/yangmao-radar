import test from 'node:test';import assert from 'node:assert/strict';
import {feedbackRank,preferenceSignals,searchDirections,collectionCounts,collectionStatus,restoreCollectedDeal} from '../dist/preferences.mjs';
const deals=[{id:'a',title:'看广告免费领会员',sourceIds:['same']},{id:'b',title:'AI 学生会员免费',sourceIds:['same']},{id:'c',title:'微信立减金优惠',sourceIds:['other']}];
test('explicit exclusions filter ad tasks, not the entire mixed-content source',()=>{const ranked=feedbackRank(deals,{}, {wanted:'免费会员，支付立减，AI',excluded:'看广告'});assert.equal(ranked.length,2);assert.ok(ranked.some(d=>d.id==='b'));assert.ok(ranked.some(d=>d.id==='c'));});
test('negative feedback is reversible without deleting source data',()=>{assert.equal(feedbackRank(deals,{b:'skip'},{}).some(d=>d.id==='b'),false);assert.equal(feedbackRank(deals,{},{}).length,3);assert.equal(deals.length,3);});
test('ignored collections leave the active count and can be restored without duplicate articles or lost analysis',()=>{
  const rows=[{id:'a',articleUrl:'https://example.com/a',title:'活动一',body:'保留的正文',aiAnalysis:{entities:[{quote:'原文证据'}]}},{id:'b',articleUrl:'https://example.com/b',title:'活动二'}];
  const original=structuredClone(rows),feedback={a:'skip',b:'skip'};
  assert.deepEqual(collectionCounts(rows,feedback),{active:0,ignored:2,total:2});
  assert.equal(collectionStatus(rows,feedback,rows[0].articleUrl).collected,false);
  assert.equal(collectionStatus(rows,feedback,rows[0].articleUrl).ignored,true);
  assert.equal(restoreCollectedDeal(rows,feedback,rows[0].articleUrl),true);
  assert.deepEqual(collectionCounts(rows,feedback),{active:1,ignored:1,total:2});
  assert.equal(collectionStatus(rows,feedback,rows[0].articleUrl).collected,true);
  assert.equal(collectionStatus(rows,feedback,rows[1].articleUrl).collected,false);
  assert.equal(feedback.b,'skip');
  assert.equal(restoreCollectedDeal(rows,feedback,rows[0].articleUrl),false);
  assert.equal(restoreCollectedDeal(rows,feedback,'https://example.com/absent'),false);
  assert.deepEqual(rows,original);
  // The restored membership and remaining ignore flag survive a browser-data round trip.
  const saved=JSON.parse(JSON.stringify({rows,feedback}));
  assert.deepEqual(collectionCounts(saved.rows,saved.feedback),{active:1,ignored:1,total:2});
});
test('collection membership is independent of likes, missing URLs and other articles with the same title',()=>{
  const rows=[{id:'a',articleUrl:'https://example.com/a',title:'同名活动'},{id:'b',articleUrl:'https://example.com/b',title:'同名活动'}],feedback={a:'want',b:'skip'};
  assert.equal(collectionStatus(rows,feedback,rows[0].articleUrl).collected,true);
  assert.equal(collectionStatus(rows,feedback,rows[1].articleUrl).collected,false);
  assert.equal(collectionStatus(rows,feedback,'https://example.com/missing').collected,false);
  assert.deepEqual(collectionCounts([],feedback),{active:0,ignored:0,total:0});
  assert.equal(restoreCollectedDeal(rows,feedback,rows[1].articleUrl),true);
  assert.equal(feedback.a,'want');assert.deepEqual(collectionCounts(rows,feedback),{active:2,ignored:0,total:2});
});
test('ad exclusions handle intervening task counts while respecting explicit no-ad titles',()=>{const rows=[{id:'a',title:'看3个广告领红包'},{id:'b',title:'不用看广告的会员福利'}];assert.deepEqual(feedbackRank(rows,{}, {excluded:'看广告'}).map(d=>d.id),['b']);});
test('search directions are separate topics rather than one overconstrained conjunction',()=>{const r=searchDirections(deals,{}, {wanted:'免费会员，AI',excluded:'看广告'});assert.equal(r.queries.length,2);assert.deepEqual(r.excluded,['看广告']);});
test('identity searches require explicit saved identity and do not derive it from likes',()=>{assert.match(searchDirections(deals,{}, {},{student:'yes'}).queries[0],/学生/);assert.equal(searchDirections(deals,{}, {},{student:'unknown'}).queries.length,0);});
test('feedback does not generate identity claims or change eligibility',()=>{const signals=preferenceSignals(deals,{b:'want'},{});assert.ok(signals.wanted.includes('学生'));assert.equal(signals.student,undefined);const ranked=feedbackRank([{...deals[1],match:{status:'needs_info'}}],{b:'want'},{});assert.equal(ranked[0].match.status,'needs_info');});

test('skipping one AI membership offer does not exclude AI, membership or its whole source',()=>{
  const signals=preferenceSignals(deals,{b:'skip'},{excluded:'看广告'});
  assert.deepEqual(signals.excluded,['看广告']);
  assert(feedbackRank([{id:'next',title:'AI 免费会员新活动',sourceIds:['same']}],{b:'skip'},{wanted:'AI',excluded:'看广告'}).some(d=>d.id==='next'));
});

test('search ranking preserves all candidates for AI and broad interest comes before identity refinements',()=>{
  assert.equal(feedbackRank(deals,{}, {excluded:'AI，看广告'},true).length,3);
  const directions=searchDirections(deals,{}, {wanted:'免费会员，支付立减，AI'}, {student:'yes'});
  assert.equal(directions.queries[0],'免费会员');assert(directions.queries.includes('学生 免费会员'));
  assert(!directions.queries.includes('学生 AI 免费会员 教育优惠'));
});
