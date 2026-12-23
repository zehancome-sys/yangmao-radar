"""Compare the same cleaned public corpus with Fess; never uses production cache."""
import argparse
from collections import Counter
from datetime import datetime
import html
import json
from pathlib import Path
import statistics
import time
from urllib.parse import urlparse

import httpx

from source_audit import DEFAULT_OUTPUT, SHANGHAI, classify, matches, write_json

MIRROR = 'http://127.0.0.1:4381/v2/'


def compare(output=DEFAULT_OUTPUT):
    output = Path(output)
    records = json.loads((output / 'records.json').read_text(encoding='utf-8'))
    collection = json.loads((output / 'report.json').read_text(encoding='utf-8'))
    by_id = {r['id']: r for r in records}
    as_of = collection['asOf']
    request_count = 0
    with httpx.Client(base_url='http://127.0.0.1:4380', timeout=20) as client:
        def search(query):
            nonlocal request_count
            start, found, total = 0, [], None
            while total is None or start < total:
                request_count += 1
                response = client.get('/api/v2/search', params={'q': query, 'ex_q': f'url:"{MIRROR}*"',
                                                               'start': start, 'num': 100, 'track_total_hits': 'true'})
                response.raise_for_status()
                envelope = response.json()['response']
                if envelope['status'] != 0 or envelope.get('partial') or envelope.get('timed_out') or envelope.get('shard_failed'):
                    raise ValueError('Fess returned an incomplete/error response')
                total = envelope['record_count']
                rows = envelope['data']
                if start < total and not rows:
                    raise ValueError('Fess paging ended before the advertised total')
                for row in rows:
                    if not row['url'].startswith(MIRROR):
                        raise ValueError('Fess query escaped the clean-corpus scope')
                    key = Path(urlparse(row['url']).path).stem
                    if key not in by_id:
                        raise ValueError('Fess returned a stale/unknown clean-corpus record')
                    found.append(by_id[key])
                start += len(rows)
            if len({r['id'] for r in found}) != len(found):
                raise ValueError('Duplicate results encountered during Fess paging')
            return found

        all_indexed = search('*:*')
        if {r['id'] for r in all_indexed} != set(by_id):
            raise ValueError(f'Index incomplete: {len(all_indexed)}/{len(records)} clean records indexed')
        queries = []
        for query in ['WorkBuddy', 'Copilot', 'AI', '工行', '招商银行', '支付立减']:
            local_times, local_hits = [], []
            for _ in range(5):
                started = time.perf_counter()
                local_hits = [r for r in records if matches(r, query)]
                local_times.append((time.perf_counter() - started) * 1000)
            fess_times, fess_hits = [], []
            for _ in range(3):
                started = time.perf_counter()
                fess_hits = search(query)
                fess_times.append((time.perf_counter() - started) * 1000)
            local_ids, fess_ids = {r['id'] for r in local_hits}, {r['id'] for r in fess_hits}
            def present(row):
                return {'id': row['id'], 'title': row['title'], 'url': row['url'],
                        'publishedAt': row['publishedAt'], 'dateStatus': classify(row, as_of)}
            queries.append({'query': query, 'localLiteralCount': len(local_hits), 'fessCount': len(fess_hits),
                            'literalOverlap': len(local_ids & fess_ids),
                            'fessOnly': [present(r) for r in fess_hits if r['id'] not in local_ids],
                            'localOnly': [present(r) for r in local_hits if r['id'] not in fess_ids],
                            'localMedianMs': round(statistics.median(local_times), 3),
                            'fessHttpMedianMs': round(statistics.median(fess_times), 3),
                            'recent': [present(r) for r in fess_hits if classify(r, as_of) == 'recent'],
                            'pendingDate': [present(r) for r in fess_hits if classify(r, as_of) == 'review_unknown_date'],
                            'allResults': [present(r) for r in fess_hits]})
        controls = []
        for url, query in [('https://saibodan.com/deals/opencode-go', 'WorkBuddy'),
                           ('https://saibodan.com/deals/github-copilot-free', 'Copilot')]:
            record = next((r for r in records if r['url'] == url), None)
            result = next(r for r in queries if r['query'] == query)
            controls.append({'url': url, 'query': query, 'presentInCorpus': record is not None,
                             'literalMatch': bool(record and matches(record, query)),
                             'fessMatch': bool(record and record['id'] in {r['id'] for r in result['allResults']})})
    report = {'testedAt': datetime.now(SHANGHAI).isoformat(), 'window': collection['window'],
              'corpusCount': len(records), 'fessIndexedCount': len(all_indexed),
              'sourceCounts': dict(Counter(r['source'] for r in records)),
              'dateStatusCounts': dict(Counter(classify(r, as_of) for r in records)),
              'fessSearchRequests': request_count, 'queries': queries, 'controls': controls,
              'datePolicyLocation': 'Deterministic adapter using preserved publication evidence, not Fess crawl timestamps.',
              'comparisonLimits': 'Literal agreement is not a human relevance score. Timings are warm in-memory matching versus localhost Fess HTTP including serialization; no load or large-scale benchmark.',
              'paidSearchRequests': 0, 'modelRequests': 0,
              'recommendation': 'Do not make Fess a required production dependency yet. Source adapters and evidence-based date filtering solve the observed coverage/noise errors; this small corpus does not require the additional always-on services.'}
    write_json(output / 'fess-comparison.json', report)
    render(output, collection, report)
    print(json.dumps({k: v for k, v in report.items() if k != 'queries'}, ensure_ascii=False, indent=2))
    print(json.dumps([{'query': q['query'], 'local': q['localLiteralCount'], 'fess': q['fessCount'],
                       'recent': len(q['recent']), 'pending': len(q['pendingDate']),
                       'localMs': q['localMedianMs'], 'fessMs': q['fessHttpMedianMs']} for q in queries], ensure_ascii=False, indent=2))
    return report


