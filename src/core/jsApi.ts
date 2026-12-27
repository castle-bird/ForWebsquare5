// 공통 JS(config.xml engine module)·WebSquare API 목록 추출, JSDoc 파싱, 검색·묶음 규칙
import { parse, type Comment, type Options as AcornOptions } from 'acorn';
import { parse as parseLoose } from 'acorn-loose';
import { decodeHTML } from 'entities';
import type { ScriptApi } from './protocol';

export type JsApiSource = 'common' | 'ws';
export type JsApiGroupMode = 'scope' | 'file';

interface JsApiParam {
	name: string;
	type?: string;
	required?: string;
	description?: string;
}

interface JsApiReturn {
	type?: string;
	description?: string;
}

/** 0부터 시작하는 줄·글자 위치(openModule 메시지와 같은 기준) */
interface JsApiLocation {
	path: string;
	line: number;
	ch: number;
	endLine: number;
	endCh: number;
}

export interface JsApiItem {
	id: string;
	source: JsApiSource;
	/** 소속 스코프(예: `com.util`, `$p`). 전역 함수는 빈 글자 */
	scope: string;
	name: string;
	/** 괄호 안 파라미터 글자(기본값 포함, 예: `val, trim = false`) */
	params: string;
	/** 호출할 때 넘길 인자 이름(기본값·`...` 제외, 예: `['val', 'trim']`) */
	args: string[];
	/** 복사·삽입에 쓰는 호출 글자(예: `com.util.isEmpty(val, trim)`) */
	callText: string;
	description?: string;
	paramDocs: JsApiParam[];
	returns: JsApiReturn[];
	examples: string[];
	meta: { tag: string; text: string }[];
	location?: JsApiLocation;
}

export interface JsApiGroup {
	key: string;
	label: string;
	/** 보조 표시: 스코프 묶음은 정의 파일 이름, 파일 묶음은 폴더 경로 */
	hint?: string;
	/** hint 전체(툴팁) */
	title?: string;
	/** 스코프 묶음의 맨 앞 이름(`com`·`lib`·`$p`, 전역 함수는 `(전역)`). 목록은 이 단위로 모아 제목을 단다 */
	section?: string;
	items: JsApiItem[];
}

interface JsNode { type: string; start: number; end: number; [key: string]: unknown }

