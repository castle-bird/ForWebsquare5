// Test 탭: Postman 스타일 API 테스트. 화면 Submission·DataMap·DataList로 요청을 만들고, 전송은 확장 호스트가 한다(vscode/apiTest.ts).
// 처음 열 때 불러오고(main.tsx React.lazy) 다른 탭에 다녀와도 작성 중인 요청·응답이 남는다(keepMounted)
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels';
import { clsx } from 'clsx';
import {
	API_METHODS, BODY_MODES, MAX_BODY_BYTES, activeEnv, dataCollections, emptyRequest, formatBytes, insertDataCollection, isTlsCertError,
	matchCookies, parseCookieString, parseCurl, parseSetCookie, prettyBody, prettyJson, prettyXml, queryParams, readCookies, resolveRequest, submissionDrafts, withParams,
	type ApiConfig, type ApiCookie, type ApiEnvironment, type ApiHistoryEntry, type ApiRequest, type ApiResponse, type BodyMode, type DataCollectionItem, type KeyValue, type SavedRequest,
} from '../../core/apiTest';
import { errorMessage } from '../../core/errors';
import type { ToWebview } from '../../core/protocol';
import type { XmlNode } from '../../core/xmlModel';
import { post, useEditorStore } from '../store';
import { Segmented } from './segmented';
import { EmptyState } from './emptyState';
import { ApiCodeEditor, type ApiCodeLang } from './apiCodeEditor';

/** 지금 편집 중인 요청의 출처 */
interface Source { kind: 'new' | 'submission' | 'saved' | 'history'; id?: string; name: string }
const SOURCE_LABEL: Record<Source['kind'], string> = { new: '새 요청', submission: 'Submission', saved: '저장된 요청', history: '최근 기록' };
const BODY_LABELS: Record<BodyMode, string> = { none: '없음', json: 'JSON', xml: 'XML', form: 'Form', raw: 'Raw' };
const BODY_OPTIONS = BODY_MODES.map(m => BODY_LABELS[m]);
const modeFromLabel = (label: string): BodyMode => BODY_MODES.find(m => BODY_LABELS[m] === label) ?? 'none';

const toast = (message: string) => useEditorStore.setState({ toast: { message, key: Date.now() } });
const newId = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
/** 저장된 요청 기본 이름: [GET] 요청1, [POST] 요청2 … */
const nextSavedName = (method: string, existing: readonly SavedRequest[]) => {
	let n = 1;
	while (existing.some(r => new RegExp(`^\\[[^\\]]+\\]\\s*요청${n}$`).test(r.name))) { n++; }
	return `[${method}] 요청${n}`;
};
/** 기록 표시용 이름: 메서드 + 경로({{baseUrl}}·쿼리 제외) */
const defaultName = (r: ApiRequest) => `${r.method} ${r.url.replace(/^\{\{[^}]*\}\}/, '').replace(/^[a-z][\w+.-]*:\/\/[^/]*/i, '').split('?')[0] || r.url || '/'}`;
const statusClass = (status?: number) => status ? `s${Math.floor(status / 100)}xx` : 'failed';
const headerOf = (res: ApiResponse, name: string) => res.headers.find(([k]) => k.toLowerCase() === name)?.[1] ?? '';
const hostOf = (url: string) => {
	try { return new URL(url).hostname; } catch { return ''; }
};

function copyText(text: string, done: string) {
	const fail = () => toast('클립보드에 복사하지 못했습니다.');
	if (navigator.clipboard?.writeText) { void navigator.clipboard.writeText(text).then(() => toast(done), fail); } else { fail(); }
}

function MethodBadge({ method }: { method: string }) {
	const short = method === 'DELETE' ? 'DEL' : method === 'OPTIONS' ? 'OPT' : method;
	return <span className={clsx('api-test-method-badge', method.toLowerCase())}>{short}</span>;
}

function TabStrip({ id, label, tabs, value, onChange, end }: { id: string; label: string; tabs: [string, ReactNode][]; value: string; onChange(name: string): void; end?: ReactNode }) {
	return (
		<div className="api-test-tabs">
			<div className="api-test-tablist" role="tablist" aria-label={label} onKeyDown={e => {
				const buttons = [...e.currentTarget.querySelectorAll('button')], current = buttons.indexOf(e.target as HTMLButtonElement);
				const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1
					: e.key === 'ArrowLeft' ? (current + buttons.length - 1) % buttons.length
					: e.key === 'ArrowRight' ? (current + 1) % buttons.length : undefined;
				if (next === undefined) { return; }
				e.preventDefault();
				buttons[next].focus();
				onChange(tabs[next][0]);
			}}>
				{tabs.map(([name, text]) => <button key={name} id={`${id}-${name}`} aria-controls={id} type="button" role="tab" aria-selected={value === name}
					tabIndex={value === name ? 0 : -1} className={clsx({ active: value === name })} onClick={() => onChange(name)}>{text}</button>)}
			</div>
			{end && <span className="api-test-tabs-end">{end}</span>}
		</div>
	);
}

/** 이름·값 행 표(Params·Headers·Form·공통 헤더). toggle: 행마다 보내기 체크 */
function KeyValueTable({ rows, onChange, toggle, keyHint = '이름', valueHint = '값', addLabel }: {
	rows: KeyValue[]; onChange(rows: KeyValue[]): void; toggle?: boolean; keyHint?: string; valueHint?: string; addLabel: string;
}) {
	const set = (i: number, patch: Partial<KeyValue>) => onChange(rows.map((r, j) => j === i ? { ...r, ...patch } : r));
	return (
		<div className="api-test-kv">
			{rows.map((r, i) => (
				<div key={i} className={clsx('api-test-kv-row', { off: toggle && !r.enabled })}>
					{toggle && <input type="checkbox" checked={r.enabled} aria-label="보내기" title={r.enabled ? '보냅니다. 끄면 보내지 않습니다.' : '보내지 않습니다.'} onChange={e => set(i, { enabled: e.target.checked })} />}
					<input value={r.key} placeholder={keyHint} aria-label={keyHint} spellCheck={false} onChange={e => set(i, { key: e.target.value })} />
					<input value={r.value} placeholder={valueHint} aria-label={valueHint} spellCheck={false} onChange={e => set(i, { value: e.target.value })} />
					<button type="button" className="icon codicon codicon-trash" title="행 삭제" aria-label="행 삭제" onClick={() => onChange(rows.filter((_, j) => j !== i))} />
				</div>
			))}
			<button type="button" className="api-test-add" onClick={() => onChange([...rows, { key: '', value: '', enabled: true }])}><span className="codicon codicon-add" aria-hidden="true" />{addLabel}</button>
		</div>
	);
}

