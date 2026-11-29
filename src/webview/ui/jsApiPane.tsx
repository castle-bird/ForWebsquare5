// Script 탭 안 JS API 패널: 공통 JS(config.xml) · WebSquare API 목록 탐색, JSDoc 열람, 복사·Script 삽입·정의 파일 열기
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { callSnippet, extractModuleApis, extractScriptApis, filterJsApi, groupJsApi, jsApiLine, searchTerms, type JsApiGroupMode, type JsApiItem, type JsApiSource } from '../../core/jsApi';
import { post, useEditorStore } from '../store';
import { EmptyState } from './emptyState';

/** 묶음 접힘: base가 기본 상태, toggled는 그와 반대인 묶음 키 */
interface Fold { base: boolean; toggled: ReadonlySet<string> }
const CLOSED: Fold = { base: false, toggled: new Set() };
const OPEN: Fold = { base: true, toggled: new Set() };

/**
 * JS API 패널의 보기 상태. 패널을 닫으면 마운트되지 않으므로 App이 들고 있어 다시 열어도 유지된다.
 * 처음과 종류·묶기 기준을 바꿀 때는 모두 접고, 검색 중에는 검색어마다 모두 펼친 상태에서 따로 접고 편다(검색을 지우면 원래 접힘으로)
 */
export function useJsApiView() {
	const [source, setSource] = useState<JsApiSource>('common');
	const [groupMode, setGroupMode] = useState<JsApiGroupMode>('scope');
	const [query, setQuery] = useState('');
	const [selectedId, setSelectedId] = useState<string>();
	/** 검색 중에 고른 항목인지: 검색을 지울 때 그 묶음을 펼쳐 계속 보이게 한다 */
	const [pickedInSearch, setPickedInSearch] = useState(false);
	const [browseFold, setBrowseFold] = useState(CLOSED);
	const [searchFold, setSearchFold] = useState({ key: '', fold: OPEN });
	const searchKey = query.trim().toLowerCase();
	const fold = searchKey ? searchFold.key === searchKey ? searchFold.fold : OPEN : browseFold;
	const setFold = (next: Fold) => searchKey ? setSearchFold({ key: searchKey, fold: next }) : setBrowseFold(next);
	const toggle = (f: Fold, key: string): Fold => {
		const toggled = new Set(f.toggled);
		if (!toggled.delete(key)) { toggled.add(key); }
		return { base: f.base, toggled };
	};
	return {
		source, groupMode, query, selectedId,
		isOpen: (key: string) => fold.toggled.has(key) !== fold.base,
		toggle: (key: string) => setFold(toggle(fold, key)),
		setAll: (open: boolean) => setFold(open ? OPEN : CLOSED),
		setSelectedId: (id?: string) => {
			setSelectedId(id);
			setPickedInSearch(!!searchKey);
		},
		/** 검색 중 고른 항목의 묶음(revealKey)은 검색을 지울 때 접혀 있으면 펼친다 */
		setQuery: (next: string, revealKey?: string) => {
			if (searchKey && !next.trim() && pickedInSearch && revealKey && browseFold.toggled.has(revealKey) === browseFold.base) {
				setBrowseFold(toggle(browseFold, revealKey));
			}
			setQuery(next);
		},
		setSource: (next: JsApiSource) => {
			if (next === source) { return; }
			setSource(next);
			setSelectedId(undefined);
			setBrowseFold(CLOSED);
		},
		setGroupMode: (next: JsApiGroupMode) => {
			if (next === groupMode) { return; }
			setGroupMode(next);
			setBrowseFold(CLOSED);
		},
	};
}
export type JsApiView = ReturnType<typeof useJsApiView>;

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlightText(text: string, terms: string[]): ReactNode {
	if (!text || !terms.length) { return text; }
	const re = new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'gi');
	const parts = text.split(re);
	return parts.map((part, i) => i % 2 === 1 ? <mark key={i} className="tree-hit">{part}</mark> : part);
}

/** 클립보드에 호출문을 복사하고 토스트로 알린다 */
function copyCall(item: JsApiItem) {
	const notify = () => useEditorStore.setState({ toast: { message: `복사했습니다: ${item.callText}`, key: Date.now() } });
	if (navigator.clipboard?.writeText) {
		void navigator.clipboard.writeText(item.callText).then(notify, notify);
	} else {
		notify();
	}
}

/** 호출 대상 이름(예: `com.util.isEmpty`, `$p.getComponentById`, uiplugin은 메서드 이름만) */
const fullName = (item: JsApiItem) => item.callText.slice(0, item.callText.indexOf('('));
const fileOf = (path: string) => path.split(/[\\/]/).at(-1) ?? path;

