import assert from 'node:assert/strict';

export default async function ({ page, lastSent }) {
	const viewport = '.tab-scroll-viewport';
	const left = '.tab-scroll-arrow.codicon-chevron-left', right = '.tab-scroll-arrow.codicon-chevron-right';
	const atLeft = () => page.waitForFunction(left => document.querySelector(left)?.disabled, {}, left);
	const atRight = () => page.waitForFunction(right => document.querySelector(right)?.disabled, {}, right);
	const visible = name => page.waitForFunction(name => {
		const tab = window.tab(name);
		if (tab?.getAttribute('aria-selected') !== 'true') { return false; }
		const area = tab.closest('.tab-scroll-viewport').getBoundingClientRect(), box = tab.getBoundingClientRect();
		return box.left >= area.left - 1 && box.right <= area.right + 1;
	}, {}, name);
	const scrollTo = x => page.$eval(viewport, (area, x) => { area.scrollLeft = x; }, x);
	const fixedButtons = () => page.$$eval('.canvas-frame > .tab-bar > button', buttons => buttons.map(b => [b.textContent || b.getAttribute('aria-label'), b.getBoundingClientRect().x]));
	await page.setViewport({ ...page.viewport(), width: 1600 });
	await page.waitForFunction(left => !document.querySelector(left), {}, left);
	assert.equal(await page.$(left), null, '넘치지 않으면 화살표 없음');
	const tabs = Array.from({ length: 12 }, (_, i) => ({ id: `link${i}`, label: `Related Service ${i + 1}` }));
	await page.evaluate(tabs => window.send({ type: 'linkTabs', tabs, exts: ['.java'] }), tabs);
	await atLeft();
	assert.equal(await page.$eval(right, b => b.disabled), false);
	assert.ok(await page.$eval(viewport, e => e.scrollWidth > e.clientWidth), '연결 탭이 넘침');
	assert.ok(await page.$$eval('.tab-scroll-track > button', buttons => buttons.every(b => b.clientWidth >= b.scrollWidth && getComputedStyle(b).flexShrink === '0')), '연결 탭 이름과 자연 너비 유지');
	const fixed = await fixedButtons();
	for (const name of ['Design', 'Info', 'Script', 'Source', 'Test', 'ERD', '탭 추가', '팔레트', 'JS API', '설정', '우측 패널']) {
		assert.ok(fixed.some(([label]) => label === name), `${name} 고정`);
	}
	assert.ok(await page.$eval('.tab-divider', e => e.getAttribute('aria-hidden') === 'true' && e.getBoundingClientRect().width > 0), '두 영역 사이 구분선');

	const point = await page.$eval(viewport, e => {
		const r = e.getBoundingClientRect();
		return { x: r.left + 20, y: r.top + r.height / 2 };
	});
	await page.mouse.move(point.x, point.y);
	await page.mouse.wheel({ deltaY: 90 });
	await page.waitForFunction(viewport => document.querySelector(viewport).scrollLeft >= 89, {}, viewport);
	assert.deepEqual(await fixedButtons(), fixed, '휠로 연결 탭만 스크롤');
	await page.click(left);
	await atLeft();
	await page.click(right);
	await page.waitForFunction(viewport => document.querySelector(viewport).scrollLeft > 150, {}, viewport);
	await scrollTo(10000);
	await atRight();
	assert.equal(await page.$eval(left, b => b.disabled), false);
	assert.deepEqual(await fixedButtons(), fixed, '오른쪽 끝에서도 고정 버튼 위치 유지');

	// 스크롤된 영역에서 보이는 탭끼리 드래그하면 실제 드롭 표시와 저장 순서가 일치한다.
	const [previous, last] = tabs.slice(-2);
	const buttonPoint = (name, inset) => page.evaluate((name, inset) => {
		const r = window.tab(name).getBoundingClientRect();
		return { x: r.left + (inset ?? r.width / 2), y: r.top + r.height / 2 };
	}, name, inset);
	const from = await buttonPoint(last.label), target = await buttonPoint(previous.label, 4);
	await page.mouse.move(from.x, from.y); await page.mouse.down();
	await page.mouse.move(target.x, target.y, { steps: 12 });
	await page.waitForFunction(name => window.tab(name).classList.contains('drop-before'), {}, previous.label);
	await page.mouse.up();
	await page.waitForFunction(() => window.sent.some(m => m.type === 'setTabOrder'));
	assert.deepEqual((await lastSent('setTabOrder')).order.slice(-2), [last.label, previous.label]);

	const first = tabs[0];
	const open = tab => page.evaluate(tab => window.send({ type: 'reveal', target: `link:${tab.id}`, line: 0, ch: 0 }), tab);
	await scrollTo(0);
	await atLeft();
	await open(last);
	await visible(last.label);
	await scrollTo(0);
	await atLeft();
	await open(last);
	await visible(last.label);

	await page.click('.canvas-frame .tab-add');
	assert.deepEqual(await lastSent('addTab'), { type: 'addTab' });
	const added = { id: 'newLink', label: 'Newly Added Service' };
	await page.evaluate((tabs, added) => window.send({ type: 'linkTabs', tabs: [...tabs, added], exts: ['.java'], select: added.label }), tabs, added);
	await visible(added.label);
	await page.evaluate(() => window.tab('Test').focus());
	await page.keyboard.press('Tab');
	assert.equal(await page.evaluate(() => document.activeElement.textContent), first.label, '키보드로 연결 탭에 포커스');
	await page.keyboard.press('Enter');
	await visible(first.label);
	const history = button => page.mouse.click(500, 200, { button });
	await history('back');
	await visible(added.label);
	await history('forward');
	await visible(first.label);

	// 같은 연결 편집기에서의 정의 이동도 뒤로·앞으로 갈 때 탭을 다시 표시한다.
	await page.evaluate(added => window.send({ type: 'linked', kind: added.id, path: 'src/Test.java', text: 'class Test {}', version: 1 }), added);
	await open(added);
	await visible(added.label);
	await page.waitForFunction(() => window.editor()?.state.doc.toString() === 'class Test {}');
	await page.evaluate(() => window.editor().focus());
	await page.keyboard.press('F12');
	await page.waitForFunction(() => window.sent.some(m => m.type === 'definition'));
	await open(added);
	await page.waitForFunction(() => window.editor()?.state.selection.main.to > 0);
	await scrollTo(0);
	await atLeft();
	await history('back');
	await visible(added.label);
	await scrollTo(0);
	await atLeft();
	await history('forward');
	await visible(added.label);

	// 선택 및 호버 알약은 스크롤된 트랙에서 각 탭의 화면 좌표와 맞는다.
	const hoverAt = await buttonPoint(last.label);
	await page.mouse.move(hoverAt.x, hoverAt.y);
	const pillsMatch = (current, hover) => page.waitForFunction((current, hover) => {
		const matches = (kind, name) => {
			const pill = document.querySelector(`.tab-scroll-track .tab-pill.${kind}`), tab = window.tab(name);
			return getComputedStyle(pill).opacity === '1' && Math.abs(pill.getBoundingClientRect().left - tab.getBoundingClientRect().left) <= 1;
		};
		return matches('current', current) && matches('hover', hover);
	}, { timeout: 3000 }, current, hover);
	await pillsMatch(added.label, last.label);
	await page.evaluate(() => window.send({ type: 'tabPosition', position: 'bottom' }));
	await page.waitForSelector('.canvas-frame > .tab-bar:last-child');
	await visible(added.label);
	await page.evaluate(() => window.send({ type: 'animation', on: false }));
	await page.waitForSelector('[data-animation="off"]');
	const before = await page.$eval(viewport, e => e.scrollLeft);
	await page.click(left);
	assert.ok(await page.$eval(viewport, (e, before) => e.scrollLeft < before, before), '애니메이션 끄면 즉시 스크롤');

	await page.setViewport({ width: 3800, height: 800 });
	await page.waitForFunction(left => !document.querySelector(left), {}, left);
	assert.equal(await page.$(right), null, '넓히면 화살표 공간 반환');
	const wideButtons = (await fixedButtons()).map(([label]) => label);
	await page.setViewport({ width: 420, height: 800 });
	await page.waitForFunction(() => {
		const bar = document.querySelector('.canvas-frame .tab-bar');
		return bar.clientWidth === bar.scrollWidth && document.querySelector('.tab-scroll-viewport').clientWidth > 0;
	});
	assert.deepEqual((await fixedButtons()).map(([label]) => label), wideButtons, '좁은 폭에서도 고정 버튼 유지');
	console.log('Tabs: 연결 탭 스크롤·화살표·고정 버튼·순서 저장·활성 탭·알약 passed');
}
