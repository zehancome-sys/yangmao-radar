"""Bounded public-source experiment. No app cache, profile, API key, or model access.

Run with the project's .venv Python. Network collection is explicit via `collect`.
"""
from __future__ import annotations

import argparse
from datetime import date, datetime, timedelta, timezone
import hashlib
import html
import json
from pathlib import Path
import re
import time
from urllib.parse import urljoin, urlparse
from urllib.robotparser import RobotFileParser

from bs4 import BeautifulSoup
import httpx

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT = ROOT / '.runtime' / 'fess-poc-v2'
HOSTS = {'www.daydayzhuan.com', 'daydayzhuan.com', 'saibodan.com'}
AGENT = 'YangmaoRadarAudit/1.0 (personal public-source reader)'
SHANGHAI = timezone(timedelta(hours=8))


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    temp.replace(path)


def day(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    if not re.fullmatch(r'\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?', value):
        return None
    try:
        if len(value) == 10:
            return date.fromisoformat(value).isoformat()
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if parsed.tzinfo:
            parsed = parsed.astimezone(SHANGHAI)
        return parsed.date().isoformat()
    except ValueError:
        return None


def window(as_of):
    end = date.fromisoformat(as_of)
    return {'startDate': (end - timedelta(days=29)).isoformat(), 'endDate': as_of,
            'days': 30, 'timeZone': 'Asia/Shanghai'}


def relative_day(value, as_of):
    value = value.strip()
    if value in {'今天', '刚刚'} or re.fullmatch(r'\d+(?:分钟|小时)前', value):
        return as_of
    if value == '昨天':
        return (date.fromisoformat(as_of) - timedelta(days=1)).isoformat()
    match = re.fullmatch(r'(\d+)天前', value)
    if match:
        return (date.fromisoformat(as_of) - timedelta(days=int(match[1]))).isoformat()
    return day(value)


def structured(soup):
    result = []
    for script in soup.select('script[type="application/ld+json"]'):
        try:
            queue = [json.loads(script.get_text())]
            for _ in range(100):
                if not queue:
                    break
                node = queue.pop(0)
                if isinstance(node, list):
                    queue.extend(node)
                elif isinstance(node, dict):
                    result.append(node)
                    if '@graph' in node:
                        queue.append(node['@graph'])
        except (ValueError, TypeError):
            continue
    return result


def parse_dayday_listing(text, url, as_of):
    soup = BeautifulSoup(text, 'html.parser')
    rows = []
    for card in soup.select('article'):
        anchor = card.select_one('h2 a[href]')
        if not anchor:
            continue
        target = urljoin(url, anchor['href'])
        if urlparse(target).hostname not in {'www.daydayzhuan.com', 'daydayzhuan.com'} or not re.fullmatch(r'/article/\d+', urlparse(target).path):
            continue
        stamp = card.select_one('time')
        relative = stamp.get_text(' ', strip=True) if stamp else ''
        rows.append({'url': target, 'title': anchor.get('title') or anchor.get_text(' ', strip=True),
                     'pinned': bool(card.select_one('.icon-zhiding')), 'listDateText': relative,
                     'listPublishedDay': relative_day(relative, as_of), 'discoveredFrom': url})
    page = soup.select_one('#pageData')
    try:
        paging = json.loads(page.get('value', '{}')) if page else {}
    except ValueError:
        paging = {}
    return rows, paging


def catalog_endpoint(text, base):
    # Known site adapter: discover the public catalog path used by its script.
    soup = BeautifulSoup(text, 'html.parser')
    for script in soup.find_all('script'):
        match = re.search(r'[\'\"](/data/[^\'\"\s]+\.json)[\'\"]', script.get_text())
        if match:
            target = urljoin(base, match[1])
            if urlparse(target).hostname == urlparse(base).hostname:
                return target
    raise ValueError('Public catalog endpoint not found; source adapter needs review')


def parse_catalog(data, source_url):
    if not isinstance(data, list):
        raise ValueError('Catalog schema changed: expected array')
    rows = {}
    for item in data:
        if not isinstance(item, dict) or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,180}', str(item.get('id', ''))) or not item.get('name'):
            raise ValueError('Catalog schema changed: missing valid id/name')
        url = 'https://saibodan.com/deals/' + item['id']
        rows[url] = {'url': url, 'title': item['name'], 'catalog': item, 'discoveredFrom': source_url}
    return list(rows.values())


