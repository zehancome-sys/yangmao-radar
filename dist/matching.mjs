import { TODAY } from './data.mjs';

const labels = {
  eligible: '条件符合', needs_info: '待补充条件', ineligible: '条件不符',
  unverified: '待核验规则', expired: '已过期',
};
const statuses = { eligible: 0, needs_info: 1, unverified: 2, ineligible: 3, expired: 4 };
const unknown = value => value === undefined || value === null || value === '' || value === 'unknown';
const normalized = value => {
  if (unknown(value)) return undefined;
  if (value === 'yes' || value === 'true') return true;
  if (value === 'no' || value === 'false') return false;
  return value;
};

function actualValue(requirement, profile) {
  switch (requirement.field) {
    case 'bank': return profile.banks;
    case 'cardType': return profile.cardTypes?.[requirement.bank];
    case 'paymentApp':
      // An empty default list means the user has not provided this information.
      return profile.paymentApps?.length ? profile.paymentApps : undefined;
    case 'platformNewUser':
    case 'firstBinding':
    case 'firstPayment':
    case 'everSubscribed':
    case 'membershipStatus': {
      const key=String(requirement.platform||'').trim().toLowerCase();
      const account=(profile.platformAccounts||[]).find(row=>row&&String(row.platform||'').trim().toLowerCase()===key);
      if(account)return account[requirement.field==='platformNewUser'?'isNewUser':requirement.field];
      return requirement.field==='platformNewUser'?profile.platformNewUser?.[requirement.platform]:undefined;
    }
    case 'currentCity': return profile.currentCity;
    case 'student': return profile.student;
    case 'developer': return profile.developer;
    case 'schoolEmail': return profile.schoolEmail;
    case 'educationVerification': return profile.educationVerification;
    case 'allowBinding': return profile.allowBinding;
    case 'allowPaid': return profile.allowPaid;
    case 'allowAutoRenew': return profile.allowAutoRenew;
    default: return undefined;
  }
}

function compareRequirement(requirement, profile) {
  const actual = normalized(actualValue(requirement, profile));
  if (actual === undefined) return 'unknown';
  const expected = normalized(requirement.value);
  let result;
  if (requirement.op === 'includes') {
    result = Array.isArray(actual) ? actual.includes(expected)
      : Array.isArray(expected) ? expected.includes(actual) : undefined;
  } else if (requirement.op === 'eq') {
    result = requirement.field === 'cardType' && actual === 'both' && ['credit', 'debit'].includes(expected)
      ? true : actual === expected;
  }
  if (result === undefined) return 'unknown';
  if (!result) return 'fail';
  if (requirement.field === 'bank' && requirement.bankName) {
    // Different rural commercial banks do not share one issuer identity.
    if (unknown(profile.rcbName)) return 'unknown';
    return profile.rcbName.trim() === requirement.bankName ? 'pass' : 'fail';
  }
  return 'pass';
}

function isExpired(deadline, today) {
  // A date-only deadline is inclusive through the end of that calendar day.
  if (!deadline || !/^\d{4}-\d{2}-\d{2}$/.test(deadline)) return false;
  return deadline < today.slice(0, 10);
}

export function evaluateDeal(deal, profile, today = TODAY) {
  const matched = [];
  const missing = [];
  const blocked = [];
  for (const requirement of deal.requirements || []) {
    const label = requirement.label || requirement.field;
    const result = compareRequirement(requirement, profile);
    if (result === 'pass') matched.push(label);
    else if (result === 'fail') blocked.push(label);
    else missing.push(label);
  }
  let status;
  if (isExpired(deal.deadline, today)) status = 'expired';
  else if (blocked.length) status = 'ineligible';
  else if (deal.rulesVerified !== true) status = 'unverified';
  else if (missing.length) status = 'needs_info';
  else status = 'eligible';

  const availabilityLabel = deal.quota === 'available' ? '名额可用'
    : deal.quota === 'empty' ? '名额已用完' : '名额待确认';
  const isMoney = deal.benefitKind === 'cash' || deal.benefitKind === 'coupon';
  const amountKnown = typeof deal.amount === 'number' && Number.isFinite(deal.amount);
  const spendKnown = deal.spend === undefined || (typeof deal.spend === 'number' && Number.isFinite(deal.spend));
  const netValue = isMoney && amountKnown && spendKnown
    ? Math.round((deal.amount - (deal.spend || 0)) * 100) / 100 : null;

  return { status, label: labels[status], matched, missing, blocked, availabilityLabel, netValue };
}

export function rankDeals(deals, profile, today = TODAY) {
  return deals.map((deal, index) => ({ ...deal, match: evaluateDeal(deal, profile, today), _originalIndex: index }))
    .sort((a, b) => {
      const byStatus = statuses[a.match.status] - statuses[b.match.status];
      if (byStatus) return byStatus;
      const byAvailability = Number(a.quota === 'empty') - Number(b.quota === 'empty');
      if (byAvailability) return byAvailability;
      const byInterest = Number(!(profile.interests || []).includes(a.category)) - Number(!(profile.interests || []).includes(b.category));
      if (byInterest) return byInterest;
      const maxMinutes = Number(profile.maxMinutes) || Infinity;
      const byTimePreference = Number(a.minutes > maxMinutes) - Number(b.minutes > maxMinutes);
      if (byTimePreference) return byTimePreference;
      const aMoney = a.benefitKind === 'cash' || a.benefitKind === 'coupon';
      const bMoney = b.benefitKind === 'cash' || b.benefitKind === 'coupon';
      // Keep incomparable benefit units in separate groups, so comparisons are
      // transitive without assigning a fictitious cash price to software/API use.
      if (aMoney !== bMoney) return Number(!aMoney) - Number(!bMoney);
      if (aMoney && bMoney) {
        const aValueKnown = a.match.netValue !== null;
        const bValueKnown = b.match.netValue !== null;
        if (aValueKnown !== bValueKnown) return Number(!aValueKnown) - Number(!bValueKnown);
      }
      if (aMoney && bMoney && a.match.netValue !== null && b.match.netValue !== null) {
        const byValuePerMinute = (b.match.netValue / Math.max(1, b.minutes || 1)) - (a.match.netValue / Math.max(1, a.minutes || 1));
        if (byValuePerMinute) return byValuePerMinute;
      } else {
        // Non-cash benefits are kept in their own units, never priced as money.
        const byTime = (a.minutes || 0) - (b.minutes || 0);
        if (byTime) return byTime;
      }
      return a._originalIndex - b._originalIndex;
    })
    .map(({ _originalIndex, ...deal }) => deal);
}
