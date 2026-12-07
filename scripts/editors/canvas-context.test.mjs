import assert from 'node:assert/strict';

export default async function ({ page }) {
	const ids = await page.evaluate(() => {
		window.send({ type: 'definitions', defs: [...window.testDefs, { id: 'group', ns: 'urn:test', realType: 'group', parents: [], bases: [], properties: [], events: [] }] });
		const text = '<html xmlns:w2="urn:test" xmlns:xf="http://www.w3.org/2002/xforms"><body><w2:input id="copySource" style="width:100px;height:24px"/><w2:group id="table" tagname="table"><w2:group tagname="tbody"><w2:group tagname="tr"><w2:group id="parentCell" tagname="td" style="padding:20px"><xf:select1 id="radio" appearance="full"><xf:choices><xf:item><xf:label>Radio option</xf:label><xf:value>1</xf:value></xf:item></xf:choices></xf:select1><xf:select id="checkbox" appearance="full"><xf:choices><xf:item><xf:label>Check option</xf:label><xf:value>1</xf:value></xf:item></xf:choices></xf:select><w2:input id="nestedInput" style="width:100px;height:24px"/></w2:group></w2:group></w2:group></w2:group></body></html>';
		const root = window.parseXml(text), ids = {};
		const walk = n => {
			if (n.attrs.id) { ids[n.attrs.id] = n.index; }
			if (n.tag === 'w2:group') { n.def = window.testDefs.length; }
			if (n.tag === 'w2:input') { n.def = 0; }
			if (n.tag === 'xf:select1') { n.def = 4; }
			if (n.tag === 'xf:select') { n.def = 5; }
			n.children.forEach(walk);
		};
		walk(root);
		window.send({ type: 'document', version: 2, text, root, script: { text: '' } });
		return ids;
	});
	await page.waitForFunction(() => document.querySelector('.canvas-host')?.shadowRoot?.querySelector('#radio input'));
	const click = async (selector, button = 'left') => {
		const p = await page.evaluate(selector => {
			const r = document.querySelector('.canvas-host').shadowRoot.querySelector(selector).getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
		}, selector);
		await page.mouse.click(p.x, p.y, { button });
	};
	await click('#copySource');
	await page.keyboard.down('Control'); await page.keyboard.press('c'); await page.keyboard.up('Control');
	for (const [id, selector] of [['radio', '#radio input'], ['radio', '#radio label'], ['checkbox', '#checkbox label'], ['nestedInput', '#nestedInput']]) {
		await click(selector);
		await page.waitForFunction(id => document.querySelector('.pane .tree-row.selected .id')?.textContent === id, {}, id);
		await page.evaluate(() => { window.sent.length = 0; });
		await click(selector, 'right');
		await page.waitForSelector('.context-menu');
		assert.equal(await page.evaluate(() => document.querySelector('.pane .tree-row.selected .id')?.textContent), id, '우클릭해도 자식 컴포넌트 선택 유지: ' + selector);
		assert.equal(await page.evaluate(() => [...document.querySelectorAll('.context-menu button')].some(b => b.textContent === '병합')), false, '부모 셀의 병합 메뉴로 바뀌지 않음');
		await page.evaluate(() => [...document.querySelectorAll('.context-menu button')].find(b => b.textContent === '붙여 넣기 > 뒤').click());
		assert.deepEqual(await page.evaluate(() => { const m = window.sent.find(m => m.type === 'paste'); return m && { index: m.index, position: m.position }; }), { index: ids[id], position: 'after' }, '부모 Group 대신 자식 컴포넌트의 뒤로 붙여 넣기');
	}
	await page.evaluate(() => {
		const el = document.querySelector('.canvas-host').shadowRoot.querySelector('#parentCell');
		el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true }));
	});
	await page.waitForSelector('.context-menu');
	assert.ok(await page.evaluate(() => [...document.querySelectorAll('.context-menu button')].some(b => b.textContent === '병합')), '셀 자체 우클릭은 기존 병합 메뉴 유지');
	console.log('Canvas 우클릭: 셀 Group 안 Radio·Checkbox·Input 선택·붙여 넣기 기준 유지, 셀 병합 메뉴 유지 passed');
	// 이벤트 하위 메뉴: Event 탭과 같은 목록, 고르면 Script 버튼과 같이 핸들러 연결·생성
	await page.keyboard.press('Escape');
	await click('#copySource', 'right');
	await page.waitForSelector('.context-menu');
	await page.hover('.context-menu button[aria-haspopup="menu"]');
	await page.waitForSelector('.context-menu[aria-label="이벤트"] button');
	assert.deepEqual(await page.$$eval('.context-menu[aria-label="이벤트"] button', bs => bs.map(b => b.textContent)), ['onclick(e)']);
	await page.evaluate(() => { window.sent.length = 0; document.querySelector('.context-menu[aria-label="이벤트"] button').click(); });
	assert.deepEqual(await page.evaluate(() => { const m = window.sent.find(m => m.type === 'setAttr'); return m && [m.index, m.name, m.value]; }),
		[ids.copySource, 'ev:onclick', 'scwin.copySource_onclick'], '이벤트 메뉴로 핸들러 연결');
	assert.equal(await page.$('.context-menu'), null, '고르면 메뉴 닫힘');
	console.log('Canvas 우클릭: 이벤트 하위 메뉴로 핸들러 연결 passed');
	// 소스 보기: 파싱한 노드 위치로 Source 탭에서 여는 태그~닫는 태그를 고름. F12(Source)는 커서 자리 태그를 Design에서 고름
	await page.evaluate(() => window.tab('Design').click());
	await click('#nestedInput', 'right');
	await page.waitForSelector('.context-menu');
	await page.evaluate(() => [...document.querySelectorAll('.context-menu button')].find(b => b.textContent.startsWith('소스 보기')).click());
	await page.waitForFunction(() => String(window.getSelection()).startsWith('<w2:input id="nestedInput"'));
	assert.equal(String(await page.evaluate(() => String(window.getSelection()))), '<w2:input id="nestedInput" style="width:100px;height:24px"/>', '여는 태그부터 닫는 태그까지 선택');
	// 선택을 접어 여는 태그 앞으로 → 한 칸 더 왼쪽은 앞 형제(checkbox)의 닫는 '>'
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('F12');
	await page.waitForFunction(() => document.querySelector('.pane .tree-row.selected .id')?.textContent === 'checkbox' && !!document.querySelector('.canvas-host')?.getClientRects().length);
	console.log('소스 보기 ↔ 디자인에서 보기(F12) passed');
}