def text_content(node):
    # Work on an isolated subtree, never flatten the document or its sidebars.
    copy = BeautifulSoup(str(node), 'html.parser')
    for unwanted in copy.select('script,style,nav,footer,aside,.rails-wrap,.rail-box,.article_end,#commentDiv,.part-mor'):
        unwanted.decompose()
    return copy.get_text(' ', strip=True)


def extract(text, row, fetched_at):
    soup = BeautifulSoup(text, 'html.parser')
    source = 'dayday' if urlparse(row['url']).hostname.endswith('daydayzhuan.com') else 'saibodan'
    node = soup.select_one('.article-content') if source == 'dayday' else soup.select_one('article.page-sheet')
    if node is None:
        raise ValueError('Expected main-content selector missing; refused whole-page fallback')
    heading = soup.select_one('.article-title h1, h1') if source == 'dayday' else node.select_one('h1')
    title = heading.get_text(' ', strip=True) if heading else row['title']
    body = text_content(node)
    content_status = 'empty' if not body else 'short' if len(body) < 15 else 'complete'
    candidates = []
    for item in structured(soup):
        if re.search(r'Article|BlogPosting|NewsArticle', str(item.get('@type', ''))):
            value = item.get('datePublished')
            if day(value):
                candidates.append({'field': 'datePublished', 'value': value, 'day': day(value)})
        if 'ziyuan.baidu.com/contexts/cambrian.jsonld' in str(item.get('@content', item.get('@context', ''))):
            value = item.get('pubDate')
            if day(value):
                candidates.append({'field': 'pubDate', 'value': value, 'day': day(value)})
    published = None
    evidence = []
    warnings = []
    modified = verified = first_collected = None
    if source == 'dayday':
        meta = soup.select_one('.article-otherinfo')
        visible = meta.get_text(' ', strip=True) if meta else ''
        match = re.match(r'(\d{4}-\d{2}-\d{2})(?:\s|$)', visible)
        visible_day = day(match[1]) if match else None
        distinct = {c['day'] for c in candidates}
        if visible_day:
            distinct.add(visible_day)
        if len(distinct) > 1:
            warnings.append('Conflicting explicit publication dates')
        elif distinct:
            published = next(iter(distinct))
            evidence = candidates + ([{'field': '.article-otherinfo', 'value': visible_day}] if visible_day else [])
        # Relative list dates are useful for traversal, not a substitute for detail evidence.
    else:
        meta = node.select_one('.meta')
        visible = meta.get_text(' ', strip=True) if meta else ''
        def label_date(label):
            match = re.search(re.escape(label) + r'\s*[:：]?\s*(\d{4}-\d{2}-\d{2})(?=\s|$)', visible)
            return day(match[1]) if match else None
        modified, verified = label_date('最近更新'), label_date('核验')
        first_collected = label_date('首次收录')
        # This site's generated datePublished may merely repeat today's verification date.
        # Explicitly missing first collection makes the JSON-LD candidate unconfirmed.
        labels = {day(m[1]) for m in re.finditer(
            r'(?:^|[\s|·])(?:发布日期|发布时间|发布于|发表于)\s*[:：]?\s*(\d{4}-\d{2}-\d{2})(?=\s|$)', visible)}
        labels.discard(None)
        if len(labels | {c['day'] for c in candidates}) > 1:
            warnings.append('Conflicting explicit publication dates')
        elif labels:
            published = next(iter(labels))
            evidence = [{'field': 'visible publication label', 'value': published}] + candidates
        elif candidates:
            warnings.append('Unconfirmed datePublished: no independent publication date; verified/updated/first-collected dates are not publication dates')
    catalog = row.get('catalog', {})
    expires = day(catalog.get('expires'))
    return {'id': hashlib.sha256(row['url'].encode()).hexdigest()[:24], 'source': source,
            'url': row['url'], 'title': title, 'body': body, 'publishedAt': published,
            'contentStatus': content_status, 'imageCount': len(node.select('img')),
            'publicationEvidence': evidence, 'publicationCandidates': candidates,
            'updatedAt': modified or day(catalog.get('lastChange')),
            'verifiedAt': verified or day(catalog.get('verified')), 'firstCollectedAt': first_collected,
            'expiresAt': expires, 'expiryText': str(catalog.get('expires', '')),
            'sourceStatus': catalog.get('status', 'removed' if '已下架' in title else 'unknown'),
            'dateWarnings': warnings, 'fetchedAt': fetched_at, 'discoveredFrom': row['discoveredFrom'],
            'contentHash': hashlib.sha256((title + '\n' + body).encode()).hexdigest()}


