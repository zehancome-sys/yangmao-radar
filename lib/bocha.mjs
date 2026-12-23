import {createHash} from 'node:crypto';

const OFFICIAL_HOSTS = new Set(['api.bochaai.com', 'api.bocha.cn']);
const FRESHNESS = {day: 'oneDay', week: 'oneWeek', month: 'oneMonth', all:'noLimit'};
const TRACKING = /^(utm_.+|spm|gclid|fbclid|msclkid)$/i;

export class SearchError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = 'SearchError';
    this.code = code;
    this.status = status;
  }
}

export function validateSearchInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new SearchError('INVALID_INPUT', '请输入有效的搜索条件', 400);
  if (typeof input.query !== 'string' || !input.query.trim() || input.query.trim().length > 200) throw new SearchError('INVALID_QUERY', '搜索词应为 1–200 个字符', 400);
  const timeRange = input.timeRange ?? 'week';
  if (!Object.hasOwn(FRESHNESS, timeRange)) throw new SearchError('INVALID_TIME_RANGE', '请选择最近一天、一周或一月', 400);
  const count = input.count ?? 10;
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new SearchError('INVALID_COUNT', '搜索条数应为 1–20 的整数', 400);
  const params={query: input.query.trim(), timeRange, count};
  if(input.include!==undefined){
    if(!Array.isArray(input.include)||!input.include.length||input.include.length>100||input.include.some(d=>typeof d!=='string'||d.length>253||!/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]+$/i.test(d)))throw new SearchError('INVALID_SCOPE','网站检索范围无效',400);
    params.include=[...new Set(input.include.map(d=>d.toLowerCase()))].join('|');
  }
  return params;
}

export function bochaEndpoint(base = 'https://api.bocha.cn') {
  let url;
  try { url = new URL(base); } catch { throw new SearchError('INVALID_API_CONFIG', '博查接口地址配置有误', 503); }
  if (url.protocol !== 'https:' || !OFFICIAL_HOSTS.has(url.hostname) || url.port || url.username || url.password || url.search || url.hash || !['', '/', '/v1', '/v1/'].includes(url.pathname)) throw new SearchError('INVALID_API_CONFIG', '博查接口地址必须为官方 HTTPS 域名', 503);
  return `${url.origin}/v1/web-search`;
}

export function safeArticleUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    // Preserve article IDs, pagination and unknown parameters. Never replace a
    // specific article URL with the website homepage.
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key);
    return url.href;
  } catch { return null; }
}

const cleanText = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';

export function normalizeBochaResponse(payload, {query, retrievedAt = new Date().toISOString()} = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new SearchError('INVALID_API_RESPONSE', '搜索服务返回格式异常');
  if (Object.hasOwn(payload, 'code') && ![200, '200', 0, '0'].includes(payload.code)) {
    const auth = [401, '401', 403, '403'].includes(payload.code);
    throw new SearchError(auth ? 'API_AUTH_FAILED' : 'API_SEARCH_FAILED', auth ? '博查认证失败，请检查 API Key' : '博查搜索暂不可用');
  }
  const root = payload.data && typeof payload.data === 'object' ? payload.data : payload;
  const rows = root.webPages?.value;
  if (!Array.isArray(rows)) {
    if (Object.hasOwn(root, 'webPages') && root.webPages === null) return {provider: 'bocha', query, retrievedAt, results: [], rawCount:0, mode: 'live'};
    throw new SearchError('INVALID_API_RESPONSE', '搜索服务返回格式异常');
  }
  const seen = new Set();
  const results = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const url = safeArticleUrl(row.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    results.push({
      id: `bocha-${createHash('sha256').update(url).digest('hex').slice(0, 16)}`,
      title: cleanText(row.name || row.title, 500) || new URL(url).hostname,
      url,
      snippet: cleanText(row.snippet, 5000),
      summary: cleanText(row.summary, 15000),
      publishedAt: cleanText(row.datePublished, 100) || null,
      siteName: cleanText(row.siteName, 200) || new URL(url).hostname,
    });
  }
  return {provider: 'bocha', query, retrievedAt, results, rawCount:rows.length, mode: 'live'};
}

export async function searchBocha(input, {apiKey, apiBase, fetchImpl = globalThis.fetch, timeoutMs = 15000} = {}) {
  const params = validateSearchInput(input);
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new SearchError('API_NOT_CONFIGURED', '请先配置博查 API Key', 503);
  const endpoint = bochaEndpoint(apiBase);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey.trim()}`},
      body: JSON.stringify({query: params.query, freshness: FRESHNESS[params.timeRange], summary: true, count: params.count,...(params.include?{include:params.include}:{})}),
      signal: controller.signal,
      redirect: 'error',
    });
    if (!response.ok) {
      const auth = response.status === 401 || response.status === 403;
      throw new SearchError(auth ? 'API_AUTH_FAILED' : response.status === 429 ? 'API_RATE_LIMITED' : 'API_SEARCH_FAILED', auth ? '博查认证失败，请检查 API Key' : response.status === 429 ? '搜索请求过于频繁，请稍后再试' : '博查搜索暂不可用');
    }
    let payload;
    try { payload = await response.json(); } catch { throw new SearchError('INVALID_API_RESPONSE', '搜索服务返回格式异常'); }
    return normalizeBochaResponse(payload, {query: params.query});
  } catch (error) {
    if (error instanceof SearchError) throw error;
    if (controller.signal.aborted) throw new SearchError('API_TIMEOUT', '搜索超时，请稍后再试', 504);
    // Never return transport messages or upstream error bodies: they may echo
    // Authorization headers or other account information.
    throw new SearchError('API_UNAVAILABLE', '无法连接博查搜索服务，请稍后再试');
  } finally { clearTimeout(timeout); }
}
