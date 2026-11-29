import assert from 'node:assert/strict';

export default async function ({ page }) {
	// Script 탭 안 JS API 패널: Script에서만 여는 버튼·처음 모두 접힘·모두 펼치기/접기·인라인 JSDoc·openModule·복사·검색·스니펫 삽입·닫았다 열어도 상태 유지·WS API
	await page.waitForSelector('.canvas-frame .tab-bar');
	assert.equal(await page.$eval('.tab-jsapi', b => b.disabled), true, 'Design에서는 JS API 버튼 비활성');
	await page.evaluate(() => window.tab('Script').click());
	assert.equal(await page.$eval('.tab-jsapi', b => b.getAttribute('aria-expanded')), 'true', '처음에는 JS API 패널이 열려 있음');
	// 설정 메뉴 'JS API 패널': 기본값을 저장하고 지금 패널도 따라 닫고 연다
	const toggleSetting = async () => {
		await page.click('.tab-settings');
		await page.evaluate(() => [...document.querySelectorAll('[role="menuitemcheckbox"]')].find(b => b.textContent === 'JS API 패널').click());
	};
	await page.evaluate(() => { window.sent.length = 0; });
	await toggleSetting();
	assert.equal(await page.$('.script-jsapi'), null, '설정을 끄면 패널 닫힘');
	assert.deepEqual(await page.evaluate(() => window.sent.filter(m => m.type === 'setJsApiPanel')), [{ type: 'setJsApiPanel', on: false }], '설정 저장 메시지');
	await toggleSetting();
	await page.waitForSelector('.script-layout .script-jsapi .jsapi-group-row');
	const rows = () => page.$$eval('.jsapi-row .jsapi-label', es => es.map(e => e.textContent));
	assert.deepEqual(await rows(), [], '처음에는 모든 묶음이 접힘');
	assert.equal(await page.$eval('.jsapi-favorites .empty-text', e => e.textContent), '별을 눌러 추가', '비어 있는 즐겨찾기 안내(팔레트와 같은 문구)');

	await page.click('.jsapi-title .codicon-expand-all');
	assert.deepEqual(await rows(), ['format(value, pattern)'], '모두 펼치기: 하네스 공통 JS의 메서드만(변수·속성·빈 네임스페이스 제외)');
	assert.equal(await page.$eval('.jsapi-row .jsapi-line', e => e.textContent), '값 형식 변환', '둘째 줄에 설명 첫 줄');
	await page.click('.jsapi-title .codicon-collapse-all');
	assert.deepEqual(await rows(), [], '모두 접기');

	// 묶음 펼치기 → 항목 클릭 → 인라인 JSDoc 카드(설명·파라미터·파일 위치)
	await page.click('.jsapi-group-row');
	await page.click('.jsapi-row');
	await page.waitForSelector('.jsapi-card');
	const card = await page.$eval('.jsapi-card', el => ({
		sig: el.querySelector('.jsapi-card-sig')?.textContent,
		param: el.querySelector('.ws-doc-badge')?.textContent,
		file: el.querySelector('.jsapi-file-link')?.textContent,
	}));
	assert.deepEqual(card, { sig: 'app.util.format(value, pattern)', param: 'value', file: 'common.js:8' }, '인라인 JSDoc 카드 내용');

	// 파일 위치 클릭 → openModule 메시지 전송(0-based line 7)
	await page.evaluate(() => { window.sent.length = 0; });
	await page.click('.jsapi-file-link');
	const opened = await page.evaluate(() => window.sent.findLast(m => m.type === 'openModule'));
	assert.deepEqual([opened?.path, opened?.line], ['/js/common.js', 7], 'openModule 경로·0-based 줄 번호');

	await page.click('.jsapi-card .btn-secondary');
	await page.waitForFunction(() => document.querySelector('.toast')?.textContent?.includes('app.util.format(value, pattern)'));

	// 파일별 묶기: 이름은 파일, 보조 표시는 폴더(이름과 겹치지 않게), 다시 모두 접힘
	await page.evaluate(() => [...document.querySelectorAll('.jsapi-filters [role="radio"]')].find(b => b.textContent === '파일').click());
	assert.deepEqual(await page.$$eval('.jsapi-group-row', es => es.map(e => [e.querySelector('.jsapi-group-name').textContent, e.querySelector('.jsapi-group-hint').textContent])),
		[['common.js', '/js']], '파일별 묶기');
	assert.deepEqual(await rows(), [], '묶기 기준을 바꾸면 모두 접힘');

	// 검색: 접힌 묶음도 펼쳐 보이고, Esc로 지우면 원래 접힘으로
	await page.click('.jsapi-search input');
	await page.keyboard.type('형식');
	assert.deepEqual(await rows(), ['format(value, pattern)'], '검색 결과는 펼쳐 보임');
	assert.equal(await page.$eval('.jsapi-line mark', e => e.textContent), '형식', '설명(JSDoc)에서 맞은 글자 강조');
	await page.keyboard.press('Escape');
	assert.deepEqual(await rows(), [], 'Esc로 검색을 지우면 원래 접힘');

	// 닫았다 다시 열어도 보기 상태(묶기 기준·접힘) 유지. 화면별 기억: 기본값(열림)과 다른 닫힘만 저장, 다시 열면 기억을 지움
	const fileMemory = () => page.evaluate(() => window.sent.filter(m => m.type === 'setJsApiPanelFile').map(m => m.on ?? null));
	await page.evaluate(() => { window.sent.length = 0; });
	await page.click('.jsapi-title .codicon-expand-all');
	await page.click('.jsapi-title .codicon-close');
	assert.equal(await page.$('.script-jsapi'), null, '닫기');
	await page.click('.tab-jsapi');
	await page.waitForSelector('.script-jsapi');
	assert.deepEqual(await fileMemory(), [false, null], '닫으면 이 화면에 기억, 기본값과 같아지면 지움');
	// 다시 연 화면에 닫힘 기억이 오면 닫힌 채로 시작
	await page.evaluate(() => window.send({ type: 'jsApiPanelFile', on: false }));
	await page.waitForFunction(() => !document.querySelector('.script-jsapi'));
	await page.click('.tab-jsapi');
	await page.waitForSelector('.script-jsapi');
	assert.deepEqual(await rows(), ['format(value, pattern)'], '다시 열어도 접힘 상태 유지');
	assert.equal(await page.$eval('[aria-label="묶기 기준"] [aria-checked="true"]', e => e.textContent), '파일', '묶기 기준 유지');

	// 행 hover 빠른 삽입 → 커서 위치에 호출문 스니펫(첫 인자 선택, Tab으로 다음 인자)
	await page.hover('.jsapi-row');
	await page.click('.jsapi-row .codicon-insert');
	await page.waitForFunction(() => window.editor()?.state.doc.toString().includes('app.util.format(value, pattern)'));
	const selected = () => page.evaluate(() => { const s = window.editor().state; return s.sliceDoc(s.selection.main.from, s.selection.main.to); });
	assert.equal(await selected(), 'value', '첫 인자 자리 선택');
	await page.keyboard.press('Tab');
	assert.equal(await selected(), 'pattern', 'Tab으로 다음 인자');

	// 즐겨찾기: 별을 누르면 맨 위 묶음에 스코프와 함께 보이고 저장 메시지를 보냄, 다시 누르면 해제
	await page.evaluate(() => { window.sent.length = 0; });
	await page.hover('.jsapi-row');
	await page.click('.jsapi-row .jsapi-fav');
	assert.deepEqual(await page.$$eval('.jsapi-favorites .jsapi-row .jsapi-label', es => es.map(e => e.textContent)), ['app.util.format(value, pattern)'], '즐겨찾기 묶음');
	assert.deepEqual(await page.evaluate(() => window.sent.filter(m => m.type === 'setJsApiFavorite')), [{ type: 'setJsApiFavorite', key: 'common:app.util.format', favorite: true }], '즐겨찾기 저장 메시지');
	await page.click('.jsapi-favorites .jsapi-star');
	assert.equal(await page.$$eval('.jsapi-favorites .jsapi-row', es => es.length), 0, '즐겨찾기 해제');

	// 너비 조절: 구분선을 끌어 놓으면 너비를 저장(모든 화면 공통)
	const box = await (await page.$('.script-layout > .resizer')).boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x - 60, box.y + box.height / 2, { steps: 5 });
	await page.mouse.up();
	const width = await page.evaluate(() => window.sent.findLast(m => m.type === 'setJsApiWidth')?.width);
	assert.ok(width > 320 && width < 400, `끌어 넓힌 너비 저장: ${width}`);

	// WS API: 처음 모두 접힘, 검색하면 펼침
	await page.evaluate(() => [...document.querySelectorAll('.jsapi-filters [role="radio"]')].find(b => b.textContent === 'WS API').click());
	assert.deepEqual(await rows(), [], 'WS API도 처음 모두 접힘');
	await page.click('.jsapi-search input');
	await page.keyboard.type('setValue');
	assert.deepEqual(await rows(), ['setValue(value)'], '검색 시 접힌 묶음 자동 펼침');

	// 즐겨찾기 순서: 손잡이에서 ↓로 바로 아래 즐겨찾기와 바꿈(팔레트 즐겨찾기와 같은 조작)
	await page.keyboard.press('Escape');
	await page.evaluate(() => { window.sent.length = 0; window.send({ type: 'jsApiFavorites', keys: ['ws:$p.getComponentById', 'ws:WebSquare.uiplugin.input.setValue'] }); });
	await page.waitForFunction(() => document.querySelectorAll('.jsapi-favorites .jsapi-drag-handle').length === 2);
	await page.focus('.jsapi-favorites .jsapi-drag-handle');
	await page.keyboard.press('ArrowDown');
	assert.deepEqual(await page.evaluate(() => window.sent.filter(m => m.type === 'reorderJsApiFavorites').map(m => m.keys)),
		[['ws:WebSquare.uiplugin.input.setValue', 'ws:$p.getComponentById']], '즐겨찾기 순서 변경 메시지');
	console.log('JS API: Script 패널·접힘·JSDoc·openModule·복사·검색 강조·상태 유지·스니펫 삽입·즐겨찾기·너비·WS API passed');
}