def classify(record, as_of):
    if record.get('sourceStatus') in {'ended', 'removed'} or '已下架' in record.get('title', ''):
        return 'ended'
    expires = day(record.get('expiresAt'))
    if expires and expires < as_of:
        return 'expired'
    published = day(record.get('publishedAt'))
    if not published:
        return 'review_unknown_date'
    bounds = window(as_of)
    if published > bounds['endDate']:
        return 'future'
    if published < bounds['startDate']:
        return 'old'
    if record.get('contentStatus') in {'empty', 'short'}:
        return 'review_missing_content'
    return 'recent'


def matches(record, query):
    text = (record['title'] + '\n' + record['body']).casefold()
    groups = [g.strip() for g in re.split(r'[,，;；、|\n]', query) if g.strip()]
    return not groups or any(all(re.search(r'(?<![a-z0-9_])' + re.escape(t.casefold()) + r'(?![a-z0-9_])', text)
                                if t.casefold() in {'ai', 'api'} else t.casefold() in text
                                for t in group.split()) for group in groups)


class Fetcher:
    def __init__(self, output, refresh=False, interval=1.0):
        self.root = Path(output) / 'http'
        self.root.mkdir(parents=True, exist_ok=True)
        self.refresh = refresh
        self.interval = interval
        self.last = {}
        self.requests = 0
        self.cache_hits = 0
        self.robots = {}
        self.client = httpx.Client(timeout=15, headers={'User-Agent': AGENT}, follow_redirects=False)

    def close(self):
        self.client.close()

    def get(self, url, robots=True, force=False):
        parsed = urlparse(url)
        if parsed.scheme != 'https' or parsed.hostname not in HOSTS or parsed.port or parsed.username or parsed.password:
            raise ValueError('URL outside explicitly supported public sources')
        if robots:
            self.check_robots(url)
        key = hashlib.sha256(url.encode()).hexdigest()
        meta_path, body_path = self.root / (key + '.json'), self.root / (key + '.html')
        if not self.refresh and not force and meta_path.exists() and body_path.exists():
            meta = json.loads(meta_path.read_text(encoding='utf-8'))
            body = body_path.read_bytes().decode('utf-8')
            # Migrate Windows text-mode caches only if reversing newline expansion
            # reconstructs exactly the originally recorded SHA-256.
            if hashlib.sha256(body.encode()).hexdigest() != meta.get('sha256'):
                restored = body.replace('\r\n', '\n')
                if hashlib.sha256(restored.encode()).hexdigest() == meta.get('sha256'):
                    body = restored
                    body_path.write_bytes(body.encode('utf-8'))
            try:
                age = (datetime.now(SHANGHAI) - datetime.fromisoformat(meta['fetchedAt'])).total_seconds()
                fresh = 0 <= age < 86400 and meta['sha256'] == hashlib.sha256(body.encode()).hexdigest()
            except (KeyError, ValueError, TypeError):
                fresh = False
            if fresh:
                self.cache_hits += 1
                if meta['status'] != 200:
                    raise ValueError(f"Cached HTTP {meta['status']}: {url}")
                return body, meta
        wait = self.interval - (time.monotonic() - self.last.get(parsed.hostname, 0))
        if wait > 0:
            time.sleep(wait)
        self.last[parsed.hostname] = time.monotonic()
        self.requests += 1
        if self.requests > 500:
            raise ValueError('Run request budget exceeded (500)')
        with self.client.stream('GET', url) as response:
            if response.status_code in {301, 302, 303, 307, 308}:
                target = urljoin(url, response.headers.get('location', ''))
                if target == url:
                    raise ValueError('Invalid redirect')
                # No redirects are needed by these canonical seeds. Fail closed rather than loop.
                raise ValueError(f'Source redirected; review canonical URL: {target}')
            chunks, size = [], 0
            for chunk in response.iter_bytes():
                size += len(chunk)
                if size > 2_000_000:
                    raise ValueError('Public response exceeds 2MB budget')
                chunks.append(chunk)
            body = b''.join(chunks).decode('utf-8')
            meta = {'url': url, 'status': response.status_code, 'fetchedAt': datetime.now(SHANGHAI).isoformat(),
                    'sha256': hashlib.sha256(body.encode()).hexdigest(), 'contentType': response.headers.get('content-type', '')}
            body_path.write_bytes(body.encode('utf-8'))
            write_json(meta_path, meta)
            if response.status_code != 200:
                raise ValueError(f'HTTP {response.status_code}: {url}')
            return body, meta

    def check_robots(self, url):
        origin = 'https://' + urlparse(url).netloc
        if origin not in self.robots:
            parser = RobotFileParser()
            try:
                body, _ = self.get(origin + '/robots.txt', robots=False)
                parser.parse(body.splitlines())
            except ValueError as exc:
                if 'HTTP 404' not in str(exc):
                    raise
                parser.parse([])
            self.robots[origin] = parser
        if not self.robots[origin].can_fetch(AGENT, url):
            raise ValueError('robots.txt disallows this public URL')


