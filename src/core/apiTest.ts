// API 탭(API 테스트)의 공통 규칙: 요청 모양·{{변수}} 치환·쿠키 저장소·Submission 초안·DataMap/DataList 본문 생성·cURL 가져오기.
// 실제 전송은 확장 호스트(vscode/apiTest.ts), 화면은 webview/ui/testPane.tsx. 여기는 VS Code·Node·웹뷰에 의존하지 않는다
import { modelParts } from './data';
import { parseDataRef } from './submission';
import { isWs, kid, kids, VALID_ID, type XmlNode } from './xmlModel';
import { getPublicSuffix } from 'tldts';
import { applyEdits, format, modify } from 'jsonc-parser';

export const API_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
export const BODY_MODES = ['none', 'json', 'xml', 'form', 'raw'] as const;
export type BodyMode = typeof BODY_MODES[number];
/** 응답 본문은 이 크기(바이트)까지만 웹뷰로 보낸다 */
/** 화면에 보여 줄 응답 본문 한도. 넘으면 앞부분만 보여 주고 전체는 임시 파일(ApiResponse.fullFile)로 */
export const MAX_BODY_BYTES = 20 * 1024 * 1024;

export interface KeyValue { key: string; value: string; enabled: boolean }
/** 화면에서 쓰는 요청. URL·헤더·본문에 {{변수}}가 남아 있고 보낼 때 푼다. cookie: 직접 넣은 Cookie(있으면 Cookie Jar 대신) */
export interface ApiRequest { method: string; url: string; headers: KeyValue[]; bodyMode: BodyMode; body: string; form: KeyValue[]; cookie: string; insecure?: boolean }
export interface SavedRequest extends ApiRequest { id: string; name: string }
/** secret: 값은 VS Code 보안 저장소(SecretStorage)에만 둔다 */
interface ApiVariable { key: string; value: string; secret?: boolean }
/** 환경: {{변수}} 값과 모든 요청에 붙는 공통 헤더 */
export interface ApiEnvironment { name: string; variables: ApiVariable[]; headers: KeyValue[] }
/** 작업 공간 공통 설정(환경 변수·공통 헤더·대기 시간) */
export interface ApiConfig { environments: ApiEnvironment[]; active: string; timeoutMs: number }
/** expires: 만료 시각(ms). 없으면 세션 쿠키. hostOnly: Domain 속성 없이 받아 그 호스트에만 보냄 */
export interface ApiCookie { name: string; value: string; domain: string; path: string; hostOnly: boolean; secure: boolean; httpOnly: boolean; expires?: number }
/** size: 받은 본문 바이트(압축 해제 후). truncated: MAX_BODY_BYTES를 넘어 앞부분만. fullFile: 그때 전체 본문을 받아 둔 임시 파일. binary: 글자가 아닌 본문이라 body가 비어 있음 */
export interface ApiResponse {
	status: number; statusText: string; url: string; headers: [string, string][]; setCookies: { header: string; url: string }[];
	body: string; size: number; truncated: boolean; fullFile?: string; binary: boolean; timeMs: number; redirects: number;
}
/** 변수를 풀어 보낼 준비를 마친 요청. missing: 값이 없는 변수 이름 */
export interface ResolvedRequest { method: string; url: string; headers: [string, string][]; body?: string; cookie?: string; missing: string[] }

export const emptyRequest = (): ApiRequest => ({ method: 'GET', url: '{{baseUrl}}/', headers: [], bodyMode: 'none', body: '', form: [], cookie: '' });

const defaultConfig = (): ApiConfig => ({
	environments: [
		{ name: 'local', variables: [{ key: 'baseUrl', value: 'http://localhost:8080' }], headers: [] },
		{ name: 'dev', variables: [{ key: 'baseUrl', value: '' }], headers: [] },
	],
	active: 'local', timeoutMs: 30000,
});

// ---- 저장 값 읽기(사람이 고치거나 옛 모양일 수 있다) ----

const str = (v: unknown) => typeof v === 'string' ? v : '';
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' ? v as Record<string, unknown> : {};
const readKv = (v: unknown): KeyValue[] => list(v).map(obj).map(r => ({ key: str(r.key), value: str(r.value), enabled: r.enabled !== false }));

export function readRequest(v: unknown): ApiRequest {
	const r = obj(v);
	const mode = BODY_MODES.find(m => m === r.bodyMode) ?? 'none';
	return {
		method: str(r.method).toUpperCase() || 'GET', url: str(r.url), headers: readKv(r.headers), bodyMode: mode, body: str(r.body), form: readKv(r.form), cookie: str(r.cookie),
		...typeof r.insecure === 'boolean' && { insecure: r.insecure },
	};
}

export const readRequests = (v: unknown): SavedRequest[] => list(v).map(obj).filter(r => typeof r.id === 'string' && r.id)
	.map(r => ({ ...readRequest(r), id: r.id as string, name: str(r.name) || '요청' }));

