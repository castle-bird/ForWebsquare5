import * as assert from 'assert';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	cookieHeader, dataCollections, insertDataCollection, isTlsCertError, parseCurl, prettyBody, prettyJson, prettyXml, queryParams, readConfig, resolveRequest, storeCookies, submissionDrafts, substitute, withBodyMode, withParams,
	type ApiCookie, type ApiRequest,
} from '../core/apiTest';
import { readLinkTabs } from '../core/links';
import type { ToWebview } from '../core/protocol';
import { parseXml } from '../core/xmlModel';
import { ApiTestSession, executeRequest, registerApiTest } from '../vscode/apiTest';

const base: ApiRequest = { method: 'GET', url: '', headers: [], bodyMode: 'none', body: '', form: [], cookie: '' };

suite('API 테스트(API 탭)', () => {
	test('Submission → 요청 초안: {{baseUrl}}+action, mediatype, ref의 DataMap 객체·DataList 배열 견본', () => {
		const root = parseXml(`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:w2="http://www.inswave.com/websquare" xmlns:xf="http://www.w3.org/2002/xforms"><head><xf:model>
			<w2:dataCollection baseNode="payload">
				<w2:dataMap id="dma_search"><w2:keyInfo><w2:key id="keyword" name="검색어" dataType="text"/><w2:key id="page" name="쪽" dataType="number"/></w2:keyInfo></w2:dataMap>
				<w2:dataList id="dlt_list" repeatNode="row"><w2:columnInfo><w2:column id="col1" name="c" dataType="text"/></w2:columnInfo></w2:dataList>
			</w2:dataCollection>
			<xf:submission id="sbm_json" ref='data:json,["dma_search",{"id":"dlt_list","key":"rows"}]' action="/api/search.do" method="post" mediatype="application/json"/>
			<xf:submission id="sbm_get" ref="data:json,dma_search" action="api/get.do?page=2&amp;flag#anchor" method="get"/>
			<xf:submission id="sbm_form" ref="data:json,dma_search" action="http://other/x.do" method="post" mediatype="application/x-www-form-urlencoded"/>
			<xf:submission id="sbm_xml" ref='data:xml,{"id":"dlt_list","key":{"toString":null}}' action="/xml"/>
		</xf:model></head><body/></html>`);
		const [json, get, form, xml] = submissionDrafts(root);
		assert.deepStrictEqual([json.request.method, json.request.url, json.request.headers], ['POST', '{{baseUrl}}/api/search.do', [{ key: 'Content-Type', value: 'application/json', enabled: true }]]);
		assert.deepStrictEqual(JSON.parse(json.request.body), { dma_search: { keyword: '', page: '' }, rows: [{ col1: '' }] });
		assert.deepStrictEqual([get.request.url, get.request.bodyMode], ['{{baseUrl}}/api/get.do?page=2&flag&keyword#anchor', 'none'], 'GET은 기존 쿼리에 없는 키만 추가');
		assert.deepStrictEqual([form.request.url, form.request.bodyMode, form.request.form.map(f => f.key)], ['http://other/x.do', 'form', ['keyword', 'page']]);
		assert.deepStrictEqual([xml.request.bodyMode, xml.request.body], ['xml', '<payload>\n  <dlt_list>\n    <row>\n      <col1></col1>\n    </row>\n  </dlt_list>\n</payload>']);
	});

	test('rowStatusVisible="true" 그리드에 바인딩된 DataList만 JSON 생성 시 rowStatus 필드를 추가함', () => {
		const root = parseXml(`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:w2="http://www.inswave.com/websquare" xmlns:xf="http://www.w3.org/2002/xforms"><head><xf:model>
			<w2:dataCollection>
				<w2:dataList id="dlt_edit"><w2:columnInfo><w2:column id="col1" name="c" dataType="text"/></w2:columnInfo></w2:dataList>
				<w2:dataList id="dlt_plain"><w2:columnInfo><w2:column id="col2" name="c" dataType="text"/></w2:columnInfo></w2:dataList>
			</w2:dataCollection>
			<xf:submission id="sbm_save" ref='data:json,["dlt_edit","dlt_plain"]' action="/api/save.do" method="post" mediatype="application/json"/>
			<xf:submission id="sbm_xml" ref="data:xml,dlt_edit" action="/api/xml.do" method="post" mediatype="application/xml"/>
		</xf:model></head><body>
			<w2:gridView id="grd1" dataList="data:dlt_edit" rowStatusVisible="true"/>
			<w2:gridView id="grd2" dataList="data:dlt_plain" rowStatusVisible="false"/>
		</body></html>`);
		const [jsonDraft, xmlDraft] = submissionDrafts(root);
		const parsed = JSON.parse(jsonDraft.request.body);
		assert.deepStrictEqual(parsed, {
			dlt_edit: [{ rowStatus: '', col1: '' }],
			dlt_plain: [{ col2: '' }],
		});
		assert.deepStrictEqual(Object.keys(parsed.dlt_edit[0]), ['rowStatus', 'col1'], 'rowStatus가 첫 번째 키');
		assert.strictEqual(xmlDraft.request.body.includes('rowStatus'), false, 'XML 본문에는 rowStatus 미추가');

		const { items } = dataCollections(root);
		const inserted = JSON.parse(insertDataCollection(base, items[0]).body ?? '');
		assert.deepStrictEqual(inserted, { dlt_edit: [{ rowStatus: '', col1: '' }] });
		assert.deepStrictEqual(Object.keys(inserted.dlt_edit[0]), ['rowStatus', 'col1']);
		assert.deepStrictEqual(JSON.parse(insertDataCollection(base, items[1]).body ?? ''), { dlt_plain: [{ col2: '' }] });
	});

	test('XML action이 비면 Script에서 글자 그대로 넣은 action을 쓴다(변수·이어 붙이기는 건너뜀)', () => {
		const root = parseXml(`<html xmlns:xf="http://www.w3.org/2002/xforms"><head><xf:model>
			<xf:submission id="sbm_a" action=""/><xf:submission id="sbm_b"/><xf:submission id="sbm_c"/><xf:submission id="sbm_d"/><xf:submission id="sbm_e" action=""/>
		</xf:model></head><body/></html>`);
		const script = `sbm_a.action = "/a.do";
			$p.getSubmission('sbm_b').action = '/b.do';
			var opt = { action : "/c.do", id: "sbm_c", ref: "data:json,dma" };
			sbm_d.action = base + "/d.do";
			xsbm_e.action = "/wrong.do";`;
		assert.deepStrictEqual(submissionDrafts(root, script).map(d => d.request.url), ['{{baseUrl}}/a.do', '{{baseUrl}}/b.do', '{{baseUrl}}/c.do', '{{baseUrl}}/', '{{baseUrl}}/']);
	});

	test('큰 JSON 응답 정렬은 크기에 비례(1MB가 제곱 시간이면 웹뷰가 멈춤)', () => {
		const body = JSON.stringify({ rows: Array.from({ length: 16000 }, (_, i) => ({ id: i, name: `user${i}`, use: 'Y' })) });
		const started = performance.now();
		assert.strictEqual(prettyJson(body), JSON.stringify(JSON.parse(body), null, 2));
		assert.ok(performance.now() - started < 3000, `${Math.round(performance.now() - started)}ms`);
	});

	test('{{변수}} 치환·없는 변수 표시, 공통 헤더(요청이 우선)·본문 종류별 Content-Type', () => {
		const vars = new Map([['baseUrl', 'http://h:8080/'], ['id', 'a b']]);
		assert.strictEqual(substitute('{{baseUrl}}/x/{{ id }}', vars), 'http://h:8080/x/a b', '값 끝 / 와 뒤 / 는 하나로');
		const config = readConfig({ environments: [{ name: 'local', variables: [{ key: 'baseUrl', value: 'http://h' }, { key: 'token', value: 't' }], headers: [{ key: 'X-App', value: 'env', enabled: true }, { key: 'Authorization', value: 'Bearer {{token}}', enabled: true }] }] });
		const resolved = resolveRequest({ ...base, method: 'post', url: '{{baseUrl}}/a?q={{missing}}', headers: [{ key: 'x-app', value: 'mine', enabled: true }, { key: 'Off', value: '1', enabled: false }],
			bodyMode: 'form', form: [{ key: 'n', value: '{{token}} &', enabled: true }] }, config.environments[0]);
		assert.deepStrictEqual(resolved, {
			method: 'POST', url: 'http://h/a?q={{missing}}', body: 'n=t%20%26', cookie: undefined, missing: ['missing'],
			headers: [['x-app', 'mine'], ['Authorization', 'Bearer t'], ['Content-Type', 'application/x-www-form-urlencoded']],
		});
		// Params ↔ URL 왕복(빈 행·{{변수}} 유지)
		const rows = queryParams('{{baseUrl}}/a?x=1&flag&');
		assert.deepStrictEqual(rows.map(r => [r.key, r.value]), [['x', '1'], ['flag', ''], ['', '']]);
		assert.strictEqual(withParams('{{baseUrl}}/a?x=1#h', [...rows, { key: 'k', value: '{{v}} 1', enabled: true }]), '{{baseUrl}}/a?x=1&flag&&k={{v}}%201#h');
		assert.deepStrictEqual(queryParams('{{baseUrl}}/{{id}}#fragment?keep=1'), []);
		const url = '{{baseUrl}}/{{id}}?search={{id}}&signed=a+b%2f&empty=#fragment?keep=1';
		const params = queryParams(url);
		params[0].value = '{{id}} & end';
		assert.strictEqual(withParams(url, params), '{{baseUrl}}/{{id}}?search={{id}}%20%26%20end&signed=a+b%2f&empty=#fragment?keep=1');
		const next = resolveRequest({ ...base, url: 'localhost:8080/?q={{id}}', headers: [{ key: '{{off}}', value: '{{off}}', enabled: false }], cookie: 'Cookie: a=1;\nb=2\n' },
			{ name: 'local', headers: [], variables: [{ key: 'id', value: 'a & #/?' }] });
		assert.strictEqual(next.url, 'http://localhost:8080/?q=a%20%26%20%23%2F%3F');
		assert.strictEqual(next.cookie, 'a=1; b=2');
		assert.deepStrictEqual(next.missing, []);
	});

	test('본문 형식을 바꾸면 Content-Type 헤더도 맞춤(charset 유지, 없으면 추가, 없음이면 삭제)', () => {
		const json = { ...base, headers: [{ key: 'X-App', value: '1', enabled: true }, { key: 'content-type', value: 'application/json; charset=UTF-8', enabled: false }] };
		assert.deepStrictEqual(withBodyMode(json, 'xml').headers[1], { key: 'content-type', value: 'application/xml; charset=UTF-8', enabled: true });
		assert.deepStrictEqual(withBodyMode(base, 'form').headers, [{ key: 'Content-Type', value: 'application/x-www-form-urlencoded', enabled: true }]);
		assert.deepStrictEqual(withBodyMode(json, 'none').headers.map(h => h.key), ['X-App']);
		assert.strictEqual(withBodyMode(json, 'raw').headers[1].value, 'application/json; charset=UTF-8', 'Raw는 정한 형식 유지');
	});

	test('기존 API 연결 탭을 이름 충돌 없이 유지', () => {
		assert.deepStrictEqual(readLinkTabs([{ id: 'api', label: 'API' }, { id: 'second', label: 'API (연결)' }]),
			[{ id: 'api', label: 'API (연결) 2' }, { id: 'second', label: 'API (연결)' }]);
	});

	test('Cookie Jar: Domain·Path·Secure·만료, 직접 넣은 쿠키가 같은 이름보다 우선', () => {
		const now = Date.UTC(2026, 0, 1);
		let jar: ApiCookie[] = storeCookies([], [
			'JSESSIONID=abc; Path=/app; HttpOnly', 'shared=1; Domain=.example.com', 'sec=1; Secure', 'unrelated=1; Domain=other.com',
			'suffix=1; Domain=com', 'old=1; Expires=Wed, 01 Jan 2020 00:00:00 GMT',
		], 'https://www.example.com/app/login.do', now);
		assert.deepStrictEqual(jar.map(c => c.name), ['JSESSIONID', 'shared', 'sec'], '다른 도메인·이미 만료는 버림');
		assert.strictEqual(cookieHeader(jar, 'http://www.example.com/app/list.do', now), 'JSESSIONID=abc; shared=1');
		assert.strictEqual(cookieHeader(jar, 'http://www.example.com/apple', now), '', 'Path /app(기본값은 받은 주소의 폴더)은 /apple과 다름');
		assert.strictEqual(cookieHeader(jar, 'http://api.example.com/app/x', now), 'shared=1', 'Domain 없이 받은 쿠키는 그 호스트에만');
		assert.strictEqual(cookieHeader(jar, 'https://www.example.com/app/', now, 'shared=mine'), 'shared=mine; JSESSIONID=abc; sec=1', 'Secure는 https만');
		jar = storeCookies(jar, ['JSESSIONID=; Path=/app; Max-Age=0; Expires=Wed, 01 Jan 2099 00:00:00 GMT', 'sec=; Secure; Max-Age=0'],
			'http://www.example.com/app/logout.do', now);
		assert.deepStrictEqual(jar.map(c => c.name), ['shared', 'sec'], 'Max-Age=0이면 지움');
		assert.deepStrictEqual(storeCookies([], ['sid=1; Domain=github.io'], 'https://demo.github.io/', now), []);
		// http://localhost의 Secure 쿠키는 저장·전송·갱신 모두 허용
		let localJar = storeCookies([], ['sid=a; Path=/; Secure'], 'http://localhost:8080/login', now);
		assert.strictEqual(cookieHeader(localJar, 'http://localhost:8080/api', now), 'sid=a');
		localJar = storeCookies(localJar, ['sid=b; Path=/; Secure'], 'http://localhost:8080/login', now + 1000);
		assert.strictEqual(cookieHeader(localJar, 'http://localhost:8080/api', now + 1000), 'sid=b');
	});

	test('cURL(bash·cmd) 가져오기', () => {
		const bash = parseCurl(`curl 'https://h/api?a=1' \\\n  -H 'content-type: application/json' \\\n  -b 'JSESSIONID=x; y=1' \\\n  --data-raw $'{"name":"it\\'s \\u00e9"}' \\\n  --compressed -k`);
		assert.deepStrictEqual(bash, { insecure: true, request: { ...base, method: 'POST', url: 'https://h/api?a=1', headers: [{ key: 'content-type', value: 'application/json', enabled: true }],
			bodyMode: 'json', body: '{"name":"it\'s é"}', cookie: 'JSESSIONID=x; y=1' } });
		const cmd = parseCurl('curl ^"https://h/save.do^" ^\n  -X ^"PUT^" ^\n  -H ^"Content-Type: application/x-www-form-urlencoded^" ^\n  --data-raw ^"a=1^&b=^%^22q^%^22^"');
		assert.deepStrictEqual([cmd.request.method, cmd.request.url, cmd.request.bodyMode, cmd.request.form.map(f => [f.key, f.value])], ['PUT', 'https://h/save.do', 'form', [['a', '1'], ['b', '"q"']]]);
		assert.deepStrictEqual(parseCurl('curl ^"https://h/j^" --data-raw ^"^{^\\^"k^\\^":1^}^" -H ^"Content-Type: application/json^"').request.body, '{"k":1}', 'cmd의 \\^" 따옴표');
		assert.strictEqual(parseCurl("curl 'https://h/#a' -G --data-urlencode 'q=a & b'").request.url, 'https://h/?q=a%20%26%20b#a');
		assert.strictEqual(parseCurl('curl --head https://h').request.method, 'HEAD');
		const literal = resolveRequest(parseCurl("curl https://h --data-raw 'a=q+x&flag'").request, undefined);
		assert.strictEqual(literal.body, 'a=q+x&flag');
		assert.deepStrictEqual(literal.headers, [['Content-Type', 'application/x-www-form-urlencoded']]);
		assert.throws(() => parseCurl('curl https://h --data @local.txt'), /본문 파일/);
		assert.throws(() => parseCurl('wget http://h'), /curl/);
	});

	test('DataMap·DataList 본문 가져오기(JSON 병합·Form 추가·XML 삽입) 및 TLS 오류 판별', () => {
		const root = parseXml(`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:w2="http://www.inswave.com/websquare" xmlns:xf="http://www.w3.org/2002/xforms"><head><xf:model>
			<w2:dataCollection baseNode="payload">
				<w2:dataMap id="dma_search"><w2:keyInfo><w2:key id="keyword" name="검색어" dataType="text"/><w2:key id="page" name="쪽" dataType="number"/></w2:keyInfo></w2:dataMap>
				<w2:dataList id="dlt_list" repeatNode="row"><w2:columnInfo><w2:column id="col1" name="c" dataType="text"/></w2:columnInfo></w2:dataList>
			</w2:dataCollection>
		</xf:model></head><body/></html>`);
		const { baseNode, items } = dataCollections(root);
		assert.strictEqual(baseNode, 'payload');
		assert.deepStrictEqual(items.map(i => [i.id, i.kind, i.fields]), [['dma_search', 'dataMap', ['keyword', 'page']], ['dlt_list', 'dataList', ['col1']]]);
		const first = { ...base, ...insertDataCollection(base, items[0], baseNode) };
		assert.strictEqual(first.bodyMode, 'json');
		assert.deepStrictEqual(JSON.parse(first.body), { dma_search: { keyword: '', page: '' } });
		const second = { ...first, ...insertDataCollection(first, items[1], baseNode) };
		assert.deepStrictEqual(JSON.parse(second.body), { dma_search: { keyword: '', page: '' }, dlt_list: [{ col1: '' }] });
		const formRes = insertDataCollection({ ...base, bodyMode: 'form', form: [{ key: 'keyword', value: 'v', enabled: true }] }, items[0], baseNode);
		assert.deepStrictEqual(formRes.form, [{ key: 'keyword', value: 'v', enabled: true }, { key: 'page', value: '', enabled: true }]);
		const xml1 = { ...base, bodyMode: 'xml' as const, ...insertDataCollection({ ...base, bodyMode: 'xml' }, items[0], baseNode) };
		const xml2 = insertDataCollection(xml1, items[1], baseNode);
		assert.strictEqual(xml2.body, '<payload>\n  <dma_search>\n    <keyword></keyword>\n    <page></page>\n  </dma_search>\n  <dlt_list>\n    <row>\n      <col1></col1>\n    </row>\n  </dlt_list>\n</payload>');
		assert.strictEqual(isTlsCertError('self-signed certificate'), true);
		assert.strictEqual(isTlsCertError('connect ECONNREFUSED'), false);
	});

	test('XML 정렬은 속성·CDATA와 혼합 텍스트를 보존', () => {
		assert.strictEqual(prettyXml('<a><b foo="x > y"><![CDATA[> <]]></b></a>'), '<a>\n  <b foo="x > y"><![CDATA[> <]]></b>\n</a>');
		assert.strictEqual(prettyXml('<a>hello <b>there</b>!</a>'), '<a>hello <b>there</b>!</a>');
	});

	test('JSON 본문 포맷과 DataMap 추가는 기존 숫자 원문을 보존', () => {
		const body = '{"id":9007199254740993,"value":1e+400}';
		const formatted = '{\n  "id": 9007199254740993,\n  "value": 1e+400\n}';
		assert.strictEqual(prettyJson(body), formatted);
		assert.strictEqual(prettyBody(body, 'application/json'), formatted);
		const added = insertDataCollection({ ...base, bodyMode: 'json', body }, { id: 'dataMap1', kind: 'dataMap', fields: ['key'] });
		assert.match(added.body ?? '', /"id": 9007199254740993,\n  "value": 1e\+400,/);
		assert.deepStrictEqual(JSON.parse(added.body ?? '').dataMap1, { key: '' });
	});

	test('환경·쿠키·공용 요청은 공유하고 화면 요청은 화면별로 분리 보호', async () => {
		const prefix = 'for-websquare5.apiTest.';
		const saved = { ...base, id: 'one', name: '저장 요청', cookie: 'sid=session' };
		const plain = new Map<string, unknown>([
			[prefix + 'secretId', 'fixture'],
			[prefix + 'config', { environments: [{ name: 'dev', variables: [{ key: 'token', value: '', secret: true }], headers: [{ key: 'Authorization', value: 'Bearer test' }] }] }],
		]);
		const oldSecret = prefix + 'secrets.fixture';
		const vault = new Map([[oldSecret, '{"dev":{"token":"secret-token"}}']]);
		registerApiTest({
			workspaceState: {
				get: <T>(key: string, fallback?: T) => (plain.get(key) ?? fallback) as T,
				keys: () => [...plain.keys()],
				update: async (key, value) => { if (value === undefined) { plain.delete(key); } else { plain.set(key, value); } },
			},
			secrets: {
				get: async key => vault.get(key), store: async (key, value) => { vault.set(key, value); }, delete: async key => { vault.delete(key); },
				keys: async () => [...vault.keys()], onDidChange: () => ({ dispose() {} }),
			},
		});
		const messages: ToWebview[] = [], second: ToWebview[] = [];
		let onLoaded = () => {}, onSaved = () => {};
		const firstPanel = new ApiTestSession('screen.xml', async msg => {
			messages.push(msg);
			if (msg.type === 'apiCookies') { onLoaded(); }
			if (msg.type === 'apiRequests' && msg.requests.length) { onSaved(); }
		});
		const secondPanel = new ApiTestSession('other.xml', async msg => { second.push(msg); });
		try {
			const loaded = new Promise<void>(resolve => { onLoaded = resolve; });
			firstPanel.handle({ type: 'apiLoad' });
			await loaded;
			assert.deepStrictEqual([...plain.keys()], [prefix + 'secretId']);
			assert.strictEqual(vault.has(oldSecret), false);
			assert.strictEqual(messages.find(msg => msg.type === 'apiConfig')?.config.environments[0].variables[0].value, 'secret-token');
			const reqSaved = new Promise<void>(resolve => { onSaved = resolve; });
			firstPanel.handle({ type: 'apiSaveRequests', requests: [saved] });
			await reqSaved;
			assert.deepStrictEqual(messages.filter(msg => msg.type === 'apiRequests').at(-1)?.requests, [saved]);
			assert.strictEqual(second.some(msg => msg.type === 'apiRequests'), false, '저장 요청은 다른 화면에 전파하지 않음');
			const login = { ...base, id: 'login', name: '로그인' };
			const sharedSaved = new Promise<void>(resolve => { const at = second.length; const t = setInterval(() => { if (second.slice(at).some(m => m.type === 'apiShared')) { clearInterval(t); resolve(); } }, 5); });
			firstPanel.handle({ type: 'apiSaveShared', requests: [login] });
			await sharedSaved;
			assert.deepStrictEqual(second.filter(msg => msg.type === 'apiShared').at(-1), { type: 'apiShared', requests: [login] }, '공용 요청은 모든 화면에 전파');
			assert.ok([...vault.keys()].some(k => k.endsWith('.shared')), '공용 요청은 보안 저장소에 작업 공간 단위로 저장');
			firstPanel.handle({ type: 'apiSaveEdits', edits: { sbm_a: { ...base, url: '/edited' } } });
			const reloaded: ToWebview[] = [];
			const again = new ApiTestSession('screen.xml', async msg => { reloaded.push(msg); });
			try {
				again.handle({ type: 'apiLoad' });
				for (let i = 0; i < 100 && !reloaded.some(m => m.type === 'apiCookies'); i++) { await new Promise(r => setTimeout(r, 5)); }
				const loaded = reloaded.find(m => m.type === 'apiEdits');
				assert.deepStrictEqual(loaded?.type === 'apiEdits' && { ...loaded.edits }, { sbm_a: { ...base, url: '/edited' } }, '고친 Submission은 화면별로 다시 불러옴');
			} finally { again.dispose(); }
			const one: ApiCookie = { name: 'one', value: '1', domain: 'localhost', path: '/', hostOnly: true, secure: false, httpOnly: false };
			const two = { ...one, name: 'two' };
			firstPanel.handle({ type: 'apiSetCookies', add: [one] });
			secondPanel.handle({ type: 'apiSetCookies', add: [two] });
			firstPanel.handle({ type: 'apiSetCookies', remove: [one] });
			assert.deepStrictEqual(messages.at(-1), { type: 'apiCookies', cookies: [two] });
			assert.deepStrictEqual(second.at(-1), messages.at(-1));
		} finally {
			firstPanel.handle({ type: 'apiSetCookies', clear: true });
			firstPanel.dispose();
			secondPanel.dispose();
		}
	});

	suite('확장 호스트 전송(node:http)', () => {
		let server: Server, other: Server, origin = '', otherOrigin = '';
		let observeClose = () => {};
		let observeRequest = () => {};
		suiteSetup(async () => {
			other = createServer((req, res) => {
				const chunks: Buffer[] = [];
				req.on('data', chunk => chunks.push(chunk as Buffer));
				req.on('end', () => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
					method: req.method, body: Buffer.concat(chunks).toString(), headers: req.headers,
				})));
			});
			await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve));
			otherOrigin = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
			server = createServer((req, res) => {
				if (req.url === '/login') {
					res.writeHead(302, { Location: '/me', 'Set-Cookie': 'JSESSIONID=s1; Path=/; HttpOnly' }).end();
				} else if (req.url === '/me') {
					res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ method: req.method, cookie: req.headers.cookie ?? '' }));
				} else if (req.url === '/big') {
					res.writeHead(200, { 'Content-Type': 'text/plain' }).end('x'.repeat(5000));
				} else if (req.url === '/compressed') {
					res.on('close', () => observeClose());
					res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip' }).write(gzipSync('a한글'.repeat(12000)));
				} else if (req.url?.startsWith('/redirect/')) {
					const status = Number(req.url.split('/')[2]);
					res.writeHead(status, { Location: `${otherOrigin}/echo` }).end();
				} else if (req.url === '/loop' || req.url === '/scheme') {
					res.writeHead(302, { Location: req.url === '/loop' ? '/loop' : 'file:///irrelevant' }).end();
				} else {
					observeRequest();
					res.on('close', () => observeClose());
					if (req.url === '/pending') { res.writeHead(200, { 'Content-Encoding': 'gzip' }).write(gzipSync('start')); }
				}
			});
			await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
			origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		});
		suiteTeardown(() => { server.closeAllConnections(); other.closeAllConnections(); server.close(); other.close(); });

		test('리다이렉트를 따라가며 받은 쿠키를 다음 요청에 붙이고, POST 302는 GET으로', async () => {
			let jar: ApiCookie[] = [];
			const cookies = { header: (url: string, explicit?: string) => cookieHeader(jar, url, Date.now(), explicit), store: (set: string[], url: string) => { jar = storeCookies(jar, set, url, Date.now()); } };
			const res = await executeRequest({ method: 'POST', url: `${origin}/login`, headers: [['Content-Type', 'application/json']], body: '{}', missing: [] }, { insecure: false, timeoutMs: 3000, cookies });
			assert.deepStrictEqual([res.status, res.redirects, res.url, JSON.parse(res.body), res.setCookies], [200, 1, `${origin}/me`, { method: 'GET', cookie: 'JSESSIONID=s1' },
				[{ header: 'JSESSIONID=s1; Path=/; HttpOnly', url: `${origin}/login` }]]);
			assert.deepStrictEqual(jar.map(c => [c.name, c.value, c.httpOnly]), [['JSESSIONID', 's1', true]]);
		});

		test('다른 오리진으로 본문을 다시 보낼 리다이렉트는 해당 응답을 반환', async () => {
			const cookies = { header: () => 'jar=should-not-follow', store: () => undefined };
			for (const [status, input, expected] of [[301, 'POST', 'GET'], [302, 'PUT', 'PUT'], [303, 'DELETE', 'GET'], [307, 'POST', 'POST'], [308, 'PATCH', 'PATCH']] as const) {
				const result = await executeRequest({
					method: input, url: `${origin}/redirect/${status}`, headers: [['Authorization', 'Bearer fake'], ['Proxy-Authorization', 'Basic fake'],
						['Cookie', 'header=fake'], ['X-Api-Key', 'fake'], ['Content-Type', 'text/plain'], ['Content-Length', '0']],
					cookie: status === 307 ? 'manual=fake' : undefined, body: '데이터', missing: [],
				}, { insecure: false, timeoutMs: 1500, cookies });
				if (expected !== 'GET') {
					assert.deepStrictEqual([result.status, result.redirects, result.url], [status, 0, `${origin}/redirect/${status}`]);
					assert.ok(result.headers.some(([name, value]) => name === 'Location' && value === `${otherOrigin}/echo`));
					continue;
				}
				const echo = JSON.parse(result.body);
				assert.deepStrictEqual([echo.method, echo.body], ['GET', '']);
				for (const name of ['authorization', 'proxy-authorization', 'cookie', 'x-api-key']) { assert.strictEqual(echo.headers[name], undefined); }
				assert.strictEqual(echo.headers.host, new URL(otherOrigin).host);
				assert.strictEqual(echo.headers['content-type'], undefined);
			}
		});

		test('알 수 없는 주소·리다이렉트 스킴·리다이렉트 횟수 검증', async () => {
			const send = (url: string) => executeRequest({ method: 'GET', url, headers: [], missing: [] },
				{ insecure: false, timeoutMs: 1500, cookies: { header: () => '', store: () => undefined } });
			await assert.rejects(send('http://['), /URL/);
			await assert.rejects(send('file:///irrelevant'), /http·https/);
			await assert.rejects(send(`${origin}/scheme`), /http·https/);
			await assert.rejects(send(`${origin}/loop`), /한도.*10/);
		});

		test('본문 상한·시간 초과·취소', async () => {
			const cookies = { header: () => '', store: () => undefined };
			const big = await executeRequest({ method: 'GET', url: `${origin}/big`, headers: [], missing: [] }, { insecure: false, timeoutMs: 3000, maxBytes: 1000, cookies });
			assert.deepStrictEqual([big.body.length, big.size, big.truncated, big.binary], [1000, 5000, true, false]);
			// 한도를 넘으면 화면엔 앞부분, 전체는 파일로
			const file = join(tmpdir(), `api-full-${process.pid}.txt`);
			const full = await executeRequest({ method: 'GET', url: `${origin}/big`, headers: [], missing: [] }, { insecure: false, timeoutMs: 3000, maxBytes: 1000, fullFile: () => file, cookies });
			try {
				assert.deepStrictEqual([full.body.length, full.size, full.truncated, full.fullFile], [1000, 5000, true, file]);
				assert.strictEqual(readFileSync(file, 'utf8').length, 5000, '전체 본문을 파일에');
			} finally { rmSync(file, { force: true }); }
			await assert.rejects(executeRequest({ method: 'GET', url: `${origin}/slow`, headers: [], missing: [] }, { insecure: false, timeoutMs: 1000, cookies }), /타임아웃\(1초\)/);
			const controller = new AbortController();
			const entered = new Promise<void>(resolve => { observeRequest = resolve; });
			const closed = new Promise<void>(resolve => { observeClose = resolve; });
			const sent = executeRequest({ method: 'GET', url: `${origin}/pending`, headers: [], missing: [] }, { insecure: false, timeoutMs: 3000, signal: controller.signal, cookies });
			await entered;
			controller.abort();
			await assert.rejects(sent, /취소/);
			await closed;
		});

		test('압축 응답을 제한에서 닫고 잘린 UTF-8 문자를 표시하지 않음', async () => {
			const closed = new Promise<void>(resolve => { observeClose = resolve; });
			const res = await executeRequest({ method: 'GET', url: `${origin}/compressed`, headers: [], missing: [] },
				{ insecure: false, timeoutMs: 1500, maxBytes: 5, cookies: { header: () => '', store: () => undefined } });
			await closed;
			assert.deepStrictEqual([res.body, res.truncated], ['a한', true]);
			assert.ok(res.size > 5);
		});

		test('패널을 닫으면 진행 중 요청과 중복 ID의 요청이 남지 않음', async () => {
			let visits = 0;
			const entered = new Promise<void>(resolve => { observeRequest = () => { visits++; resolve(); }; });
			const closed = new Promise<void>(resolve => { observeClose = resolve; });
			const messages: ToWebview[] = [];
			const session = new ApiTestSession('test.xml', async msg => messages.push(msg));
			try {
				const send = { type: 'apiSend', id: 7, request: { ...base, url: `${origin}/pending` } } as const;
				session.handle(send);
				session.handle(send);
				await entered;
				session.dispose();
				await closed;
				assert.strictEqual(visits, 1);
				assert.deepStrictEqual(messages, []);
			} finally { session.dispose(); }
		});
	});
});
