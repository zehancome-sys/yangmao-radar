import test from 'node:test';
import assert from 'node:assert/strict';
import {removeLegacyExamples} from '../dist/data.mjs';

test('retiring examples removes only legacy records and labels while preserving personal and collected data',()=>{
  const data={profile:{student:'yes'},sources:[{id:'mine'}],collectedDeals:[{id:'real-1',articleUrl:'https://example.com/posts/1'}],records:[{dealId:'cmb-pay-week',stage:'saved'},{dealId:'real-1',stage:'received'},{dealId:'older-real',stage:'used'}],feedback:{'cmb-pay-week':'want','real-1':'want','uncollected-result':'skip'},settings:{query:'免费会员'}};
  const before=structuredClone(data),cleaned=removeLegacyExamples(data);
  assert.deepEqual(cleaned.records,[data.records[1],data.records[2]]);
  assert.deepEqual(cleaned.feedback,{'real-1':'want','uncollected-result':'skip'});
  for(const key of ['profile','sources','collectedDeals','settings'])assert.equal(cleaned[key],data[key]);
  assert.deepEqual(data,before);
});

test('a real collected article with a legacy-looking ID keeps its record and feedback',()=>{
  const data={collectedDeals:[{id:'student-ai',articleUrl:'https://example.com/posts/student'}],records:[{dealId:'student-ai',stage:'claimed'}],feedback:{'student-ai':'want'}};
  assert.deepEqual(removeLegacyExamples(data),data);
  assert.deepEqual(removeLegacyExamples({collectedDeals:[],records:[],feedback:{}}),{collectedDeals:[],records:[],feedback:{}});
});
