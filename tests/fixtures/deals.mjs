import {initialSources} from '../../dist/data.mjs';

const sourceUrls = Object.fromEntries(initialSources.map(source => [source.id, source.url]));
const sampleEvidence = '本条为合成演示规则，用于检查信息组织与匹配结果；未核验任何线上活动，不能作为领取依据。';
const common = {
  articleUrl: null,
  spend: 0, minutes: 3, deadline: '2026-11-30', tags: [],
  rulesVerified: true, quota: 'unknown', evidence: sampleEvidence,
  steps: ['查看活动规则及参与条件', '在官方渠道确认当前资格与名额', '完成后更新参与记录'],
};

export const demoDeals = [
  {
    ...common, id: 'cmb-pay-week', title: '江苏支付周 · 满 30 减 6',
    category: 'bank', sourceIds: ['dayday', 'acme'], sourceUrl: sourceUrls.dayday,
    platform: '招商银行', benefitLabel: '满 30 元减 6 元', benefitKind: 'coupon', amount: 6,
    minutes: 2, tags: ['持卡权益', '日常支付'],
    description: '示例规则：招商银行持卡人在活动支付入口享单笔满减。未限定借记卡或信用卡，当前名额需要另行确认。',
    requirements: [{ field: 'bank', op: 'includes', value: 'cmb', label: '持有招商银行卡' }],
  },
  {
    ...common, id: 'icbc-quiz', title: '工行知识小课堂 · 答题红包',
    category: 'cash', sourceIds: ['dayday'], sourceUrl: sourceUrls.dayday,
    platform: '工商银行', benefitLabel: '示例现金 0.6 元', benefitKind: 'cash', amount: 0.6,
    minutes: 2, deadline: '2026-12-05', tags: ['答题', '小额现金'],
    description: '示例规则：工行持卡人完成一次知识问答，可领取固定金额红包。实际活动规则与剩余名额尚未联网核验。',
    requirements: [{ field: 'bank', op: 'includes', value: 'icbc', label: '持有工商银行卡' }],
  },
  {
    ...common, id: 'abc-credit-friday', title: '农行周五惠 · 餐饮立减',
    category: 'bank', sourceIds: ['dayday', 'acme'], sourceUrl: sourceUrls.dayday,
    platform: '农业银行', benefitLabel: '满 50 元减 8 元', benefitKind: 'coupon', amount: 8,
    minutes: 4, deadline: '2026-12-04', tags: ['信用卡', '餐饮'],
    description: '示例规则：仅限农业银行信用卡，适用商户与名额需以官方活动页确认。持有农行卡本身还不能证明卡种符合。',
    requirements: [
      { field: 'bank', op: 'includes', value: 'abc', label: '持有农业银行卡' },
      { field: 'cardType', bank: 'abc', op: 'eq', value: 'credit', label: '农行卡为信用卡' },
    ],
  },
  {
    ...common, id: 'nanjing-city-coupon', title: '南京商圈消费券 · 周末出门用',
    category: 'life', sourceIds: ['dayday'], sourceUrl: sourceUrls.dayday,
    platform: '云闪付', benefitLabel: '满 100 元减 20 元', benefitKind: 'coupon', amount: 20,
    minutes: 5, deadline: '2026-12-06', tags: ['南京', '需要定位', '消费券'],
    description: '示例规则：领取时需实际位于南京，并使用云闪付参与。关注南京不等于当前定位在南京。',
    requirements: [
      { field: 'currentCity', op: 'eq', value: '南京', label: '领取时实际位于南京' },
      { field: 'paymentApp', op: 'includes', value: '云闪付', label: '可使用云闪付' },
    ],
  },
  {
    ...common, id: 'cmb-new-user', title: '招行新客礼包 · 首次体验有礼',
    category: 'bank', sourceIds: ['dayday'], sourceUrl: sourceUrls.dayday,
    platform: '招商银行 App', benefitLabel: '示例 10 元券包', benefitKind: 'coupon', amount: 10,
    minutes: 6, tags: ['新客限定', '资格待确认'],
    description: '示例规则：持有招行借记卡，且满足该活动对 App 新客的定义。是否有招行卡与是否属于活动新客分别判断。',
    requirements: [
      { field: 'bank', op: 'includes', value: 'cmb', label: '持有招商银行卡' },
      { field: 'cardType', bank: 'cmb', op: 'eq', value: 'debit', label: '招行卡为借记卡' },
      { field: 'platformNewUser', platform: '招商银行 App', op: 'eq', value: true, label: '符合招商银行 App 的活动新客定义' },
    ],
  },
  {
    ...common, id: 'student-ai', title: '学生 AI 会员 · 学习工具体验',
    category: 'ai', sourceIds: ['acme', 'saibodan'], sourceUrl: sourceUrls.acme,
    platform: '学习工具', benefitLabel: '示例 3 个月会员', benefitKind: 'membership', amount: null,
    minutes: 8, deadline: '2026-12-15', tags: ['学生身份', '需绑卡', '留意续费'],
    description: '示例规则：在读学生完成认证，并接受绑定支付方式。会员体验价值不折算成确定现金收益。',
    requirements: [
      { field: 'student', op: 'eq', value: true, label: '具备有效在读学生身份' },
      { field: 'allowBinding', op: 'eq', value: true, label: '接受绑定支付方式' },
    ],
    steps: ['确认学校及身份在支持范围', '阅读绑卡、体验结束与续费规则', '在官方渠道认证并记录结束日期'],
  },
  {
    ...common, id: 'developer-api', title: '开发者工具箱 · API 体验额度',
    category: 'ai', sourceIds: ['saibodan', 'acme'], sourceUrl: sourceUrls.saibodan,
    platform: '开发者平台', benefitLabel: '示例 100 万 tokens', benefitKind: 'quota', amount: null,
    minutes: 10, deadline: null, tags: ['开发者认证', 'API 额度'],
    description: '示例规则：通过开发者认证后获得体验额度。未给出截止日不等于保证长期有效；额度不会换算成人民币收益。',
    requirements: [{ field: 'developer', op: 'eq', value: true, label: '具备活动认可的开发者认证' }],
  },
  {
    ...common, id: 'software-starter', title: '轻量软件包 · 免费版够用清单',
    category: 'ai', sourceIds: ['acme'], sourceUrl: sourceUrls.acme,
    platform: '桌面工具', benefitLabel: '示例免费基础版', benefitKind: 'membership', amount: null,
    minutes: 3, deadline: null, quota: 'available', tags: ['无需付费', '工具体验'],
    description: '示例规则：公开提供免费基础版，无额外身份条件。具体功能与授权应在工具官网确认。',
    requirements: [],
  },
  {
    ...common, id: 'daily-reading', title: '每日轻任务 · 阅读小红包',
    category: 'cash', sourceIds: ['dayday'], sourceUrl: sourceUrls.dayday,
    platform: '生活任务平台', benefitLabel: '示例现金 1.2 元', benefitKind: 'cash', amount: 1.2,
    minutes: 6, tags: ['轻任务', '时间成本'],
    description: '示例规则：完成阅读任务领取固定红包。收益较小，排序时应同时考虑操作时间。',
    requirements: [],
  },
  {
    ...common, id: 'shanghai-city-coupon', title: '上海商圈券 · 本地定位限定',
    category: 'life', sourceIds: ['dayday'], sourceUrl: sourceUrls.dayday,
    platform: '城市活动平台', benefitLabel: '满 80 元减 15 元', benefitKind: 'coupon', amount: 15,
    minutes: 5, tags: ['上海', '需要定位'],
    description: '示例规则：仅限领取时实际位于上海。此条用于演示地域硬条件不符合时如何展示原因。',
    requirements: [{ field: 'currentCity', op: 'eq', value: '上海', label: '领取时实际位于上海' }],
  },
  {
    ...common, id: 'yangzhou-expired', title: '扬州周末出行 · 公交券',
    category: 'life', sourceIds: ['dayday'], sourceUrl: sourceUrls.dayday,
    platform: '城市出行', benefitLabel: '示例 5 元出行券', benefitKind: 'coupon', amount: 5,
    minutes: 3, deadline: '2026-11-25', tags: ['扬州', '截止时间示例'],
    description: '示例领取时间已结束；即使个人条件满足，也应优先标记过期。',
    requirements: [{ field: 'currentCity', op: 'eq', value: '扬州', label: '领取时实际位于扬州' }],
  },
  {
    ...common, id: 'unverified-gift', title: '新一期生活礼包 · 线报待核验',
    category: 'cash', sourceIds: ['dayday', 'acme'], sourceUrl: sourceUrls.dayday,
    platform: '生活平台', benefitLabel: '爆料称最高 20 元', benefitKind: 'cash', amount: null,
    minutes: 5, deadline: null, rulesVerified: false, tags: ['规则不完整', '金额待核验'],
    description: '示例爆料缺少正式活动规则，尚不清楚奖励是否随机、是否有领取门槛。最高金额不计作确定收益。',
    requirements: [],
  },
  {
    ...common, id: 'paid-voucher', title: '日常支付券包 · 购买后分次用',
    category: 'bank', sourceIds: ['dayday'], sourceUrl: sourceUrls.dayday,
    platform: '银行权益商城', benefitLabel: '付 2 元购 10 元券包', benefitKind: 'coupon', amount: 10,
    spend: 2, minutes: 5, tags: ['需要付费', '分次使用'],
    description: '示例规则：额外支付 2 元购买券包，券面合计 10 元。仅在确实能用完时才有对应节省。',
    requirements: [{ field: 'allowPaid', op: 'eq', value: true, label: '接受额外付费购买权益' }],
  },
  {
    ...common, id: 'rcb-local-benefit', title: '农商行本地惠 · 先确认发卡行',
    category: 'bank', sourceIds: ['dayday'], sourceUrl: sourceUrls.dayday,
    platform: '农商银行', benefitLabel: '满 40 元减 8 元', benefitKind: 'coupon', amount: 8,
    minutes: 4, tags: ['指定农商行', '借记卡'],
    description: '示例规则：只限江苏紫金农村商业银行借记卡。笼统填写“农商行”不足以确定资格，需补充具体银行名称。',
    requirements: [
      { field: 'bank', op: 'includes', value: 'rcb', bankName: '江苏紫金农村商业银行', label: '持有江苏紫金农村商业银行卡' },
      { field: 'cardType', bank: 'rcb', op: 'eq', value: 'debit', label: '该农商行卡为借记卡' },
    ],
  },
];