export function TestPane({ root }: { root?: XmlNode }) {
	const [config, setConfig] = useState<ApiConfig>();
	const [savedRequests, setSavedRequests] = useState<SavedRequest[]>([]);
	const [cookies, setCookies] = useState<ApiCookie[]>([]);
	const [history, setHistory] = useState<ApiHistoryEntry[]>([]);
	const [req, setReq] = useState<ApiRequest>(emptyRequest);
	const [source, setSource] = useState<Source>({ kind: 'new', name: SOURCE_LABEL.new });
	/** Submission 초안을 수정한 내역(id → 요청). "초기화"로 버린다 */
	const [edits, setEdits] = useState<Record<string, ApiRequest>>({});
	const [reqTab, setReqTab] = useState('Params');
	const [resTab, setResTab] = useState('Body');
	const [bodyView, setBodyView] = useState('Pretty');
	const [sending, setSending] = useState<number>();
	const [result, setResult] = useState<{ response?: ApiResponse; error?: string }>();
	const [pop, setPop] = useState<'env' | 'cookies' | 'curl'>();
	const [sideOpen, setSideOpen] = useState(true);
	const [renaming, setRenaming] = useState<{ id: string; name: string; where: 'side' | 'title' }>();
	const side = usePanelRef();
	const urlInput = useRef<HTMLInputElement>(null);
	const seq = useRef(0);
	const waiting = useRef<number>(undefined);
	const lastSent = useRef<{ request: ApiRequest; env: ApiEnvironment | undefined }>(undefined);
	const drafts = useMemo(() => submissionDrafts(root), [root]);
	const dataInfo = useMemo(() => dataCollections(root), [root]);
	const env = activeEnv(config);
	const resolved = useMemo(() => resolveRequest(req, env), [req, env]);
	const response = result?.response;
	const canRetryInsecure = isTlsCertError(result?.error) && !req.insecure && lastSent.current?.request === req && lastSent.current.env === env;

	useEffect(() => {
		const on = (e: MessageEvent<ToWebview>) => {
			const msg = e.data;
			if (msg.type === 'apiConfig') { setConfig(msg.config); }
			if (msg.type === 'apiRequests') { setSavedRequests(msg.requests); }
			if (msg.type === 'apiCookies') { setCookies(msg.cookies); }
			if (msg.type === 'apiHistory') { setHistory(msg.history); }
			if (msg.type === 'apiResponse' && msg.id === waiting.current) {
				waiting.current = undefined;
				setSending(undefined);
				setResult({ response: msg.response, error: msg.error });
			}
		};
		window.addEventListener('message', on);
		post({ type: 'apiLoad' });
		return () => window.removeEventListener('message', on);
	}, []);

	const update = (next: ApiRequest) => {
		setReq(next);
		if (source.kind === 'submission' && source.id) {
			const id = source.id;
			setEdits(all => ({ ...all, [id]: next }));
		}
	};
	const patch = (part: Partial<ApiRequest>) => update({ ...req, ...part });
	const open = (request: ApiRequest, next: Source) => {
		if (waiting.current !== undefined) {
			post({ type: 'apiCancel', id: waiting.current });
			waiting.current = undefined;
			setSending(undefined);
		}
		setReq(request);
		setSource(next);
		setResult(undefined);
	};
	const sendRequest = (target: ApiRequest) => {
		const check = resolveRequest(target, env);
		if (!config || waiting.current !== undefined || check.missing.length) { return; }
		const id = ++seq.current;
		waiting.current = id;
		lastSent.current = { request: target, env };
		setSending(id);
		setResult(undefined);
		post({ type: 'apiSend', id, request: target });
	};
	const send = () => sendRequest(req);
	const retryInsecure = () => {
		const next: ApiRequest = { ...req, insecure: true };
		update(next);
		sendRequest(next);
	};
	const saveConfig = (next: ApiConfig) => {
		setConfig(next);
		post({ type: 'apiSaveConfig', config: next });
	};
	const saveRequests = (requests: SavedRequest[]) => {
		setSavedRequests(requests);
		post({ type: 'apiSaveRequests', requests });
	};
	const createNewRequest = () => {
		open(emptyRequest(), { kind: 'new', name: SOURCE_LABEL.new });
		setTimeout(() => {
			const input = urlInput.current;
			if (!input) { return; }
			input.focus();
			input.setSelectionRange(input.value.length, input.value.length);
		}, 0);
	};
	const saveAsNew = () => {
		const { id: _id, name: _name, ...plain } = req as SavedRequest;
		const item: SavedRequest = { ...plain, id: newId(), name: source.kind === 'submission' || source.kind === 'saved' ? source.name : nextSavedName(req.method, savedRequests) };
		saveRequests([...savedRequests, item]);
		setSource({ kind: 'saved', id: item.id, name: item.name });
		toast(`저장된 요청에 추가했습니다: ${item.name}`);
	};
	const saveCurrent = () => {
		if (source.kind === 'saved' && source.id && savedRequests.some(r => r.id === source.id)) {
			const id = source.id;
			saveRequests(savedRequests.map(r => r.id === id ? { ...req, id, name: r.name } : r));
			toast(`요청을 저장했습니다: ${source.name}`);
		} else {
			saveAsNew();
		}
	};
	const rename = () => {
		if (!renaming) { return; }
		const name = renaming.name.trim();
		if (name) {
			saveRequests(savedRequests.map(r => r.id === renaming.id ? { ...r, name } : r));
			if (source.kind === 'saved' && source.id === renaming.id) { setSource({ ...source, name }); }
		}
		setRenaming(undefined);
	};
	const saveVariable = (key: string, value: string) => {
		const name = key.trim();
		if (!config || !env || !name) {
			toast(!name ? '변수 이름을 입력해 주세요.' : '환경 변수를 먼저 선택해 주세요.');
			return;
		}
		const variables = env.variables.some(v => v.key === name) ? env.variables.map(v => v.key === name ? { ...v, value } : v) : [...env.variables, { key: name, value, secret: true }];
		saveConfig({ ...config, environments: config.environments.map(e => e === env ? { ...e, variables } : e) });
		toast(`${env.name} 환경의 {{${name}}} 변수에 저장했습니다.`);
	};
	const resetAllSubmissions = () => {
		setEdits({});
		const draft = source.kind === 'submission' && drafts.find(d => d.id === source.id);
		if (draft) { open(draft.request, source); }
		toast('화면 XML의 Submission 기준으로 다시 불러왔습니다.');
	};
	const resetCurrentSubmission = () => {
		if (source.kind !== 'submission' || !source.id) { return; }
		const id = source.id;
		const draft = drafts.find(d => d.id === id);
		if (!draft) { return; }
		setEdits(all => {
			const next = { ...all };
			delete next[id];
			return next;
		});
		open(draft.request, source);
		toast(`${id} 요청을 XML 기준으로 되돌렸습니다.`);
	};
	const importCurl = (text: string) => {
		try {
			const { request, insecure } = parseCurl(text.trim());
			open({ ...request, ...insecure && { insecure } }, { kind: 'new', name: defaultName(request) });
			toast('cURL 명령을 요청에 채웠습니다.');
			return true;
		} catch (e) {
			toast(`cURL을 가져오지 못했습니다: ${errorMessage(e)}`);
			return false;
		}
	};

	const envHeaders = env?.headers.filter(h => h.enabled && h.key.trim()).length ?? 0;
	const jarCookies = matchCookies(cookies, resolved.url, Date.now());
	const headerCookie = resolved.headers.find(([k, v]) => k.toLowerCase() === 'cookie' && v.trim())?.[1];
	const params = queryParams(req.url);
	const isSaved = source.kind === 'saved' && !!source.id && savedRequests.some(r => r.id === source.id);
	const isSubmissionEdited = source.kind === 'submission' && !!source.id && !!edits[source.id];

	return (
		<div className="api-test" onKeyDown={e => { if (e.key === 'Escape' && pop) { e.stopPropagation(); setPop(undefined); } }}>
			<div className="api-test-toolbar">
				<button type="button" className={clsx('icon codicon codicon-layout-sidebar-left', { active: sideOpen })} title={sideOpen ? '요청 목록 접기' : '요청 목록 펼치기'} aria-label="요청 목록" aria-expanded={sideOpen}
					onClick={() => { if (side.current?.isCollapsed()) { side.current.expand(); } else { side.current?.collapse(); } }} />
				<label className="api-test-env" title="사용할 환경 선택">
					<span className="codicon codicon-symbol-variable" aria-hidden="true" />
					<select value={config?.active ?? ''} aria-label="환경 선택" disabled={!config} onChange={e => config && saveConfig({ ...config, active: e.target.value })}>
						{config?.environments.map(e => <option key={e.name} value={e.name}>{e.name}</option>)}
					</select>
				</label>
				<button type="button" className={clsx('api-test-tool', { active: pop === 'env' })} title="환경 변수({{baseUrl}} 등)와 공통 헤더를 설정합니다." disabled={!config} onClick={() => setPop(p => p === 'env' ? undefined : 'env')}>
					<span className="codicon codicon-settings" aria-hidden="true" />환경 변수</button>
				<button type="button" className={clsx('api-test-tool', { active: pop === 'cookies' })} title="로그인 세션 쿠키(Cookie Jar)를 확인하거나 직접 입력합니다." onClick={() => setPop(p => p === 'cookies' ? undefined : 'cookies')}>
					<span className="codicon codicon-key" aria-hidden="true" />쿠키<span className="api-test-badge">{cookies.length}</span></button>
				<span className="api-test-spacer" />
				<button type="button" className={clsx('api-test-tool', { active: pop === 'curl' })} title="Chrome 개발자 도구의 Copy as cURL 명령을 붙여 넣어 요청을 채웁니다." onClick={() => setPop(p => p === 'curl' ? undefined : 'curl')}>
					<span className="codicon codicon-terminal" aria-hidden="true" />cURL 가져오기</button>
			</div>
			<Group orientation="horizontal" className="api-test-layout">
				<Panel id="api-test-side" panelRef={side} defaultSize={260} minSize={160} maxSize="45%" collapsible collapsedSize={0} onResize={size => setSideOpen(size.asPercentage > 0)}>
					<div className="api-test-side" inert={!sideOpen}>
						<section className="api-test-section">
							<header className="api-test-side-head">
								<span className="api-test-side-title">화면 Submission<span className="api-test-count">{drafts.length}</span></span>
								<button type="button" className="icon codicon codicon-refresh" title="화면 XML의 Submission 기준으로 다시 불러옵니다." aria-label="XML에서 다시 불러오기" onClick={resetAllSubmissions} />
							</header>
							{drafts.length ? drafts.map(d => (
								<button key={d.id} type="button" className={clsx('api-test-item', { active: source.kind === 'submission' && source.id === d.id })} title={d.action || '(action 없음)'}
									onClick={() => open(edits[d.id] ?? d.request, { kind: 'submission', id: d.id, name: d.id })}>
									<MethodBadge method={d.method} />
									<span className="api-test-item-body">
										<span className="api-test-item-name">{d.id}{edits[d.id] && <span className="api-test-edited" title="수정된 내용이 있습니다."> •</span>}</span>
										<span className="api-test-item-sub">{d.action || '(action 없음)'}</span>
									</span>
								</button>
							)) : <EmptyState compact icon="info">현재 화면에 Submission이 없습니다.</EmptyState>}
						</section>
						<section className="api-test-section">
							<header className="api-test-side-head">
								<span className="api-test-side-title">저장된 요청<span className="api-test-count">{savedRequests.length}</span></span>
								<button type="button" className="icon codicon codicon-add" title="새 API 요청 만들기" aria-label="새 요청 만들기" onClick={createNewRequest} />
							</header>
							{savedRequests.length ? savedRequests.map(r => renaming?.where === 'side' && renaming.id === r.id
								? <input key={r.id} className="api-test-rename" value={renaming.name} aria-label="요청 이름" autoFocus onChange={e => setRenaming({ ...renaming, name: e.target.value })}
									onBlur={rename} onKeyDown={e => { if (e.key === 'Enter') { rename(); } else if (e.key === 'Escape') { e.stopPropagation(); setRenaming(undefined); } }} />
								: <div key={r.id} className="api-test-item-wrap">
									<button type="button" className={clsx('api-test-item', { active: source.kind === 'saved' && source.id === r.id })} title={r.url}
										onClick={() => open(r, { kind: 'saved', id: r.id, name: r.name })}
										onDoubleClick={() => setRenaming({ id: r.id, name: r.name, where: 'side' })}>
										<MethodBadge method={r.method} />
										<span className="api-test-item-body">
											<span className="api-test-item-name">{r.name}</span>
											<span className="api-test-item-sub">{r.url}</span>
										</span>
									</button>
									<span className="api-test-item-actions">
										<button type="button" className="icon codicon codicon-edit" title="이름 변경" aria-label="이름 변경" onClick={() => setRenaming({ id: r.id, name: r.name, where: 'side' })} />
										<button type="button" className="icon codicon codicon-copy" title="복제" aria-label="복제" onClick={() => {
											const at = savedRequests.indexOf(r);
											saveRequests([...savedRequests.slice(0, at + 1), { ...r, id: newId(), name: `${r.name} 복사본` }, ...savedRequests.slice(at + 1)]);
										}} />
										<button type="button" className="icon codicon codicon-trash" title="삭제" aria-label="삭제" onClick={() => {
											saveRequests(savedRequests.filter(x => x.id !== r.id));
											if (source.kind === 'saved' && source.id === r.id) { setSource({ kind: 'new', name: r.name }); }
										}} />
									</span>
								</div>)
								: <EmptyState compact icon="bookmark">직접 만든 API 요청을 저장해 두고 반복 테스트하세요.</EmptyState>}
						</section>
						<section className="api-test-section">
							<header className="api-test-side-head">
								<span className="api-test-side-title">최근 기록<span className="api-test-count">{history.length}</span></span>
								<button type="button" className="icon codicon codicon-clear-all" title="최근 기록 비우기" aria-label="기록 비우기" disabled={!history.length} onClick={() => post({ type: 'apiClearHistory' })} />
							</header>
							{history.length ? history.map((h, i) => (
								<button key={`${h.at}-${i}`} type="button" className="api-test-item" title={h.url} onClick={() => open(h.request, { kind: 'history', name: defaultName(h.request) })}>
									<MethodBadge method={h.method} />
									<span className="api-test-item-body">
										<span className="api-test-item-name">{h.url.replace(/^[a-z]+:\/\/[^/]*/i, '') || h.url}</span>
										<span className="api-test-item-sub">{new Date(h.at).toLocaleTimeString('ko-KR', { hour12: false })}</span>
									</span>
									<span className={clsx('api-test-item-status', statusClass(h.status))}>{h.status ?? '오류'}</span>
								</button>
							)) : <EmptyState compact icon="history">전송한 요청 기록이 여기에 쌓입니다.</EmptyState>}
						</section>
					</div>
				</Panel>
				<Separator className={clsx('resizer', { collapsed: !sideOpen })} />
				<Panel id="api-test-main" minSize={260}>
					<Group orientation="vertical">
						<Panel id="api-test-request" defaultSize="55%" minSize={150}>
							<div className="api-test-request">
								<div className="api-test-title">
									<span className={clsx('api-test-source', source.kind)}>{SOURCE_LABEL[source.kind]}</span>
									{isSaved && renaming?.where === 'title' && renaming.id === source.id
										? <input className="api-test-title-rename" value={renaming.name} aria-label="요청 이름 변경" autoFocus
											onFocus={e => e.currentTarget.select()}
											onChange={e => setRenaming({ ...renaming, name: e.target.value })}
											onBlur={rename}
											onKeyDown={e => { if (e.key === 'Enter') { rename(); } else if (e.key === 'Escape') { e.stopPropagation(); setRenaming(undefined); } }} />
										: <span className={clsx('api-test-name', { editable: isSaved })}
											title={isSaved ? `${source.name} (더블클릭하여 이름 변경)` : source.name}
											onDoubleClick={() => { if (isSaved && source.id) { setRenaming({ id: source.id, name: source.name, where: 'title' }); } }}>{source.name}</span>}
									{isSubmissionEdited && <button type="button" className="api-test-chip" title="수정한 내용을 버리고 XML 기준으로 되돌립니다." onClick={resetCurrentSubmission}>
										<span className="codicon codicon-discard" aria-hidden="true" />XML 초기화</button>}
									{req.insecure && <button type="button" className="api-test-chip warn" title="이 요청은 HTTPS 인증서 검증을 건너뜁니다. 누르면 다시 검증합니다." onClick={() => patch({ insecure: false })}>
										<span className="codicon codicon-unlock" aria-hidden="true" />SSL 검증 꺼짐<span className="codicon codicon-close" aria-hidden="true" /></button>}
								</div>
								<form className="api-test-bar" onSubmit={e => { e.preventDefault(); send(); }}>
									<select className={clsx('api-test-method', req.method.toLowerCase())} value={req.method} aria-label="HTTP 메서드" onChange={e => patch({ method: e.target.value })}>
										{[...new Set([...API_METHODS, req.method])].map(m => <option key={m} value={m}>{m}</option>)}
									</select>
									<input ref={urlInput} className="api-test-url" value={req.url} placeholder="{{baseUrl}}/api/example.do" aria-label="요청 URL" spellCheck={false} onChange={e => patch({ url: e.target.value })} />
									{sending === undefined
										? <button type="submit" className="btn btn-primary api-test-send" title="요청 전송 (Enter)" disabled={!config || resolved.missing.length > 0}><span className="codicon codicon-send" aria-hidden="true" />전송</button>
										: <button type="button" className="btn btn-secondary api-test-cancel" onClick={() => post({ type: 'apiCancel', id: sending })}><span className="codicon codicon-debug-stop" aria-hidden="true" />취소</button>}
									<button type="button" className="btn btn-secondary api-test-save" disabled={!config}
										title={isSaved ? '현재 저장된 요청에 변경 내용을 덮어씁니다.' : '현재 요청을 저장된 요청 목록에 추가합니다.'} onClick={saveCurrent}>
										<span className="codicon codicon-save" aria-hidden="true" />{isSaved ? '저장' : '요청 저장'}</button>
								</form>
								{resolved.missing.length > 0 && <div className="api-test-warn">
									<span className="codicon codicon-warning" aria-hidden="true" />
									<span>{env ? `${env.name} 환경에` : '선택한 환경에'} 없는 변수: {resolved.missing.map(m => `{{${m}}}`).join(', ')}</span>
									<button type="button" className="api-test-link" onClick={() => setPop('env')}>환경 변수 설정</button>
								</div>}
								<TabStrip id="api-test-request-tabs" label="요청 설정" value={reqTab} onChange={setReqTab} tabs={[
									['Params', <>Params{params.length > 0 && <span className="api-test-tab-count">{params.length}</span>}</>],
									['Headers', <>Headers{req.headers.length > 0 && <span className="api-test-tab-count">{req.headers.length}</span>}</>],
									['Body', <>Body{req.bodyMode !== 'none' && <span className="api-test-tab-dot" aria-hidden="true" />}</>],
									['Cookies', <>Cookies<span className="api-test-tab-count">{req.cookie.trim() || headerCookie ? '직접' : jarCookies.length}</span></>],
								]} />
								<div id="api-test-request-tabs" className="api-test-tab-body" role="tabpanel" aria-labelledby={`api-test-request-tabs-${reqTab}`}>
									{reqTab === 'Params' && <KeyValueTable rows={params} onChange={rows => patch({ url: withParams(req.url, rows) })} addLabel="파라미터 추가" />}
									{reqTab === 'Headers' && <>
										<KeyValueTable rows={req.headers} toggle onChange={headers => patch({ headers })} keyHint="헤더 이름" addLabel="헤더 추가" />
										{envHeaders > 0 && <p className="api-test-note">{env!.name} 환경의 공통 헤더 {envHeaders}개도 함께 전송됩니다. 같은 이름이면 이 요청의 값이 우선합니다.</p>}
									</>}
									{reqTab === 'Body' && <BodyEditor req={req} dataItems={dataInfo.items} baseNode={dataInfo.baseNode} onChange={patch} />}
									{reqTab === 'Cookies' && <div className="api-test-cookies">
										<p className="api-test-note">{req.cookie.trim() ? '아래에 직접 입력한 Cookie 값만 전송합니다(Cookie Jar는 사용하지 않습니다).'
											: headerCookie ? 'Headers에 지정한 Cookie가 같은 이름의 Cookie Jar 값보다 우선합니다.'
												: jarCookies.length ? `Cookie Jar에서 이 주소와 일치하는 쿠키 ${jarCookies.length}개를 자동으로 붙여 전송합니다.` : '이 주소에 자동으로 붙을 쿠키가 Cookie Jar에 없습니다.'}</p>
										{!req.cookie.trim() && jarCookies.map(c => <div key={`${c.domain}${c.path}${c.name}`} className="api-test-cookie-line"><b>{c.name}</b>={c.value}<span className="api-test-item-sub">{c.domain}{c.path}</span></div>)}
										<label className="api-test-label" htmlFor="api-test-cookie">Cookie 직접 입력 <span className="api-test-item-sub">세미콜론(;) 또는 줄바꿈으로 구분 · 입력 시 Cookie Jar 대신 전송</span></label>
										<textarea id="api-test-cookie" className="api-test-code short" value={req.cookie} spellCheck={false} placeholder={'예: JSESSIONID=abc123; theme=dark'}
											onChange={e => patch({ cookie: e.target.value })} />
									</div>}
								</div>
							</div>
						</Panel>
						<Separator className="resizer" />
						<Panel id="api-test-response" minSize={100}>
							<div className="api-test-response">
								<div className="api-test-res-head" role="status">
									<span className="api-test-res-title">응답</span>
									{sending !== undefined ? <span className="api-test-pending"><span className="codicon codicon-loading codicon-modifier-spin" aria-hidden="true" />요청을 보내는 중…</span>
										: result?.error ? <span className="api-test-error">
											<span className="codicon codicon-error" aria-hidden="true" /><span>{result.error}</span>
											{canRetryInsecure && <button type="button" className="btn btn-secondary api-test-small" onClick={retryInsecure}>SSL 검증 끄고 다시 전송</button>}
										</span>
										: response ? <>
											<span className={clsx('api-test-status', statusClass(response.status))}>{response.status} {response.statusText}</span>
											<span className="api-test-meta" title="소요 시간">{response.timeMs} ms</span>
											<span className="api-test-meta" title="읽은 응답 크기">{response.truncated && '≥ '}{formatBytes(response.size)}</span>
											{response.redirects > 0 && <span className="api-test-meta" title={response.url}>리다이렉트 {response.redirects}회</span>}
										</> : null}
								</div>
								{response ? <>
									<TabStrip id="api-test-response-tabs" label="응답 결과" value={resTab} onChange={setResTab} tabs={[
										['Body', 'Body'],
										['Headers', <>Headers<span className="api-test-tab-count">{response.headers.length}</span></>],
										['Cookies', <>Cookies<span className="api-test-tab-count">{response.setCookies.length}</span></>],
									]} end={resTab === 'Body' && !response.binary && <>
										<Segmented value={bodyView} options={['Pretty', 'Raw']} aria-label="본문 보기" onChange={setBodyView} />
										<button type="button" className="icon codicon codicon-copy" title="응답 본문 복사" aria-label="응답 본문 복사" onClick={() => copyText(response.body, '응답 본문을 복사했습니다.')} />
									</>} />
									<div id="api-test-response-tabs" className="api-test-tab-body" role="tabpanel" aria-labelledby={`api-test-response-tabs-${resTab}`}>
										{resTab === 'Body' && <ResponseBody response={response} pretty={bodyView === 'Pretty'} />}
										{resTab === 'Headers' && <table className="api-test-table"><tbody>{response.headers.map(([k, v], i) => (
											<tr key={i}><th>{k}</th><td>{v}</td><td className="api-test-cell-action">
												<button type="button" className="icon codicon codicon-symbol-variable" title={`이 값을 {{${k.replace(/\W+/g, '_')}}} 환경 변수로 저장`} aria-label="환경 변수로 저장" onClick={() => saveVariable(k.replace(/\W+/g, '_'), v)} />
											</td></tr>))}</tbody></table>}
										{resTab === 'Cookies' && (response.setCookies.length ? <table className="api-test-table"><tbody>{response.setCookies.map(({ header: raw, url }, i) => {
											const c = parseSetCookie(raw, url, Date.now());
											return <tr key={i}><th>{c?.name ?? '(무시됨)'}</th><td title={raw}>{c ? c.value : raw}</td><td className="api-test-item-sub">{c && [c.domain + c.path, c.httpOnly && 'HttpOnly', c.secure && 'Secure', c.expires === undefined ? '세션' : new Date(c.expires).toLocaleString('ko-KR')].filter(Boolean).join(' · ')}</td></tr>;
										})}</tbody></table> : <EmptyState compact icon="info">응답에 포함된 Set-Cookie가 없습니다.</EmptyState>)}
									</div>
								</> : sending === undefined && !result?.error && <div className="api-test-res-empty"><EmptyState icon="send">요청을 전송하면 응답 결과가 여기에 표시됩니다.</EmptyState></div>}
							</div>
						</Panel>
					</Group>
				</Panel>
			</Group>
			{pop === 'env' && config && <EnvPop config={config} onClose={() => setPop(undefined)} onSave={next => { saveConfig(next); setPop(undefined); }} />}
			{pop === 'cookies' && <CookiePop cookies={cookies} url={resolved.url} onClose={() => setPop(undefined)} />}
			{pop === 'curl' && <CurlImportPop onClose={() => setPop(undefined)} onImport={text => { if (importCurl(text)) { setPop(undefined); } }} />}
		</div>
	);
}

