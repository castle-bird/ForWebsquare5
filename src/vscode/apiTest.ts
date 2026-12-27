// API 탭(API 테스트)의 확장 쪽: 웹뷰는 CSP·CORS 때문에 직접 보내지 못해 여기서 node:http(s)로 보내고 결과를 돌려준다.
// 환경 변수·Cookie Jar·공용 요청(로그인 등)은 작업 공간 전체가 공유하고, 화면 요청·Submission 수정 내용(SecretStorage)은 화면 XML별로 유지한다.
// 화면 XML·Git 추적 파일에는 아무것도 쓰지 않는다. VS Code API는 타입만 써서 단위 테스트에서 바로 부를 수 있다
import * as http from 'node:http';
import * as https from 'node:https';
import * as zlib from 'node:zlib';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import type * as vscode from 'vscode';
import {
	MAX_BODY_BYTES, activeEnv, cookieHeader, readConfig, readCookies, readRequest, readRequests, resolveRequest, storeCookies, updateCookies,
	type ApiConfig, type ApiCookie, type ApiRequest, type ApiResponse, type ResolvedRequest, type SavedRequest,
} from '../core/apiTest';
import { errorMessage } from '../core/errors';
import type { ToExtension, ToWebview } from '../core/protocol';

export type ApiTestMessage = Extract<ToExtension, { type: 'apiLoad' | 'apiSend' | 'apiCancel' | 'apiSaveConfig' | 'apiSaveRequests' | 'apiSaveShared' | 'apiSaveEdits' | 'apiSetCookies' | 'apiOpenFull' }>;

const CONFIG_KEY = 'for-websquare5.apiTest.config';
/** 이 작업 공간의 비밀 값 저장 키(SecretStorage는 작업 공간 구분이 없어 작업 공간마다 임의 id) */
const SECRET_ID_KEY = 'for-websquare5.apiTest.secretId';
const MAX_REDIRECTS = 10;
/** 한도를 넘은 응답을 받아 두는 파일의 상한(디스크 보호) */
const MAX_FULL_BYTES = 512 * 1024 * 1024;
const FULL_DIR = path.join(os.tmpdir(), 'for-websquare5-api');
/** 이 확장이 만든 전체 응답 파일만 열어 준다(웹뷰가 보낸 아무 경로나 열지 않게) */
const fullFiles = new Set<string>();

/** 전체 응답 파일 경로. 하루 지난 것은 이때 지운다 */
function newFullFile(type: string): string {
	fs.mkdirSync(FULL_DIR, { recursive: true });
	const old = Date.now() - 24 * 60 * 60 * 1000;
	for (const name of fs.readdirSync(FULL_DIR)) {
		const file = path.join(FULL_DIR, name);
		try { if (fs.statSync(file).mtimeMs < old) { fs.rmSync(file); } } catch { /* 다른 창이 쓰는 중 등 */ }
	}
	const ext = /json/i.test(type) ? 'json' : /html/i.test(type) ? 'html' : /xml/i.test(type) ? 'xml' : 'txt';
	const file = path.join(FULL_DIR, `response-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}.${ext}`);
	fullFiles.add(file);
	return file;
}

let store: { workspace: vscode.Memento; secrets: vscode.SecretStorage } | undefined;
const sessions = new Set<ApiTestSession>();
let jar: ApiCookie[] = [];
let secretId: Promise<string> | undefined;
let saving: Promise<unknown> = Promise.resolve();

export function registerApiTest(context: Pick<vscode.ExtensionContext, 'workspaceState' | 'secrets'>): void {
	store = { workspace: context.workspaceState, secrets: context.secrets };
	secretId = undefined;
}

/** 저장은 차례로(빠르게 연달아 바꿔도 옛 내용이 새 내용을 덮지 않게) */
function queued<T>(job: () => Promise<T>): Promise<T> {
	const next = saving.then(job);
	saving = next.catch(() => undefined);
	return next;
}

const everyone = (msg: ToWebview) => sessions.forEach(s => void s.post(msg));
const onScreen = (screen: string, msg: ToWebview) => sessions.forEach(s => { if (s.screen === screen) { void s.post(msg); } });

const secretKey = () => (secretId ??= (async () => {
	let id = store!.workspace.get<string>(SECRET_ID_KEY);
	if (!id) {
		id = randomUUID();
		await store!.workspace.update(SECRET_ID_KEY, id);
	}
	return `for-websquare5.apiTest.secrets.${id}`;
})().catch((error: unknown) => { secretId = undefined; throw error; }));