const JS_OPTIONS: AcornOptions = {
	ecmaVersion: 'latest',
	sourceType: 'script',
	allowReturnOutsideFunction: true,
	allowAwaitOutsideFunction: true,
	allowHashBang: true,
};
const DUMMY_ID = '✖';
const VALID_PATH = /^[\w$]+(\.[\w$]+)*$/;
const GLOBAL_PREFIX = /^(?:window|globalThis|self)\./;
const HIDDEN_TAGS = new Set(['memberOf', 'memberof', 'function', 'method', 'name']);
const MAX_OBJECT_DEPTH = 6;
const MAX_IIFE_DEPTH = 2;
/** WebSquare 엔진 내장 경로(`_websquare_`, `websquare/externalJS`) 또는 축소 번들(`*.min.js`)은 공통 JS API 대상에서 제외 */
const EXTERNAL_MODULE = /(?:^|\/)(?:websquare\/)?_websquare_\/|(?:^|\/)websquare\/externalJS\/|^externalJS\/|\.min\.js(?:$|[?#])/i;

export const isExternalJsModule = (filePath: string) => EXTERNAL_MODULE.test(filePath.replace(/\\/g, '/').trim());

const docText = (text: string) => decodeHTML(text
	.replace(/<br\s*\/?>[ \t]*\n?/gi, '\n')
	.replace(/<\/?(?:p|div)\b[^>]*>/gi, '\n')
	.replace(/<\/?[a-zA-Z][^>]*>/g, '')
	.replace(/&nbsp;/g, ' '))
	.split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();

/** JSDoc 원문(시작 /**·끝 * / 제외, 줄 앞 * 정리 후)을 구조화한다 */
export function parseJsDoc(raw: string): Pick<JsApiItem, 'description' | 'paramDocs' | 'returns' | 'examples' | 'meta'> {
	const cleaned = raw.split(/\r\n?|\n/).map(l => l.replace(/^\s*\*? ?/, '')).join('\n').trim();
	if (!cleaned) {
		return { paramDocs: [], returns: [], examples: [], meta: [] };
	}
	const blocks = cleaned.split(/\n(?=\s*@\w)/);
	const rawDesc = blocks[0].trimStart().startsWith('@') ? '' : blocks.shift()!.trim();
	const description = rawDesc ? docText(rawDesc) || undefined : undefined;
	const tags = blocks.map(b => /^\s*@(\w+)\s*([\s\S]*)$/.exec(b)).filter((m): m is RegExpExecArray => !!m)
		.map(([, tag, body]) => ({ tag, body: body.replace(/\s+$/, '') }));

	const paramDocs: JsApiParam[] = [];
	for (const t of tags) {
		if (t.tag !== 'param') { continue; }
		const m = /^(?:\{([^}]*)\}\s*)?([\s\S]*)$/.exec(t.body);
		if (!m) { continue; }
		const named = /^(\S*)\s*([\s\S]*)$/.exec(m[2]);
		const rawName = named?.[1] ?? '';
		const optional = rawName.startsWith('[') && rawName.endsWith(']');
		const name = rawName.replace(/^\[|\]$/g, '');
		const type = m[1]?.trim() || undefined;
		const desc = docText(named?.[2] ?? '').replace(/^-\s*/, '') || undefined;
		if (name || type || desc) {
			paramDocs.push({ name: name || 'param', ...type && { type }, ...optional && { required: '선택' }, ...desc && { description: desc } });
		}
	}

	const returns: JsApiReturn[] = [];
	for (const t of tags) {
		if (!/^returns?$/.test(t.tag)) { continue; }
		const m = /^(?:\{([^}]*)\}\s*)?([\s\S]*)$/.exec(t.body);
		if (!m) { continue; }
		const bare = !m[1] ? /^([A-Z][\w.$<>[\]|]*)\s+([\s\S]*)$/.exec(m[2]) : null;
		const type = (m[1] ?? bare?.[1])?.trim() || undefined;
		const desc = docText(bare ? bare[2] : m[2]).replace(/^-\s*/, '') || undefined;
		if (type || desc) {
			returns.push({ ...type && { type }, ...desc && { description: desc } });
		}
	}

	const examples = tags.filter(t => t.tag === 'example')
		.map(t => t.body.replace(/^\n+|\s+$/g, ''))
		.filter(Boolean);

	const meta = tags
		.filter(t => !['param', 'return', 'returns', 'example'].includes(t.tag) && !HIDDEN_TAGS.has(t.tag))
		.map(t => ({ tag: t.tag, text: docText(t.body) }))
		.filter(m => m.text);

	return { ...description && { description }, paramDocs, returns, examples, meta };
}

/** 줄 시작 offset 표를 한 번 만들어 0부터 시작하는 줄·글자 위치를 이진 탐색으로 구한다 */
function lineLocator(text: string): (offset: number) => { line: number; ch: number } {
	const starts = [0];
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code === 10) {
			starts.push(i + 1);
		} else if (code === 13) {
			if (text.charCodeAt(i + 1) === 10) { i++; }
			starts.push(i + 1);
		}
	}
	return offset => {
		let lo = 0, hi = starts.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (starts[mid] <= offset) { lo = mid; } else { hi = mid - 1; }
		}
		return { line: lo, ch: offset - starts[lo] };
	};
}

/** nodeStart 바로 앞에 공백만 두고 붙은 JSDoc(`/** ... * /`) 원문 */
function docBefore(text: string, docs: Comment[], nodeStart: number): string | undefined {
	let lo = 0, hi = docs.length - 1, found = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (docs[mid].end <= nodeStart) { found = mid; lo = mid + 1; } else { hi = mid - 1; }
	}
	if (found < 0) { return undefined; }
	const comment = docs[found];
	return /^\s*$/.test(text.slice(comment.end, nodeStart)) ? comment.value.slice(1) : undefined;
}