function BodyEditor({ req, dataItems, baseNode, onChange }: {
	req: ApiRequest; dataItems: DataCollectionItem[]; baseNode?: string; onChange(part: Partial<ApiRequest>): void;
}) {
	const [pickerOpen, setPickerOpen] = useState(false);
	const pickerRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!pickerOpen) { return; }
		const onDown = (e: PointerEvent) => {
			if (!pickerRef.current?.contains(e.target as Node)) { setPickerOpen(false); }
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') { e.stopPropagation(); setPickerOpen(false); }
		};
		window.addEventListener('pointerdown', onDown);
		window.addEventListener('keydown', onKey);
		return () => {
			window.removeEventListener('pointerdown', onDown);
			window.removeEventListener('keydown', onKey);
		};
	}, [pickerOpen]);

	const formatJson = () => {
		try {
			onChange({ body: prettyJson(req.body) });
		} catch (e) {
			toast(`JSON 형식이 올바르지 않습니다: ${errorMessage(e)}`);
		}
	};
	const pickData = (item: DataCollectionItem) => {
		onChange(insertDataCollection(req, item, baseNode));
		setPickerOpen(false);
		toast(`${item.id} (${item.kind === 'dataList' ? 'DataList' : 'DataMap'}) 구조를 본문에 넣었습니다.`);
	};
	const hasContent = req.bodyMode === 'form' ? req.form.length > 0 : req.body.length > 0;

	return (
		<div className="api-test-body-editor">
			<div className="api-test-row">
				<Segmented value={BODY_LABELS[req.bodyMode]} options={BODY_OPTIONS} aria-label="본문 형식" onChange={label => onChange({ bodyMode: modeFromLabel(label) })} />
				<div ref={pickerRef} className="api-test-picker">
					<button type="button" className={clsx('btn btn-secondary api-test-small', { active: pickerOpen })} disabled={!dataItems.length}
						title={dataItems.length ? '현재 화면의 DataMap·DataList 구조를 본문에 넣습니다.' : '현재 화면에 DataMap·DataList가 없습니다.'}
						aria-haspopup="menu" aria-expanded={pickerOpen} onClick={() => setPickerOpen(o => !o)}>
						<span className="codicon codicon-symbol-structure" aria-hidden="true" />데이터 가져오기<span className="codicon codicon-chevron-down" aria-hidden="true" />
					</button>
					{pickerOpen && <div className="api-test-picker-menu" role="menu" aria-label="DataMap·DataList 가져오기">
						<div className="api-test-picker-hint">항목을 선택하면 현재 본문에 구조를 추가합니다.</div>
						{dataItems.map(item => (
							<button key={item.id} type="button" role="menuitem" className="api-test-picker-item" onClick={() => pickData(item)}>
								<span className={clsx('api-test-dc-badge', item.kind)}>{item.kind === 'dataList' ? 'DataList' : 'DataMap'}</span>
								<span className="api-test-picker-id">{item.id}</span>
								<span className="api-test-picker-fields">{item.fields.length ? `${item.fields.slice(0, 4).join(', ')}${item.fields.length > 4 ? ` 외 ${item.fields.length - 4}개` : ''}` : '(필드 없음)'}</span>
							</button>
						))}
					</div>}
				</div>
				{req.bodyMode === 'json' && <button type="button" className="btn btn-secondary api-test-small" onClick={formatJson}><span className="codicon codicon-json" aria-hidden="true" />JSON 포맷</button>}
				{req.bodyMode === 'xml' && <button type="button" className="btn btn-secondary api-test-small" onClick={() => onChange({ body: prettyXml(req.body) })}><span className="codicon codicon-list-tree" aria-hidden="true" />XML 정렬</button>}
				{hasContent && <button type="button" className="icon codicon codicon-clear-all" title="본문 비우기" aria-label="본문 비우기" onClick={() => onChange(req.bodyMode === 'form' ? { form: [] } : { body: '' })} />}
			</div>
			{req.bodyMode === 'none' ? <p className="api-test-note">본문 없이 전송합니다. JSON·XML·Form을 선택하거나 위 "데이터 가져오기"로 DataMap·DataList 구조를 바로 넣을 수 있습니다.</p>
				: req.bodyMode === 'form' ? <KeyValueTable rows={req.form} toggle onChange={form => onChange({ form })} keyHint="필드 이름" addLabel="필드 추가" />
				: <ApiCodeEditor value={req.body} lang={req.bodyMode} ariaLabel="요청 본문" placeholder={req.bodyMode === 'json' ? '{\n  "key": "value"\n}' : undefined} onChange={body => onChange({ body })} />}
		</div>
	);
}