def render(output, collection, report):
    e = html.escape
    status_names = {'recent': '最近30天', 'old': '较早发布', 'ended': '已结束／下架',
                    'expired': '已过期', 'future': '日期在未来', 'review_unknown_date': '发布日期待核验',
                    'review_missing_content': '近期但正文缺失／过短'}
    counts = ''.join(f'<tr><td>{e(status_names.get(k,k))}</td><td>{v}</td></tr>' for k, v in report['dateStatusCounts'].items())
    queries = ''.join(f'<tr><td>{e(q["query"])}</td><td>{q["localLiteralCount"]}</td><td>{q["fessCount"]}</td><td>{len(q["recent"])}</td><td>{len(q["pendingDate"])}</td></tr>' for q in report['queries'])
    examples = []
    for q in report['queries']:
        sample = q['recent'][:2] + q['pendingDate'][:2]
        examples.append(f'<h3>{e(q["query"])}</h3><ul>' + ''.join(f'<li><a href="{e(r["url"],quote=True)}" target="_blank" rel="noopener noreferrer">{e(r["title"])}</a> · {e(status_names.get(r["dateStatus"],r["dateStatus"]))}</li>' for r in sample) + '</ul>')
    errors = ''.join(f'<li>{e(x.get("url",x.get("source","")))}：{e(x["error"])}</li>' for x in collection['errors']) or '<li>无</li>'
    incomplete = ''.join(f'<li><a href="{e(r["url"],quote=True)}" target="_blank" rel="noopener noreferrer">{e(r["title"])}</a>：{e(r["status"])}，保留链接但不进入近期可分析结果</li>' for r in collection.get('incompleteText', []))
    pages = ''.join(f'<li>第 {i+1} 页：{r["items"]} 条，{r["olderThanWindow"]} 条已越过时间窗口</li>' for i, r in enumerate(collection['traversal']['daydayPages']))
    source_rows = ''.join(f'<tr><td>{e(k)}</td><td>{v}</td></tr>' for k,v in report['sourceCounts'].items())
    content = f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>目录、正文、日期与 Fess 对照</title><style>body{{font:16px/1.75 system-ui,sans-serif;background:#f3f5f8;color:#17202a;margin:0}}main{{max-width:960px;margin:30px auto;padding:28px;background:white;border-radius:14px}}h1{{margin:0}}h2{{font-size:21px;margin-top:28px}}h3{{font-size:17px}}table{{border-collapse:collapse;width:100%}}td,th{{text-align:left;padding:10px;border-bottom:1px solid #ddd}}a{{color:#1859b7}}.note{{background:#fff4dd;padding:14px;border-radius:8px}}small{{color:#647080}}@media(max-width:600px){{main{{margin:12px;padding:18px}}td,th{{padding:6px}}}}</style><main><h1>目录、正文、日期与 Fess 对照</h1><small>{e(report['testedAt'])} · 公开内容实验 · 付费搜索／模型调用均为 0</small><p><b>建议暂不正式接入 Fess。</b>目录适配和正文清理已解决本次观察到的主要漏采与误命中；当前小规模数据可直接在本地检索。</p><h2>目录发现与采集</h2><p>自动发现 {collection['discovered']} 条候选，提取 {collection['extracted']} 条；Fess 对同一批干净正文入库 {report['fessIndexedCount']} 条。</p><table><tr><th>来源</th><th>成功提取</th></tr>{source_rows}</table><ul>{pages}</ul><p>赛博鸡蛋从网页脚本发现公开目录 JSON，当前目录 {collection['traversal']['saibodanCatalogCount']} 条。以上覆盖范围限于两个已适配站点和本次时间窗口，并非全网召回率。</p><h2>日期筛选</h2><p>窗口：{report['window']['startDate']} 至 {report['window']['endDate']}，按上海时区、首尾含当日，共30天。</p><table><tr><th>状态</th><th>数量</th></tr>{counts}</table><p class="note">核验时间、更新时间、首次收录和爬取时间均不代替发布日期。赛博鸡蛋没有独立发布证据的结构化日期保留为候选；这些记录进入“日期待核验”，不会出现在严格近期结果中。“近期”也不代表已核验个人可参与条件。</p><h2>同一批正文的检索对照</h2><table><tr><th>关键词</th><th>本地字面匹配</th><th>Fess</th><th>Fess 近期</th><th>Fess 日期待核验</th></tr>{queries}</table><p>字面匹配差异不等于人工相关性评分。日期筛选由适配层依据原文证据执行，未使用 Fess 的抓取时间。</p><h2>原文样例</h2>{''.join(examples)}<h2>失败与边界</h2><ul>{errors}</ul><p>正文选择器缺失时不退回整页文本；图片文字未做 OCR。测试保留失败项和目录证据，避免把“发现链接”算成“成功提取”。</p><h2>接入判断</h2><p>Fess 可作为后续可选的排序和索引服务。现阶段继续完善站点适配，保留日期待核验入口，更符合个人使用的维护成本。实验代码与正式搜索、个人画像、密钥和已有缓存隔离。</p><small>完整证据：discovery.json、records.json、report.json、fess-comparison.json。</small></main></html>'''
    content = content.replace('<h2>失败与边界</h2>', '<h2>正文待核验</h2><ul>' + (incomplete or '<li>无</li>') + '</ul><h2>失败与边界</h2>')
    content = content.replace('<h2>日期筛选</h2>', f'<p>本轮复跑：{collection["httpRequests"]} 次公开 HTTP 请求、{collection["cacheHits"]} 次缓存复用，耗时 {collection["durationSeconds"]} 秒；详情未变化时不重复请求。</p><h2>日期筛选</h2>')
    content = content.replace(f'自动发现 {collection["discovered"]} 条候选，提取 {collection["extracted"]} 条',
                              f'自动发现 {collection["discovered"]} 条候选，保留 {collection["extracted"]} 条记录（其中 {collection["completeTextCount"]} 条有完整正文）')
    (output / 'report.html').write_text(content, encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=DEFAULT_OUTPUT)
    compare(parser.parse_args().output)