const isFunctionNode = (n?: JsNode | null): n is JsNode =>
	!!n && (n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression' || n.type === 'FunctionDeclaration');

function paramsText(text: string, fn: JsNode): string {
	const list = fn.params as JsNode[] | undefined;
	if (!list?.length) { return ''; }
	return list
		.map(p => text.slice(p.start, p.end).replace(/\s+/g, ' ').trim())
		.filter(p => p && p !== DUMMY_ID)
		.join(', ');
}

/** 호출문에 넣을 인자 이름: `a = 1`은 `a`, `...rest`는 `rest`, 구조 분해는 원문 그대로 */
function paramArgs(text: string, fn: JsNode): string[] {
	return ((fn.params as JsNode[] | undefined) ?? []).map(p => {
		const n = p.type === 'AssignmentPattern' ? p.left as JsNode : p.type === 'RestElement' ? p.argument as JsNode : p;
		return n.type === 'Identifier' ? String(n.name) : text.slice(n.start, n.end).replace(/\s+/g, ' ').trim();
	}).filter(a => a && a !== DUMMY_ID);
}

/** `a.b.c` 형태의 비계산 MemberExpression 또는 Identifier를 점 경로와 끝 이름 범위로 푼다 */
function memberPath(node: JsNode): { path: string; leaf: { start: number; end: number } } | undefined {
	if (node.type === 'Identifier') {
		const name = node.name as string;
		return name && name !== DUMMY_ID ? { path: name, leaf: { start: node.start, end: node.end } } : undefined;
	}
	if (node.type === 'MemberExpression' && !node.computed) {
		const prop = node.property as JsNode | undefined;
		if (prop?.type !== 'Identifier' || !prop.name || prop.name === DUMMY_ID) { return undefined; }
		const obj = memberPath(node.object as JsNode);
		return obj ? { path: `${obj.path}.${prop.name as string}`, leaf: { start: prop.start, end: prop.end } } : undefined;
	}
	return undefined;
}

/** IIFE(`(function(){ ... })()`, `!function(){ ... }()`, `(function(){ ... }).call(this)`)의 본문 문장 목록 */
function iifeBody(expr: JsNode): JsNode[] | undefined {
	const target = expr.type === 'UnaryExpression' ? expr.argument as JsNode | undefined : expr;
	if (target?.type !== 'CallExpression') { return undefined; }
	let callee = target.callee as JsNode | undefined;
	if (callee?.type === 'MemberExpression' && !callee.computed
		&& (callee.property as JsNode | undefined)?.type === 'Identifier'
		&& /^(call|apply)$/.test(String((callee.property as JsNode).name))) {
		callee = callee.object as JsNode | undefined;
	}
	if (!callee || (callee.type !== 'FunctionExpression' && callee.type !== 'ArrowFunctionExpression')) {
		return undefined;
	}
	const body = callee.body as JsNode | undefined;
	return body?.type === 'BlockStatement' ? body.body as JsNode[] : undefined;
}

function propertyKey(prop: JsNode): { name: string; start: number; end: number } | undefined {
	if (prop.computed) { return undefined; }
	const key = prop.key as JsNode | undefined;
	if (!key) { return undefined; }
	if (key.type === 'Identifier' && typeof key.name === 'string' && key.name && key.name !== DUMMY_ID) {
		return { name: key.name, start: key.start, end: key.end };
	}
	if (key.type === 'Literal' && typeof key.value === 'string' && /^[\w$]+$/.test(key.value)) {
		return { name: key.value, start: key.start, end: key.end };
	}
	return undefined;
}

const moduleApiCache = new WeakMap<object, JsApiItem[]>();

/** 공통 JS 파일 하나에서 스코프·메서드·속성·JSDoc·정의 위치를 추출한다 */
function extractSingleModule(file: { path: string; text: string }): JsApiItem[] {
	const cached = moduleApiCache.get(file);
	if (cached) { return cached; }
	const { path: filePath, text } = file;
	const comments: Comment[] = [];
	let ast: JsNode;
	try {
		ast = parse(text, { ...JS_OPTIONS, onComment: comments }) as unknown as JsNode;
	} catch {
		comments.length = 0;
		ast = parseLoose(text, { ...JS_OPTIONS, onComment: comments }) as unknown as JsNode;
	}
	const docs = comments.filter(c => c.type === 'Block' && c.value.startsWith('*'));
	const locate = lineLocator(text);
	const byKey = new Map<string, JsApiItem>();

	const emit = (scope: string, name: string, fn: JsNode, rawDoc: string | undefined, span: { start: number; end: number }) => {
		if (!name || name === DUMMY_ID || !/^[\w$]+$/.test(name)) { return; }
		const start = locate(span.start), end = locate(span.end);
		const full = scope ? `${scope}.${name}` : name;
		const parsed = rawDoc ? parseJsDoc(rawDoc) : { paramDocs: [], returns: [], examples: [], meta: [] };
		const args = paramArgs(text, fn);
		const item: JsApiItem = {
			id: `common:${filePath}:${scope}:${name}`,
			source: 'common',
			scope,
			name,
			params: paramsText(text, fn),
			args,
			callText: `${full}(${args.join(', ')})`,
			...parsed,
			location: { path: filePath, line: start.line, ch: start.ch, endLine: end.line, endCh: end.ch },
		};
		const prev = byKey.get(item.id);
		// 같은 이름 함수가 여럿이면 뒤 정의로 갱신(문서가 앞에만 있으면 유지)
		byKey.set(item.id, prev && !rawDoc && prev.description ? { ...item, description: prev.description, paramDocs: prev.paramDocs, returns: prev.returns, examples: prev.examples, meta: prev.meta } : item);
	};

	const visitObject = (owner: string, obj: JsNode, depth: number) => {
		if (depth > MAX_OBJECT_DEPTH) { return; }
		for (const prop of (obj.properties as JsNode[] | undefined) ?? []) {
			if (prop.type !== 'Property') { continue; }
			const key = propertyKey(prop);
			if (!key) { continue; }
			const val = prop.value as JsNode | undefined;
			const rawDoc = docBefore(text, docs, prop.start);
			if (val?.type === 'ObjectExpression') {
				if (((val.properties as JsNode[] | undefined)?.length ?? 0) > 0) {
					visitObject(`${owner}.${key.name}`, val, depth + 1);
				}
			} else if (isFunctionNode(val)) {
				emit(owner, key.name, val, rawDoc, key);
			}
		}
	};

	const visitStatements = (stmts: JsNode[], iifeDepth: number, locals?: ReadonlySet<string>) => {
		// IIFE 안의 function·var·let·const 선언은 지역 기호라 전역 API가 아니다(같은 IIFE 안 대입에서도 제외)
		const scopeLocals = iifeDepth > 0 ? new Set(locals) : undefined;
		if (scopeLocals) {
			for (const st of stmts) {
				if (st.type === 'FunctionDeclaration') {
					const id = st.id as JsNode | undefined;
					if (id?.type === 'Identifier' && typeof id.name === 'string') { scopeLocals.add(id.name); }
				} else if (st.type === 'VariableDeclaration') {
					for (const decl of (st.declarations as JsNode[] | undefined) ?? []) {
						const id = decl.id as JsNode | undefined;
						if (id?.type === 'Identifier' && typeof id.name === 'string') { scopeLocals.add(id.name); }
					}
				}
			}
		}
		for (const st of stmts) {
			if (st.type === 'FunctionDeclaration') {
				if (iifeDepth === 0) {
					const id = st.id as JsNode | undefined;
					if (id?.type === 'Identifier' && typeof id.name === 'string') {
						emit('', id.name, st, docBefore(text, docs, st.start), id);
					}
				}
				continue;
			}
			if (st.type === 'VariableDeclaration') {
				if (iifeDepth === 0) {
					const decls = (st.declarations as JsNode[] | undefined) ?? [];
					const stDoc = docBefore(text, docs, st.start);
					decls.forEach((decl, idx) => {
						const id = decl.id as JsNode | undefined, init = decl.init as JsNode | undefined;
						if (id?.type !== 'Identifier' || typeof id.name !== 'string' || !init) { return; }
						const rawDoc = docBefore(text, docs, decl.start) ?? (idx === 0 ? stDoc : undefined);
						if (init.type === 'ObjectExpression') {
							if (((init.properties as JsNode[] | undefined)?.length ?? 0) > 0) { visitObject(id.name, init, 1); }
						} else if (isFunctionNode(init)) {
							emit('', id.name, init, rawDoc, id);
						}
					});
				}
				continue;
			}
			if (st.type === 'ExpressionStatement') {
				const expr = st.expression as JsNode | undefined;
				if (!expr) { continue; }
				if (expr.type === 'AssignmentExpression' && expr.operator === '=') {
					const left = memberPath(expr.left as JsNode);
					const right = expr.right as JsNode | undefined;
					const explicitGlobal = !!left && GLOBAL_PREFIX.test(left.path);
					const full = left?.path.replace(GLOBAL_PREFIX, '');
					if (!left || !full || !VALID_PATH.test(full) || !right) { continue; }
					if (scopeLocals && !explicitGlobal && (!full.includes('.') || scopeLocals.has(full.split('.')[0]))) { continue; }
					const rawDoc = docBefore(text, docs, st.start);
					if (right.type === 'ObjectExpression') {
						if (((right.properties as JsNode[] | undefined)?.length ?? 0) > 0) { visitObject(full, right, 1); }
					} else if (isFunctionNode(right)) {
						const dot = full.lastIndexOf('.');
						const owner = dot < 0 ? '' : full.slice(0, dot);
						const label = dot < 0 ? full : full.slice(dot + 1);
						emit(owner, label, right, rawDoc, left.leaf);
					}
					continue;
				}
				if (iifeDepth < MAX_IIFE_DEPTH) {
					const inner = iifeBody(expr);
					if (inner) { visitStatements(inner, iifeDepth + 1, scopeLocals); }
				}
			}
		}
	};

	visitStatements((ast.body as JsNode[] | undefined) ?? [], 0);
	const items = [...byKey.values()];
	moduleApiCache.set(file, items);
	return items;
}

/** `config.xml` 공통 JS 파일 목록 전체에서 API 항목을 추출한다 */
export function extractModuleApis(files: { path: string; text: string }[] | undefined): JsApiItem[] {
	if (!files?.length) { return []; }
	return files.filter(f => !isExternalJsModule(f.path)).flatMap(extractSingleModule);
}

const scopeRank = (scope: string) => scope === '$p' ? 0 : scope.startsWith('WebSquare.uiplugin.') ? 2 : 1;

/** WebSquare 설치본 API 문서(`ScriptApi`)를 같은 목록 형식으로 변환한다 */
export function extractScriptApis(api: ScriptApi | undefined): JsApiItem[] {
	if (!api) { return []; }
	const owners = Object.keys(api).sort((a, b) => scopeRank(a) - scopeRank(b) || a.localeCompare(b));
	const items: JsApiItem[] = [];
	for (const owner of owners) {
		const isPlugin = owner.startsWith('WebSquare.uiplugin.');
		for (const method of api[owner] ?? []) {
			const sigParams = (/\(([^)]*)\)/.exec(method.signature)?.[1] ?? '').replace(/\s+/g, ' ').trim();
			const params = sigParams || (method.params?.map(p => p.name).filter(Boolean).join(', ') ?? '');
			const args = params.split(',').map(a => a.trim().replace(/^\[|\]$/g, '').replace(/^\.{3}/, '').replace(/\s*=[\s\S]*$/, '').trim()).filter(Boolean);
			const callText = `${isPlugin ? '' : `${owner}.`}${method.name}(${args.join(', ')})`;
			items.push({
				id: `ws:${owner}:${method.name}`,
				source: 'ws',
				scope: owner,
				name: method.name,
				params,
				args,
				callText,
				...method.description && { description: method.description },
				paramDocs: (method.params ?? []).map(p => ({
					name: p.name,
					...p.type && { type: p.type },
					...p.required && { required: p.required },
					...p.description && { description: p.description },
				})),
				returns: (method.returns ?? []).map(r => ({ ...r.type && { type: r.type }, ...r.description && { description: r.description } })),
				examples: method.sample ? [method.sample] : [],
				meta: [],
			});
		}
	}
	return items;
}

