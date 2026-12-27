import * as assert from 'node:assert/strict';
import { callSnippet, extractModuleApis, extractScriptApis, filterJsApi, groupJsApi, jsApiLine, parseJsDoc } from '../core/jsApi';

suite('JS API extraction', () => {
	test('공통 JS에서 중첩 객체·IIFE·전역 함수·JSDoc·CRLF 줄 번호를 추출하고 변수·속성·빈 네임스페이스는 제외함', () => {
		const code = [
			'window.com = window.com || {};',
			'com.util = {};',
			'/**',
			' * 값이 비어 있는지 확인합니다.<br/>null &amp; undefined 포함',
			' * @param {any} val - 검사 대상',
			' * @param {boolean} [trim=false] 공백 제거 여부',
			' * @returns {boolean} 비어 있으면 true',
			' * @example',
			' * com.util.isEmpty("");',
			' */',
			'com.util.isEmpty = function(val, trim = false) { return !val; };',
			'com.util.CODE = "A";',
			'var FLAG = true, com2 = { data: { /** 조회 */ getList(id) {}, empty: {} }, VER: "1" };',
			'(function() {',
			'  /** 알림 */',
			'  com.win.alert = (msg) => msg;',
			'})();',
			'/** 전역 도우미 */',
			'function gfn_log(text) {}',
		].join('\r\n');

		const items = extractModuleApis([{ path: '/cm/js/common.js', text: code }]);
		assert.deepStrictEqual(items.map(i => [i.scope, i.name, i.callText]), [
			['com.util', 'isEmpty', 'com.util.isEmpty(val, trim)'],
			['com2.data', 'getList', 'com2.data.getList(id)'],
			['com.win', 'alert', 'com.win.alert(msg)'],
			['', 'gfn_log', 'gfn_log(text)'],
		]);

		const isEmpty = items[0];
		assert.equal(isEmpty.params, 'val, trim = false', '표시용 파라미터는 기본값 유지');
		assert.equal(callSnippet(isEmpty), 'com.util.isEmpty(${val}, ${trim})${}');
		assert.equal(isEmpty.description, '값이 비어 있는지 확인합니다.\nnull & undefined 포함');
		assert.deepStrictEqual(isEmpty.paramDocs, [
			{ name: 'val', type: 'any', description: '검사 대상' },
			{ name: 'trim=false', type: 'boolean', required: '선택', description: '공백 제거 여부' },
		]);
		assert.deepStrictEqual(isEmpty.returns, [{ type: 'boolean', description: '비어 있으면 true' }]);
		assert.deepStrictEqual(isEmpty.examples, ['com.util.isEmpty("");']);
		assert.deepStrictEqual(isEmpty.location, { path: '/cm/js/common.js', line: 10, ch: 9, endLine: 10, endCh: 16 });
		assert.equal(items[2].description, '알림');
		assert.equal(items[3].description, '전역 도우미');
	});

	test('IIFE 지역 함수·변수와 WebSquare externalJS·축소(*.min.js) 모듈은 제외함', () => {
		const iife = [
			'(function() {',
			'  function helper(x) { return x; }',
			'  var local = { sub() {} };',
			'  local.fn = function() {};',
			'  com.win.open = function(id) { return helper(id); };',
			'  window.gfn_init = function() {};',
			'})();',
		].join('\n');
		const items = extractModuleApis([
			{ path: '/js/common.js', text: iife },
			{ path: '/websquare/_websquare_/externalJS/lib/lib.js', text: 'function extFn() {}' },
			{ path: '/ctx/websquare/externalJS/ext.js', text: 'function ext2() {}' },
			{ path: '/js/vendor.min.js', text: 'function minFn() {}' },
		]);
		assert.deepStrictEqual(items.map(i => [i.scope, i.name]), [
			['com.win', 'open'],
			['', 'gfn_init'],
		]);
	});

	test('문법 오류가 있는 공통 JS도 acorn-loose로 복구해 파싱함', () => {
		const broken = '/** 날짜 변환 */\ncom.util.fmt = function(d) { return d; };\nfunction broken( {';
		const items = extractModuleApis([{ path: '/js/broken.js', text: broken }]);
		const fmt = items.find(i => i.name === 'fmt');
		assert.ok(fmt);
		assert.equal(fmt.scope, 'com.util');
		assert.equal(fmt.description, '날짜 변환');
	});

	test('WebSquare API 변환: $p 우선 정렬과 uiplugin 호출문 축약', () => {
		const items = extractScriptApis({
			'WebSquare.uiplugin.input': [{ name: 'setValue', signature: 'setValue(val)', description: '값 설정', params: [{ name: 'val', type: 'String', required: 'Y', description: '값' }] }],
			'WebSquare.util': [{ name: 'parseInt', signature: 'parseInt(str)', description: '정수 변환' }],
			'$p': [{ name: 'executeSubmission', signature: 'executeSubmission(id)', description: '서브미션 실행' }],
		});
		assert.deepStrictEqual(items.map(i => [i.scope, i.callText]), [
			['$p', '$p.executeSubmission(id)'],
			['WebSquare.util', 'WebSquare.util.parseInt(str)'],
			['WebSquare.uiplugin.input', 'setValue(val)'],
		]);
	});

	test('검색 필터와 스코프·파일 묶음', () => {
		const items = extractModuleApis([
			{ path: '/js/util.js', text: '/** 날짜 변환(data 문자열) */\ncom.util.formatDate = function(dateStr) {};\ncom.util.nvl = function(v, d) {};' },
			{ path: '/js/data.js', text: '/** 그룹 검증 */\ncom.data.validate = function(grp) {};' },
		]);
		assert.deepStrictEqual(filterJsApi(items, '날짜 datestr').map(i => i.name), ['formatDate']);
		assert.deepStrictEqual(filterJsApi(items, 'com.util.nvl').map(i => i.name), ['nvl'], '전체 이름으로 검색');
		// 이름에 맞은 항목이 설명·파일 경로에만 맞은 항목보다 앞
		assert.deepStrictEqual(filterJsApi(items, 'data').map(i => i.name), ['validate', 'formatDate']);
		assert.deepStrictEqual(groupJsApi(items, 'scope').map(g => [g.label, g.hint, g.items.length]), [
			['com.util', 'util.js', 2],
			['com.data', 'data.js', 1],
		]);
		assert.deepStrictEqual(groupJsApi(items, 'file').map(g => [g.label, g.hint, g.items.length]), [
			['util.js', '/js', 2],
			['data.js', '/js', 1],
		]);
		// 스코프 묶음은 맨 앞 이름(section)끼리 모은다
		const mixed = extractModuleApis([{ path: '/js/m.js', text: ['com.a.f = function() {};', 'lib.b.f = function() {};', 'com.c.f = function() {};'].join('\n') }]);
		assert.deepStrictEqual(groupJsApi(mixed, 'scope').map(g => [g.section, g.label]), [['com', 'com.a'], ['com', 'com.c'], ['lib', 'lib.b']]);
	});

	test('목록 둘째 줄: 평소 설명 첫 줄, 검색 낱말이 안 보이면 맞은 파라미터·설명 줄', () => {
		const text = ['/**', ' * 문자열 변환', ' * 날짜 형식 지원', ' * @param {string} fmt 출력 패턴', ' */', 'com.fmt = function(v, fmt) {};'].join('\n');
		const [item] = extractModuleApis([{ path: '/js/a.js', text }]);
		assert.deepStrictEqual(jsApiLine(item, []), { text: '문자열 변환' });
		assert.deepStrictEqual(jsApiLine(item, ['변환']), { text: '문자열 변환' });
		assert.deepStrictEqual(jsApiLine(item, ['날짜']), { text: '날짜 형식 지원' });
		assert.deepStrictEqual(jsApiLine(item, ['패턴']), { tag: 'fmt', text: 'string — 출력 패턴' });
		assert.deepStrictEqual(jsApiLine(item, ['파일']), { tag: '파일', text: '/js/a.js' });
	});

	test('JSDoc 중괄호 없는 반환 타입과 메타 태그를 정리함', () => {
		const parsed = parseJsDoc(' * 설명\n * @return String 결과 문자열\n * @memberOf com.util\n * @since 1.0');
		assert.equal(parsed.description, '설명');
		assert.deepStrictEqual(parsed.returns, [{ type: 'String', description: '결과 문자열' }]);
		assert.deepStrictEqual(parsed.meta, [{ tag: 'since', text: '1.0' }]);
	});
});
