import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';

export default async function ({ page, pickProperty }) {
	// 고른 컴포넌트가 없으면 Property·Event 탭은 빈 상태 안내(빈 칸으로 두지 않음)
	await page.waitForSelector('.pane .tab-body:not([hidden]) .empty');
	assert.deepEqual(await page.$eval('.pane .tab-body:not([hidden]) .empty', e => ({ text: e.querySelector('.empty-text').textContent, icon: !!e.querySelector('.codicon-inspect'), hint: e.querySelector('.empty-hint').textContent })),
		{ text: '선택한 컴포넌트 없음', icon: true, hint: 'Design·Outline에서 고르면 여기에 보입니다' });
	// 스크롤바: VS Code처럼 10px(테마 scrollbarSlider 색)
	assert.equal(await page.evaluate(() => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;width:100px;height:100px;overflow:scroll'; document.body.append(d); const w = d.offsetWidth - d.clientWidth; d.remove(); return w; }), 10, '스크롤바 폭 10px');
	// 연결 화면(wframe) 안쪽 더블클릭 → 그 화면 열기 요청, 문구 편집 입력칸은 안 열림
	const inner = await page.evaluate(() => {
		const root = document.querySelector('.canvas-host').shadowRoot;
		const r = root.querySelector('[data-wse-frame] input').getBoundingClientRect();
		return { x: r.x + 5, y: r.y + r.height / 2, frame: Number(root.querySelector('[data-wse-frame]').getAttribute('data-wse')) };
	});
	await page.mouse.click(inner.x, inner.y, {count:2});
	await page.waitForFunction(() => window.sent.some(m => m.type === 'openFrame'));
	assert.deepEqual(await page.evaluate(() => window.sent.find(m => m.type === 'openFrame')), { type: 'openFrame', index: inner.frame });
	assert.equal(await page.evaluate(() => !!document.querySelector('.canvas-host').shadowRoot.querySelector('.edit')), false);
	console.log('Frame: 더블클릭 → 연결 화면 열기 passed');
	// 패널 구분선: 두께 1px(라이브러리 inline flex에 안 묻힘), 선 옆 3px을 잡아도 끌린다
	assert.deepEqual(await page.$$eval('.resizer', es => es.map(e => Math.min(e.offsetWidth, e.offsetHeight))), [1, 1]);
	const split = await page.$eval('.resizer[aria-orientation="vertical"]', e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top + 200 }; });
	const canvasWidth = () => page.$eval('.canvas-frame', e => e.offsetWidth);
	const canvasBefore = await canvasWidth();
	await page.mouse.move(split.x + 3, split.y); await page.mouse.down();
	await page.mouse.move(split.x - 97, split.y, {steps:5}); await page.mouse.up();
	assert.ok(Math.abs(await canvasWidth() - (canvasBefore - 100)) <= 3, `패널 너비: ${canvasBefore} → ${await canvasWidth()}`);
	console.log('Split: 두께·잡는 범위 passed');
	// Property 값: 정의에 정해진 값 목록이 있어도 입력칸 + 목록. 고르면 바로 반영, 목록 밖 값도 입력
	await page.waitForFunction(() => document.querySelector('.canvas-host')?.shadowRoot?.querySelector('input[data-wse]'));
	await page.evaluate(() => document.querySelector('.canvas-host').shadowRoot.querySelector('input[data-wse]').click());
	await page.evaluate(() => { window.sent.length = 0; });
	await pickProperty(page, 'disabled', 'true');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'setAttr' && m.name === 'disabled' && m.value === 'true'));
	await page.evaluate(() => [...document.querySelectorAll('.kv tr')].find(tr => tr.querySelector('.key')?.textContent === 'disabled').querySelector('.value').click());
	await page.waitForSelector('.kv input[role="combobox"]');
	await page.$eval('.kv input[role="combobox"]', i => i.select());
	await page.keyboard.type('custom'); await page.keyboard.press('Enter');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'setAttr' && m.name === 'disabled' && m.value === 'custom'));
	console.log('Property: 정해진 값 입력칸 + 목록 passed');
	// Key 도움말: 누른 칸 왼쪽에 붙고(floating-ui) 화면 안, Esc로 닫힘
	await page.evaluate(() => [...document.querySelectorAll('.kv td.key')].find(td => td.textContent === 'label').click());
	await page.waitForFunction(() => { const h = document.querySelector('.help'); return h && getComputedStyle(h).visibility === 'visible'; });
	const helpBox = await page.evaluate(() => {
		const h = document.querySelector('.help').getBoundingClientRect(), k = [...document.querySelectorAll('.kv td.key')].find(td => td.textContent === 'label').getBoundingClientRect();
		return { right: h.right, left: h.left, top: h.top, bottom: h.bottom, keyLeft: k.left, keyTop: k.top, text: document.querySelector('.help').textContent };
	});
	assert.equal(helpBox.text, 'label화면에 보이는 글자');
	assert.ok(Math.abs(helpBox.right - (helpBox.keyLeft - 6)) <= 1 && Math.abs(helpBox.top - helpBox.keyTop) <= 1, `도움말이 Key 칸 왼쪽: ${JSON.stringify(helpBox)}`);
	assert.ok(helpBox.left >= 0 && helpBox.bottom <= await page.evaluate(() => innerHeight), '도움말이 화면 안');
	await page.keyboard.press('Escape');
	await page.waitForFunction(() => !document.querySelector('.help'));
	console.log('Property: Key 도움말 자리 passed');
	// 도움말 설명 속 예제 코드: 코드 상자(가로 스크롤·고정폭)로 나뉘고, 코드가 있으면 넓어지며, `|`만 있는 줄은 안 보인다
	await page.evaluate(() => {
		const description = '설명 글\n |(옵션 설명)\n | "a" : 첫째\n |\n |(예제)\n | scwin.fn = function(){\n |    return 1; // 아주 긴 줄을 만들어 가로 스크롤이 생기게 한다 아주 긴 줄을 만들어 가로 스크롤이 생기게 한다 아주 긴 줄을 만들어 가로 스크롤이 생기게 한다\n |\n | }';
		window.send({ type: 'definitions', defs: [{ ...window.testDefs[0], properties: [...window.testDefs[0].properties, { name: 'sample', category: '', order: 0, description }] }, ...window.testDefs.slice(1)] });
	});
	await page.waitForFunction(() => [...document.querySelectorAll('.kv td.key')].some(td => td.textContent === 'sample'));
	await page.evaluate(() => [...document.querySelectorAll('.kv td.key')].find(td => td.textContent === 'sample').click());
	await page.waitForSelector('.help .help-code');
	const code = await page.evaluate(() => {
		const h = document.querySelector('.help'), pre = h.querySelector('.help-code');
		return { text: pre.textContent, white: getComputedStyle(pre).whiteSpace, overflowX: getComputedStyle(pre).overflowX, scrolls: pre.scrollWidth > pre.clientWidth, width: h.getBoundingClientRect().width, inside: h.getBoundingClientRect().right <= innerWidth,
			headings: [...h.querySelectorAll('.help-heading')].map(e => e.textContent), all: h.textContent };
	});
	assert.equal(code.text.split('\n')[0], 'scwin.fn = function(){', '`|` 접두 없이 코드만');
	assert.deepEqual([code.white, code.overflowX, code.scrolls], ['pre', 'auto', true], '줄바꿈 없이 가로 스크롤');
	assert.deepEqual(code.headings, ['(옵션 설명)', '(예제)']);
	assert.ok(code.width > 440 && code.width <= 600 && code.inside, `코드가 있으면 넓고 화면 안: ${code.width}`);
	assert.ok(!code.all.includes('|'), '`|` 기호는 남지 않음');
	await page.keyboard.press('Escape');
	await page.waitForFunction(() => !document.querySelector('.help'));
	console.log('Property: 도움말 코드 상자 passed');
	// 기존 하단 .style-area는 제거되고 Property·Event 옆 Style 탭으로 통합됨
	assert.equal(await page.$('.style-area'), null, '하단 고정 style-area 제거');
	await page.evaluate(() => window.tab('Style', '.pane').click());
	await page.waitForSelector('.style-pane');
	assert.deepEqual(await page.$$eval('.style-section-toggle > span:last-child', es => es.map(e => e.textContent)),
		['인라인 Style', '여백 · 크기', '글꼴', '배경 · 테두리', '배치', '적용된 CSS'], 'Style 탭 섹션 순서');
	// 인라인 Style 원문 칸: Shift+Enter는 줄바꿈(반영 안 함), Enter로 반영하고 입력칸에서 나옴
	const styleBox = selector => page.$eval(selector, e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return [r.top, r.left, r.width, s.marginTop, s.paddingTop, s.paddingLeft, s.lineHeight, s.fontSize, s.fontFamily, s.borderTopWidth, s.borderRadius, s.whiteSpace, s.wordBreak]; });
	await page.$eval('.style-raw .style-value', e => e.scrollIntoView({ block: 'center' }));
	const viewing = await styleBox('.style-raw .style-value');
	await page.click('.style-raw .style-value');
	await page.waitForSelector('.style-raw textarea');
	assert.deepEqual(await styleBox('.style-raw textarea'), viewing, '편집을 시작해도 상자 자리·여백·글꼴이 그대로(글자가 튀지 않음)');
	assert.equal(viewing[10], '6px', 'Style 상자 모서리는 검색칸과 같은 6px');
	await page.keyboard.type('width:1px;');
	await page.keyboard.down('Shift'); await page.keyboard.press('Enter'); await page.keyboard.up('Shift');
	await page.keyboard.type('height:2px;');
	assert.equal(await page.$eval('.style-raw textarea', el => el.value), 'width:1px;\nheight:2px;');
	assert.ok(!await page.evaluate(() => window.sent.some(m => m.name === 'style')), 'Shift+Enter로는 반영 안 함');
	await page.keyboard.press('Enter');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'setAttr' && m.name === 'style' && m.value === 'width:1px;\nheight:2px;'));
	assert.equal(await page.$('.style-raw textarea'), null, 'Enter로 닫힘');
	assert.ok(!await page.evaluate(() => document.activeElement?.closest('.style-raw')?.matches('textarea')), '입력칸에서 나옴');
	console.log('Style: 탭 원문 Shift+Enter 줄바꿈·Enter 반영 passed');
	await page.evaluate(() => window.tab('Property', '.pane').click());
	await page.waitForSelector('.kv');
	// class 값: 화면에 적용된 CSS의 클래스가 목록으로 뜬다(타이핑 중인 마지막 낱말 기준·앞 글자가 같은 것 먼저·앞쪽에 쓴 것은 뺌). 고르면 그 낱말만 넣고 Enter로 반영
	await page.evaluate(() => {
		const [input, ...others] = window.testDefs;
		window.send({ type: 'definitions', defs: [{ ...input, properties: [...input.properties, { name: 'class', category: '', order: 0, description: '' }] }, ...others] });
		// 아주 긴 이름이 있어 처음엔 넓은 목록이 화면 왼쪽으로 밀려 붙는다
		const rules = ['.btn', '.btn:hover', 'a[href$=".pdf"]', '.primary .icon', '.btn-lg', '.5', `.${'long_'.repeat(40)}`].map(selector => ({ file: 'a.css', line: 0, ch: 0, selector, match: selector, media: [], supports: [] }));
		window.send({ type: 'styles', css: [], rules });
	});
	await page.waitForFunction(() => [...document.querySelectorAll('.kv td.key')].some(td => td.textContent === 'class'));
	await page.evaluate(() => { window.sent.length = 0; [...document.querySelectorAll('.kv tr')].find(tr => tr.querySelector('.key')?.textContent === 'class').querySelector('.value').click(); });
	await page.waitForSelector('.kv input[role="combobox"]');
	const classOptions = () => page.$$eval('.combo-list li', items => items.map(li => li.textContent));
	const classValue = () => page.$eval('.kv input[role="combobox"]', input => input.value);
	const long = 'long_'.repeat(40);
	assert.deepEqual(await classOptions(), ['btn', 'btn-lg', 'icon', long, 'primary'], '열면 화면 CSS의 클래스 전체(속성 선택자·숫자는 제외)');
	const edges = () => page.evaluate(() => ({ list: Math.round(document.querySelector('.combo-list').getBoundingClientRect().left), input: Math.round(document.querySelector('.kv input[role="combobox"]').getBoundingClientRect().left) }));
	const wide = await edges();
	assert.ok(wide.list < wide.input - 5, `긴 이름 때문에 넓은 목록은 왼쪽으로 밀려 있음: ${JSON.stringify(wide)}`);
	await page.keyboard.type('btn');
	assert.deepEqual(await classOptions(), ['btn', 'btn-lg'], '타이핑한 글자로 거름');
	// 목록이 좁아지면 자리를 다시 잡아 입력칸 왼쪽에 붙는다(넓을 때 밀린 자리가 남지 않음)
	await page.waitForFunction(() => Math.abs(document.querySelector('.combo-list').getBoundingClientRect().left - document.querySelector('.kv input[role="combobox"]').getBoundingClientRect().left) <= 1, { timeout: 3000 })
		.catch(async () => assert.fail(`좁아진 목록 자리: ${JSON.stringify(await edges())}`));
	await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
	assert.equal(await classValue(), 'btn', '고른 낱말이 입력칸에 들어감');
	assert.ok(!await page.evaluate(() => window.sent.some(m => m.name === 'class')), '고르기만으로는 반영 안 함(이어서 입력)');
	await page.keyboard.type(' ');
	assert.deepEqual(await classOptions(), ['btn-lg', 'icon', long, 'primary'], '앞쪽에 쓴 클래스는 목록에서 뺌');
	await page.keyboard.type('pri');
	assert.deepEqual(await classOptions(), ['primary'], '마지막 낱말로만 거름');
	await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
	assert.equal(await classValue(), 'btn primary', '마지막 낱말만 바뀜');
	await page.keyboard.press('Enter');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'setAttr' && m.name === 'class' && m.value === 'btn primary'));
	console.log('Property: class 값 자동완성(화면 CSS 클래스) passed');
	// Property 표 Key 열 너비: 머리 칸 손잡이를 끌면 바뀌고 Event 탭에도 유지된다
	await page.waitForFunction(() => document.querySelector('.canvas-host')?.shadowRoot?.querySelector('input[data-wse]'));
	await page.evaluate(() => document.querySelector('.canvas-host').shadowRoot.querySelector('input[data-wse]').click());
	const handle = await page.waitForSelector('.kv-wrap > .col-resizer');
	const box = await handle.boundingBox();
	const keyWidth = () => page.$eval('.kv th', e => e.offsetWidth);
	const before = await keyWidth();
	const rowY = await page.$eval('.kv tbody tr:not(.category) td', e => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; }); // 머리 칸이 아닌 td 줄에서 끌기
	await page.mouse.move(box.x + 2, rowY); await page.mouse.down();
	await page.mouse.move(box.x + 42, rowY, {steps:5}); await page.mouse.up();
	// 마우스를 놓은 직후엔 마지막 pointermove 렌더가 아직일 수 있어 기다린다(바로 읽으면 가끔 32px만 반영돼 보였다)
	await page.waitForFunction(w => Math.abs(document.querySelector('.kv th').offsetWidth - w) <= 2, {timeout: 2000}, before + 40)
		.catch(async () => assert.fail(`Key 열 너비: ${before} → ${await keyWidth()}`));
	const resized = await keyWidth();
	await page.evaluate(() => window.tab('Event', '.pane').click());
	assert.equal(await keyWidth(), resized, 'Event 탭에도 너비 유지');
	// Event 값 옆 script 버튼: 핸들러 이름을 속성에 채우고 Script 탭으로 넘어간다
	await page.evaluate(() => { window.sent.length = 0; });
	await page.click('.kv .script-btn');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'setAttr' && m.name === 'ev:onclick' && m.value === 'scwin.ipt_name_onclick'));
	console.log('Event: script 버튼 → 핸들러 연결 passed');
	console.log('Property: Key 열 너비 조절 passed');
	// 표 모양: 카테고리 머리는 24px 줄의 작은 대문자 라벨, 값이 있는 행은 Key 칸 왼쪽에 강조선, 행 구분선은 머리선보다 옅다
	await page.evaluate(() => {
		window.tab('Property', '.pane').click();
		const [input, ...others] = window.testDefs;
		const properties = [{ name: 'label', category: 'Basic', order: 0, description: '' }, { name: 'disabled', category: 'Basic', order: 0, description: '', options: ['true', 'false'] }, { name: 'tooltip', category: 'Display', order: 1, description: '' }];
		window.send({ type: 'definitions', defs: [{ ...input, properties }, ...others] });
	});
	await page.waitForSelector('.kv tr.category');
	const look = await page.evaluate(() => {
		const head = document.querySelector('.kv tr.category th'), set = document.querySelector('.kv tr.set td:first-child'), plain = document.querySelector('.kv tbody tr:not(.set):not(.category) td:first-child');
		const line = e => getComputedStyle(e).borderBottomColor, h = getComputedStyle(head);
		const arrow = head.querySelector('.chevron'), range = document.createRange();
		range.selectNodeContents(head.lastChild);
		const center = r => (r.top + r.bottom) / 2;
		return { arrowFont: getComputedStyle(arrow).fontFamily, arrowClass: arrow.className, gap: Math.abs(center(arrow.getBoundingClientRect()) - center(range.getBoundingClientRect())), height: head.getBoundingClientRect().height, transform: h.textTransform, size: h.fontSize, accent: set && getComputedStyle(set).boxShadow, plainAccent: plain && getComputedStyle(plain).boxShadow, rowLine: line(plain), headLine: line(document.querySelector('.kv thead th')) };
	});
	assert.ok(look.height >= 23 && look.height <= 26, `카테고리 머리 높이: ${look.height}`);
	assert.deepEqual([look.transform, look.size], ['uppercase', '11px']);
	assert.ok(look.arrowFont === 'codicon' && look.arrowClass.includes('codicon-chevron-down'), `펼침 화살표는 VS Code Codicon: ${look.arrowFont} ${look.arrowClass}`);
	assert.ok(look.gap <= 1.5, `화살표와 글자의 세로 가운데가 맞음: ${look.gap}`);
	assert.ok(look.accent?.includes('inset') && look.plainAccent === 'none', `값이 있는 행만 강조선: ${look.accent} / ${look.plainAccent}`);
	assert.notEqual(look.rowLine, look.headLine, '행 구분선은 머리선보다 옅다');
	// 검색칸: Key·Value 선택과 입력칸이 같은 높이·글꼴·글자색·배경·모서리, Outline·Data 검색칸과도 같은 높이·모양
	const search = await page.evaluate(() => {
		const style = e => { const s = getComputedStyle(e); return [Math.round(e.getBoundingClientRect().height), s.fontFamily, s.fontSize, s.color, s.backgroundColor, s.borderRadius, s.borderTopColor]; };
		return { select: style(document.querySelector('.kv-search select')), input: style(document.querySelector('.kv-search input')), tree: style(document.querySelector('.pane .tree-search input')), padding: getComputedStyle(document.querySelector('.kv-search')).padding };
	});
	assert.deepEqual(search.select, search.input, `Key 선택과 입력칸이 같은 모양: ${JSON.stringify(search)}`);
	assert.deepEqual([search.input[0], search.input[5], search.tree[0], search.tree[5], search.tree[3], search.tree[4]], [28, '6px', 28, '6px', search.input[3], search.input[4]], '트리 검색칸과 같은 높이·모서리·색');
	assert.equal(search.padding, '5px 3px 8px', '검색칸 둘레 여백(팔레트·트리와 같은 좌우 8px 정렬, 위는 패널 여백을 안에 채움)');
	// 스크롤해도 검색칸이 위로 밀리지 않는다
	const drift = await page.evaluate(() => {
		const bar = document.querySelector('.kv-search'), body = bar.closest('.tab-body'), top = () => bar.getBoundingClientRect().top;
		body.style.maxHeight = '80px';
		const before = top();
		body.scrollTop = 100;
		const result = { scrolled: body.scrollTop, moved: top() - before };
		body.scrollTop = 0;
		body.style.maxHeight = '';
		return result;
	});
	assert.ok(drift.scrolled > 0 && drift.moved === 0, `스크롤해도 검색칸 고정: ${JSON.stringify(drift)}`);
	// 안내 문구까지 코딩 글꼴 12px, 길면 …(잘려도 글자가 반쪽으로 끊기지 않음)
	const placeholder = await page.evaluate(() => [document.querySelector('.kv-search input'), document.querySelector('.pane .tree-search input')].map(i => { const s = getComputedStyle(i, '::placeholder'); return [s.fontFamily.includes('monospace'), s.fontSize, getComputedStyle(i).textOverflow]; }));
	assert.deepEqual(placeholder, [[true, '12px', 'ellipsis'], [true, '12px', 'ellipsis']], '검색 안내 문구 글꼴(코딩)·크기·줄임');
	await page.screenshot({ path: path.join(tmpdir(), 'ws5-property-table.png'), clip: await page.$eval('.kv-wrap', e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y - 40, width: Math.min(r.width, 420), height: Math.min(r.height + 40, 220), scale: 2 }; }) });
	console.log('Property: 표 모양(카테고리 머리·값 있는 행 강조선·행 구분선) passed');
	// 비주얼 Style 편집(박스 모델·정렬) 및 적용된 CSS 규칙 목록(취소선·파일 이동)
	await page.evaluate(() => {
		window.sent.length = 0;
		const text = '<html xmlns:w2="urn:test"><body><w2:input id="ipt_name" class="same" style="color:#ff0000;"/></body></html>';
		const root = window.parseXml(text);
		root.children[0].children[0].def = 0;
		window.send({ type: 'styles', css: ['.same { color: blue; padding: 4px; }'], rules: [
			{ file: '/css/common.css', line: 11, ch: 0, selector: '.same', match: '.same', media: [], supports: [], decls: [['color', 'blue'], ['padding', '4px']] },
		] });
		window.send({ type: 'document', version: 20, text, root, script: { text: '' } });
		window.tab('Design').click();
		window.tab('Style', '.pane').click();
	});
	await page.waitForSelector('.style-css-rule');
	const cssRule = await page.evaluate(() => ({
		sel: document.querySelector('.style-css-sel')?.textContent,
		link: document.querySelector('.style-css-link')?.textContent,
		decls: [...document.querySelectorAll('.style-css-decl')].map(d => [d.textContent, d.classList.contains('overridden')]),
	}));
	assert.deepEqual(cssRule, {
		sel: '.same',
		link: 'common.css:12',
		decls: [['color: blue;', true], ['padding: 4px;', false]],
	}, '적용된 CSS 규칙과 인라인에 덮인 선언 취소선');
	await page.click('.style-css-link');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'openCss'));
	assert.deepEqual(await page.evaluate(() => window.sent.find(m => m.type === 'openCss').rules), [0], '규칙 파일 링크 클릭 시 openCss 요청');
	await page.evaluate(() => { window.sent.length = 0; });
	await page.click('input[aria-label="margin-top"]');
	await page.keyboard.type('12'); await page.keyboard.press('Enter');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'setAttr' && m.name === 'style' && m.value === 'color:#ff0000;margin-top:12px;'));
	await page.evaluate(() => { window.sent.length = 0; });
	await page.click('button[aria-label="가운데 정렬"]');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'setAttr' && m.name === 'style' && m.value === 'color:#ff0000;text-align:center;'));
	assert.match(await page.$eval('input[aria-label="background-color"]', e => e.placeholder), /^#[0-9A-F]{6}$/, '배경색 placeholder는 HEX 형식');
	await page.evaluate(() => { window.sent.length = 0; });
	await page.click('input[aria-label="font-family"]');
	await page.keyboard.type('Pretendard'); await page.keyboard.press('Enter');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'setAttr' && m.name === 'style' && m.value === 'color:#ff0000;font-family:Pretendard;'));
	// input 컴포넌트에는 배경 이미지 필드가 노출되지 않음
	assert.equal(await page.$('input[aria-label="background-image"]'), null, 'input에는 배경 이미지 미노출');
	// group 컨테이너에서는 배경 이미지 노출 + 폴더 드롭다운·검색 필터링·더블클릭 선택 확인
	await page.evaluate(() => {
		window.sent.length = 0;
		const defs = [
			...window.testDefs,
			{ id: 'group', ns: 'urn:test', realType: 'group', parents: [], bases: [], properties: [], events: [] },
			{ id: 'image', ns: 'urn:test', realType: 'image', parents: [], bases: [], properties: [{ name: 'src', category: '', order: 0, description: '' }], events: [] },
		];
		const text = '<html xmlns:w2="urn:test"><body><w2:group id="grp_box" style="color:#ff0000;"><w2:image id="img_logo" src="/cm/images/base/btn_save.png" style="width:80px;height:40px;"/></w2:group></body></html>';
		const root = window.parseXml(text);
		root.children[0].children[0].def = window.testDefs.length;
		root.children[0].children[0].children[0].def = window.testDefs.length + 1;
		window.send({ type: 'definitions', defs });
		window.send({ type: 'document', version: 21, text, root, script: { text: '' } });
	});
	await page.waitForFunction(() => document.querySelector('.canvas-host')?.shadowRoot?.querySelector('#grp_box'));
	await page.evaluate(() => document.querySelector('.canvas-host').shadowRoot.querySelector('#grp_box').click());
	await page.waitForSelector('button[aria-label="배경 이미지 선택"]');
	await page.evaluate(() => { window.sent.length = 0; });
	await page.click('button[aria-label="배경 이미지 선택"]');
	await page.waitForSelector('.image-picker');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'findImages'));
	await page.evaluate(() => window.send({ type: 'images', items: [
		{ path: '/cm/images/base/btn_save.png', uri: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' },
		{ path: '/cm/images/base/bg_card.png', uri: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' },
		{ path: '/cm/images/icon/btn_close.svg', uri: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' },
	] }));
	await page.waitForSelector('.image-tile');
	// 폴더 드롭다운 + 검색어 조합 필터링 (선택된 폴더가 맨 위로 이동)
	await page.select('.image-picker-folder', '/cm/images/base');
	assert.equal(await page.$eval('.image-picker-folder option:first-of-type', o => o.value), '/cm/images/base', '선택된 폴더가 드롭다운 맨 위로 이동');
	await page.click('.image-picker input[aria-label="이미지 검색"]');
	await page.keyboard.type('btn_');
	assert.deepEqual(await page.$$eval('.image-tile', ts => ts.map(t => t.title)), ['/cm/images/base/btn_save.png'], '폴더 + 검색어 필터링');
	await page.click('.image-tile', { count: 2 });
	await page.waitForFunction(() => window.sent.some(m => m.type === 'setAttr' && m.name === 'style' && m.value === 'color:#ff0000;background-image:url(/cm/images/base/btn_save.png);'));
	assert.equal(await page.$('.image-picker'), null, '더블클릭 선택 후 피커 닫힘');
	// 이미지 컴포넌트: Style 탭에서 글꼴·배경 이미지 미노출, Property src 피커(현재 이미지 맨 위 고정) & 캔버스 더블클릭 편집
	await page.evaluate(() => document.querySelector('.canvas-host').shadowRoot.querySelector('#img_logo').click());
	await page.waitForFunction(() => !document.querySelector('input[aria-label="font-family"]'));
	assert.equal(await page.$('input[aria-label="background-image"]'), null, 'image에는 배경 이미지 미노출');
	await page.evaluate(() => { window.sent.length = 0; window.tab('Property', '.right-panel-top').click(); });
	await page.waitForSelector('.kv .image-pick-btn');
	await page.click('.kv .image-pick-btn');
	await page.waitForSelector('.image-picker');
	await page.evaluate(() => window.send({ type: 'images', items: [
		{ path: '/cm/images/icon/a_first.svg', uri: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' },
		{ path: '/cm/images/base/btn_save.png', uri: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' },
		{ path: '/cm/images/icon/btn_close.svg', uri: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' },
	] }));
	await page.waitForSelector('.image-tile');
	assert.equal(await page.$eval('.image-tile:first-child', t => t.title), '/cm/images/base/btn_save.png', '현재 적용된 이미지가 그리드 맨 위에 표시');
	// 비우기 버튼: 팝업을 닫지 않고 선택값만 비우며, 기존 값이 있었으므로 확인 버튼은 활성 유지
	await page.click('.image-picker-clear');
	assert.ok(await page.$('.image-picker'), '비우기 후 팝업 유지');
	assert.equal(await page.$eval('[aria-label="적용 경로"]', el => el.textContent), '선택한 이미지가 없습니다', '비우기 후 적용 경로 초기화');
	assert.equal(await page.$eval('.image-picker .btn-primary', b => b.disabled), false, '기존 값이 있었으면 비우기 후 확인으로 제거 가능');
	await page.evaluate(() => [...document.querySelectorAll('.image-tile')].find(t => t.title === '/cm/images/icon/btn_close.svg').click());
	assert.equal(await page.$eval('[aria-label="적용 경로"]', el => el.textContent), '/cm/images/icon/btn_close.svg', '하단 읽기 전용 적용 경로에 선택값 표시');
	await page.click('.image-picker .btn-primary');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'setAttr' && m.name === 'src' && m.value === '/cm/images/icon/btn_close.svg'));
	// 캔버스 이미지 더블클릭으로도 피커 열림 + contextPath가 설정된 환경에서는 접두사를 자동 판별·매칭·적용
	await page.evaluate(() => {
		window.sent.length = 0;
		const defs = [
			...window.testDefs,
			{ id: 'group', ns: 'urn:test', realType: 'group', parents: [], bases: [], properties: [], events: [] },
			{ id: 'image', ns: 'urn:test', realType: 'image', parents: [], bases: [], properties: [{ name: 'src', category: '', order: 0, description: '' }], events: [] },
		];
		const text = '<html xmlns:w2="urn:test"><body><w2:image id="img_logo" src="/myapp/cm/images/base/btn_save.png" style="width:80px;height:40px;"/></body></html>';
		const root = window.parseXml(text);
		root.children[0].children[0].def = window.testDefs.length + 1;
		window.send({ type: 'definitions', defs });
		window.send({ type: 'document', version: 22, text, root, script: { text: '' } });
	});
	await page.waitForFunction(() => document.querySelector('.canvas-host')?.shadowRoot?.querySelector('#img_logo'));
	const imgPt = await page.evaluate(() => { const r = document.querySelector('.canvas-host').shadowRoot.querySelector('#img_logo').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
	await page.mouse.click(imgPt.x, imgPt.y, { count: 2 });
	await page.waitForSelector('.image-picker');
	await page.evaluate(() => window.send({
		type: 'images',
		contextPaths: ['/myapp'],
		items: [
			{ path: '/cm/images/icon/a_first.svg', uri: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' },
			{ path: '/cm/images/base/btn_save.png', uri: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' },
			{ path: '/cm/images/icon/btn_close.svg', uri: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' },
		],
	}));
	await page.waitForSelector('.image-picker-prefix');
	assert.equal(await page.$eval('.image-tile:first-child', t => t.title), '/cm/images/base/btn_save.png', 'contextPath가 붙은 기존 이미지도 맨 위에 매칭');
	assert.equal(await page.$eval('[aria-label="적용 경로"]', el => el.textContent), '/myapp/cm/images/base/btn_save.png', '기존 contextPath 접두사 유지');
	await page.evaluate(() => [...document.querySelectorAll('.image-tile')].find(t => t.title === '/cm/images/icon/btn_close.svg').click());
	assert.equal(await page.$eval('[aria-label="적용 경로"]', el => el.textContent), '/myapp/cm/images/icon/btn_close.svg', '새 선택 이미지에도 contextPath 접두사 자동 적용');
	await page.click('.image-picker .btn-primary');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'setAttr' && m.name === 'src' && m.value === '/myapp/cm/images/icon/btn_close.svg'));
	console.log('Style·Image: 컴포넌트별 지원 CSS 필터·폴더 피커·contextPath·이미지 src 편집 passed');
	// 우측 상·하 패널 최대화/복원: 상대쪽은 탭 줄(34px)만 남기고 접히며, 탭 이동으로는 확대가 풀리지 않고 버튼·더블클릭으로만 전환·복원
	const heights = () => page.evaluate(() => [
		Math.round(document.querySelector('.right-panel-top').getBoundingClientRect().height),
		Math.round(document.querySelector('.right-panel-bottom').getBoundingClientRect().height),
	]);
	const initialHeights = await heights();
	// 하단(Outline·Data) 최대화 → 상단은 34px 헤더만 남음
	await page.click('.right-panel-bottom .pane-maximize');
	await page.waitForFunction(() => document.querySelector('.right-panel-top > .pane')?.classList.contains('collapsed'));
	const botMax = await heights();
	assert.ok(botMax[0] <= 36 && botMax[1] > initialHeights[1] + 100, `하단 최대화 높이: ${JSON.stringify(botMax)} (초기 ${JSON.stringify(initialHeights)})`);
	// 상단 접힌 상태에서 Property 탭 클릭해도 하단 확대 유지(탭만 전환)
	await page.evaluate(() => window.tab('Property', '.right-panel-top').click());
	await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
	assert.equal(await page.$eval('.right-panel-top > .pane', e => e.classList.contains('collapsed')), true, '접힌 상단 탭 클릭으로는 확대가 풀리지 않음');
	assert.equal(await page.$eval('.right-panel-top [role="tab"][aria-selected="true"]', e => e.textContent), 'Property', '탭 선택은 반영됨');
	// 상단 최대화로 바로 전환 → 하단 최대화 → 복원 버튼으로 원래 비율 복귀
	await page.click('.right-panel-top .pane-maximize');
	await page.waitForFunction(() => document.querySelector('.right-panel-bottom > .pane')?.classList.contains('collapsed'));
	const topMax = await heights();
	assert.ok(topMax[1] <= 36 && topMax[0] > initialHeights[0] + 100, `상단 최대화 높이: ${JSON.stringify(topMax)}`);
	await page.click('.right-panel-bottom .pane-maximize');
	await page.waitForFunction(() => document.querySelector('.right-panel-top > .pane')?.classList.contains('collapsed') && !document.querySelector('.right-panel-bottom > .pane')?.classList.contains('collapsed'));
	await page.click('.right-panel-bottom .pane-maximize');
	await page.waitForFunction(() => !document.querySelector('.right-panel-top > .pane')?.classList.contains('collapsed'));
	const restored = await heights();
	assert.ok(Math.abs(restored[0] - initialHeights[0]) <= 8, `복원 버튼으로 원래 비율 복귀: ${JSON.stringify(restored)} vs ${JSON.stringify(initialHeights)}`);
	// 탭 줄 빈 공간 더블클릭으로 최대화·복원
	const barBlank = await page.$eval('.right-panel-top .tab-bar', e => { const r = e.getBoundingClientRect(); return { x: r.right - 45, y: r.top + r.height / 2 }; });
	await page.mouse.click(barBlank.x, barBlank.y, { count: 2 });
	await page.waitForFunction(() => document.querySelector('.right-panel-bottom > .pane')?.classList.contains('collapsed'));
	await page.mouse.click(barBlank.x, barBlank.y, { count: 2 });
	await page.waitForFunction(() => !document.querySelector('.right-panel-bottom > .pane')?.classList.contains('collapsed'));
	console.log('Right panel: 상·하 최대화·탭 이동 시 유지·전환·더블클릭 passed');
}