/** 즐겨찾기 키: 종류와 전체 이름이라 정의 파일을 옮겨도 유지된다(예: `common:com.util.isEmpty`, `ws:$p.getComponentById`) */
export const jsApiFavoriteKey = (item: JsApiItem) => `${item.source}:${item.scope ? `${item.scope}.` : ''}${item.name}`;

/** 검색 낱말: 공백으로 나눈 소문자 */
export const searchTerms = (query: string) => query.trim().toLowerCase().split(/\s+/).filter(Boolean);

/**
 * 공백으로 나눈 모든 낱말이 전체 이름(`스코프.이름`)·파라미터·설명·파라미터/반환 문서·파일 경로에 포함되는 항목만 남긴다.
 * 낱말이 모두 전체 이름에 있는 항목을 앞에 둔다(그 안의 순서는 유지)
 */
export function filterJsApi(items: JsApiItem[], query: string): JsApiItem[] {
	const terms = searchTerms(query);
	if (!terms.length) { return items; }
	const byName: JsApiItem[] = [], byDoc: JsApiItem[] = [];
	for (const it of items) {
		const full = (it.scope ? `${it.scope}.${it.name}` : it.name).toLowerCase();
		const hay = [
			full, it.params, it.description ?? '', it.location?.path ?? '',
			...it.paramDocs.flatMap(p => [p.name, p.type ?? '', p.description ?? '']),
			...it.returns.flatMap(r => [r.type ?? '', r.description ?? '']),
		].join(' ').toLowerCase();
		if (terms.every(t => hay.includes(t))) {
			(terms.every(t => full.includes(t)) ? byName : byDoc).push(it);
		}
	}
	return [...byName, ...byDoc];
}

