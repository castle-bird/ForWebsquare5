export type BoxSide = 'top' | 'right' | 'bottom' | 'left';
export type BoxSides = Record<BoxSide, string | undefined>;

interface StyleCapabilities {
	editable: boolean;
	width: boolean;
	height: boolean;
	marginX: boolean;
	marginY: boolean;
	padding: boolean;
	typography: boolean;
	textAlign: boolean;
	lineHeight: boolean;
	backgroundColor: boolean;
	backgroundImage: boolean;
	border: boolean;
	borderRadius: boolean;
	opacity: boolean;
	display: boolean;
	flexContainer: boolean;
	position: boolean;
	overflow: boolean;
}

const NON_VISUAL_TAGS = new Set([
	'html', 'head', 'title', 'meta', 'link', 'script', 'style', 'model',
	'datacollection', 'datalist', 'datamap', 'linkeddatalist', 'columninfo', 'keyinfo', 'key',
	'submission', 'choices', 'item', 'itemset', 'attributes', 'historyinfo', 'history',
]);
const CONTAINER_TYPES = new Set([
	'body', 'group', 'section', 'article', 'nav', 'aside', 'wframe', 'generator',
	'tabControl', 'content', 'accordion', 'panels', 'windowContainer', 'floatingLayer',
]);
const BG_IMAGE_TYPES = new Set([...CONTAINER_TYPES, 'trigger', 'button', 'anchor', 'textbox', 'tabs']);
const NO_TYPOGRAPHY_TYPES = new Set(['image', 'iframe', 'fusionchart', 'upload', 'multiupload']);
const WIDGET_NO_TEXT_LAYOUT = new Set(['gridView', 'pageList', 'calendar', 'treeview', 'radio', 'checkbox']);
const INLINE_TEXT_TYPES = new Set(['span', 'label', 'output', 'anchor']);

const ALL_CAPS: StyleCapabilities = {
	editable: true,
	width: true, height: true, marginX: true, marginY: true, padding: true,
	typography: true, textAlign: true, lineHeight: true,
	backgroundColor: true, backgroundImage: true,
	border: true, borderRadius: true, opacity: true,
	display: true, flexContainer: true, position: true, overflow: true,
};

const NONE_CAPS: StyleCapabilities = {
	editable: false,
	width: false, height: false, marginX: false, marginY: false, padding: false,
	typography: false, textAlign: false, lineHeight: false,
	backgroundColor: false, backgroundImage: false,
	border: false, borderRadius: false, opacity: false,
	display: false, flexContainer: false, position: false, overflow: false,
};

/**
 * WebSquare 컴포넌트 종류(realType)·HTML 태그(tagname)·실제 computed display 기준으로
 * CSS 스펙상 의미 있게 적용되는 스타일 속성 범위를 판별한다.
 */