function ResponseBody({ response, pretty }: { response: ApiResponse; pretty: boolean }) {
	const type = headerOf(response, 'content-type');
	const text = useMemo(() => pretty ? prettyBody(response.body, type) : response.body, [pretty, response.body, type]);
	const isJson = useMemo(() => {
		try { JSON.parse(response.body); return true; } catch { return false; }
	}, [response.body]);
	const lang: ApiCodeLang = isJson || /json/i.test(type) ? 'json' : /xml|html/i.test(type) || response.body.trimStart().startsWith('<') ? 'xml' : 'raw';
	if (response.binary) {
		return <EmptyState icon="file-binary">글자가 아닌 응답({type || '형식 모름'})이라 본문을 표시하지 않습니다.</EmptyState>;
	}
	return (
		<div className="api-test-res-body">
			{response.truncated && <p className="api-test-warn"><span className="codicon codicon-warning" aria-hidden="true" />응답이 {formatBytes(MAX_BODY_BYTES)}를 넘어 앞부분만 표시합니다.</p>}
			<ApiCodeEditor value={text} lang={lang} readOnly ariaLabel="응답 본문" />
		</div>
	);
}

function PopFrame({ title, icon, onClose, children, foot }: { title: string; icon: string; onClose(): void; children: ReactNode; foot?: ReactNode }) {
	return (
		<div className="api-test-pop" role="dialog" aria-label={title}>
			<header className="api-test-pop-head"><span className={`codicon codicon-${icon}`} aria-hidden="true" /><span className="api-test-pop-title">{title}</span>
				<button type="button" className="icon codicon codicon-close" title="닫기 (Esc)" aria-label="닫기" onClick={onClose} /></header>
			<div className="api-test-pop-body">{children}</div>
			{foot && <footer className="api-test-pop-foot">{foot}</footer>}
		</div>
	);
}