/** 목록 둘째 줄. tag는 출처(파라미터 이름·`return`·`파일`), 설명이면 없음 */
export interface JsApiLine {
	tag?: string;
	text: string;
}

/**
 * 목록 둘째 줄: 평소에는 설명 첫 줄. 검색 낱말 중 줄에 보이는 글자(스코프·이름·파라미터·설명 첫 줄)에 없는 것이 있으면
 * 그 낱말을 가장 많이 담은 설명 줄·파라미터·반환·파일 경로를 보여 줘 왜 찾았는지 알 수 있게 한다
 */
export function jsApiLine(item: JsApiItem, terms: string[]): JsApiLine | undefined {
	const lines = item.description?.split('\n').map(l => l.trim()).filter(Boolean) ?? [];
	const summary = lines[0] ? { text: lines[0] } : undefined;
	const visible = `${item.scope} ${item.name} ${item.params} ${lines[0] ?? ''}`.toLowerCase();
	const missing = terms.filter(t => !visible.includes(t));
	if (!missing.length) { return summary; }
	const flat = (parts: (string | undefined)[]) => parts.filter(Boolean).join(' — ').replace(/\s*\n\s*/g, ' ');
	const candidates: JsApiLine[] = [
		...lines.slice(1).map(text => ({ text })),
		...item.paramDocs.map(p => ({ tag: p.name, text: flat([p.type, p.description]) })),
		...item.returns.map(r => ({ tag: 'return', text: flat([r.type, r.description]) })),
		...item.location ? [{ tag: '파일', text: item.location.path }] : [],
	];
	let best: JsApiLine | undefined, bestScore = 0;
	for (const c of candidates) {
		const hay = `${c.tag ?? ''} ${c.text}`.toLowerCase();
		const score = missing.filter(t => hay.includes(t)).length;
		if (score > bestScore) { best = c; bestScore = score; }
	}
	if (!best) { return summary; }
	// 맞은 글자가 뒤에 있으면 앞을 줄여 말줄임(…)에 가려지지 않게 한다
	const lower = best.text.toLowerCase();
	const hits = missing.map(t => lower.indexOf(t)).filter(i => i >= 0);
	const at = hits.length ? Math.min(...hits) : -1;
	return at > 24 ? { ...best, text: `…${best.text.slice(at - 12)}` } : best;
}