export function readConfig(v: unknown): ApiConfig {
	const c = obj(v), fallback = defaultConfig();
	const environments = list(c.environments).map(obj).filter(e => str(e.name)).map(e => ({
		name: str(e.name),
		variables: list(e.variables).map(obj).filter(x => str(x.key)).map(x => ({ key: str(x.key), value: str(x.value), ...x.secret === true && { secret: true } })),
		headers: readKv(e.headers),
	}));
	const envs = environments.length ? environments : fallback.environments;
	const timeout = typeof c.timeoutMs === 'number' && c.timeoutMs >= 1000 ? Math.min(Math.round(c.timeoutMs), 600000) : fallback.timeoutMs;
	return {
		environments: envs, active: envs.some(e => e.name === c.active) ? c.active as string : envs[0].name,
		timeoutMs: timeout,
	};
}

export const readCookies = (v: unknown): ApiCookie[] => list(v).map(obj).flatMap(c => {
	const name = str(c.name), value = str(c.value), domain = cookieDomain(str(c.domain));
	if (!domain || !validCookie(name, value) || (c.hostOnly === false && publicSuffix(domain))) { return []; }
	return [{
		name, value, domain, path: str(c.path).startsWith('/') ? str(c.path) : '/',
		hostOnly: c.hostOnly !== false, secure: c.secure === true, httpOnly: c.httpOnly === true,
		...typeof c.expires === 'number' && Number.isFinite(c.expires) && { expires: c.expires },
	}];
});

export const activeEnv = (config: ApiConfig | undefined) => config?.environments.find(e => e.name === config.active);

// ---- {{변수}} ----

const VAR = /\{\{\s*([\w.$-]+)\s*\}\}/g;

/** {{name}}을 값으로. 없는 변수는 그대로 두고 missing에 넣는다. 값이 `/`로 끝나고 바로 뒤가 `/`이면 하나만 */
export function substitute(text: string, vars: ReadonlyMap<string, string>, missing?: Set<string>, encode?: (value: string) => string): string {
	return text.replace(VAR, (match: string, name: string, offset: number) => {
		const value = vars.get(name);
		if (value === undefined) {
			missing?.add(name);
			return match;
		}
		if (encode) { return encode(value); }
		return value.endsWith('/') && text[offset + match.length] === '/' ? value.slice(0, -1) : value;
	});
}

const envVars = (env: ApiEnvironment | undefined) => new Map((env?.variables ?? []).filter(v => v.key).map(v => [v.key, v.value]));

const CONTENT_TYPES: Partial<Record<BodyMode, string>> = { json: 'application/json', xml: 'application/xml', form: 'application/x-www-form-urlencoded', raw: 'text/plain' };

/**
 * 본문 형식을 바꾸면 Headers의 Content-Type도 맞춘다: 있으면 형식만 바꾸고(charset 등 뒤 매개변수는 유지), 없으면 추가, 없음이면 지운다.
 * Raw는 사용자가 정한 형식(text/html 등)을 그대로 둔다
 */
export function withBodyMode(req: ApiRequest, bodyMode: BodyMode): Pick<ApiRequest, 'bodyMode' | 'headers'> {
	const type = CONTENT_TYPES[bodyMode];
	const at = req.headers.findIndex(h => h.key.trim().toLowerCase() === 'content-type');
	if (!type) { return { bodyMode, headers: req.headers.filter((_, i) => i !== at) }; }
	if (at < 0) { return { bodyMode, headers: [...req.headers, { key: 'Content-Type', value: type, enabled: true }] }; }
	if (bodyMode === 'raw') { return { bodyMode, headers: req.headers }; }
	const params = req.headers[at].value.replace(/^[^;]*/, '');
	return { bodyMode, headers: req.headers.map((h, i) => i === at ? { ...h, value: type + params, enabled: true } : h) };
}

/** {{변수}}는 그대로 두고 나머지만 URL 인코딩 */
const encodeKeep = (text: string) => text.split(/(\{\{[^}]*\}\})/).map((part, i) => i % 2 ? part : encodeURIComponent(part)).join('');

const formText = (form: KeyValue[], encode: (s: string) => string) =>
	form.filter(f => f.enabled && f.key).map(f => `${encode(f.key)}=${encode(f.value)}`).join('&');

