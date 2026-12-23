import assert from 'node:assert/strict';

// API 탭(API 테스트): Submission 초안(Script action 포함)·DataMap/DataList 본문 가져오기·화면/공용 저장·공용 바로 보내기·전송·응답·변수 저장·쿠키·cURL 가져오기·탭 상태 유지
export default async function ({ page, clickTab, lastSent }) {
	const text = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:w2="http://www.inswave.com/websquare" xmlns:xf="http://www.w3.org/2002/xforms"><head><xf:model><w2:dataCollection>
		<w2:dataMap id="dma_search"><w2:keyInfo><w2:key id="keyword" name="k" dataType="text"/></w2:keyInfo></w2:dataMap>
		<w2:dataList id="dlt_list"><w2:columnInfo><w2:column id="col1" name="c" dataType="text"/></w2:columnInfo></w2:dataList>
	</w2:dataCollection><xf:submission id="sbm_search" ref='data:json,["dma_search","dlt_list"]' action="/api/search.do" method="post" mediatype="application/json"/><xf:submission id="sbm_save" ref="data:json,dma_search" action=""/></xf:model></head><body/></html>`;
	await page.evaluate(text => window.send({ type: 'document', version: 2, text, script: { text: 'sbm_save.action = "/api/save.do";' } }), text);
	await page.evaluate(() => { window.sent.length = 0; });
	await clickTab('API');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'apiLoad'), { timeout: 5000 }).catch(() => assert.fail('API 탭을 열면 apiLoad'));
	const config = { environments: [{ name: 'local', variables: [{ key: 'baseUrl', value: 'http://localhost:8080' }], headers: [] }], active: 'local', timeoutMs: 30000 };
	await page.evaluate(config => {
		window.send({ type: 'apiConfig', config });
		window.send({ type: 'apiRequests', requests: [] });
		window.send({ type: 'apiShared', requests: [] });
		window.send({ type: 'apiEdits', edits: {} });
		window.send({ type: 'apiCookies', cookies: [] });
	}, config);
	const url = () => page.$eval('.api-test-url', i => i.value);
	const fill = (selector, value) => page.$eval(selector, (el, value) => {
		const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
		Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
		el.dispatchEvent(new Event('input', { bubbles: true }));
	}, value);
	const clickText = (selector, text) => page.$$eval(selector, (els, text) => els.find(e => e.textContent.includes(text)).click(), text);

	// 왼쪽 목록은 화면 API·공용 API 두 묶음(최근 기록 없음). action이 빈 Submission은 Script의 action으로
	const sideHeads = await page.$$eval('.api-side-head > span:first-child', hs => hs.map(h => h.textContent.trim()));
	assert.deepEqual(sideHeads, ['화면 API', '공용 API']);
	assert.deepEqual(await page.$$eval('.api-item-sub', ss => ss.map(s => s.textContent)), ['/api/search.do', '/api/save.do']);
	// 처음 열면 첫 Submission을 연다(저장 못 하는 빈 요청 없음)
	await page.waitForFunction(() => document.querySelector('.api-item.active')?.textContent.includes('sbm_search'));
	assert.equal(await url(), '{{baseUrl}}/api/search.do');
	// + 는 그 목록 끝에 바로 추가하고 열어 이름부터 정한다(기본 [GET] 요청1). Enter면 주소 칸으로
	await page.click('button[aria-label="화면 API 추가"]');
	const added = await lastSent('apiSaveRequests');
	assert.deepEqual(added.requests.map(r => [r.name, r.url]), [['[GET] 요청1', '{{baseUrl}}/']]);
	await page.waitForSelector('.api-card-rename');
	assert.equal(await page.evaluate(() => document.activeElement?.className), 'api-card-rename', '추가하면 이름 칸에 포커스');
	await page.keyboard.press('Enter');
	await page.waitForFunction(() => document.activeElement?.classList.contains('api-test-url'));
	assert.equal(await page.$eval('.api-test-tablist button.active', b => b.textContent), 'Params', '본문 없는 요청은 Params부터');

	// 새 요청 Body에서 DataMap·DataList 가져오기 + JSON/XML 문법 색·들여쓰기 안내선·Tab 키 들여쓰기
	const reqBody = () => page.evaluate(() => window.testTools.EditorView.findFromDOM(document.querySelector('.api-test-request .api-test-editor .cm-content')).state.doc.toString());
	const resBody = () => page.evaluate(() => window.testTools.EditorView.findFromDOM(document.querySelector('.api-test-response .api-test-editor .cm-content')).state.doc.toString());
	await clickText('.api-test-tablist button', 'Body');
	await clickText('.api-test-picker button', '데이터 가져오기');
	await page.waitForSelector('.api-test-picker-menu');
	await clickText('.api-test-picker-item', 'dma_search');
	await page.waitForSelector('.api-test-request .api-test-editor .cm-content');
	assert.deepEqual(JSON.parse(await reqBody()), { dma_search: { keyword: '' } });
	await clickText('.api-test-picker button', '데이터 가져오기');
	await clickText('.api-test-picker-item', 'dlt_list');
	assert.deepEqual(JSON.parse(await reqBody()), { dma_search: { keyword: '' }, dlt_list: [{ col1: '' }] });
	// JSON 문법 색·들여쓰기 안내선 확인
	const jsonTokens = await page.$$eval('.api-test-request .api-test-editor .cm-line span[class]', ss => ss.map(s => [s.textContent, getComputedStyle(s).color]));
	assert.ok(jsonTokens.some(([t]) => t === '"dma_search"'), 'JSON 키 문법 토큰 적용');
	assert.ok(new Set(jsonTokens.map(([, c]) => c)).size >= 2, 'JSON 토큰별 다른 문법 색');
	await page.waitForFunction(() => !!document.querySelector('.api-test-request .api-test-editor .cm-indent-markers') && !!document.querySelector('.api-test-request .api-test-editor .cm-editor')?.style.getPropertyValue('--indent-guide-pixel'));
	// JSON 접기·펼치기(요청 본문)
	await page.waitForSelector('.api-test-request .api-test-editor .cm-foldGutter .cm-gutterElement span[title="Fold line"]');
	await page.click('.api-test-request .api-test-editor .cm-foldGutter .cm-gutterElement span[title="Fold line"]');
	await page.waitForSelector('.api-test-request .api-test-editor .cm-foldPlaceholder');
	await page.click('.api-test-request .api-test-editor .cm-foldPlaceholder');
	await page.waitForFunction(() => !document.querySelector('.api-test-request .api-test-editor .cm-foldPlaceholder'));
	// Tab 키 입력 시 포커스 이동 없이 들여쓰기 삽입, Shift+Tab으로 내어쓰기
	await page.evaluate(() => {
		const view = window.testTools.EditorView.findFromDOM(document.querySelector('.api-test-request .api-test-editor .cm-content'));
		view.focus();
		view.dispatch({ selection: { anchor: 0 } });
	});
	await page.keyboard.press('Tab');
	assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.api-test-request .api-test-editor')), true, 'Tab 눌러도 편집기 포커스 유지');
	assert.ok((await reqBody()).startsWith('  {'), 'Tab으로 2칸 들여쓰기');
	await page.keyboard.down('Shift'); await page.keyboard.press('Tab'); await page.keyboard.up('Shift');
	assert.ok((await reqBody()).startsWith('{'), 'Shift+Tab으로 내어쓰기');
	// Shift+End / Shift+Home 단일 줄 선택 시 cm-has-selection으로 현재 줄 배경이 걷히고 선택 배경이 보인다
	await page.evaluate(() => {
		const view = window.testTools.EditorView.findFromDOM(document.querySelector('.api-test-request .api-test-editor .cm-content'));
		view.focus();
		view.dispatch({ selection: { anchor: view.state.doc.line(2).from } });
	});
	await page.keyboard.down('Shift'); await page.keyboard.press('End'); await page.keyboard.up('Shift');
	await page.waitForFunction(() => {
		const root = document.querySelector('.api-test-request .api-test-editor');
		return root?.querySelector('.cm-editor')?.classList.contains('cm-has-selection') && (root.querySelector('.cm-selectionBackground')?.getBoundingClientRect().width ?? 0) > 10;
	});
	const activeBg = await page.$eval('.api-test-request .api-test-editor .cm-activeLine', line => getComputedStyle(line).backgroundColor);
	assert.equal(activeBg, 'rgba(0, 0, 0, 0)', '선택 중 현재 줄 배경 투명(선택 색 안 가림)');
	await page.keyboard.down('Shift'); await page.keyboard.press('Home'); await page.keyboard.up('Shift');
	// XML 모드 전환 시 XML 문법 토큰 적용
	await clickText('.api-test-body-editor .segmented button', 'XML');
	await page.evaluate(() => {
		const view = window.testTools.EditorView.findFromDOM(document.querySelector('.api-test-request .api-test-editor .cm-content'));
		view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '<data>\n  <item id="1">hi</item>\n</data>' } });
	});
	await page.waitForFunction(() => [...document.querySelectorAll('.api-test-request .api-test-editor .cm-line span[class]')].some(s => s.textContent === 'item'));
	await clickText('.api-test-body-editor .segmented button', 'JSON');
	await page.evaluate(() => {
		const view = window.testTools.EditorView.findFromDOM(document.querySelector('.api-test-request .api-test-editor .cm-content'));
		view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '{"dma_search":{"keyword":""}}' } });
	});

	// 목록 요청은 고치면 자동 저장 + 제목 더블클릭으로 이름 변경
	await page.waitForFunction(() => window.sent.findLast(m => m.type === 'apiSaveRequests')?.requests[0]?.body === '{"dma_search":{"keyword":""}}', { timeout: 3000 })
		.catch(() => assert.fail('목록 요청은 고치면 자동 저장'));
	await page.click('.api-card-title.editable', { count: 2 });
	await page.waitForSelector('.api-card-rename');
	await fill('.api-card-rename', '목록 조회 테스트');
	await page.keyboard.press('Enter');
	assert.equal((await lastSent('apiSaveRequests')).requests[0].name, '목록 조회 테스트', '제목 더블클릭으로 이름 변경');

	// Submission → 요청 초안
	await clickText('.api-item-main', 'sbm_save');
	assert.equal(await url(), '{{baseUrl}}/api/save.do', 'Script에서 넣은 action으로 URL 채움');
	await new Promise(r => setTimeout(r, 600));
	assert.equal(await lastSent('apiSaveEdits'), undefined, '열기만 한 Submission은 고친 것으로 저장하지 않음');
	await clickText('.api-item-main', 'sbm_search');
	assert.equal(await url(), '{{baseUrl}}/api/search.do');
	assert.equal(await page.$eval('.api-bar-method', s => s.value), 'POST');
	assert.deepEqual(JSON.parse(await reqBody()), { dma_search: { keyword: '' }, dlt_list: [{ col1: '' }] });
	assert.equal(await page.$('.api-test-warn'), null, '정의된 변수만 쓰면 경고 없음');

	// 전송 → apiSend, 응답 표시. 본문 편집 중에는 Ctrl+Enter(빈 줄을 넣지 않음)
	const bodyBefore = await reqBody();
	await page.evaluate(() => window.testTools.EditorView.findFromDOM(document.querySelector('.api-test-request .api-test-editor .cm-content')).focus());
	await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control');
	const sent = await lastSent('apiSend');
	assert.equal(await reqBody(), bodyBefore, 'Ctrl+Enter는 본문을 바꾸지 않음');
	assert.deepEqual([sent.request.method, sent.request.url, sent.request.bodyMode], ['POST', '{{baseUrl}}/api/search.do', 'json']);
	await page.waitForSelector('.api-test-cancel');
	await page.evaluate(id => window.send({ type: 'apiResponse', id, response: {
		status: 200, statusText: 'OK', url: 'http://localhost:8080/api/search.do', headers: [['Content-Type', 'application/json'], ['X-Token', 'h1']],
		setCookies: [{ header: 'JSESSIONID=s1; Path=/', url: 'http://localhost:8080/api/search.do' }],
		body: '{"data":{"token":"abc"}}', size: 24, truncated: false, binary: false, timeMs: 12, redirects: 0,
	} }), sent.id);
	await page.waitForSelector('.api-test-status.s2xx');
	assert.match(await page.$eval('.api-test-res-head', e => e.textContent), /200 OK.*12 ms.*24 B/);
	assert.equal(await resBody(), '{\n  "data": {\n    "token": "abc"\n  }\n}', 'Pretty JSON');
	// JSON 접기·펼치기(응답 본문)
	await page.waitForSelector('.api-test-response .api-test-editor .cm-foldGutter .cm-gutterElement span[title="Fold line"]');
	await page.click('.api-test-response .api-test-editor .cm-foldGutter .cm-gutterElement span[title="Fold line"]');
	await page.waitForSelector('.api-test-response .api-test-editor .cm-foldPlaceholder');
	await page.click('.api-test-response .api-test-editor .cm-foldPlaceholder');
	await page.waitForFunction(() => !document.querySelector('.api-test-response .api-test-editor .cm-foldPlaceholder'));
	// 응답 본문(읽기 전용)에서도 Shift+End 선택 표시 확인
	await page.evaluate(() => {
		const view = window.testTools.EditorView.findFromDOM(document.querySelector('.api-test-response .api-test-editor .cm-content'));
		view.focus();
		view.dispatch({ selection: { anchor: view.state.doc.line(2).from } });
	});
	await page.keyboard.down('Shift'); await page.keyboard.press('End'); await page.keyboard.up('Shift');
	await page.waitForFunction(() => {
		const root = document.querySelector('.api-test-response .api-test-editor');
		return root?.querySelector('.cm-editor')?.classList.contains('cm-has-selection') && (root.querySelector('.cm-selectionBackground')?.getBoundingClientRect().width ?? 0) > 10;
	});

	// 응답 헤더 값 → 환경 변수 저장(JSON 경로 변수 저장 바는 제거됨)
	assert.equal(await page.$('.api-test-var'), null, '응답 JSON 변수 저장 바 없음');
	await clickText('.api-test-response .api-test-tablist button', 'Headers');
	await page.click('.api-test-response .api-test-table tr:nth-child(2) button[aria-label="환경 변수로 저장"]');
	const saved = await lastSent('apiSaveConfig');
	assert.deepEqual(saved.config.environments[0].variables, [{ key: 'baseUrl', value: 'http://localhost:8080' }, { key: 'X_Token', value: 'h1', secret: true }]);

	// 다른 탭에 다녀와도 요청·응답 유지
	await clickTab('Design');
	await clickTab('API');
	assert.equal(await url(), '{{baseUrl}}/api/search.do');
	assert.ok(await page.$('.api-test-status.s2xx'), '응답 유지');

	// 없는 변수 경고 및 키보드 탭 탐색
	await fill('.api-test-url', '{{baseUrl}}/x?q={{nope}}');
	await page.waitForFunction(() => window.sent.findLast(m => m.type === 'apiSaveEdits')?.edits.sbm_search?.url === '{{baseUrl}}/x?q={{nope}}', { timeout: 3000 })
		.catch(() => assert.fail('고친 Submission은 자동 저장'));
	assert.match(await page.$eval('.api-test-warn', e => e.textContent), /\{\{nope\}\}/);
	assert.equal(await page.$eval('.api-test-send', b => b.disabled), true, '정의되지 않은 변수가 있으면 전송 차단');
	await page.focus('#api-test-request-tabs-Headers');
	await page.keyboard.press('ArrowLeft');
	assert.equal(await page.evaluate(() => document.activeElement.id), 'api-test-request-tabs-Params');
	assert.deepEqual(await page.$$eval('.api-test-kv-row input', is => is.map(i => i.value)), ['q', '{{nope}}'], 'Params는 URL 쿼리');
	await fill('.api-test-kv-row input[aria-label="값"]', '{{X_Token}} & 검색');
	assert.equal(await url(), '{{baseUrl}}/x?q={{X_Token}}%20%26%20%EA%B2%80%EC%83%89');
	assert.equal(await page.$eval('.api-test-send', b => b.disabled), false);

	// 인증서 오류가 난 요청에서만 SSL 검증을 끄고 재시도할 수 있다.
	await fill('.api-test-url', 'https://localhost:8080/api');
	await page.click('.api-test-send');
	const failed = await lastSent('apiSend');
	await page.evaluate(id => window.send({ type: 'apiResponse', id, error: 'self-signed certificate' }), failed.id);
	await page.waitForSelector('.api-test-error button');
	await fill('.api-test-url', 'https://localhost:8080/other');
	assert.equal(await page.$('.api-test-error button'), null);

	// 쿠키 관리: 배지, 삭제
	await page.evaluate(() => window.send({ type: 'apiCookies', cookies: [
		{ name: 'JSESSIONID', value: 's1', domain: 'localhost', path: '/', hostOnly: true, secure: false, httpOnly: true },
		{ name: 'theme', value: 'dark', domain: 'localhost', path: '/', hostOnly: true, secure: false, httpOnly: false },
	] }));
	await page.waitForFunction(() => document.querySelector('.api-test-badge')?.textContent === '2');
	await page.click('.api-foot-btn[aria-label="쿠키"]');
	const cookieInputWidth = await page.$eval('.api-test-jar input[aria-label="JSESSIONID 값"]', el => el.getBoundingClientRect().width);
	assert.ok(cookieInputWidth >= 400, `쿠키 값 입력칸은 전체 너비를 사용: ${cookieInputWidth}`);
	await page.click('.api-test-jar button[aria-label="theme 삭제"]');
	assert.deepEqual((await lastSent('apiSetCookies')).remove.map(c => c.name), ['theme']);
	await page.click('.api-test-pop-head button[aria-label="닫기"]');

	// cURL 가져오기(-k 옵션은 요청 배지로 표시, 환경 미변경)
	const configSavesBefore = await page.evaluate(() => window.sent.filter(m => m.type === 'apiSaveConfig').length);
	await page.click('button[aria-label="cURL 가져오기"]');
	await fill('.api-test-pop textarea', "curl 'https://localhost:8080/login.do' -H 'content-type: application/json' --data-raw '{\"id\":\"u\"}' -k");
	await clickText('.api-test-pop-foot button', '가져오기');
	await page.waitForFunction(() => !document.querySelector('.api-test-pop'));
	assert.equal(await url(), 'https://localhost:8080/login.do');
	assert.deepEqual((await lastSent('apiSaveRequests')).requests.map(r => r.name), ['목록 조회 테스트', 'POST /login.do'], 'cURL은 화면 API에 추가');
	assert.equal(await page.$eval('.api-bar-method', s => s.value), 'POST');
	assert.match(await page.$eval('.api-chip.warn', e => e.textContent), /SSL 검증 꺼짐/);
	assert.equal(await page.evaluate(() => window.sent.filter(m => m.type === 'apiSaveConfig').length), configSavesBefore, 'cURL -k는 환경을 바꾸지 않음');

	// 공용 API + → 모든 화면 목록, ▶ 바로 보내기(열지 않고 전송, 결과는 알림·버튼 색)
	await page.click('button[aria-label="공용 API 추가"]');
	await page.keyboard.press('Enter');
	await fill('.api-test-url', 'https://localhost:8080/login.do');
	await page.waitForFunction(() => window.sent.findLast(m => m.type === 'apiSaveShared')?.requests[0]?.url === 'https://localhost:8080/login.do', { timeout: 3000 });
	const shared = (await lastSent('apiSaveShared')).requests;
	assert.equal(shared.length, 1);
	await page.evaluate(requests => window.send({ type: 'apiShared', requests }), shared);
	await page.evaluate(() => { window.sent.length = 0; });
	await page.click('.api-side-section:nth-child(2) .api-item-run');
	const quick = await lastSent('apiSend');
	assert.equal(quick.request.url, 'https://localhost:8080/login.do');
	await page.evaluate(id => window.send({ type: 'apiResponse', id, response: {
		status: 200, statusText: 'OK', url: 'https://localhost:8080/login.do', headers: [], setCookies: [{ header: 'JSESSIONID=s2; Path=/', url: 'https://localhost:8080/login.do' }],
		body: '', size: 0, truncated: false, binary: false, timeMs: 3, redirects: 0,
	} }), quick.id);
	await page.waitForSelector('.api-item-run.s2xx');
	// 화면 API ▶: 열고 바로 보내기(응답은 카드에)
	await page.evaluate(() => { window.sent.length = 0; });
	await page.$$eval('.api-item', (items) => items.find(i => i.textContent.includes('sbm_save')).querySelector('.api-item-run').click());
	assert.equal((await lastSent('apiSend')).request.url, '{{baseUrl}}/api/save.do');
	assert.equal(await url(), '{{baseUrl}}/api/save.do', '▶한 요청을 연다');
	await page.waitForSelector('.api-test-cancel');
	// 고친 Submission만 초기화 버튼: 누르면 XML 초안으로, 저장된 수정 내용도 지움
	await clickText('.api-item-main', 'sbm_search');
	assert.notEqual(await url(), '{{baseUrl}}/api/search.do');
	await clickText('.api-chip', '초기화');
	assert.equal(await url(), '{{baseUrl}}/api/search.do');
	assert.equal(await page.$$eval('.api-chip', cs => cs.some(c => c.textContent.includes('초기화'))), false);
	await page.waitForFunction(() => !('sbm_search' in (window.sent.findLast(m => m.type === 'apiSaveEdits')?.edits ?? { sbm_search: 1 })), { timeout: 3000 });
	console.log('API 탭: Submission(Script action)·DataMap/DataList 본문·화면/공용 저장·바로 보내기·전송·응답·변수·쿠키·cURL passed');
}