export function styleCapabilities(node: { tag: string; attrs: Record<string, string> }, realType?: string, computedDisplay?: string): StyleCapabilities {
	const local = (node.tag.includes(':') ? node.tag.slice(node.tag.indexOf(':') + 1) : node.tag).toLowerCase();
	if (!realType && NON_VISUAL_TAGS.has(local)) {
		return NONE_CAPS;
	}
	if (realType && ['dataCollection', 'dataList', 'dataMap', 'linkedDataList', 'submission', 'model'].includes(realType)) {
		return NONE_CAPS;
	}
	// 그리드 셀(w2:column): td/th
	if (local === 'column' && (!realType || realType === 'column')) {
		if (!('width' in node.attrs || 'inputType' in node.attrs || 'value' in node.attrs || 'style' in node.attrs || 'colSpan' in node.attrs || 'blockSelect' in node.attrs)) {
			// dataList columnInfo 안의 column 등 비시각 컬럼
			if ('dataType' in node.attrs || 'name' in node.attrs) { return NONE_CAPS; }
		}
		return {
			...ALL_CAPS,
			marginX: false, marginY: false,
			display: false, flexContainer: false, position: false, overflow: false, borderRadius: false,
		};
	}
	// 그리드 행·구역(row·header·gBody·footer·subTotal)
	if (local === 'row' || local === 'header' || local === 'gbody' || local === 'footer' || local === 'subtotal') {
		return {
			...NONE_CAPS,
			editable: true,
			height: local === 'row',
			typography: true, textAlign: true, lineHeight: false,
			backgroundColor: true, opacity: true,
		};
	}

	const tagname = node.attrs.tagname?.toLowerCase();
	const effectiveTag = tagname || (!realType ? local : '');

	// 테이블 구조 태그(group tagname="table|tr|th|td|col|colgroup" 등)
	if (effectiveTag === 'col' || effectiveTag === 'colgroup') {
		return { ...NONE_CAPS, editable: true, width: true, backgroundColor: true };
	}
	if (effectiveTag === 'tr' || effectiveTag === 'thead' || effectiveTag === 'tbody' || effectiveTag === 'tfoot') {
		return { ...NONE_CAPS, editable: true, height: effectiveTag === 'tr', typography: true, textAlign: true, backgroundColor: true, opacity: true };
	}
	if (effectiveTag === 'th' || effectiveTag === 'td') {
		return { ...ALL_CAPS, marginX: false, marginY: false, display: false, flexContainer: false, position: false, overflow: false, borderRadius: false };
	}
	if (effectiveTag === 'table') {
		return { ...ALL_CAPS, padding: false, flexContainer: false, overflow: false };
	}

	const isContainer = realType ? CONTAINER_TYPES.has(realType) : !INLINE_TEXT_TYPES.has(local);
	const isInline = computedDisplay === 'inline' || (!computedDisplay && (realType ? INLINE_TEXT_TYPES.has(realType) : effectiveTag === 'span' || effectiveTag === 'a'));
	const noTypo = !!realType && NO_TYPOGRAPHY_TYPES.has(realType);
	const widgetNoTextLayout = !!realType && WIDGET_NO_TEXT_LAYOUT.has(realType);
	const bgImage = realType ? BG_IMAGE_TYPES.has(realType) : isContainer;
	const noPadding = realType === 'iframe' || realType === 'fusionchart';

	return {
		editable: true,
		width: !isInline,
		height: !isInline,
		marginX: true,
		marginY: !isInline,
		padding: !noPadding,
		typography: !noTypo,
		textAlign: !noTypo && !widgetNoTextLayout && !isInline,
		lineHeight: !noTypo && !widgetNoTextLayout,
		backgroundColor: true,
		backgroundImage: bgImage,
		border: true,
		borderRadius: realType !== 'iframe',
		opacity: true,
		display: true,
		flexContainer: isContainer,
		position: true,
		overflow: !isInline && realType !== 'image',
	};
}

const SIDES: readonly BoxSide[] = ['top', 'right', 'bottom', 'left'];

/** 화면 XML의 <?xml-stylesheet ... href="..."?> 주소 목록 */
export function stylesheetHrefs(screenText: string): string[] {
	return [...screenText.matchAll(/<\?xml-stylesheet\s[^?]*href="([^"]+)"/g)].map(m => m[1]);
}

function declarations(style: string): string[] {
	const out: string[] = [];
	let depth = 0, quote = '', start = 0;
	for (let i = 0; i < style.length; i++) {
		const c = style[i];
		if (quote) {
			if (c === '\\') { i++; }
			else if (c === quote) { quote = ''; }
		} else if (c === '"' || c === "'") {
			quote = c;
		} else if (c === '(') {
			depth++;
		} else if (c === ')') {
			depth = Math.max(0, depth - 1);
		} else if (c === ';' && !depth) {
			out.push(style.slice(start, i));
			start = i + 1;
		}
	}
	out.push(style.slice(start));
	return out.filter(d => d.trim());
}

/** 인라인 style 선언을 순서대로 [소문자 속성명, 값] 쌍으로 반환한다 */
export function styleEntries(style: string | undefined): [string, string][] {
	return declarations(style ?? '').flatMap(d => {
		const colon = d.indexOf(':');
		return colon > 0 ? [[d.slice(0, colon).trim().toLowerCase(), d.slice(colon + 1).trim()] as [string, string]] : [];
	});
}

