"""Exercise real OSS libraries with a deterministic mock model transport, no paid calls."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import httpx
from openai import OpenAI
import worker


class IntegrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=worker.ROOT)
        self.runtime = patch.object(worker, 'RUNTIME', Path(self.temp.name))
        self.runtime.start()
        self.config = {'apiKey': 'test-only', 'baseUrl': 'https://dashscope.aliyuncs.com/compatible-mode/v1',
                       'model': 'qwen-plus', 'embeddingModel': 'text-embedding-v3', 'embeddingDimensions': 1024}
        self.requests = []
        def respond(request):
            body = json.loads(request.content)
            self.requests.append((request.url.path, body))
            if request.url.path.endswith('/embeddings'):
                return httpx.Response(200, json={'object': 'list', 'data': [{'index': i, 'object': 'embedding', 'embedding': [0.1] * 1024} for i, _ in enumerate(body['input'])], 'model': body['model'], 'usage': {'prompt_tokens': 1, 'total_tokens': 1}})
            if any(m.get('role') == 'system' and '线报审核员' in m.get('content', '') for m in body['messages']):
                content = json.dumps({'items':[{'id':'a','decision':'review','reason':'待核验','evidence':'学生优惠'}]},ensure_ascii=False)
            else:
                content = json.dumps({'extractions': [{'condition': '在读学生', 'condition_attributes': {'field': 'student', 'value': 'yes'}}, {'benefit': '免费领取三个月AI会员'}, {'condition': '并不存在的条款', 'condition_attributes': {'field': 'developer', 'value': 'yes'}}]}, ensure_ascii=False)
            return httpx.Response(200, json={'id': 'test', 'object': 'chat.completion', 'created': 0, 'model': body['model'], 'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': content}, 'finish_reason': 'stop'}]})
        self.client = OpenAI(api_key='test-only', base_url=self.config['baseUrl'], http_client=httpx.Client(transport=httpx.MockTransport(respond)))
        self.client_patch = patch.object(worker, 'client', lambda _: self.client)
        self.client_patch.start()

    def tearDown(self):
        if worker._memory:
            worker._memory.vector_store.client.close()
            worker._memory.db.connection.close() if hasattr(worker._memory.db, 'connection') else None
            worker._memory = None
            worker._fingerprint = None
        self.client_patch.stop()
        self.runtime.stop()
        # SQLite can retain Windows handles; temp data is confined to project tests.
        self.temp.cleanup()

    def test_portrait_interview_prompts_and_json_transport(self):
        from types import SimpleNamespace
        payloads = []
        def respond(**kwargs):
            payloads.append(kwargs)
            result = {'candidateId': '0'} if len(payloads) == 1 else {'clear': True, 'value': 'yes', 'evidence': '我有学校邮箱'}
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(result)))])
        model = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=respond)))
        with patch.object(worker, 'client', lambda _: model):
            selected = worker.dispatch('portrait-question', {'candidates': [{'id': '0'}]}, self.config)
            answer = worker.dispatch('portrait-answer', {'question': {'field': 'schoolEmail'}, 'text': '我有学校邮箱'}, self.config)
        self.assertEqual(selected['candidateId'], '0')
        self.assertTrue(answer['clear'])
        self.assertIn('候选之外', payloads[0]['messages'][0]['content'])
        self.assertIn('限定', payloads[1]['messages'][0]['content'])
        self.assertEqual(json.loads(payloads[1]['messages'][1]['content'])['text'], '我有学校邮箱')
        self.assertEqual(payloads[0]['temperature'], 0)

    def test_portrait_interview_malformed_response_is_not_a_memory(self):
        from types import SimpleNamespace
        for content in ['not json', '[]', 'null']:
            model = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=lambda **_: SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))]))))
            with patch.object(worker, 'client', lambda _: model), self.assertRaises(worker.UserError) as exc:
                worker.dispatch('portrait-answer', {'text': '可能有'}, self.config)
            self.assertEqual(exc.exception.code, 'PORTRAIT_FORMAT')

    def test_crawl4ai_real_markdown_without_browser(self):
        result = worker.read_html({'url': 'https://example.com/article/1', 'html': '<nav>删除导航</nav><article><h1>AI会员</h1><p>在读学生可免费领取三个月AI会员，需验证身份。</p><script>secret()</script></article>'})
        self.assertIn('在读学生', result['body'])
        self.assertNotIn('secret()', result['body'])
        self.assertNotIn('删除导航', result['body'])
        self.assertEqual(self.requests, [])

    def test_langextract_real_alignment_discards_unsupported_quotes(self):
        result = worker.extract({'title': '学生福利', 'body': '在读学生可免费领取三个月AI会员。', 'useMemory': False}, self.config)
        self.assertTrue(any(e['quote'] == '在读学生' for e in result['entities']))
        self.assertFalse(any(e['quote'] == '并不存在的条款' for e in result['entities']))
        self.assertFalse(result['rulesVerified'])

    def test_search_filter_uses_review_prompt_and_current_dates(self):
        result=worker.filter_search({'query':'会员','preferences':{'excluded':'看广告'},'window':{'startDate':'2026-10-29','endDate':'2026-11-27'},'items':[{'id':'a','title':'学生优惠','text':'学生优惠'}]},self.config)
        self.assertEqual(result['items'][0]['decision'],'review')
        prompt=self.requests[0][1]['messages'][0]['content']
        self.assertIn('2026-10-29',prompt)
        self.assertNotIn('{{CURRENT_DATE}}',prompt)
        self.assertIn('缺少发布日期',prompt)

    def test_chat_only_skips_embeddings_and_reports_memory_disabled(self):
        config = {**self.config, 'embeddingEnabled': False}
        result = worker.test_model(config)
        self.assertTrue(result['chat'])
        self.assertIsNone(result['embedding'])
        self.assertEqual(len(self.requests), 1)
        self.assertTrue(self.requests[0][0].endswith('/chat/completions'))
        with self.assertRaises(worker.UserError):
            worker.memory(config)

    def test_separate_embedding_endpoint_and_optional_dimension_parameter(self):
        config = {**self.config, 'embeddingBaseUrl': 'https://vectors.example.org/v1',
                  'embeddingApiKey': 'embedding-key-test', 'sendEmbeddingDimensions': False}
        resolved = worker.embedding_config(config)
        self.assertEqual(resolved['apiKey'], 'embedding-key-test')
        self.assertEqual(resolved['baseUrl'], 'https://vectors.example.org/v1')
        result = worker.test_model(config)
        self.assertTrue(result['embedding'])
        self.assertNotIn('dimensions', self.requests[-1][1])
        worker.memory_sync({'facts': [{'kind': 'preference', 'text': '本人偏好：AI'}]}, config)
        self.assertNotIn('dimensions', self.requests[-1][1])

    def test_mem0_real_local_storage_sync_search_and_delete(self):
        facts = [{'kind': 'preference', 'text': '本人设置的偏好：AI免费会员'}, {'kind': 'confirmed', 'text': '本人填写的学生身份：是'}]
        first = worker.memory_sync({'facts': facts}, self.config)
        self.assertEqual(len(first['memories']), 2)
        self.assertEqual(len(worker.memory_sync({'facts': facts}, self.config)['memories']), 2)
        worker._memory.vector_store.client.close()
        worker._memory.db.close()
        worker._memory = None
        worker._fingerprint = None
        self.assertEqual(len(worker.memory_list(self.config)['memories']), 2)
        self.assertTrue(worker.memory(self.config).search('AI会员', filters={'user_id':'local-user'}, top_k=3)['results'])
        self.assertEqual(len(worker.memory_sync({'facts': facts[:1]}, self.config)['memories']), 1)
        worker.dispatch('memory-clear', {}, self.config)
        self.assertEqual(worker.memory_list(self.config)['memories'], [])
        self.assertTrue(all(path.endswith('/embeddings') for path, _ in self.requests))


if __name__ == '__main__':
    unittest.main()