const parseJson = (raw: string): unknown => { try { return JSON.parse(raw); } catch { return undefined; } };

/** 예전 workspaceState를 보안 저장소에 먼저 옮긴 뒤 평문을 제거한다 */
async function loadConfig(): Promise<ApiConfig> {
	if (!store) { return readConfig(undefined); }
	const key = await secretKey();
	const saved = await store.secrets.get(`${key}.config`);
	const parsed = saved === undefined ? undefined : parseJson(saved);
	const validSaved = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
	const previous = store.workspace.get(CONFIG_KEY);
	const config = readConfig(validSaved ?? previous);
	if (previous !== undefined) {
		if (validSaved === undefined) {
			const legacy = parseJson(await store.secrets.get(key) ?? '{}') as Record<string, Record<string, string>> | undefined;
			for (const env of config.environments) {
				for (const v of env.variables) {
					if (v.secret && typeof legacy?.[env.name]?.[v.key] === 'string') { v.value = legacy[env.name][v.key]; }
				}
			}
			await store.secrets.store(`${key}.config`, JSON.stringify(config));
		}
		await store.secrets.delete(key);
		await store.workspace.update(CONFIG_KEY, undefined);
	}
	return config;
}

async function saveConfig(value: unknown): Promise<ApiConfig> {
	const config = readConfig(value);
	if (!store) { return config; }
	await store.secrets.store(`${await secretKey()}.config`, JSON.stringify(config));
	await store.secrets.delete(await secretKey());
	await store.workspace.update(CONFIG_KEY, undefined);
	return config;
}

const screenKey = async (screen: string) => `${await secretKey()}.screen.${createHash('sha256').update(screen).digest('hex')}`;

async function loadScreenRequests(screen: string): Promise<SavedRequest[]> {
	if (!store) { return []; }
	const saved = await store.secrets.get(await screenKey(screen));
	return saved === undefined ? [] : readRequests(parseJson(saved));
}

async function loadShared(): Promise<SavedRequest[]> {
	if (!store) { return []; }
	const saved = await store.secrets.get(`${await secretKey()}.shared`);
	return saved === undefined ? [] : readRequests(parseJson(saved));
}

async function saveShared(requests: SavedRequest[]): Promise<void> {
	if (!store) { return; }
	const key = `${await secretKey()}.shared`;
	if (requests.length) { await store.secrets.store(key, JSON.stringify(requests)); } else { await store.secrets.delete(key); }
}

async function loadEdits(screen: string): Promise<Record<string, ApiRequest>> {
	if (!store) { return {}; }
	const saved = await store.secrets.get(`${await screenKey(screen)}.edits`);
	return saved === undefined ? {} : readEdits(parseJson(saved));
}

async function saveEdits(screen: string, edits: Record<string, ApiRequest>): Promise<void> {
	if (!store) { return; }
	const key = `${await screenKey(screen)}.edits`;
	if (Object.keys(edits).length) { await store.secrets.store(key, JSON.stringify(edits)); } else { await store.secrets.delete(key); }
}

/** 저장 값은 사람이 고쳤거나 옛 모양일 수 있다 */
function readEdits(v: unknown): Record<string, ApiRequest> {
	const out: Record<string, ApiRequest> = Object.create(null);
	if (v && typeof v === 'object' && !Array.isArray(v)) {
		for (const [id, r] of Object.entries(v)) { if (id) { out[id] = readRequest(r); } }
	}
	return out;
}

async function saveScreenRequests(screen: string, requests: SavedRequest[]): Promise<void> {
	if (!store) { return; }
	const key = await screenKey(screen);
	if (requests.length) { await store.secrets.store(key, JSON.stringify(requests)); } else { await store.secrets.delete(key); }
}

/** 화면(웹뷰 패널) 하나의 API 탭 메시지 처리. ScreenSession이 만들고 버린다 */
export class ApiTestSession {
	private readonly running = new Map<number, AbortController>();
	private disposed = false;

	constructor(readonly screen: string, readonly post: (msg: ToWebview) => Thenable<unknown>, private readonly openFile?: (file: string) => void) {
		sessions.add(this);
	}