def discover(fetcher, as_of, max_pages=10, source=None):
    found, pages, errors = {}, [], []
    lower = window(as_of)['startDate']
    exhausted = False
    signatures = set()
    for index in (range(1, max_pages + 1) if source != 'saibodan' else []):
        url = 'https://www.daydayzhuan.com/yangmao' + (f'?page={index}&limit=30' if index > 1 else '')
        text, _ = fetcher.get(url, force=True)
        rows, paging = parse_dayday_listing(text, url, as_of)
        normal = [r for r in rows if not r['pinned']]
        signature = tuple(r['url'] for r in normal)
        if signature in signatures or not normal:
            errors.append({'stage': 'directory', 'url': url, 'error': 'Empty/repeated page; coverage unconfirmed'})
            break
        signatures.add(signature)
        # A coarse "1 month ago" may be 28-31 days. Read exact publication
        # evidence before using such entries as a stopping boundary.
        boundary_checks = []
        for row in normal:
            if re.fullmatch(r'\d+(?:个?月|年)前', row['listDateText']):
                try:
                    detail, meta = fetcher.get(row['url'])
                    record = extract(detail, row, meta.get('fetchedAt', ''))
                    row['boundaryPublishedDay'] = record['publishedAt']
                    boundary_checks.append({'url': row['url'], 'publishedAt': record['publishedAt'],
                                            'evidence': record['publicationEvidence']})
                except (ValueError, httpx.HTTPError, UnicodeError) as exc:
                    errors.append({'stage': 'boundary', 'url': row['url'], 'error': str(exc)[:300]})
        old = [r for r in normal if (r.get('boundaryPublishedDay') or r['listPublishedDay'])
               and (r.get('boundaryPublishedDay') or r['listPublishedDay']) < lower]
        for row in rows:
            if row['pinned'] or row not in old:
                found[row['url']] = row
        pages.append({'url': url, 'items': len(normal), 'olderThanWindow': len(old), 'paging': paging,
                      'exactBoundaryChecks': boundary_checks})
        # Visit a full out-of-window page to verify the boundary instead of stopping at its first old item.
        if len(old) == len(normal) or paging.get('count') and index * paging.get('limit', 30) >= paging['count']:
            exhausted = True
            break
    if not exhausted and source != 'saibodan':
        errors.append({'stage': 'directory', 'source': 'dayday', 'error': 'Traversal incomplete or page budget reached'})
    endpoint, catalog = None, []
    if source != 'dayday':
        home, _ = fetcher.get('https://saibodan.com/', force=True)
        endpoint = catalog_endpoint(home, 'https://saibodan.com/')
        data, _ = fetcher.get(endpoint, force=True)
        catalog = parse_catalog(json.loads(data), endpoint)
    found.update({r['url']: r for r in catalog})
    return list(found.values()), {'daydayPages': pages, 'daydayBoundaryVerified': exhausted,
                                 'saibodanCatalogUrl': endpoint, 'saibodanCatalogCount': len(catalog)}, errors


def export_clean(records, output):
    clean = Path(output) / 'clean'
    clean.mkdir(parents=True, exist_ok=True)
    links = []
    for row in records:
        name = row['id'] + '.html'
        title, body = html.escape(row['title']), html.escape(row['body'])
        # No scripts, unrelated recommendations, redirects, canonical links, or remote assets.
        page = ('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
                f'<title>{title}</title><meta name="radar-source" content="{html.escape(row["url"], quote=True)}">'
                f'<meta name="radar-published" content="{row["publishedAt"] or ""}"></head>'
                f'<body><div id="radar-content"><h1>{title}</h1><p>{body}</p></div></body></html>')
        (clean / name).write_text(page, encoding='utf-8')
        links.append(f'<a href="{name}">{title}</a>')
    (clean / 'index.html').write_text('<!doctype html><html><head><meta charset="utf-8"><title>Clean public records</title></head><body>' + '\n'.join(links) + '</body></html>', encoding='utf-8')