function EnvPop({ config, onSave, onClose }: { config: ApiConfig; onSave(config: ApiConfig): void; onClose(): void }) {
	const [draft, setDraft] = useState(config);
	const [at, setAt] = useState(() => Math.max(0, config.environments.findIndex(e => e.name === config.active)));
	const env = draft.environments[at] ?? draft.environments[0];
	const setEnv = (part: Partial<ApiEnvironment>) => setDraft(d => ({
		...d, active: part.name !== undefined && d.active === env.name ? part.name : d.active,
		environments: d.environments.map(e => e === env ? { ...e, ...part } : e),
	}));
	const names = draft.environments.map(e => e.name.trim());
	const problem = names.some(n => !n) ? '환경 이름을 입력해 주세요.' : new Set(names).size !== names.length ? '환경 이름이 겹칩니다.' : undefined;
	const add = () => {
		let n = draft.environments.length + 1;
		while (names.includes(`env${n}`)) { n++; }
		setDraft(d => ({ ...d, environments: [...d.environments, { name: `env${n}`, variables: env.variables.map(v => ({ ...v, value: '' })), headers: [] }] }));
		setAt(draft.environments.length);
	};
	const remove = () => {
		const rest = draft.environments.filter(e => e !== env);
		setDraft(d => ({ ...d, environments: rest, active: d.active === env.name ? rest[0].name : d.active }));
		setAt(0);
	};
	const setVar = (i: number, part: Partial<ApiEnvironment['variables'][number]>) => setEnv({ variables: env.variables.map((v, j) => j === i ? { ...v, ...part } : v) });
	const save = () => onSave({
		...draft, environments: draft.environments.map(e => ({ ...e, name: e.name.trim(), variables: e.variables.filter(v => v.key.trim()).map(v => ({ ...v, key: v.key.trim() })) })),
		active: draft.active.trim(),
	});
	return (
		<PopFrame title="환경 변수 설정" icon="symbol-variable" onClose={onClose} foot={<>
			{problem && <span className="api-test-error">{problem}</span>}
			<span className="api-test-spacer" />
			<button type="button" className="btn btn-secondary" onClick={onClose}>취소</button>
			<button type="button" className="btn btn-primary" disabled={!!problem} onClick={save}>저장</button>
		</>}>
			<div className="api-test-row">
				<select value={at} aria-label="편집할 환경" onChange={e => setAt(Number(e.target.value))}>
					{draft.environments.map((e, i) => <option key={i} value={i}>{e.name || '(이름 없음)'}</option>)}
				</select>
				<input value={env.name} aria-label="환경 이름" placeholder="환경 이름" onChange={e => setEnv({ name: e.target.value })} />
				<button type="button" className="btn-icon codicon codicon-add" title="환경 추가(현재 환경의 변수 이름 복사)" aria-label="환경 추가" onClick={add} />
				<button type="button" className="btn-icon codicon codicon-trash" title="이 환경 삭제" aria-label="환경 삭제" disabled={draft.environments.length < 2} onClick={remove} />
			</div>
			<h4 className="api-test-label">환경 변수 <span className="api-test-item-sub">URL·헤더·본문에서 {'{{변수명}}'}으로 사용합니다. 자물쇠를 켜면 값을 가립니다.</span></h4>
			<div className="api-test-kv">
				{env.variables.map((v, i) => (
					<div key={i} className="api-test-kv-row">
						<input value={v.key} placeholder="이름 (예: baseUrl)" aria-label="변수 이름" spellCheck={false} onChange={e => setVar(i, { key: e.target.value })} />
						<input value={v.value} type={v.secret ? 'password' : 'text'} placeholder="값" aria-label="변수 값" spellCheck={false} onChange={e => setVar(i, { value: e.target.value })} />
						<button type="button" className={clsx('icon codicon', v.secret ? 'codicon-lock active' : 'codicon-unlock')} aria-pressed={!!v.secret}
							title={v.secret ? '값을 가립니다.' : '누르면 값을 가립니다.'} aria-label="비밀 값" onClick={() => setVar(i, { secret: !v.secret || undefined })} />
						<button type="button" className="icon codicon codicon-trash" title="변수 삭제" aria-label="변수 삭제" onClick={() => setEnv({ variables: env.variables.filter((_, j) => j !== i) })} />
					</div>
				))}
				<button type="button" className="api-test-add" onClick={() => setEnv({ variables: [...env.variables, { key: '', value: '' }] })}><span className="codicon codicon-add" aria-hidden="true" />변수 추가</button>
			</div>
			<h4 className="api-test-label">공통 헤더 <span className="api-test-item-sub">이 환경의 모든 요청에 자동으로 포함됩니다.</span></h4>
			<KeyValueTable rows={env.headers} toggle onChange={headers => setEnv({ headers })} keyHint="헤더 이름" addLabel="공통 헤더 추가" />
			<label className="api-test-row api-test-label">응답 대기 시간(ms)
				<input type="number" min={1000} step={1000} value={draft.timeoutMs} aria-label="응답 대기 시간" onChange={e => setDraft(d => ({ ...d, timeoutMs: Number(e.target.value) || d.timeoutMs }))} />
			</label>
		</PopFrame>
	);
}

