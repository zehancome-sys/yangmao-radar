import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultProfile } from '../dist/data.mjs';
import { demoDeals } from './fixtures/deals.mjs';
const TODAY='2026-11-26';
import { evaluateDeal as evaluate, rankDeals as rank } from '../dist/matching.mjs';
const evaluateDeal=(deal,profile,today=TODAY)=>evaluate(deal,profile,today);
const rankDeals=(deals,profile,today=TODAY)=>rank(deals,profile,today);

const profile = () => ({...structuredClone(defaultProfile),regions:['南京','扬州','江苏'],banks:['icbc','cmb','abc','rcb']});

test('a fresh installation does not assume any regions or bank relationships',()=>{
  assert.deepEqual(defaultProfile.regions,[]);
  assert.deepEqual(defaultProfile.banks,[]);
});
const offer = id => demoDeals.find(deal => deal.id === id);

test('following Nanjing is not proof of current location', () => {
  const p = profile();
  p.paymentApps = ['云闪付'];
  const result = evaluateDeal(offer('nanjing-city-coupon'), p);
  assert.equal(result.status, 'needs_info');
  assert.ok(result.missing.includes('领取时实际位于南京'));
});

test('unknown card type is not treated as a qualifying credit card', () => {
  const result = evaluateDeal(offer('abc-credit-friday'), profile());
  assert.equal(result.status, 'needs_info');
  assert.ok(result.missing.includes('农行卡为信用卡'));
});

test('holding both card types satisfies either a debit or credit requirement', () => {
  const p = profile();
  p.cardTypes.abc = 'both';
  const creditDeal = offer('abc-credit-friday');
  const debitDeal = {
    ...creditDeal,
    requirements: creditDeal.requirements.map(requirement => requirement.field === 'cardType'
      ? { ...requirement, value: 'debit', label: '农行卡为借记卡' } : requirement),
  };
  assert.equal(evaluateDeal(creditDeal, p).status, 'eligible');
  assert.equal(evaluateDeal(debitDeal, p).status, 'eligible');
  p.cardTypes.abc = 'debit';
  assert.equal(evaluateDeal(creditDeal, p).status, 'ineligible');
  p.cardTypes.abc = 'credit';
  assert.equal(evaluateDeal(debitDeal, p).status, 'ineligible');
});

test('empty payment app selection is unknown; a supplied app list is treated as complete', () => {
  const p = profile();
  p.currentCity = '南京';
  const deal = offer('nanjing-city-coupon');
  assert.equal(evaluateDeal(deal, p).status, 'needs_info');
  p.paymentApps = ['微信'];
  const incompatible = evaluateDeal(deal, p);
  assert.equal(incompatible.status, 'ineligible');
  assert.ok(incompatible.blocked.includes('可使用云闪付'));
  p.paymentApps.push('云闪付');
  assert.equal(evaluateDeal(deal, p).status, 'eligible');
});

test('known incompatible bank and card type are blocked', () => {
  const p = profile();
  p.banks = ['icbc'];
  assert.equal(evaluateDeal(offer('cmb-pay-week'), p).status, 'ineligible');
  p.cardTypes.abc = 'debit';
  assert.equal(evaluateDeal(offer('abc-credit-friday'), p).status, 'ineligible');
});

test('a deadline is inclusive and expiration takes precedence', () => {
  const deal = offer('yangzhou-expired');
  assert.equal(evaluateDeal(deal, profile(), '2026-11-25').status, 'needs_info');
  assert.equal(evaluateDeal(deal, profile(), TODAY).status, 'expired');
  assert.equal(evaluateDeal({ ...deal, rulesVerified: false }, profile()).status, 'expired');
});

test('incomplete source rules cannot become an eligible recommendation', () => {
  const deal = offer('unverified-gift');
  assert.equal(evaluateDeal(deal, profile()).status, 'unverified');
  assert.equal(evaluateDeal({ ...deal, rulesVerified: undefined }, profile()).status, 'unverified');
});

test('hard failure precedes rule verification and missing data', () => {
  const p = profile();
  p.banks = ['icbc'];
  const deal = { ...offer('abc-credit-friday'), rulesVerified: false };
  const result = evaluateDeal(deal, p);
  assert.equal(result.status, 'ineligible');
  assert.ok(result.missing.length);
  assert.ok(result.blocked.length);
});

test('qualification and current quota are separate conclusions', () => {
  const deal = offer('cmb-pay-week');
  const result = evaluateDeal(deal, profile());
  assert.equal(result.status, 'eligible');
  assert.equal(result.availabilityLabel, '名额待确认');
  const soldOut = evaluateDeal({ ...deal, quota: 'empty' }, profile());
  assert.equal(soldOut.status, 'eligible');
  assert.equal(soldOut.availabilityLabel, '名额已用完');
});

test('editing location and payment app recomputes eligibility', () => {
  const p = profile();
  const deal = offer('nanjing-city-coupon');
  assert.equal(evaluateDeal(deal, p).status, 'needs_info');
  p.currentCity = '南京';
  p.paymentApps = ['云闪付'];
  assert.equal(evaluateDeal(deal, p).status, 'eligible');
  p.currentCity = '扬州';
  assert.equal(evaluateDeal(deal, p).status, 'ineligible');
});

test('a new-user condition is evaluated per platform and defaults to unknown', () => {
  const p = profile();
  p.cardTypes.cmb = 'debit';
  const deal = offer('cmb-new-user');
  assert.equal(evaluateDeal(deal, p).status, 'needs_info');
  p.platformNewUser = { '其他平台': true };
  assert.equal(evaluateDeal(deal, p).status, 'needs_info');
  p.platformNewUser['招商银行 App'] = false;
  assert.equal(evaluateDeal(deal, p).status, 'ineligible');
  p.platformNewUser['招商银行 App'] = true;
  assert.equal(evaluateDeal(deal, p).status, 'eligible');
});

test('generic rural-bank ownership does not prove the specific issuing bank', () => {
  const p = profile();
  p.cardTypes.rcb = 'debit';
  const deal = offer('rcb-local-benefit');
  assert.equal(evaluateDeal(deal, p).status, 'needs_info');
  p.rcbName = '其他农村商业银行';
  assert.equal(evaluateDeal(deal, p).status, 'ineligible');
  p.rcbName = '江苏紫金农村商业银行';
  assert.equal(evaluateDeal(deal, p).status, 'eligible');
});

test('extra costs reduce monetary value; quotas and memberships have no invented cash value', () => {
  assert.equal(evaluateDeal(offer('paid-voucher'), profile()).netValue, 8);
  assert.equal(evaluateDeal(offer('developer-api'), profile()).netValue, null);
  assert.equal(evaluateDeal(offer('student-ai'), profile()).netValue, null);
  assert.equal(evaluateDeal(offer('unverified-gift'), profile()).netValue, null);
});

test('ranking is deterministic, does not mutate inputs, and puts expired offers last', () => {
  const p = profile();
  const before = JSON.stringify(demoDeals);
  const ranked = rankDeals(demoDeals, p);
  assert.equal(ranked[0].match.status, 'eligible');
  assert.equal(ranked.at(-1).match.status, 'expired');
  assert.deepEqual(ranked.map(d => d.id), rankDeals(demoDeals, p).map(d => d.id));
  assert.equal(JSON.stringify(demoDeals), before);
  assert.ok(ranked.every(d => !('_originalIndex' in d)));
});
