import test from 'node:test';
import assert from 'node:assert/strict';
import {parseListing,parseFeed,collectSource,publicUrl,publicAddress,articleText} from '../lib/collector.mjs';
import {groupSites} from '../lib/discovery.mjs';
test('website discovery groups pages by domain but keeps evidence article links',()=>{const rows=groupSites([{url:'https://www.a.com/post/1',title:'a'},{url:'https://a.com/post/2',title:'b'}]);assert.equal(rows.length,1);assert.equal(rows[0].evidence.length,2);assert.equal(rows[0].evidence[0].url,'https://www.a.com/post/1');});
test('listing keeps article URLs and excludes navigation and offsite ads',()=>{const r=parseListing('<link type="application/rss+xml" href="/feed.xml"><a href="/posts/free-tools/">免费工具会员领取指南</a><a href="/privacy">隐私政策与服务协议</a><a href="https://ads.com/post/1">注册广告马上有礼</a>','https://a.com/');assert.equal(r.links.length,1);assert.equal(r.links[0].url,'https://a.com/posts/free-tools/');assert.equal(r.feeds[0],'https://a.com/feed.xml');});
test('RSS reads CDATA titles and specific article links, not empty link homepage',()=>{const r=parseFeed('<rss><item><title><![CDATA[领取 <b>红包</b> 福利]]></title><link>https://a.com/posts/one/</link></item><item><title>缺少链接条目</title></item></rss>','https://a.com/');assert.equal(r.length,1);assert.equal(r[0].title,'领取 红包 福利');assert.equal(r[0].url,'https://a.com/posts/one/');});
test('collector follows feed and article content and keeps acquisition errors separate',async()=>{const calls=[];const fetchPage=async url=>{calls.push(url);return {url,text:url.endsWith('/feed.xml')?'<item><title>免费软件优惠条目</title><link>https://a.com/posts/one/</link></item>':url.includes('/posts/')?'<nav>导航</nav><article>活动详情：需要学生认证</article>':'<link type="application/rss+xml" href="/feed.xml">'};};const result=await collectSource({url:'https://a.com/'},{fetchPage});assert.equal(result.items[0].bodyFetched,true);assert.match(result.items[0].body,/学生认证/);assert.equal(result.channel,'RSS');assert.equal(calls.length,3);});
test('public fetch rejects local services and credential URLs',()=>{for(const url of ['http://127.0.0.1/','http://192.168.1.1/','http://localhost/','http://user:password@a.com/','file:///etc/passwd'])assert.throws(()=>publicUrl(url));assert.equal(publicAddress('10.1.2.3'),false);assert.equal(publicAddress('::1'),false);});
test('body extraction removes scripts without inventing qualification',()=>{assert.equal(articleText('<article>领取条件<script>secret()</script> 需要新客</article>'),'领取条件 需要新客');});

test('recent listing entries precede pinned articles without discarding original links',()=>{
  const listing=parseListing('<a href="/article/100"><i class="icon-zhiding"></i>旧置顶会员优惠</a><a href="/article/101">最新会员优惠</a>','https://a.com/');
  assert.deepEqual(listing.links.map(row=>row.url),['https://a.com/article/101','https://a.com/article/100']);
});