	/** 처리한 메시지면 true */
	handle(msg: ToExtension): msg is ApiTestMessage {
		switch (msg.type) {
			case 'apiLoad': void this.load().catch(e => this.fail('API 테스트 불러오기', e)); return true;
			case 'apiSend':
				if (!this.disposed && Number.isSafeInteger(msg.id) && msg.id >= 0 && !this.running.has(msg.id)) {
					void this.send(msg.id, readRequest(msg.request));
				}
				return true;
			case 'apiCancel': this.running.get(msg.id)?.abort(); return true;
			case 'apiSaveConfig':
				void queued(() => saveConfig(msg.config)).then(config => everyone({ type: 'apiConfig', config }), e => this.fail('환경 변수 저장', e));
				return true;
			case 'apiSaveRequests': {
				const requests = readRequests(msg.requests);
				void queued(() => saveScreenRequests(this.screen, requests)).then(() => onScreen(this.screen, { type: 'apiRequests', requests }), e => this.fail('요청 저장', e));
				return true;
			}
			case 'apiSaveShared': {
				const requests = readRequests(msg.requests);
				void queued(() => saveShared(requests)).then(() => everyone({ type: 'apiShared', requests }), e => this.fail('공용 요청 저장', e));
				return true;
			}
			case 'apiSaveEdits': {
				const edits = readEdits(msg.edits);
				void queued(() => saveEdits(this.screen, edits)).catch(e => this.fail('Submission 수정 내용 저장', e));
				return true;
			}
			case 'apiOpenFull':
				if (typeof msg.path === 'string' && fullFiles.has(msg.path)) { this.openFile?.(msg.path); }
				return true;
			case 'apiSetCookies':
				setJar(msg.clear === true ? [] : updateCookies(jar, readCookies(msg.add), readCookies(msg.remove), Date.now()));
				return true;
			default: return false;
		}
	}

	private fail(what: string, e: unknown) {
		if (!this.disposed) { void this.post({ type: 'toast', message: `${what}에 실패했습니다: ${errorMessage(e)}` }); }
	}

	private async load() {
		const [config, requests, shared, edits] = await queued(async () => [await loadConfig(), await loadScreenRequests(this.screen), await loadShared(), await loadEdits(this.screen)] as const);
		if (this.disposed) { return; }
		await this.post({ type: 'apiConfig', config });
		await this.post({ type: 'apiRequests', requests });
		await this.post({ type: 'apiShared', requests: shared });
		await this.post({ type: 'apiEdits', edits });
		await this.post({ type: 'apiCookies', cookies: jar });
	}

	private async send(id: number, request: ApiRequest) {
		const controller = new AbortController();
		this.running.set(id, controller);
		let resolved: ResolvedRequest | undefined;
		try {
			const config = await queued(loadConfig);
			controller.signal.throwIfAborted();
			resolved = resolveRequest(request, activeEnv(config));
			if (resolved.missing.length) { throw new Error(`환경에 없는 변수: ${resolved.missing.join(', ')}`); }
			const response = await executeRequest(resolved, {
				insecure: request.insecure === true, timeoutMs: config.timeoutMs, signal: controller.signal, fullFile: newFullFile,
				cookies: { header: (url, explicit) => cookieHeader(jar, url, Date.now(), explicit), store: (setCookies, url) => setJar(storeCookies(jar, setCookies, url, Date.now())) },
			});
			if (this.disposed) { return; }
			await this.post({ type: 'apiResponse', id, response });
		} catch (e) {
			if (this.disposed) { return; }
			await this.post({ type: 'apiResponse', id, error: errorMessage(e) });
		} finally {
			this.running.delete(id);
		}
	}

	dispose(): void {
		this.disposed = true;
		sessions.delete(this);
		this.running.forEach(c => c.abort());
		this.running.clear();
	}
}

function setJar(next: ApiCookie[]) {
	if (JSON.stringify(next) === JSON.stringify(jar)) { return; }
	jar = next;
	everyone({ type: 'apiCookies', cookies: jar });
}