/** Script 삽입용 CodeMirror 스니펫: 인자마다 Tab으로 옮겨 다니는 자리, 마지막 Tab은 `)` 뒤. 인자가 없으면 undefined */
export function callSnippet(item: JsApiItem): string | undefined {
	if (!item.args.length) { return undefined; }
	const esc = (s: string) => s.replace(/[{}]/g, '\\$&');
	const callee = item.callText.slice(0, item.callText.indexOf('('));
	return `${esc(callee)}(${item.args.map(a => `\${${esc(a)}}`).join(', ')})\${}`;
}

const fileName = (p?: string) => p ? p.split(/[\\/]/).at(-1) ?? p : undefined;
const dirName = (p: string) => p.slice(0, Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))) || undefined;

/** 스코프별 또는 파일별로 항목을 묶는다. 스코프 묶음은 맨 앞 이름(section)이 같은 것끼리 모은다(처음 나온 순서 유지) */
export function groupJsApi(items: JsApiItem[], mode: JsApiGroupMode): JsApiGroup[] {
	const map = new Map<string, JsApiItem[]>();
	for (const it of items) {
		const key = mode === 'file' ? it.location?.path ?? 'WebSquare API' : it.scope || '(전역)';
		const list = map.get(key);
		if (list) { list.push(it); } else { map.set(key, [it]); }
	}
	const groups: JsApiGroup[] = [...map.entries()].map(([key, list]) => {
		if (mode === 'file') {
			const dir = list[0].location && dirName(key);
			return { key, label: fileName(key) ?? key, ...dir && { hint: dir, title: key }, items: list };
		}
		const paths = [...new Set(list.map(i => i.location?.path).filter((f): f is string => !!f))];
		const hint = paths.length === 1 ? fileName(paths[0]) : paths.length > 1 ? `${paths.length}개 파일` : undefined;
		return { key, label: key, section: key.split('.')[0], ...hint && { hint, title: paths.join('\n') }, items: list };
	});
	if (mode === 'file') { return groups; }
	const order = [...new Set(groups.map(g => g.section))];
	return groups.sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section));
}
