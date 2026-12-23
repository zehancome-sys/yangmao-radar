export const TODAY = new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});

export const bankLabels = {
  icbc: '工商银行', cmb: '招商银行', abc: '农业银行', rcb: '农商银行',
};

export const categoryLabels = {
  bank: '银行支付', cash: '现金红包', ai: 'AI 与软件', life: '生活优惠',
};

export const defaultProfile = {
  regions: [],
  currentCity: 'unknown',
  banks: [],
  cardTypes: { icbc: 'unknown', cmb: 'unknown', abc: 'unknown', rcb: 'unknown' },
  rcbName: '',
  student: 'unknown',
  developer: 'unknown',
  paymentApps: [],
  allowPaid: 'unknown',
  allowBinding: 'unknown',
  maxMinutes: 15,
  interests: ['bank', 'cash', 'ai', 'life'],
  additionalConditions: '',
  schoolEmail: 'unknown',
  educationVerification: 'unknown',
  schoolName: '',
  platformAccounts: [],
  consumptionScenes: [],
  plannedPurchases: '',
  allowAutoRenew: 'unknown',
  maxExtraSpend: null,
};

export const initialSources = [
  {
    id: 'dayday', name: '天天线报网', url: 'https://www.daydayzhuan.com/yangmao',
    type: 'community', channel: '网页', enabled: true,
    description: '现金红包、银行支付与生活线报。已加入原型来源池，尚未接入自动采集。',
  },
  {
    id: 'acme', name: 'AcmeFree', url: 'https://www.acmefree.com/',
    type: 'community', channel: 'RSS', enabled: true,
    description: 'AI、校园与日常优惠。有 RSS 入口，实际可用性及规则需在接入时复核。',
  },
  {
    id: 'saibodan', name: '赛博鸡蛋', url: 'https://saibodan.com/feed.xml',
    type: 'community', channel: 'RSS', enabled: true,
    description: 'AI 工具、软件会员和免费额度。RSS 跟踪最新一期，福利库另行补充。',
  },
  {
    id: 'icbc', name: '工商银行官网', url: 'https://www.icbc.com.cn/',
    type: 'official', channel: '网页', enabled: false,
    description: '官方规则候选来源。待选择活动栏目并验证采集方式。',
  },
  {
    id: 'abc', name: '农业银行官网', url: 'https://www.abchina.com/',
    type: 'official', channel: '网页', enabled: false,
    description: '官方规则候选来源。待选择地区与活动栏目。',
  },
];

// IDs retained only to migrate old browser records; example content lives in tests.
const legacyExampleIds=new Set(["cmb-pay-week","icbc-quiz","abc-credit-friday","nanjing-city-coupon","cmb-new-user","student-ai","developer-api","software-starter","daily-reading","shanghai-city-coupon","yangzhou-expired","unverified-gift","paid-voucher","rcb-local-benefit"]);
export function removeLegacyExamples(data){
  const realIds=new Set((data.collectedDeals||[]).map(deal=>deal.id));
  const keep=id=>!legacyExampleIds.has(id)||realIds.has(id);
  return {...data,records:(data.records||[]).filter(record=>keep(record.dealId)),feedback:Object.fromEntries(Object.entries(data.feedback||{}).filter(([id])=>keep(id)))};
}