interface SendOptions {
	insecure: boolean;
	timeoutMs: number;
	signal?: AbortSignal;
	maxBytes?: number;
	/** 한도를 넘으면 전체 본문을 받을 파일 경로(Content-Type으로 확장자). 없으면 한도에서 끊는다 */
	fullFile?(type: string): string;
	/** 주소마다 보낼 Cookie 헤더(explicit: 요청에 직접 넣은 값)와 받은 Set-Cookie 저장 */
	cookies: { header(url: string, explicit?: string): string; store(setCookies: string[], url: string): void };
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const TEXT_TYPE = /^(text\/|application\/([\w.+-]*\+)?(json|xml|javascript|ecmascript|x-www-form-urlencoded|graphql)|image\/svg)/i;
const CROSS_ORIGIN_HEADERS = /^(accept(-encoding|-language)?|content-(type|encoding|language)|user-agent)$/i;
const BODY_HEADERS = /^(content-(encoding|language|length|location|type)|transfer-encoding|trailer|expect)$/i;

/** 요청 하나 보내기: 리다이렉트(최대 10번)마다 쿠키를 받고 붙인다. 시간 초과·취소는 오류로 */
export async function executeRequest(req: ResolvedRequest, options: SendOptions): Promise<ApiResponse> {
	const started = performance.now();
	const abort = new AbortController();
	const timer = setTimeout(() => abort.abort(new Error(`응답이 타임아웃(${options.timeoutMs / 1000}초) 안에 오지 않아 중단했습니다.`)), options.timeoutMs);
	const cancel = () => abort.abort(new Error('요청을 취소했습니다.'));
	options.signal?.addEventListener('abort', cancel);
	if (options.signal?.aborted) { cancel(); }
	const agent = options.insecure ? new https.Agent({ rejectUnauthorized: false }) : undefined;
	let incoming: http.IncomingMessage | undefined;
	try {
		let { url, method, body, headers } = req;
		const setCookies: ApiResponse['setCookies'] = [];
		const manual = req.cookie;
		const explicit = headers.find(([k]) => k.toLowerCase() === 'cookie')?.[1];
		let sameOrigin = true;
		if (/^CONNECT$/i.test(method) || headers.some(([k]) => /^upgrade$/i.test(k))) {
			throw new Error('CONNECT 및 프로토콜 전환은 지원하지 않습니다.');
		}
		for (let redirects = 0; ; redirects++) {
			let target: URL;
			try { target = new URL(url); } catch { throw new Error('올바른 URL이 아닙니다.'); }
			if (target.protocol !== 'http:' && target.protocol !== 'https:') { throw new Error('http·https 주소만 보낼 수 있습니다.'); }
			if (!/^https?:\/\/[^/\\]/i.test(url)) { throw new Error('올바른 URL이 아닙니다.'); }
			abort.signal.throwIfAborted();
			const cookie = sameOrigin ? manual || options.cookies.header(url, explicit) : '';
			const sent = [...headers.filter(([k]) => k.toLowerCase() !== 'cookie'), ...cookie ? [['Cookie', cookie] as [string, string]] : []];
			const res = incoming = await requestOnce(target, method, sent, body, sameOrigin ? agent : undefined, abort.signal);
			const received = res.headers['set-cookie'] ?? [];
			setCookies.push(...received.map(header => ({ header, url: target.origin + target.pathname })));
			options.cookies.store(received, url);
			const location = res.headers.location;
			if (REDIRECTS.has(res.statusCode ?? 0) && location) {
				if (redirects >= MAX_REDIRECTS) { throw new Error(`리다이렉트 한도(${MAX_REDIRECTS}번)를 초과했습니다.`); }
				let next: URL;
				try { next = new URL(location, target); } catch { throw new Error('리다이렉트 URL이 올바르지 않습니다.'); }
				if (next.username || next.password) { throw new Error('리다이렉트 URL에 사용자 인증 정보를 넣을 수 없습니다.'); }
				const crossOrigin = next.origin !== target.origin;
				const dropBody = res.statusCode === 303 || ((res.statusCode === 301 || res.statusCode === 302) && method === 'POST');
				// 본문에 자격 증명이 있을 수 있으므로 다른 오리진에 다시 보내야 하면 여기서 응답을 표시한다.
				if (!crossOrigin || body === undefined || dropBody) {
					res.destroy();
					if (crossOrigin) {
						headers = headers.filter(([k]) => CROSS_ORIGIN_HEADERS.test(k));
						sameOrigin = false;
					}
					if (dropBody) {
						method = method === 'HEAD' ? 'HEAD' : 'GET';
						body = undefined;
						headers = headers.filter(([k]) => !BODY_HEADERS.test(k));
					}
					url = next.href;
					continue;
				}
			}
			const type = String(res.headers['content-type'] ?? '');
			const read = await readBody(res, options.maxBytes ?? MAX_BODY_BYTES, method === 'HEAD', options.fullFile && (() => options.fullFile!(type)));
			const binary = !!type && !TEXT_TYPE.test(type) && read.bytes.length > 0;
			return {
				status: res.statusCode ?? 0, statusText: res.statusMessage ?? '', url, setCookies, redirects,
				headers: pairs(res.rawHeaders), body: binary ? '' : decodeText(read.bytes, type, read.truncated), size: read.size, truncated: read.truncated, fullFile: read.file, binary,
				timeMs: Math.round(performance.now() - started),
			};
		}
	} catch (e) {
		throw abort.signal.aborted && abort.signal.reason instanceof Error ? abort.signal.reason : e;
	} finally {
		clearTimeout(timer);
		options.signal?.removeEventListener('abort', cancel);
		incoming?.destroy();
		agent?.destroy();
	}
}

function requestOnce(url: URL, method: string, headers: [string, string][], body: string | undefined, agent: https.Agent | undefined, signal: AbortSignal): Promise<http.IncomingMessage> {
	const data = body === undefined ? undefined : Buffer.from(body, 'utf8');
	const all: http.OutgoingHttpHeaders = Object.create(null);
	for (const [k, v] of headers) {
		if (!/^(content-length|transfer-encoding|trailer|expect)$/i.test(k)) { all[k] = v; }
	}
	if (data) { all['Content-Length'] = data.length; }
	return new Promise((resolve, reject) => {
		const options: https.RequestOptions = { method, headers: all, signal, ...url.protocol === 'https:' && { agent, rejectUnauthorized: !agent } };
		const req = (url.protocol === 'https:' ? https : http).request(url, options, resolve);
		req.on('error', reject);
		req.on('upgrade', (_res, socket) => {
			socket.destroy();
			reject(new Error('서버의 프로토콜 전환은 지원하지 않습니다.'));
		});
		req.end(data);
	});
}

/** 압축을 풀며 읽다가 한도를 넘으면 앞부분만 남긴다. fullFile이 있으면 전체를 그 파일에 이어 받고(MAX_FULL_BYTES까지), 없으면 응답을 닫는다 */
async function readBody(res: http.IncomingMessage, maxBytes: number, head: boolean, fullFile?: () => string): Promise<{ bytes: Buffer; size: number; truncated: boolean; file?: string }> {
	const empty = head || res.statusCode === 204 || res.statusCode === 304;
	const encoding = empty ? '' : String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
	const stream: Readable = encoding === 'gzip' || encoding === 'x-gzip' ? res.pipe(zlib.createGunzip())
		: encoding === 'deflate' ? res.pipe(zlib.createInflate()) : encoding === 'br' ? res.pipe(zlib.createBrotliDecompress()) : res;
	if (stream !== res) { res.on('error', e => stream.destroy(e)); }
	const chunks: Buffer[] = [];
	let size = 0;
	try {
		for await (const chunk of stream as AsyncIterable<Buffer>) {
			const remaining = maxBytes - size;
			size += chunk.length;
			if (chunk.length > remaining) {
				const headBytes = Buffer.concat([...chunks, chunk.subarray(0, remaining)]);
				const file = fullFile?.();
				if (!file) { return { bytes: headBytes, size, truncated: true }; }
				const out = fs.createWriteStream(file);
				let writeError: Error | undefined;
				let completed = false;
				const closed = new Promise<void>(resolve => out.once('close', resolve));
				out.on('error', e => { writeError = e; });
				const write = async (data: Buffer) => {
					if (writeError) { throw writeError; }
					if (!out.write(data)) { await once(out, 'drain'); }
				};
				try {
					for (const c of chunks) { await write(c); }
					await write(chunk);
					for await (const rest of stream as AsyncIterable<Buffer>) {
						if (size + rest.length > MAX_FULL_BYTES) { break; }
						size += rest.length;
						await write(rest);
					}
					if (writeError) { throw writeError; }
					out.end();
					await closed;
					if (writeError) { throw writeError; }
					completed = true;
					return { bytes: headBytes, size, truncated: true, file };
				} finally {
					if (!completed) {
						out.destroy();
						fullFiles.delete(file);
						try { fs.rmSync(file, { force: true }); } catch { /* 이미 지워졌거나 잠김 */ }
					}
				}
			}
			chunks.push(chunk);
		}
		return { bytes: Buffer.concat(chunks), size, truncated: false };
	} finally {
		stream.destroy();
	}
}

function decodeText(bytes: Buffer, type: string, truncated: boolean): string {
	const charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(type)?.[1];
	try {
		return new TextDecoder(charset || 'utf-8').decode(bytes, { stream: truncated });
	} catch {
		return new TextDecoder().decode(bytes, { stream: truncated });
	}
}

const pairs = (raw: string[]) => Array.from({ length: raw.length / 2 }, (_, i) => [raw[i * 2], raw[i * 2 + 1]] as [string, string]);