function CookiePop({ cookies, url, onClose }: { cookies: ApiCookie[]; url: string; onClose(): void }) {
	const host = hostOf(url);
	const [form, setForm] = useState({ name: '', value: '', domain: host, path: '/' });
	const [raw, setRaw] = useState('');
	const addOne = () => {
		const domain = form.domain.trim().toLowerCase().replace(/^\./, '');
		if (!form.name.trim() || !domain) {
			toast('쿠키 이름과 도메인을 입력해 주세요.');
			return;
		}
		const add = readCookies([{ name: form.name.trim(), value: form.value, domain, path: form.path, hostOnly: !form.domain.trim().startsWith('.') }]);
		if (!add.length) { toast('쿠키 이름·값·도메인을 확인해 주세요.'); return; }
		post({ type: 'apiSetCookies', add });
		setForm({ ...form, name: '', value: '' });
	};
	const addRaw = () => {
		const parsed = parseCookieString(raw, `http://${form.domain.trim().replace(/^\./, '') || host || 'localhost'}/`);
		if (!parsed.length) {
			toast('이름=값 형태의 쿠키를 찾지 못했습니다.');
			return;
		}
		post({ type: 'apiSetCookies', add: parsed });
		setRaw('');
		toast(`쿠키 ${parsed.length}개를 추가했습니다.`);
	};
	return (
		<PopFrame title={`쿠키 관리 (${cookies.length})`} icon="key" onClose={onClose} foot={<>
			<span className="api-test-item-sub">모든 화면의 Test 탭이 공유하며 VS Code를 닫으면 초기화됩니다.</span>
			<span className="api-test-spacer" />
			<button type="button" className="btn btn-secondary" disabled={!cookies.length} onClick={() => post({ type: 'apiSetCookies', clear: true })}><span className="codicon codicon-clear-all" aria-hidden="true" />전체 비우기</button>
		</>}>
			{cookies.length ? <table className="api-test-table api-test-jar"><thead><tr><th>이름</th><th>값</th><th>도메인·경로</th><th>만료</th><th /></tr></thead><tbody>
				{cookies.map(c => (
					<tr key={`${c.domain}${c.path}${c.name}`}>
						<th>{c.name}</th>
						<td><input key={c.value} defaultValue={c.value} aria-label={`${c.name} 값`} spellCheck={false}
							onBlur={e => {
								if (e.target.value === c.value) { return; }
								const add = readCookies([{ ...c, value: e.target.value }]);
								if (add.length) { post({ type: 'apiSetCookies', add }); }
								else { e.target.value = c.value; toast('쿠키 값을 확인해 주세요.'); }
							}} /></td>
						<td className="api-test-item-sub">{c.hostOnly ? '' : '.'}{c.domain}{c.path}{c.secure ? ' · Secure' : ''}{c.httpOnly ? ' · HttpOnly' : ''}</td>
						<td className="api-test-item-sub">{c.expires === undefined ? '세션' : new Date(c.expires).toLocaleString('ko-KR')}</td>
						<td className="api-test-cell-action"><button type="button" className="icon codicon codicon-trash" title="쿠키 삭제" aria-label={`${c.name} 삭제`} onClick={() => post({ type: 'apiSetCookies', remove: [c] })} /></td>
					</tr>
				))}
			</tbody></table> : <EmptyState compact icon="info">저장된 쿠키가 없습니다. 로그인 요청을 보내면 받은 쿠키가 여기에 자동으로 저장됩니다.</EmptyState>}
			<h4 className="api-test-label">쿠키 직접 추가</h4>
			<form className="api-test-row api-test-cookie-form" onSubmit={e => { e.preventDefault(); addOne(); }}>
				<input value={form.name} placeholder="이름" aria-label="쿠키 이름" onChange={e => setForm({ ...form, name: e.target.value })} />
				<input value={form.value} placeholder="값" aria-label="쿠키 값" onChange={e => setForm({ ...form, value: e.target.value })} />
				<input value={form.domain} placeholder="도메인 (.으로 시작하면 하위 도메인 포함)" aria-label="쿠키 도메인" onChange={e => setForm({ ...form, domain: e.target.value })} />
				<input value={form.path} placeholder="경로" aria-label="쿠키 경로" onChange={e => setForm({ ...form, path: e.target.value })} />
				<button type="submit" className="btn btn-secondary">추가</button>
			</form>
			<textarea className="api-test-code short" value={raw} spellCheck={false} aria-label="Cookie 문자열" placeholder="브라우저에서 복사한 Cookie 문자열 붙여 넣기 (예: JSESSIONID=abc; theme=dark)" onChange={e => setRaw(e.target.value)} />
			<div className="api-test-row"><span className="api-test-spacer" /><button type="button" className="btn btn-secondary" disabled={!raw.trim()} onClick={addRaw}>문자열로 쿠키 추가</button></div>
		</PopFrame>
	);
}

function CurlImportPop({ onImport, onClose }: { onImport(text: string): void; onClose(): void }) {
	const [text, setText] = useState('');
	return (
		<PopFrame title="cURL 가져오기" icon="terminal" onClose={onClose} foot={<>
			<span className="api-test-item-sub">Chrome 개발자 도구 &gt; Network &gt; Copy as cURL (bash·cmd) 지원</span>
			<span className="api-test-spacer" />
			<button type="button" className="btn btn-secondary" onClick={onClose}>취소</button>
			<button type="button" className="btn btn-primary" disabled={!text.trim()} onClick={() => onImport(text)}>가져오기</button>
		</>}>
			<textarea className="api-test-code" value={text} autoFocus spellCheck={false} aria-label="cURL 명령"
				placeholder={"curl 'http://localhost:8080/api/login.do' \\\n  -H 'Content-Type: application/json' \\\n  --data-raw '{\"id\":\"user\"}'"}
				onChange={e => setText(e.target.value)} />
		</PopFrame>
	);
}