def collect(output, as_of, refresh=False, *, source=None, cache_root=None, export_pages=True):
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    fetcher = Fetcher(cache_root or output, refresh)
    started = time.monotonic()
    records = []
    try:
        previous_path = output / 'discovery.json'
        previous = json.loads(previous_path.read_text(encoding='utf-8')) if previous_path.exists() else {}
        previous_rows = {r['url']: r for r in previous.get('items', [])}
        def signature(row):
            catalog = row.get('catalog', {})
            return json.dumps([row['title'], *(catalog.get(k) for k in ['summary', 'lastChange', 'expires', 'status'])], ensure_ascii=False)
        discovered, traversal, errors = discover(fetcher, as_of, source=source)
        write_json(output / 'discovery.json', {'asOf': as_of, **traversal, 'items': discovered, 'errors': errors})
        print(json.dumps({'stage': 'discovered', 'items': len(discovered),
                          'pages': len(traversal['daydayPages']),
                          'boundaryVerified': traversal['daydayBoundaryVerified'],
                          'exactBoundaryChecks': sum(len(p['exactBoundaryChecks']) for p in traversal['daydayPages']),
                          'saibodanCatalogCount': traversal['saibodanCatalogCount']}, ensure_ascii=False), flush=True)
        for index, row in enumerate(discovered, 1):
            try:
                old = previous_rows.get(row['url'])
                changed = old is not None and signature(old) != signature(row)
                text, meta = fetcher.get(row['url'], force=changed)
                record = extract(text, row, meta['fetchedAt'])
                record['dateStatus'] = classify(record, as_of)
                records.append(record)
            except (ValueError, httpx.HTTPError, UnicodeError) as exc:
                errors.append({'stage': 'detail', 'url': row['url'], 'error': str(exc)[:300]})
            if index % 20 == 0 or index == len(discovered):
                write_json(output / 'records.json', records)
                print(json.dumps({'stage': 'details', 'processed': index, 'total': len(discovered), 'records': len(records), 'errors': len(errors), 'requests': fetcher.requests, 'cacheHits': fetcher.cache_hits}), flush=True)
        counts = {}
        for row in records:
            counts[row['dateStatus']] = counts.get(row['dateStatus'], 0) + 1
        queries = []
        for query in ['WorkBuddy', 'Copilot', 'AI', '工行', '招商银行', '支付立减']:
            hits = [r for r in records if matches(r, query)]
            queries.append({'query': query, 'allContentMatches': len(hits),
                            'recent': [{'title': r['title'], 'url': r['url']} for r in hits if r['dateStatus'] == 'recent'],
                            'pendingDate': [{'title': r['title'], 'url': r['url']} for r in hits if r['dateStatus'] == 'review_unknown_date']})
        report = {'asOf': as_of, 'window': window(as_of), 'durationSeconds': round(time.monotonic() - started, 2),
                  'discovered': len(discovered), 'extracted': len(records), 'traversal': traversal,
                  'completeTextCount': sum(r['contentStatus'] == 'complete' for r in records),
                  'incompleteText': [{'title': r['title'], 'url': r['url'], 'status': r['contentStatus'], 'images': r['imageCount']} for r in records if r['contentStatus'] != 'complete'],
                  'dateStatusCounts': counts, 'queries': queries, 'errors': errors,
                  'httpRequests': fetcher.requests, 'cacheHits': fetcher.cache_hits,
                  'paidSearchRequests': 0, 'modelRequests': 0}
        if export_pages:
            export_clean(records, output)
        write_json(output / 'report.json', report)
        with (output / 'runs.jsonl').open('a', encoding='utf-8') as history:
            history.write(json.dumps({k: v for k, v in report.items() if k != 'queries'}, ensure_ascii=False) + '\n')
        print(json.dumps({'stage': 'done', **{k: v for k, v in report.items() if k not in {'queries', 'errors', 'traversal'}}}, ensure_ascii=False), flush=True)
        return report
    finally:
        fetcher.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['collect'])
    parser.add_argument('--output', type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument('--as-of', default=datetime.now(SHANGHAI).date().isoformat())
    parser.add_argument('--refresh', action='store_true', help='Refresh cached detail pages as well as directories')
    args = parser.parse_args()
    date.fromisoformat(args.as_of)
    collect(args.output, args.as_of, args.refresh)