export function JsApiPane({ view, canInsert, onClose, onInsertScript }: {
	view: JsApiView;
	canInsert: boolean;
	onClose(): void;
	/** text: 호출문, snippet: 인자 자리를 Tab으로 옮겨 다니는 CodeMirror 스니펫(인자가 없으면 없음) */
	onInsertScript(text: string, snippet?: string): void;
}) {
	const modules = useEditorStore(s => s.modules);
	const api = useEditorStore(s => s.api);
	const { source, query, selectedId } = view;
	const listRef = useRef<HTMLDivElement>(null);

	const commonItems = useMemo(() => extractModuleApis(modules?.files), [modules?.files]);
	const wsItems = useMemo(() => extractScriptApis(api?.api), [api?.api]);
	const activeItems = source === 'common' ? commonItems : wsItems;
	const filtered = useMemo(() => filterJsApi(activeItems, query), [activeItems, query]);
	const groupMode: JsApiGroupMode = source === 'common' ? view.groupMode : 'scope';
	const groups = useMemo(() => groupJsApi(filtered, groupMode), [filtered, groupMode]);
	const terms = useMemo(() => searchTerms(query), [query]);
	// 맨 앞 이름(com·lib 등)이 둘 이상이면 그 단위로 제목을 단다
	const sectioned = groupMode === 'scope' && new Set(groups.map(g => g.section)).size > 1;
	const groupKeyOf = (id?: string) => groups.find(g => g.items.some(i => i.id === id))?.key;

	// 펼친 항목이 보이게 스크롤(검색 Enter·키보드 이동으로 고른 경우 포함)
	useEffect(() => {
		listRef.current?.querySelector('.jsapi-entry.open')?.scrollIntoView({ block: 'nearest' });
	}, [selectedId]);

	const insert = (item: JsApiItem) => onInsertScript(item.callText, callSnippet(item));
	const openLocation = (item: JsApiItem) => {
		if (item.location) { post({ type: 'openModule', ...item.location }); }
	};
	const changeQuery = (next: string) => view.setQuery(next, groupKeyOf(selectedId));
	const focusRow = (id: string) => requestAnimationFrame(() =>
		listRef.current?.querySelector<HTMLElement>(`.jsapi-row[data-id="${CSS.escape(id)}"]`)?.focus());

	/** 목록 키보드 이동: ↑↓ Home End로 줄 이동, → 묶음 펼치기·첫 항목, ← 접기·상위 묶음 */
	const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
		const rows = [...listRef.current?.querySelectorAll<HTMLElement>('[data-nav]') ?? []];
		const at = rows.indexOf(document.activeElement as HTMLElement);
		if (at < 0) { return; }
		const cur = rows[at], isGroup = cur.dataset.nav === 'group', group = cur.dataset.group;
		const go = (i: number) => rows[Math.max(0, Math.min(rows.length - 1, i))]?.focus();
		const keys: Record<string, () => void> = {
			ArrowDown: () => go(at + 1),
			ArrowUp: () => go(at - 1),
			Home: () => go(0),
			End: () => go(rows.length - 1),
			ArrowRight: () => {
				if (isGroup && !view.isOpen(group!)) { view.toggle(group!); } else if (isGroup) { go(at + 1); }
			},
			ArrowLeft: () => {
				if (isGroup) {
					if (view.isOpen(group!)) { view.toggle(group!); }
				} else if (cur.dataset.id === selectedId) {
					view.setSelectedId(undefined);
				} else {
					rows.slice(0, at).reverse().find(r => r.dataset.nav === 'group')?.focus();
				}
			},
		};
		if (keys[e.key]) {
			e.preventDefault();
			keys[e.key]();
		}
	};

	const warning = source === 'common' ? modules?.error : api?.error;
	const loading = source === 'common' ? !modules : !api;

	return (
		<div className="jsapi-pane">
			<div className="jsapi-title">
				<span className="jsapi-title-text">JS API</span>
				<button type="button" className="icon codicon codicon-expand-all" title="모두 펼치기" aria-label="모두 펼치기" onClick={() => view.setAll(true)} />
				<button type="button" className="icon codicon codicon-collapse-all" title="모두 접기" aria-label="모두 접기" onClick={() => view.setAll(false)} />
				<button type="button" className="icon codicon codicon-close" title="JS API 닫기" aria-label="JS API 닫기" onClick={onClose} />
			</div>
			<div className="jsapi-head">
				<div className="palette-search tree-search jsapi-search">
					<input type="search" value={query} placeholder="함수명·설명·파라미터 검색" aria-label="JS API 검색"
						onChange={e => changeQuery(e.target.value)}
						onKeyDown={e => {
							if (e.key === 'Escape' && query) {
								e.preventDefault();
								e.stopPropagation();
								changeQuery('');
							} else if (e.key === 'Enter' && !e.nativeEvent.isComposing && groups.length) {
								// 첫 결과를 펼치고 목록으로 넘어간다
								e.preventDefault();
								const first = groups[0].items[0];
								if (!view.isOpen(groups[0].key)) { view.toggle(groups[0].key); }
								view.setSelectedId(first.id);
								focusRow(first.id);
							} else if (e.key === 'ArrowDown' && !e.nativeEvent.isComposing) {
								e.preventDefault();
								listRef.current?.querySelector<HTMLElement>('[data-nav]')?.focus();
							}
						}} />
				</div>
				<div className="jsapi-filters">
					<div className="segmented jsapi-seg" role="radiogroup" aria-label="API 종류">
						<button type="button" role="radio" aria-checked={source === 'common'} onClick={() => view.setSource('common')}>공통 JS</button>
						<button type="button" role="radio" aria-checked={source === 'ws'} onClick={() => view.setSource('ws')}>WS API</button>
					</div>
					{source === 'common' && (
						<div className="segmented jsapi-seg" role="radiogroup" aria-label="묶기 기준">
							<button type="button" role="radio" aria-checked={groupMode === 'scope'} title="객체(네임스페이스)별로 묶기" onClick={() => view.setGroupMode('scope')}>스코프</button>
							<button type="button" role="radio" aria-checked={groupMode === 'file'} title="정의 파일별로 묶기" onClick={() => view.setGroupMode('file')}>파일</button>
						</div>
					)}
					<span className="jsapi-count" title={terms.length ? `검색 결과 ${filtered.length}개 / 전체 ${activeItems.length}개` : `전체 ${activeItems.length}개`}>
						{terms.length ? `${filtered.length} / ${activeItems.length}` : activeItems.length}
					</span>
				</div>
			</div>

			{warning && <p className="warning jsapi-warning" title={warning}>{warning}</p>}

			<div className="jsapi-list" ref={listRef} role="tree" aria-label="JS API 목록" onKeyDown={onListKey}>
				{loading ? (
					<EmptyState kind="loading">불러오는 중…</EmptyState>
				) : !activeItems.length ? (
					<EmptyState hint={source === 'common' ? 'websquare/config.xml의 <engine><module>에 등록된 공통 JS를 표시합니다.' : 'WebSquare API 문서 폴더를 설정하면 여기에 표시됩니다.'}>
						{source === 'common' ? '등록된 공통 JS가 없습니다' : 'WebSquare API가 없습니다'}
					</EmptyState>
				) : !groups.length ? (
					<EmptyState kind="search" hint="Esc로 검색을 지울 수 있습니다">검색 결과 없음</EmptyState>
				) : (
					groups.map((group, i) => {
						const open = view.isOpen(group.key);
						return (
							<Fragment key={group.key}>
							{sectioned && group.section !== groups[i - 1]?.section && <div className="jsapi-section" role="presentation">{highlightText(group.section!, terms)}</div>}
							<div className="jsapi-group" role="none">
								<button type="button" className="jsapi-group-row" role="treeitem" aria-expanded={open} data-nav="group" data-group={group.key}
									title={group.title} onClick={() => view.toggle(group.key)}>
									<span className={clsx('codicon jsapi-chev', open ? 'codicon-chevron-down' : 'codicon-chevron-right')} aria-hidden="true" />
									<span className={clsx('codicon jsapi-group-icon', groupMode === 'file' ? 'codicon-file-code' : 'codicon-symbol-namespace')} aria-hidden="true" />
									{/* VS Code 트리처럼 이름 뒤에 흐린 보조 표시(폴더·파일), 넘치면 보조 표시부터 줄어든다 */}
									<span className="jsapi-group-label">
										<span className="jsapi-group-name">{highlightText(group.label, terms)}</span>
										{group.hint && <span className="jsapi-group-hint">{group.hint}</span>}
									</span>
									<span className="jsapi-group-count" aria-label={`${group.items.length}개`}>{group.items.length}</span>
								</button>
								{open && (
									<div className="jsapi-items" role="group">
										{group.items.map(item => {
											const expanded = selectedId === item.id;
											const line = jsApiLine(item, terms);
											const toggleCard = () => view.setSelectedId(expanded ? undefined : item.id);
											return (
												<div key={item.id} className={clsx('jsapi-entry', { open: expanded })}>
													<div className={clsx('jsapi-row', { selected: expanded })} role="treeitem" tabIndex={0} aria-expanded={expanded}
														data-nav="item" data-id={item.id}
														title={item.location ? `${fullName(item)}\n${item.location.path}:${item.location.line + 1}` : fullName(item)}
														onClick={toggleCard}
														onKeyDown={e => {
															if (e.key === 'Enter' || e.key === ' ') {
																e.preventDefault();
																toggleCard();
															}
														}}>
														<span className="codicon codicon-symbol-method jsapi-sym" aria-hidden="true" />
														<span className="jsapi-main">
															<span className="jsapi-label">
																<span className="jsapi-name">{highlightText(item.name, terms)}</span>
																<span className="jsapi-params">({highlightText(item.params, terms)})</span>
															</span>
															{line && (
																<span className="jsapi-line">
																	{line.tag && <span className="jsapi-line-tag">{highlightText(line.tag, terms)}</span>}
																	{highlightText(line.text, terms)}
																</span>
															)}
														</span>
														<span className="jsapi-row-actions">
															<button type="button" tabIndex={-1} className="icon jsapi-act codicon codicon-copy" title="호출문 복사" aria-label={`${item.name} 호출문 복사`}
																onClick={e => { e.stopPropagation(); copyCall(item); }} />
															<button type="button" tabIndex={-1} className="icon jsapi-act codicon codicon-insert" title={canInsert ? 'Script 커서 위치에 삽입' : 'Script를 편집할 수 없습니다'} aria-label={`${item.name} Script에 삽입`} disabled={!canInsert}
																onClick={e => { e.stopPropagation(); insert(item); }} />
															{item.location && <button type="button" tabIndex={-1} className="icon jsapi-act codicon codicon-go-to-file" title="정의 열기" aria-label={`${item.name} 정의 파일 열기`}
																onClick={e => { e.stopPropagation(); openLocation(item); }} />}
														</span>
													</div>
													{expanded && <JsApiCard item={item} terms={terms} canInsert={canInsert} onInsert={() => insert(item)} onOpen={() => openLocation(item)} />}
												</div>
											);
										})}
									</div>
								)}
							</div>
							</Fragment>
						);
					})
				)}
			</div>
		</div>
	);
}