/** 환경 변수·공통 헤더를 넣어 보낼 요청으로. 같은 이름 헤더는 요청 쪽이 이긴다(대소문자 무시) */
export function resolveRequest(req: ApiRequest, env: ApiEnvironment | undefined): ResolvedRequest {
	const vars = envVars(env), missing = new Set<string>();
	const sub = (text: string) => substitute(text, vars, missing);
	const headers = new Map<string, [string, string]>();
	for (const h of [...env?.headers ?? [], ...req.headers]) {
		if (!h.enabled || !h.key.trim()) { continue; }
		const key = sub(h.key.trim());
		if (key) { headers.set(key.toLowerCase(), [key, h.value]); }
	}
	for (const header of headers.values()) { header[1] = sub(header[1]); }
	const body = req.bodyMode === 'none' ? undefined
		: req.bodyMode === 'form' ? formText(req.form, s => encodeURIComponent(sub(s))) : sub(req.body);
	const type = CONTENT_TYPES[req.bodyMode];
	if (body !== undefined && type && !headers.has('content-type')) { headers.set('content-type', ['Content-Type', type]); }
	const [address, query, hash] = urlParts(req.url.trim());
	let url = sub(address) + (query === undefined ? '' : '?' + substitute(query, vars, missing, encodeURIComponent)) + hash;
	if (/^(?:localhost|[\w.-]+\.[\w.-]+):\d+(?:[/?#]|$)/i.test(url)) { url = `http://${url}`; }
	if (url.startsWith('//')) { url = 'http:' + url; }
	if (url && !url.startsWith('/') && !/^[a-z][\w+.-]*:/i.test(url)) { url = `http://${url}`; }
	const cookie = req.cookie.trim()
		? sub(req.cookie.trim()).replace(/^\s*cookie\s*:/i, '').split(/[\r\n;]+/).map(s => s.trim()).filter(Boolean).join('; ') || undefined
		: undefined;
	return { method: (req.method.trim() || 'GET').toUpperCase(), url, headers: [...headers.values()], body, cookie, missing: [...missing].sort() };
}

// ---- Params(URL 쿼리와 같은 것) ----

const decode = (s: string) => {
	try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; }
};

function urlParts(url: string): [address: string, query: string | undefined, hash: string] {
	const hashAt = url.indexOf('#');
	const beforeHash = hashAt < 0 ? url : url.slice(0, hashAt);
	const q = beforeHash.indexOf('?');
	return [q < 0 ? beforeHash : beforeHash.slice(0, q), q < 0 ? undefined : beforeHash.slice(q + 1), hashAt < 0 ? '' : url.slice(hashAt)];
}

interface QueryParam extends KeyValue { raw?: string }

function queryPair(part: string): [string, string] {
	const eq = part.indexOf('=');
	return [decode(eq < 0 ? part : part.slice(0, eq)), eq < 0 ? '' : decode(part.slice(eq + 1))];
}

/** URL 쿼리 → 행. `?`만 있으면 빈 행 하나(행을 막 추가한 상태) */
export function queryParams(url: string): QueryParam[] {
	const [, query] = urlParts(url);
	return query?.split('&').map(raw => {
		const [key, value] = queryPair(raw);
		return { key, value, raw, enabled: true };
	}) ?? [];
}

/** 행 → URL 쿼리(queryParams와 왕복). 행이 없으면 `?`도 뺀다 */
export function withParams(url: string, params: QueryParam[]): string {
	const [base, , hash] = urlParts(url);
	const query = params.map(p => {
		if (p.raw !== undefined) {
			const [key, value] = queryPair(p.raw);
			if (p.key === key && p.value === value) { return p.raw; }
		}
		return p.value ? `${encodeKeep(p.key)}=${encodeKeep(p.value)}` : encodeKeep(p.key);
	}).join('&');
	return params.length ? `${base}?${query}${hash}` : base + hash;
}

// ---- 쿠키 저장소 ----

const isIp = (host: string) => /^[\d.]+$/.test(host) || host.includes(':');
const domainMatch = (host: string, domain: string) => host === domain || (!isIp(host) && host.endsWith(`.${domain}`));
const publicSuffix = (domain: string) => !isIp(domain) && getPublicSuffix(domain, { allowPrivateDomains: true }) === domain;
const badCookieName = /[^!#$%&'*+.^_`|~\dA-Za-z-]/;
const badCookieValue = /[^\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]/;
const validCookie = (name: string, value: string) => !!name && !badCookieName.test(name) && !badCookieValue.test(value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value);
function cookieDomain(value: string): string {
	const domain = value.trim().replace(/^\./, '');
	if (!domain || /[\s/?#@%\\]/.test(domain) || domain.endsWith('.') || (domain.includes(':') && !domain.endsWith(']'))) { return ''; }
	try { return new URL(`http://${domain}`).hostname; } catch { return ''; }
}

function cookieTarget(url: string): URL | undefined {
	try {
		const target = new URL(url);
		return target.protocol === 'http:' || target.protocol === 'https:' ? target : undefined;
	} catch { return undefined; }
}
const defaultPath = (pathname: string) => {
	const at = pathname.lastIndexOf('/');
	return at > 0 ? pathname.slice(0, at) : '/';
};

/** Set-Cookie 한 줄 → 쿠키. 받은 주소와 Domain이 맞지 않거나 이름이 없으면 undefined. Max-Age가 Expires보다 우선 */
export function parseSetCookie(header: string, url: string, now: number): ApiCookie | undefined {
	const target = cookieTarget(url);
	if (!target) { return undefined; }
	const [pair, ...attrs] = header.split(';');
	const eq = pair.indexOf('=');
	const name = (eq < 0 ? '' : pair.slice(0, eq)).trim();
	const value = pair.slice(eq + 1).trim();
	if (!validCookie(name, value)) { return undefined; }
	const host = target.hostname.toLowerCase();
	const cookie: ApiCookie = { name, value, domain: host, path: defaultPath(target.pathname), hostOnly: true, secure: false, httpOnly: false };
	let maxAge: number | undefined;
	for (const attr of attrs) {
		const at = attr.indexOf('='), key = (at < 0 ? attr : attr.slice(0, at)).trim().toLowerCase(), value = at < 0 ? '' : attr.slice(at + 1).trim();
		if (key === 'domain' && value) {
			const domain = cookieDomain(value);
			if (!domain || !domainMatch(host, domain) || (publicSuffix(domain) && host !== domain)) { return undefined; }
			Object.assign(cookie, { domain, hostOnly: publicSuffix(domain) || isIp(domain) });
		} else if (key === 'path' && value.startsWith('/')) {
			cookie.path = value;
		} else if (key === 'max-age' && /^-?\d+$/.test(value)) {
			maxAge = Number(value);
		} else if (key === 'expires') {
			const time = Date.parse(value);
			if (!Number.isNaN(time)) { cookie.expires = time; }
		} else if (key === 'secure') {
			cookie.secure = true;
		} else if (key === 'httponly') {
			cookie.httpOnly = true;
		}
	}
	if (cookie.secure && !isSecureOrigin(target)) { return undefined; }
	if (maxAge !== undefined) { cookie.expires = maxAge <= 0 ? 0 : Math.min(now + maxAge * 1000, 8.64e15); }
	return cookie;
}

const sameCookie = (a: ApiCookie, b: ApiCookie) => a.name === b.name && a.domain === b.domain && a.path === b.path;

const isSecureOrigin = (target: URL) => {
	const host = target.hostname.toLowerCase();
	return target.protocol === 'https:' || host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
};
const alive = (c: ApiCookie, now: number) => c.expires === undefined || c.expires > now;

export function updateCookies(jar: readonly ApiCookie[], added: readonly ApiCookie[], removed: readonly ApiCookie[], now: number): ApiCookie[] {
	const next = jar.filter(c => alive(c, now) && !removed.some(r => sameCookie(c, r)));
	for (const cookie of added) {
		const index = next.findIndex(c => sameCookie(c, cookie));
		if (alive(cookie, now)) {
			if (index < 0) { next.push(cookie); } else { next[index] = cookie; }
		} else if (index >= 0) {
			next.splice(index, 1);
		}
	}
	return next;
}

/** 받은 Set-Cookie를 저장소에 반영한 새 목록(같은 이름·도메인·경로는 바꾸고, 만료된 것은 뺀다) */
export function storeCookies(jar: readonly ApiCookie[], setCookies: readonly string[], url: string, now: number): ApiCookie[] {
	const target = cookieTarget(url);
	const added = setCookies.map(h => parseSetCookie(h, url, now)).filter(c => c !== undefined)
		.filter(c => (target && isSecureOrigin(target)) || !jar.some(old => old.secure && sameCookie(old, c)));
	return updateCookies(jar, added, [], now);
}

/** 이 주소로 보낼 쿠키(긴 경로부터) */
export function matchCookies(jar: readonly ApiCookie[], url: string, now: number): ApiCookie[] {
	const target = cookieTarget(url);
	if (!target) { return []; }
	const host = target.hostname.toLowerCase(), path = target.pathname || '/';
	return jar.filter(c => alive(c, now) && (c.hostOnly ? host === c.domain : domainMatch(host, c.domain))
		&& (path === c.path || (path.startsWith(c.path) && (c.path.endsWith('/') || path[c.path.length] === '/')))
		&& (!c.secure || isSecureOrigin(target)))
		.sort((a, b) => b.path.length - a.path.length);
}

/** 보낼 Cookie 헤더: 직접 넣은 값(헤더·Cookies 탭)이 있으면 그 이름은 저장소 것보다 우선 */
export function cookieHeader(jar: readonly ApiCookie[], url: string, now: number, explicit?: string): string {
	const own = (explicit ?? '').split(';').map(s => s.trim()).filter(Boolean);
	const names = new Set(own.map(s => s.split('=')[0].trim()));
	return [...own, ...matchCookies(jar, url, now).filter(c => !names.has(c.name)).map(c => `${c.name}=${c.value}`)].join('; ');
}

/** 붙여 넣은 `a=1; b=2`(앞의 `Cookie:`는 무시) → 그 주소 호스트의 쿠키 */
export function parseCookieString(raw: string, url: string): ApiCookie[] {
	const target = cookieTarget(url);
	if (!target) { return []; }
	return raw.replace(/^\s*cookie\s*:/i, '').split(';').map(s => s.trim()).filter(s => s.indexOf('=') > 0).flatMap(s => {
		const eq = s.indexOf('=');
		const name = s.slice(0, eq).trim(), value = s.slice(eq + 1).trim();
		return validCookie(name, value) ? [{ name, value, domain: target.hostname, path: '/', hostOnly: true, secure: false, httpOnly: false }] : [];
	});
}

// ---- DataMap·DataList 및 Submission → 요청 초안 ----

export interface DataCollectionItem {
	id: string;
	kind: 'dataMap' | 'dataList';
	fields: string[];
	repeatNode?: string;
	/** 상태 컬럼(`rowStatusVisible="true"`)이 켜진 gridView에 바인딩된 DataList인지 */
	rowStatus?: boolean;
}

export interface SubmissionDraft { id: string; method: string; action: string; request: ApiRequest }

/** `rowStatusVisible="true"`인 gridView에 바인딩된 dataList id 집합 */
function rowStatusDataLists(root: XmlNode | undefined): Set<string> {
	const ids = new Set<string>();
	const walk = (node: XmlNode) => {
		if (isWs(node, 'gridView') && node.attrs.rowStatusVisible === 'true') {
			const id = node.attrs.dataList?.trim().replace(/^data:/, '');
			if (id) { ids.add(id); }
		}
		node.children.forEach(walk);
	};
	if (root) { walk(root); }
	return ids;
}

const sampleRow = (item: DataCollectionItem | undefined, withRowStatus: boolean): Record<string, string> => {
	const row: Record<string, string> = {};
	if (withRowStatus && item?.kind === 'dataList' && item.rowStatus) {
		row.rowStatus = '';
	}
	for (const k of item?.fields ?? []) { row[k] = ''; }
	return row;
};

/** 현재 화면 XML의 DataMap·DataList 정의 추출 */
export function dataCollections(root: XmlNode | undefined): { baseNode?: string; items: DataCollectionItem[] } {
	const { dataCollection } = modelParts(root);
	const statusLists = rowStatusDataLists(root);
	const items: DataCollectionItem[] = [];
	for (const d of dataCollection?.children ?? []) {
		const map = isWs(d, 'dataMap'), isList = isWs(d, 'dataList');
		if ((map || isList) && d.attrs.id) {
			const info = kid(d, map ? 'keyInfo' : 'columnInfo');
			items.push({
				id: d.attrs.id,
				kind: isList ? 'dataList' : 'dataMap',
				fields: kids(info, map ? 'key' : 'column').map(k => k.attrs.id).filter(Boolean),
				repeatNode: d.attrs.repeatNode,
				...isList && statusLists.has(d.attrs.id) && { rowStatus: true },
			});
		}
	}
	return { baseNode: dataCollection?.attrs.baseNode, items };
}

/** 선택한 DataMap·DataList 구조를 현재 요청 Body에 반영(JSON은 기존 객체에 병합, Form은 없는 필드 추가, XML은 요소 추가) */
export function insertDataCollection(req: ApiRequest, item: DataCollectionItem, baseNode?: string): Partial<ApiRequest> {
	if (req.bodyMode === 'form') {
		const existing = new Set(req.form.map(f => f.key));
		const added = item.fields.filter(k => !existing.has(k)).map(key => ({ key, value: '', enabled: true }));
		return { form: [...req.form, ...added] };
	}
	if (req.bodyMode === 'xml') {
		const xmlRow = sampleRow(item, false);
		const snippet = xmlSample({ [item.id]: item.kind === 'dataList' ? [xmlRow] : xmlRow }, baseNode, new Map([[item.id, item.repeatNode]]));
		const trimmed = req.body.trim();
		const closeAt = trimmed.lastIndexOf('</');
		if (trimmed && closeAt > 0 && trimmed.endsWith('>')) {
			const inner = snippet.split('\n').slice(1, -1).join('\n');
			const head = trimmed.slice(0, closeAt).replace(/\s*$/, '');
			return { body: `${head}\n${inner}\n${trimmed.slice(closeAt)}` };
		}
		return { body: snippet };
	}
	const row = sampleRow(item, true);
	const value = item.kind === 'dataList' ? [row] : row;
	const mode = req.bodyMode === 'json' ? { bodyMode: 'json' as const } : withBodyMode(req, 'json');
	if (req.body.trim()) {
		try {
			const parsed: unknown = JSON.parse(req.body);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				const edits = modify(req.body, [item.id], value, { formattingOptions: jsonFormatOptions });
				return { ...mode, body: applyEdits(req.body, edits) };
			}
		} catch { /* JSON이 아니면 새 객체로 대체 */ }
	}
	return { ...mode, body: JSON.stringify({ [item.id]: value }, null, 2) };
}

/** 화면의 xf:submission마다 요청 초안: URL = {{baseUrl}} + action, Content-Type = mediatype, 본문은 ref가 가리키는 DataMap key·DataList column으로 만든 견본 */
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * XML action이 비었을 때 Script에서 글자 그대로 넣은 action을 찾는다(개발팩·프로젝트에서 흔한 꼴만):
 * `sbm_x.action = "/a.do"`, `$p.getSubmission("sbm_x").action = "/a.do"`, `{ id: "sbm_x", action: "/a.do" }`(순서 무관).
 * 변수·문자열 이어 붙이기로 만든 주소는 알 수 없어 건너뛴다
 */
function scriptAction(script: string, id: string): string | undefined {
	const name = escapeRegExp(id), str = String.raw`(["'])([^"'\n]+)\1\s*[;,}\n)]`;
	const direct = new RegExp(String.raw`(?:(?<![\w$.])${name}|getSubmission\(\s*["']${name}["']\s*\))\.action\s*=\s*${str}`).exec(script);
	if (direct) { return direct[2]; }
	for (const block of script.match(/\{[^{}]*\}/g) ?? []) {
		if (new RegExp(String.raw`\bid\s*:\s*["']${name}["']`).test(block)) {
			const found = new RegExp(String.raw`\baction\s*:\s*${str}`).exec(block + '\n');
			if (found) { return found[2]; }
		}
	}
	return undefined;
}

export function submissionDrafts(root: XmlNode | undefined, script = ''): SubmissionDraft[] {
	const { submissions } = modelParts(root);
	const { baseNode, items: dcItems } = dataCollections(root);
	const shapes = new Map(dcItems.map(item => [item.id, item]));
	return submissions.filter(s => s.attrs.id).map(s => {
		const action = (s.attrs.action ?? '').trim() || (scriptAction(script, s.attrs.id) ?? '').trim();
		const method = (s.attrs.method || 'post').toUpperCase();
		const mediatype = (s.attrs.mediatype ?? '').trim();
		const ref = parseDataRef(s.attrs.ref ?? '');
		const items = ref?.items ?? [];
		const isForm = /x-www-form-urlencoded/i.test(mediatype);
		const isXml = /xml/i.test(mediatype) || (!mediatype && ref?.type === 'xml');
		const isJson = method !== 'GET' && method !== 'HEAD' && !isForm && !isXml;
		const sample: Record<string, Record<string, string> | Record<string, string>[]> = Object.create(null);
		const flat = new Set<string>();
		for (const item of items) {
			const shape = shapes.get(item.id);
			const row = sampleRow(shape, isJson);
			shape?.fields.forEach(k => flat.add(k));
			sample[item.key || item.id] = shape?.kind === 'dataList' ? [row] : row;
		}
		const url = /^[a-z][\w+.-]*:/i.test(action) ? action : `{{baseUrl}}${action.startsWith('/') ? '' : '/'}${action}`;
		const request: ApiRequest = { ...emptyRequest(), method, url };
		if (method === 'GET' || method === 'HEAD') {
			const params = queryParams(url);
			for (const key of flat) {
				if (!params.some(p => p.key === key)) { params.push({ key, value: '', enabled: true }); }
			}
			request.url = flat.size ? withParams(url, params) : url;
			return { id: s.attrs.id, method, action, request };
		}
		if (mediatype) { request.headers = [{ key: 'Content-Type', value: mediatype, enabled: true }]; }
		if (!items.length) {
			return { id: s.attrs.id, method, action, request };
		}
		if (isForm) {
			Object.assign(request, { bodyMode: 'form', form: [...flat].map(key => ({ key, value: '', enabled: true })) });
		} else if (isXml) {
			const repeatNodes = new Map(items.map(item => [item.key || item.id, shapes.get(item.id)?.repeatNode]));
			Object.assign(request, { bodyMode: 'xml', body: xmlSample(sample, baseNode, repeatNodes) });
		} else {
			Object.assign(request, { bodyMode: 'json', body: JSON.stringify(sample, null, 2) });
		}
		return { id: s.attrs.id, method, action, request };
	});
}

function xmlSample(sample: Record<string, Record<string, string> | Record<string, string>[]>, root: string | undefined, repeatNodes: Map<string, string | undefined>): string {
	const xmlName = (name: string | undefined, fallback: string) => name && VALID_ID.test(name) ? name : fallback;
	const fields = (row: Record<string, string>, indent: string) => Object.keys(row).filter(k => VALID_ID.test(k)).map(k => `${indent}<${k}></${k}>`);
	const outer = xmlName(root, 'data');
	const lines = Object.entries(sample).flatMap(([key, value]) => {
		const id = xmlName(key, 'data');
		const repeat = xmlName(repeatNodes.get(key), 'map');
		return Array.isArray(value)
			? [`  <${id}>`, `    <${repeat}>`, ...fields(value[0], '      '), `    </${repeat}>`, `  </${id}>`]
			: [`  <${id}>`, ...fields(value, '    '), `  </${id}>`];
	});
	return [`<${outer}>`, ...lines, `</${outer}>`].join('\n');
}

// ---- cURL 가져오기 ----

interface ImportedRequest { request: ApiRequest; insecure?: boolean }

/** 헤더의 Content-Type으로 본문 종류를 정하고 urlencoded면 Form 행으로 */
function withBody(request: ApiRequest, body: string | undefined, defaultType = ''): ApiRequest {
	if (body === undefined || body === '') { return request; }
	const header = request.headers.find(h => h.key.toLowerCase() === 'content-type');
	const type = header?.value ?? defaultType;
	if (/json/i.test(type)) { return { ...request, bodyMode: 'json', body }; }
	if (/xml/i.test(type)) { return { ...request, bodyMode: 'xml', body }; }
	if (/x-www-form-urlencoded/i.test(type)) {
		const form = body.split('&').filter(Boolean).map(part => {
			const eq = part.indexOf('=');
			return { key: decode(eq < 0 ? part : part.slice(0, eq)), value: eq < 0 ? '' : decode(part.slice(eq + 1)), enabled: true };
		});
		if (formText(form, encodeKeep) === body) { return { ...request, bodyMode: 'form', form }; }
		const headers = header ? request.headers : [...request.headers, { key: 'Content-Type', value: type, enabled: true }];
		return { ...request, headers, bodyMode: 'raw', body };
	}
	return { ...request, bodyMode: 'raw', body };
}

const ANSI: Record<string, string> = { n: '\n', r: '\r', t: '\t', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };

/** bash 인용 규칙('…', "…", $'…', \ 줄 잇기)으로 낱말 나누기 */
function bashWords(text: string): string[] {
	const words: string[] = [];
	let word: string | undefined, i = 0;
	const unclosed = () => new Error('따옴표가 닫히지 않았습니다.');
	while (i < text.length) {
		const c = text[i];
		if (c === '\\' && /[\r\n]/.test(text[i + 1] ?? '')) {
			i += text[i + 1] === '\r' && text[i + 2] === '\n' ? 3 : 2;
		} else if (/\s/.test(c)) {
			if (word !== undefined) { words.push(word); word = undefined; }
			i++;
		} else if (c === "'") {
			const end = text.indexOf("'", i + 1);
			if (end < 0) { throw unclosed(); }
			word = (word ?? '') + text.slice(i + 1, end);
			i = end + 1;
		} else if (c === '$' && text[i + 1] === "'") {
			word ??= '';
			for (i += 2; ; i++) {
				if (i >= text.length) { throw unclosed(); }
				if (text[i] === "'") { i++; break; }
				if (text[i] !== '\\') { word += text[i]; continue; }
				const e = text[++i];
				const hex = e === 'x' ? /^[\da-f]{1,2}/i.exec(text.slice(i + 1)) : e === 'u' ? /^[\da-f]{1,4}/i.exec(text.slice(i + 1)) : e === 'U' ? /^[\da-f]{1,8}/i.exec(text.slice(i + 1)) : null;
				if (hex) {
					word += String.fromCodePoint(parseInt(hex[0], 16));
					i += hex[0].length;
				} else {
					word += ANSI[e] ?? `\\${e}`;
				}
			}
		} else if (c === '"') {
			word ??= '';
			for (i++; ; i++) {
				if (i >= text.length) { throw unclosed(); }
				if (text[i] === '"') { i++; break; }
				if (text[i] === '\\' && '"\\$`\n'.includes(text[i + 1] ?? '')) {
					if (text[++i] !== '\n') { word += text[i]; }
				} else {
					word += text[i];
				}
			}
		} else if (c === '\\' && i + 1 < text.length) {
			word = (word ?? '') + text[i + 1];
			i += 2;
		} else {
			word = (word ?? '') + c;
			i++;
		}
	}
	if (word !== undefined) { words.push(word); }
	return words;
}

/** Windows cmd(Chrome "Copy as cURL (cmd)"): ^ 이스케이프를 먼저 풀고 "…" 안의 \" · \\를 푼다 */
function cmdWords(text: string): string[] {
	let s = '';
	for (let i = 0; i < text.length;) {
		if (text[i] === '^') {
			const n = text[i + 1];
			if (n === '\r' || n === '\n') {
				const after = i + (n === '\r' && text[i + 2] === '\n' ? 3 : 2);
				// ^ + 줄바꿈 두 번 = 값 안의 줄바꿈, 한 번 = 줄 잇기
				if (text[after] === '\n' || text[after] === '\r') {
					s += '\n';
					i = after + (text[after] === '\r' && text[after + 1] === '\n' ? 2 : 1);
				} else {
					s += ' ';
					i = after;
				}
				continue;
			}
			if (n !== undefined) {
				s += n;
				i += 2;
				continue;
			}
		}
		s += text[i++];
	}
	const words: string[] = [];
	let word: string | undefined, quoted = false;
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (c === '"') {
			quoted = !quoted;
			word ??= '';
		} else if (quoted && c === '\\' && (s[i + 1] === '"' || s[i + 1] === '\\')) {
			word = (word ?? '') + s[++i];
		} else if (!quoted && /\s/.test(c)) {
			if (word !== undefined) { words.push(word); word = undefined; }
		} else {
			word = (word ?? '') + c;
		}
	}
	if (quoted) { throw new Error('따옴표가 닫히지 않았습니다.'); }
	if (word !== undefined) { words.push(word); }
	return words;
}

const VALUE_OPTIONS = new Set(['-o', '--output', '-m', '--max-time', '--connect-timeout', '-w', '--write-out', '-x', '--proxy', '-F', '--form', '-T', '--upload-file', '--cacert', '--cert', '--key', '-r', '--range', '-c', '--cookie-jar', '--retry']);

const base64 = (text: string) => btoa(Array.from(new TextEncoder().encode(text), b => String.fromCharCode(b)).join(''));

/** Chrome DevTools "Copy as cURL"(bash·cmd) → 요청 */
export function parseCurl(text: string): ImportedRequest {
	const words = /^\s*curl(?:\.exe)?\s+\^"/i.test(text) || /\^\r?\n/.test(text) ? cmdWords(text) : bashWords(text);
	if (!/^curl(\.exe)?$/i.test(words[0] ?? '')) { throw new Error('curl 명령으로 시작해야 합니다.'); }
	let method: string | undefined, url: string | undefined, cookie = '', insecure = false, get = false, head = false;
	const headers: KeyValue[] = [], data: string[] = [];
	const header = (key: string, value: string) => headers.push({ key, value, enabled: true });
	for (let i = 1; i < words.length; i++) {
		let name = words[i], inline: string | undefined;
		if (name.startsWith('--') && name.includes('=')) {
			inline = name.slice(name.indexOf('=') + 1);
			name = name.slice(0, name.indexOf('='));
		} else if (/^-[XHbdAeu]./.test(name)) {
			inline = name.slice(2);
			name = name.slice(0, 2);
		}
		const value = () => inline ?? words[++i] ?? '';
		switch (name) {
			case '-X': case '--request': method = value().toUpperCase(); break;
			case '-H': case '--header': {
				const h = value(), colon = h.indexOf(':');
				if (colon > 0) { header(h.slice(0, colon).trim(), h.slice(colon + 1).trim()); }
				break;
			}
			case '-b': case '--cookie': {
				const v = value();
				if (!v.includes('=')) { throw new Error('쿠키 파일은 가져올 수 없습니다.'); }
				cookie = [cookie, v].filter(Boolean).join('; ');
				break;
			}
			case '-d': case '--data': case '--data-raw': case '--data-binary': case '--data-ascii': case '--data-urlencode': {
				const part = value(), eq = part.indexOf('=');
				if (name !== '--data-raw' && (part.startsWith('@') || (name === '--data-urlencode' && eq < 0 && part.includes('@')))) {
					throw new Error('본문 파일은 가져올 수 없습니다.');
				}
				data.push(name === '--data-urlencode' ? part.slice(0, eq + 1).replace(/^=$/, '') + encodeURIComponent(part.slice(eq + 1)) : part);
				break;
			}
			case '-A': case '--user-agent': header('User-Agent', value()); break;
			case '-e': case '--referer': header('Referer', value()); break;
			case '-u': case '--user': header('Authorization', `Basic ${base64(value())}`); break;
			case '-k': case '--insecure': insecure = true; break;
			case '-G': case '--get': get = true; break;
			case '-I': case '--head': head = true; break;
			case '--url': url = value(); break;
			default:
				if (VALUE_OPTIONS.has(name)) { value(); } else if (!name.startsWith('-')) { url ??= name; }
		}
	}
	if (!url) { throw new Error('curl 명령에서 URL을 찾지 못했습니다.'); }
	const body = data.length ? data.join('&') : undefined;
	const [address, query, hash] = urlParts(url);
	if (get && body !== undefined) { url = `${address}?${query ? query + '&' : ''}${body}${hash}`; }
	const request: ApiRequest = { ...emptyRequest(), method: method ?? (head ? 'HEAD' : body !== undefined && !get ? 'POST' : 'GET'), url, headers, cookie };
	return { request: get || head ? request : withBody(request, body, 'application/x-www-form-urlencoded'), ...insecure && { insecure } };
}

// ---- 응답 보기 ----

/** 자체 서명·만료 등 HTTPS 인증서 검증 오류인지 판별 */
export const isTlsCertError = (message: string | undefined) => !!message && /certificate|self[- ]signed|UNABLE_TO_VERIFY|CERT_|DEPTH_ZERO|ALTNAME/i.test(message);

/** XML 들여쓰기(태그 단위 줄 나눔, 글자 하나뿐인 요소는 한 줄) */
export function prettyXml(text: string): string {
	const source = text.trim();
	if (/<!DOCTYPE\b|\bxml:space\s*=/.test(source)) { return text; }
	const tokens = source.match(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<(?:[^<>"']|"[^"]*"|'[^']*')+>|[^<]+/g) ?? [];
	if (tokens.join('') !== source) { return text; }
	const lines: string[] = [];
	let depth = 0, length = 0;
	for (let i = 0; i < tokens.length; i++) {
		if (depth > 100 || length > 2 * MAX_BODY_BYTES) { return text; }
		const t = tokens[i], open = t.startsWith('<') && !/^<[/?!]/.test(t) && !t.endsWith('/>');
		const next = tokens[i + 1];
		if (!t.trim()) { continue; }
		if (t.startsWith('</')) {
			depth = Math.max(0, depth - 1);
			lines.push('  '.repeat(depth) + t);
		} else if (open && next && (!next.startsWith('<') || next.startsWith('<![CDATA[')) && tokens[i + 2]?.startsWith('</')) {
			lines.push('  '.repeat(depth) + t + next + tokens[i + 2]);
			i += 2;
		} else {
			if (!t.startsWith('<') || t.startsWith('<![CDATA[')) { return text; }
			lines.push('  '.repeat(depth) + t);
			if (open) { depth++; }
		}
		length += lines.at(-1)!.length + 1;
	}
	return lines.join('\n');
}

const jsonFormatOptions = { insertSpaces: true, tabSize: 2 };

/**
 * 값의 원문을 유지하면서 JSON 공백만 정리한다.
 * jsonc-parser의 applyEdits는 편집마다 문자열 전체를 다시 만들어 크기의 제곱으로 느리다(1MB 응답 80초+ → 웹뷰가 멈춰 VS Code 창 "응답 없음").
 * format 편집은 겹치지 않으므로 한 번에 이어 붙인다
 */
export function prettyJson(text: string): string {
	JSON.parse(text);
	const edits = format(text, undefined, jsonFormatOptions).sort((a, b) => a.offset - b.offset);
	const parts: string[] = [];
	let at = 0;
	for (const e of edits) {
		if (e.offset < at) { continue; }
		parts.push(text.slice(at, e.offset), e.content);
		at = e.offset + e.length;
	}
	parts.push(text.slice(at));
	return parts.join('');
}

/** 응답 본문 보기 좋게: JSON은 2칸 들여쓰기, XML은 태그 단위. 아니면 그대로 */
export function prettyBody(body: string, contentType = ''): string {
	const text = body.trim();
	if (/json/i.test(contentType) || /^[[{]/.test(text)) {
		try { return prettyJson(text); } catch { /* JSON이 아니면 아래로 */ }
	}
	return /xml|html/i.test(contentType) || text.startsWith('<') ? prettyXml(text) : body;
}

export function formatBytes(bytes: number): string {
	return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