/** 인라인 style을 속성명(소문자) → 마지막 값 맵으로 변환한다 */
export function parseStyle(style: string | undefined): Map<string, string> {
	return new Map(styleEntries(style));
}

/** props의 속성만 바꾼다(값이 undefined면 그 속성을 지움). 나머지 선언·순서·공백은 그대로 */
export function setStyle(style: string | undefined, props: Record<string, string | undefined>): string {
	const updates = new Map(Object.entries(props).map(([k, v]) => [k.toLowerCase(), v]));
	const rest = new Map(updates);
	const decls = declarations(style ?? '').flatMap(d => {
		const colon = d.indexOf(':');
		const name = d.slice(0, colon).trim().toLowerCase();
		if (colon <= 0 || !updates.has(name)) {
			return [d];
		}
		if (!rest.has(name)) { return []; }
		const value = rest.get(name);
		rest.delete(name);
		return value === undefined ? [] : [d.slice(0, colon + 1) + (d[colon + 1] === ' ' ? ' ' : '') + value];
	});
	decls.push(...[...rest].flatMap(([k, v]) => v === undefined ? [] : [`${k}:${v}`]));
	return decls.length ? decls.join(';') + ';' : '';
}

/** before → after에서 바뀐 속성(지운 속성은 undefined). 여러 컴포넌트에 같은 style 수정을 나눠 적용할 때 */
export function styleChanges(before: string | undefined, after: string | undefined): Record<string, string | undefined> {
	const a = parseStyle(before), b = parseStyle(after);
	return Object.fromEntries([...new Set([...a.keys(), ...b.keys()])].filter(k => a.get(k) !== b.get(k)).map(k => [k, b.get(k)]));
}

/** 길이 입력값 정리: 비우면 undefined, 0이 아닌 숫자만 입력하면 px를 붙이고 그 외(auto·%·calc 등)는 유지 */
export function normalizeLength(raw: string): string | undefined {
	const value = raw.trim();
	if (!value) { return undefined; }
	if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(value)) {
		return Number(value) === 0 ? '0' : `${value}px`;
	}
	return value;
}

/** 공백 기준 CSS 값 토큰 분리(괄호·따옴표 내부 공백은 보존) */
function splitCssTokens(raw: string): string[] {
	const value = raw.replace(/\s*!important\s*$/i, '').trim();
	const tokens: string[] = [];
	let depth = 0, quote = '', start = -1;
	for (let i = 0; i < value.length; i++) {
		const c = value[i];
		if (quote) {
			if (c === '\\') { i++; }
			else if (c === quote) { quote = ''; }
		} else if (c === '"' || c === "'") {
			if (start < 0) { start = i; }
			quote = c;
		} else if (c === '(') {
			if (start < 0) { start = i; }
			depth++;
		} else if (c === ')') {
			depth = Math.max(0, depth - 1);
		} else if (/\s/.test(c) && !depth) {
			if (start >= 0) {
				tokens.push(value.slice(start, i));
				start = -1;
			}
		} else if (start < 0) {
			start = i;
		}
	}
	if (start >= 0) { tokens.push(value.slice(start)); }
	return tokens;
}

function expandShorthand(value: string): [string, string, string, string] | undefined {
	const tokens = splitCssTokens(value);
	if (tokens.length === 1) { return [tokens[0], tokens[0], tokens[0], tokens[0]]; }
	if (tokens.length === 2) { return [tokens[0], tokens[1], tokens[0], tokens[1]]; }
	if (tokens.length === 3) { return [tokens[0], tokens[1], tokens[2], tokens[1]]; }
	if (tokens.length === 4) { return [tokens[0], tokens[1], tokens[2], tokens[3]]; }
	return undefined;
}

function compactShorthand(t: string, r: string, b: string, l: string): string {
	if (t === r && r === b && b === l) { return t; }
	if (t === b && r === l) { return `${t} ${r}`; }
	if (r === l) { return `${t} ${r} ${b}`; }
	return `${t} ${r} ${b} ${l}`;
}

