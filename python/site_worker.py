"""One bounded source-adapter job over stdin/stdout. No model or profile access."""
import json
import re
import sys
from datetime import date, datetime
from urllib.parse import urlparse

from source_audit import ROOT, SHANGHAI, collect, extract, day

CACHE = ROOT / '.runtime' / 'source-cache'
VERSION = 2


def supported(url):
    parsed = urlparse(url)
    if parsed.scheme not in {'http', 'https'} or parsed.port or parsed.username or parsed.password:
        return None
    if parsed.hostname in {'www.daydayzhuan.com', 'daydayzhuan.com'} and re.fullmatch(r'/article/\d+', parsed.path):
        return 'dayday'
    if parsed.hostname == 'saibodan.com' and re.fullmatch(r'/deals/[a-z0-9-]+', parsed.path):
        return 'saibodan'
    return None


def handle(request):
    action = request.get('action')
    if action == 'collect':
        source = request.get('source')
        if source not in {'dayday', 'saibodan'}:
            raise ValueError('Unsupported source')
        as_of = request['asOf']
        date.fromisoformat(as_of)
        output = CACHE / source
        report = collect(output, as_of, source=source, cache_root=CACHE, export_pages=False)
        items = json.loads((output / 'records.json').read_text(encoding='utf-8'))
        discovery = json.loads((output / 'discovery.json').read_text(encoding='utf-8'))
        return {'items': items, 'adapterVersion': VERSION, 'channel': '目录与正文',
                'collectedAt': datetime.now(SHANGHAI).isoformat(), 'itemLimit': 500,
                'truncated': any(e['stage'] in {'directory', 'boundary'} for e in report['errors']),
                'directoryComplete': source == 'saibodan' or report['traversal']['daydayBoundaryVerified'],
                'discoveredUrls': [r['url'] for r in discovery['items']],
                'catalogStates': [{'url': r['url'], 'sourceStatus': r['catalog'].get('status', 'unknown'),
                                   'expiresAt': day(r['catalog'].get('expires')), 'expiryText': str(r['catalog'].get('expires', ''))}
                                  for r in discovery['items'] if 'catalog' in r],
                'failedUrls': [r['url'] for r in report['errors'] if r['stage'] == 'detail'],
                'httpRequests': report['httpRequests'], 'cacheHits': report['cacheHits'],
                'pageCount': len(report['traversal']['daydayPages']),
                'warnings': [f"部分条目读取失败或目录未遍历完整（{len(report['errors'])} 项），已保留已有缓存"] if report['errors'] else []}
    if action == 'read':
        source = supported(request.get('url', ''))
        if not source or not isinstance(request.get('html'), str) or len(request['html']) > 2_000_000:
            raise ValueError('Unsupported article input')
        row = {'url': request['url'], 'title': '', 'discoveredFrom': request['url']}
        discovery = CACHE / source / 'discovery.json'
        if discovery.exists():
            rows = json.loads(discovery.read_text(encoding='utf-8')).get('items', [])
            row = next((r for r in rows if r['url'] == request['url']), row)
        item = extract(request['html'], row, datetime.now(SHANGHAI).isoformat())
        return {**item, 'adapterVersion': VERSION}
    raise ValueError('Unsupported adapter action')


if __name__ == '__main__':
    try:
        result = handle(json.loads(sys.stdin.readline()))
        print(json.dumps({'result': result}, ensure_ascii=False), flush=True)
    except Exception:
        # Never echo request HTML or environment variables into application errors.
        print(json.dumps({'error': '站点采集未完成，请检查网络、站点访问限制或 Python 依赖；已有缓存已保留'}), flush=True)
        sys.exit(1)
