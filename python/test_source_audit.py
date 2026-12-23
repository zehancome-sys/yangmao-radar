import json
import tempfile
import unittest
from pathlib import Path
import httpx

from source_audit import (Fetcher, catalog_endpoint, classify, day, discover, export_clean,
                          extract, matches, parse_catalog, parse_dayday_listing, window)


class SourceAuditTests(unittest.TestCase):
    def test_selected_catalog_source_never_fetches_other_enabled_sites(self):
        calls = []
        class FakeFetcher:
            def get(self, url, **kwargs):
                calls.append(url)
                if url == 'https://saibodan.com/': return '<script>fetch("/data/deals.json")</script>', {}
                if url == 'https://saibodan.com/data/deals.json': return '[]', {}
                raise AssertionError('Off-scope request')
        _, traversal, errors = discover(FakeFetcher(), '2026-12-02', source='saibodan')
        self.assertEqual(len(calls), 2)
        self.assertEqual(traversal['daydayPages'], [])
        self.assertEqual(errors, [])

    def test_selected_paginated_source_never_fetches_catalog_site(self):
        calls = []
        class FakeFetcher:
            def get(self, url, **kwargs):
                calls.append(url)
                if url != 'https://www.daydayzhuan.com/yangmao': raise AssertionError('Off-scope request')
                return '<input id="pageData" value=\'{"count":1,"limit":30}\'><article><h2><a href="/article/1">线报</a></h2><time>今天</time></article>', {}
        rows, _, errors = discover(FakeFetcher(), '2026-12-02', source='dayday')
        self.assertEqual(len(calls), 1)
        self.assertEqual(len(rows), 1)
        self.assertEqual(errors, [])

    def row(self, source='saibodan', **extra):
        return {'url': 'https://saibodan.com/deals/example' if source == 'saibodan' else 'https://www.daydayzhuan.com/article/123',
                'title': '列表标题', 'discoveredFrom': 'https://saibodan.com/', **extra}

    def saibo(self, meta='最近更新 2026-12-02 · 核验 2026-12-02 · 首次收录 —', date_published='2026-12-02'):
        return ('<script type="application/ld+json">' + json.dumps({'@type': 'Article', 'datePublished': date_published}) + '</script>'
                '<main><article class="page-sheet"><h1>OpenCode 免费额度</h1><p class="meta">' + meta + '</p>'
                '<section class="deal">注册 OpenCode 可获取免费额度，需验证邮箱。</section></article>'
                '<div class="rails-wrap"><strong>WorkBuddy 接入</strong><p>千问办公</p></div></main>')

    def test_body_does_not_inherit_sidebar_keyword(self):
        row = extract(self.saibo(), self.row(), '2026-12-02T10:00:00+08:00')
        self.assertTrue(matches(row, 'OpenCode'))
        self.assertFalse(matches(row, 'WorkBuddy'))
        self.assertFalse(matches(row, '千问办公'))

    def test_verification_day_is_not_publication(self):
        row = extract(self.saibo(), self.row(), '2026-12-02T10:00:00+08:00')
        self.assertIsNone(row['publishedAt'])
        self.assertEqual(row['verifiedAt'], '2026-12-02')
        self.assertEqual(row['publicationCandidates'][0]['day'], '2026-12-02')
        self.assertEqual(classify(row, '2026-12-02'), 'review_unknown_date')

    def test_first_collected_is_not_publication_either(self):
        row = extract(self.saibo('首次收录 2026-12-01 · 核验 2026-12-02'), self.row(), '')
        self.assertEqual(row['firstCollectedAt'], '2026-12-01')
        self.assertIsNone(row['publishedAt'])

    def test_explicit_publication_with_consistent_metadata(self):
        row = extract(self.saibo('发布日期 2026-12-02 · 首次收录 2026-12-02'), self.row(), '')
        self.assertEqual(row['publishedAt'], '2026-12-02')

    def test_nested_dayday_html_and_exact_publication(self):
        markup = ('<script type="application/ld+json">' + json.dumps({'@content': 'https://ziyuan.baidu.com/contexts/cambrian.jsonld', 'pubDate': '2026-11-16T20:54:00'}) + '</script>'
                  '<h1>工行红包</h1><div class="article-otherinfo">2026-11-16 阅读(5000)</div>'
                  '<div class="article-content"><html><body><p>工商银行答题领红包，需持有工行卡。</p></body></html></div>'
                  '<aside>WorkBuddy 广告</aside><section id="commentDiv">无关评论</section>')
        row = extract(markup, self.row('dayday'), '')
        self.assertEqual(row['publishedAt'], '2026-11-16')
        self.assertNotIn('WorkBuddy', row['body'])
        self.assertNotIn('评论', row['body'])

    def test_publication_labels_need_consistent_evidence(self):
        for label in ['发布时间：', '发表于 ', '发布日期：']:
            html = self.saibo(label + '2026-12-02 · 最近更新 2026-12-03')
            self.assertEqual(extract(html, self.row(), '')['publishedAt'], '2026-12-02')
        conflict = self.saibo('发布于 2026-12-01 · 最近更新 2026-12-02')
        self.assertIsNone(extract(conflict, self.row(), '')['publishedAt'])

    def test_conflicting_publication_is_pending(self):
        markup = ('<script type="application/ld+json">{"@type":"Article","datePublished":"2026-12-02"}</script>'
                  '<div class="article-otherinfo">2024-01-01 阅读(2)</div><div class="article-content">持卡用户可领取本次支付红包，需在活动页面报名。</div>')
        row = extract(markup, self.row('dayday'), '')
        self.assertIsNone(row['publishedAt'])
        self.assertTrue(row['dateWarnings'])

    def test_missing_selector_refuses_whole_page_fallback(self):
        with self.assertRaises(ValueError):
            extract('<body>WorkBuddy 推荐栏 足够长但是不是正文</body>', self.row(), '')

    def test_empty_source_body_keeps_original_url_but_requires_review(self):
        markup = '<h1>有标题但已清空正文的活动</h1><div class="article-otherinfo">2026-11-04 阅读(2)</div><div class="article-content"><p><br></p></div>'
        row = extract(markup, self.row('dayday'), '')
        self.assertEqual(row['url'], self.row('dayday')['url'])
        self.assertEqual(row['publishedAt'], '2026-11-04')
        self.assertEqual(row['contentStatus'], 'empty')
        self.assertEqual(classify(row, '2026-12-02'), 'review_missing_content')

    def test_month_edges_future_and_invalid_dates(self):
        self.assertEqual(window('2026-12-02')['startDate'], '2026-11-03')
        for published, expected in [('2026-11-03', 'recent'), ('2026-11-02', 'old'),
                                    ('2026-12-02', 'recent'), ('2026-12-03', 'future'),
                                    ('2026-02-30', 'review_unknown_date')]:
            with self.subTest(published=published):
                self.assertEqual(classify({'publishedAt': published}, '2026-12-02'), expected)

    def test_expiry_end_day_is_inclusive_and_ended_wins(self):
        row = {'publishedAt': '2026-12-01', 'expiresAt': '2026-12-02'}
        self.assertEqual(classify(row, '2026-12-02'), 'recent')
        self.assertEqual(classify(row, '2026-12-03'), 'expired')
        self.assertEqual(classify({**row, 'sourceStatus': 'ended'}, '2026-12-02'), 'ended')
        self.assertEqual(classify({'title': '【已下架】活动', 'publishedAt': '2026-12-02'}, '2026-12-02'), 'ended')

    def test_shanghai_timezone_and_calendar_validation(self):
        self.assertEqual(day('2026-11-02T16:30:00Z'), '2026-11-03')
        self.assertIsNone(day('2026-02-30'))
        self.assertIsNone(day('2026-12-02T25:00:00Z'))
        self.assertIsNone(day('2026-12-02 garbage'))

    def test_catalog_discovers_records_instead_of_generic_detail_anchor(self):
        rows = parse_catalog([{'id': 'github-copilot-free', 'name': 'GitHub Copilot 免费档', 'verified': '2026-12-02'}], 'https://saibodan.com/data/deals.json')
        self.assertEqual(rows[0]['title'], 'GitHub Copilot 免费档')
        self.assertEqual(rows[0]['url'], 'https://saibodan.com/deals/github-copilot-free')
        self.assertEqual(catalog_endpoint('<script>fetch("/data/deals.json")</script>', 'https://saibodan.com/'), 'https://saibodan.com/data/deals.json')
        with self.assertRaises(ValueError):
            parse_catalog([{'id': '../../private', 'name': 'bad'}], '')

    def test_listing_scope_pins_and_pagination_metadata(self):
        markup = ('<input id="pageData" value=\'{"page":1,"limit":30,"count":90}\'>'
                  '<article><h2><a href="/article/1">正常线报</a></h2><time>昨天</time></article>'
                  '<article><h2><a href="/article/2"><i class="icon-zhiding"></i>置顶</a></h2></article>'
                  '<article><h2><a href="https://evil.example/article/3">站外</a></h2></article>')
        rows, paging = parse_dayday_listing(markup, 'https://www.daydayzhuan.com/yangmao', '2026-12-02')
        self.assertEqual(len(rows), 2)
        self.assertTrue(rows[1]['pinned'])
        self.assertEqual(rows[0]['listPublishedDay'], '2026-12-01')
        self.assertEqual(paging['count'], 90)

    def test_traversal_visits_boundary_page_and_does_not_stop_at_pinned_old_row(self):
        def listing(index, stamp):
            return f'<input id="pageData" value=\'{{"page":{index},"limit":1,"count":100}}\'><article><h2><a href="/article/{index}">线报{index}</a></h2><time>{stamp}</time></article>'
        class FakeFetcher:
            def __init__(self): self.urls = []
            def get(self, url, **kwargs):
                self.urls.append(url)
                if url == 'https://saibodan.com/': return '<script>fetch("/data/deals.json")</script>', {}
                if url.endswith('deals.json'): return '[]', {}
                if '/article/' in url:
                    return '<h1>旧活动</h1><div class="article-otherinfo">2026-10-20 阅读(2)</div><div class="article-content">已经发布很久的活动，不能按列表粗略月份推断。</div>', {}
                index = 2 if 'page=2' in url else 1
                return listing(index, '1个月前' if index == 2 else '今天'), {}
        fetcher = FakeFetcher()
        rows, traversal, errors = discover(fetcher, '2026-12-02')
        self.assertEqual(len(rows), 1)
        self.assertTrue(traversal['daydayBoundaryVerified'])
        self.assertEqual(len(traversal['daydayPages']), 2)
        self.assertEqual(errors, [])

    def test_coarse_month_must_not_drop_a_still_recent_article(self):
        class FakeFetcher:
            def get(self, url, **kwargs):
                if url == 'https://saibodan.com/': return '<script>fetch("/data/deals.json")</script>', {}
                if url.endswith('deals.json'): return '[]', {}
                if '/article/' in url:
                    stamp = '2026-03-01' if url.endswith('/1') else '2025-01-01'
                    return f'<div class="article-otherinfo">{stamp} 阅读(2)</div><div class="article-content">月数描述不精确，仍应读取原文日期以免遗漏。</div>', {}
                index = 2 if 'page=2' in url else 1
                return f'<article><h2><a href="/article/{index}">活动{index}</a></h2><time>1月前</time></article>', {}
        rows, traversal, errors = discover(FakeFetcher(), '2026-03-30')
        self.assertEqual([r['url'] for r in rows], ['https://www.daydayzhuan.com/article/1'])
        self.assertTrue(traversal['daydayBoundaryVerified'])
        self.assertEqual(len(traversal['daydayPages']), 2)
        self.assertEqual(errors, [])

    def test_clean_export_has_no_remote_crawl_targets_and_escapes_content(self):
        row = extract(self.saibo(), self.row(), '')
        row['body'] += '<script>bad()</script>'
        with tempfile.TemporaryDirectory() as directory:
            export_clean([row], directory)
            text = (Path(directory) / 'clean' / (row['id'] + '.html')).read_text(encoding='utf-8')
            self.assertNotIn('<script>', text)
            self.assertNotIn('canonical', text)
            self.assertIn('radar-source', text)
            self.assertNotIn('WorkBuddy', text)

    def test_http_cache_reuses_fresh_data_and_refetches_corrupted_or_old_data(self):
        with tempfile.TemporaryDirectory() as directory:
            fetcher = Fetcher(directory, interval=0)
            fetcher.client.close()
            calls = []
            def respond(request):
                calls.append(str(request.url))
                return httpx.Response(200, text='<article>公开正文</article>')
            fetcher.client = httpx.Client(transport=httpx.MockTransport(respond))
            try:
                url = 'https://saibodan.com/deals/example'
                fetcher.get(url, robots=False)
                fetcher.get(url, robots=False)
                self.assertEqual(len(calls), 1)
                body_path = next((Path(directory) / 'http').glob('*.html'))
                body_path.write_text('corrupted', encoding='utf-8')
                fetcher.get(url, robots=False)
                self.assertEqual(len(calls), 2)
                meta_path = next((Path(directory) / 'http').glob('*.json'))
                meta = json.loads(meta_path.read_text(encoding='utf-8'))
                meta['fetchedAt'] = '2020-01-01T00:00:00+08:00'
                meta_path.write_text(json.dumps(meta), encoding='utf-8')
                fetcher.get(url, robots=False)
                self.assertEqual(len(calls), 3)
                fetcher.get(url, robots=False, force=True)
                self.assertEqual(len(calls), 4)
            finally:
                fetcher.close()

    def test_robots_and_source_scope_prevent_unintended_requests(self):
        with tempfile.TemporaryDirectory() as directory:
            fetcher = Fetcher(directory, interval=0)
            fetcher.client.close()
            calls = []
            def respond(request):
                calls.append(str(request.url))
                return httpx.Response(200, text='User-agent: *\nDisallow: /deals/\n')
            fetcher.client = httpx.Client(transport=httpx.MockTransport(respond))
            try:
                with self.assertRaisesRegex(ValueError, 'robots'):
                    fetcher.get('https://saibodan.com/deals/example')
                with self.assertRaisesRegex(ValueError, 'outside'):
                    fetcher.get('http://127.0.0.1/private')
                self.assertEqual(calls, ['https://saibodan.com/robots.txt'])
            finally:
                fetcher.close()

    def test_crlf_html_cache_preserves_exact_bytes_on_windows(self):
        with tempfile.TemporaryDirectory() as directory:
            fetcher = Fetcher(directory, interval=0)
            fetcher.client.close()
            calls = []
            original = '<article>\r\n公开正文\r\n</article>'
            def respond(request):
                calls.append(str(request.url))
                return httpx.Response(200, text=original)
            fetcher.client = httpx.Client(transport=httpx.MockTransport(respond))
            try:
                first, _ = fetcher.get('https://saibodan.com/deals/example', robots=False)
                cached, _ = fetcher.get('https://saibodan.com/deals/example', robots=False)
                self.assertEqual(cached, original)
                self.assertEqual(cached, first)
                self.assertEqual(len(calls), 1)
            finally:
                fetcher.close()


if __name__ == '__main__':
    unittest.main()