function JsApiCard({ item, terms, canInsert, onInsert, onOpen }: {
	item: JsApiItem; terms: string[]; canInsert: boolean; onInsert(): void; onOpen(): void;
}) {
	const hl = (text: string) => highlightText(text, terms);
	return (
		<div className="jsapi-card">
			<div className="ws-doc-sig jsapi-card-sig">{fullName(item)}<span className="jsapi-params">({item.params})</span></div>
			{item.description ? <div className="ws-doc-desc">{hl(item.description)}</div> : <div className="ws-doc-desc jsapi-no-doc">설명(JSDoc)이 없습니다.</div>}
			{item.paramDocs.length > 0 && (
				<>
					<div className="ws-doc-section">Parameters</div>
					{item.paramDocs.map((p, i) => (
						<div key={i} className="ws-doc-param-item">
							<span className="ws-doc-badge">{hl(p.name)}</span>
							{p.type && <span className="ws-doc-type"> {hl(p.type)}{p.required ? `:${p.required}` : ''}</span>}
							{p.description && <span className="ws-doc-param-desc"> — {hl(p.description)}</span>}
						</div>
					))}
				</>
			)}
			{item.returns.length > 0 && (
				<>
					<div className="ws-doc-section">Returns</div>
					{item.returns.map((r, i) => (
						<div key={i} className="ws-doc-param-item">
							{r.type && <span className="ws-doc-type">{hl(r.type)}</span>}
							{r.description && <span className="ws-doc-param-desc">{r.type ? ' — ' : ''}{hl(r.description)}</span>}
						</div>
					))}
				</>
			)}
			{item.examples.map((ex, i) => (
				<div key={i}>
					<div className="ws-doc-section">Example</div>
					<pre className="ws-doc-sample">{ex}</pre>
				</div>
			))}
			{item.meta.length > 0 && (
				<div className="ws-doc-meta">{item.meta.map(m => `@${m.tag} ${m.text}`).join('  ·  ')}</div>
			)}
			<div className="jsapi-card-foot">
				{item.location ? (
					<button type="button" className="jsapi-file-link" title={`${item.location.path}:${item.location.line + 1}\nVS Code에서 정의 열기`} onClick={onOpen}>
						<span className="codicon codicon-go-to-file" aria-hidden="true" />
						<span className="jsapi-file-name">{fileOf(item.location.path)}:{item.location.line + 1}</span>
					</button>
				) : (
					<span className="jsapi-source-label">WebSquare API</span>
				)}
				<button type="button" className="btn btn-secondary jsapi-card-btn" title={item.callText} onClick={() => copyCall(item)}>
					<span className="codicon codicon-copy" aria-hidden="true" />복사
				</button>
				<button type="button" className="btn btn-primary jsapi-card-btn" disabled={!canInsert} title={canInsert ? 'Script 커서 위치에 삽입합니다. 인자 자리는 Tab으로 옮겨 다닙니다' : 'Script를 편집할 수 없습니다'} onClick={onInsert}>
					<span className="codicon codicon-insert" aria-hidden="true" />삽입
				</button>
			</div>
		</div>
	);
}