/** 인라인 style에서 margin/padding 4방향 값을 선언 순서대로 계산한다 */
export function boxSides(style: string | undefined, kind: 'margin' | 'padding'): BoxSides {
	const out: BoxSides = { top: undefined, right: undefined, bottom: undefined, left: undefined };
	for (const [k, v] of styleEntries(style)) {
		if (k === kind) {
			const expanded = expandShorthand(v);
			if (expanded) {
				[out.top, out.right, out.bottom, out.left] = expanded;
			}
		} else if (k.startsWith(`${kind}-`)) {
			const side = k.slice(kind.length + 1) as BoxSide;
			if (SIDES.includes(side)) { out[side] = v; }
		}
	}
	return out;
}

/** margin/padding 한 방향을 바꾼다. 기존 shorthand가 있으면 축약형을 유지·정리하고, 없으면 개별 속성만 고친다 */
export function setBoxSide(style: string | undefined, kind: 'margin' | 'padding', side: BoxSide, value: string | undefined): string {
	const map = parseStyle(style);
	const shorthand = map.get(kind);
	if (shorthand === undefined || !expandShorthand(shorthand)) {
		return setStyle(style, { [`${kind}-${side}`]: value });
	}
	const next: BoxSides = { ...boxSides(style, kind), [side]: value };
	const clearLonghands: Record<string, string | undefined> = {
		[`${kind}-top`]: undefined,
		[`${kind}-right`]: undefined,
		[`${kind}-bottom`]: undefined,
		[`${kind}-left`]: undefined,
	};
	if (next.top !== undefined && next.right !== undefined && next.bottom !== undefined && next.left !== undefined) {
		return setStyle(style, { [kind]: compactShorthand(next.top, next.right, next.bottom, next.left), ...clearLonghands });
	}
	const updates: Record<string, string | undefined> = { [kind]: undefined, ...clearLonghands };
	for (const s of SIDES) {
		if (next[s] !== undefined) { updates[`${kind}-${s}`] = next[s]; }
	}
	return setStyle(style, updates);
}

/** #rgb·#rrggbb·rgb()/rgba()를 <input type="color">용 #rrggbb로 변환(못 바꾸면 undefined) */
export function toHexColor(raw: string | undefined): string | undefined {
	if (!raw) { return undefined; }
	const value = raw.replace(/\s*!important\s*$/i, '').trim().toLowerCase();
	const hex3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])?$/.exec(value);
	if (hex3) { return `#${hex3[1]}${hex3[1]}${hex3[2]}${hex3[2]}${hex3[3]}${hex3[3]}`; }
	const hex6 = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(value);
	if (hex6) { return `#${hex6[1]}`; }
	const rgb = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(value);
	if (rgb) {
		if (rgb[4] !== undefined && parseFloat(rgb[4]) === 0) { return undefined; }
		const ch = (s: string) => Math.min(255, Number(s)).toString(16).padStart(2, '0');
		return `#${ch(rgb[1])}${ch(rgb[2])}${ch(rgb[3])}`;
	}
	return undefined;
}

/** background-image 등의 url(...)에서 경로만 꺼낸다(없거나 gradient 등은 undefined) */
export function extractCssUrl(raw: string | undefined): string | undefined {
	if (!raw) { return undefined; }
	const value = raw.replace(/\s*!important\s*$/i, '').trim();
	const m = /^url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)"'\s]+))\s*\)$/i.exec(value);
	if (!m) { return undefined; }
	const inner = m[1] ?? m[2] ?? m[3] ?? '';
	return inner.replace(/\\(["'])/g, '$1');
}

/** 이미지 경로나 background-image 입력값을 CSS 값으로 정리한다. 빈 값이면 undefined, none·gradient·url(...)은 유지 */
export function formatCssUrl(raw: string | undefined): string | undefined {
	const value = raw?.trim();
	if (!value) { return undefined; }
	if (/^(?:none|initial|inherit|unset|url\s*\(|(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(|var\s*\()/i.test(value)) {
		return value;
	}
	const needsQuote = /[\s()"'\\]/.test(value);
	return needsQuote ? `url("${value.replace(/["\\]/g, '\\$&')}")` : `url(${value})`;
}
