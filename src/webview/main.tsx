import { Activity, Fragment, Suspense, lazy as lazyComponent, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels';
import type { SettingsMenuItem, ToWebview } from '../core/protocol';
import { defOf, isWs, localName, nodeAt, pathTo, type XmlNode } from '../core/xmlModel';
import { DATA_KINDS, modelParts, type DataKind } from '../core/data';

import { Canvas } from './design/canvas';
import { pageSnapshot } from './design/pageSnapshot';
import { PropertyPane, eventMenuItems } from './ui/properties';


import { useEditorPopups } from './ui/editorPopups';
import { GridBindDialog } from './ui/gridBindDialog';
import { GridCreateDialog } from './ui/gridCreateDialog';

import { InfoPane } from './ui/infoPane';

import { boundColumnIds, canMoveGridColumn, listColumns } from '../core/grid';
import { cssClassNames } from '../core/cssClasses';
import { EmptyState } from './ui/emptyState';
import { xmlSupport } from './editor/xmlSupport';
import { CodeEditor, type CodeEditorHandle } from './editor/codeEditor';
import { useTabHistory } from './ui/tabHistory';
import { lazy, scriptLanguage, scriptTools, xmlCompletions, xmlHover } from './editor/completions';
import { Tabs } from './ui/tabs';
import { PalettePane } from './ui/palette';
import { Toast } from './ui/toast';
import { Menu, Submenu } from './ui/menu';
import { useLinkTabs } from './ui/linkedFile';
import { FIXED_TABS, linkTarget } from '../core/links';
import { useFold } from './ui/tree';
import { TreePane } from './ui/treePane';
import { JsApiPane, useJsApiView } from './ui/jsApiPane';
import { useEventHandler } from './eventHandler';
import { inEditable, useComponentShortcuts } from './componentShortcuts';
import { canMerge, canUnmerge, gridOfCells, post, targets, useEditorStore } from './store';
import { wrapProblem } from '../core/wrap';
import { isMergeCell } from '../core/merge';
import { inScreenBody } from '../core/paste';
import { insertTarget, udcDef } from '../core/palette';
import '@vscode/codicons/dist/codicon.css';
// ERD 그림(늦게 불러오는 ui/usedTablesDiagram.tsx)의 스타일: CSS는 웹뷰 HTML이 webview.css 하나만 불러오므로 여기서 묶는다
import '@xyflow/react/dist/style.css';
import './style.css';

const XML = xmlSupport();
// 처음 화면에 필요 없는 것은 열 때 불러온다(ERD 그림 라이브러리, API 탭 API 테스트, 테마 색 미리 보기의 Java 문법)
const UsedTablesPane = lazyComponent(() => import('./ui/usedTablesPane').then(m => ({ default: m.UsedTablesPane })));
const TestPane = lazyComponent(() => import('./ui/testPane').then(m => ({ default: m.TestPane })));
const ThemeColorsEditor = lazyComponent(() => import('./ui/themeColorsEditor').then(m => ({ default: m.ThemeColorsEditor })));

/** 탭 줄 톱니바퀴 메뉴(null은 구분선). 찾기 어려운 설정·명령을 한곳에 */
const SETTINGS_MENU: ([SettingsMenuItem, string] | null)[] = [
	['codeTheme', '코드 편집기 테마 변경…'], ['importCodeTheme', '테마 파일 가져오기…'], ['themeColors', '테마 색 덮어쓰기…'], null,
	['sqlDialect', 'SQL 방언…'], ['setup', '도구 경로 설정…'], null,
	['settings', '확장 설정 모두 보기…'],
];
const GRID_MENU = { columnLeft: '왼쪽에 Column 추가', column: 'Column 추가', row: 'Row 추가', header: 'Header 추가', subTotal: 'subTotal 추가', footer: 'footer 추가' } as const;

const LOADING = <EmptyState kind="loading">불러오는 중…</EmptyState>;
/** 실험 기능 탭: 탭 줄 오른쪽(설정 버튼 왼쪽)에 고정 */
const ERD_TAB = 'ERD';

function App() {
	const doc = useEditorStore(s => s.doc);
	// 코드 편집기 합자: VS Code editor.fontLigatures(themes.ts editorBase가 읽는다)
	const fontFeatures = useEditorStore(s => s.codeOptions.fontFeatures);
	useEffect(() => document.body.style.setProperty('--code-font-features', fontFeatures), [fontFeatures]);
	const defs = useEditorStore(s => s.defs);
	const styles = useEditorStore(s => s.styles);
	// 외부 웹 폰트: @font-face는 Shadow DOM 안에서 안 먹어서 문서에 붙인다 (폰트는 캔버스에서도 보인다)
	useEffect(() => {
		for (const href of styles?.imports ?? []) {
			if (!document.querySelector(`link[href="${CSS.escape(href)}"]`)) {
				document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href }));
			}
		}
	}, [styles?.imports]);
	const api = useEditorStore(s => s.api);
	const modules = useEditorStore(s => s.modules);
	const selected = useEditorStore(s => s.selected);
	const extra = useEditorStore(s => s.extra);
	const setSelected = useEditorStore(s => s.setSelected);
	const handleMessage = useEditorStore(s => s.handleMessage);
	const editAttr = useEditorStore(s => s.editAttr);
	const editSelected = useEditorStore(s => s.editSelected);
	const editText = useEditorStore(s => s.editText);
	const openFrame = useEditorStore(s => s.openFrame);
	const move = useEditorStore(s => s.move);
	const tabOrder = useEditorStore(s => s.tabOrder);
	const setTabOrder = useEditorStore(s => s.setTabOrder);
	const tabPosition = useEditorStore(s => s.tabPosition);
	const minimapOn = useEditorStore(s => s.minimap);
	const animationOn = useEditorStore(s => s.animation);
	// 끄면 style.css의 애니메이션·전환(탭 알약·메뉴·팝업)이 root 속성으로 모두 꺼진다
	useEffect(() => { document.documentElement.dataset.animation = animationOn ? 'on' : 'off'; }, [animationOn]);
	const panelFont = useEditorStore(s => s.panelFont);
	const blameOn = useEditorStore(s => s.codeBlame);
	const setTabPosition = useEditorStore(s => s.setTabPosition);
	const otherSide = tabPosition === 'top' ? 'bottom' : 'top';
	const events = api?.events;
	const [activeTab, setActiveTab] = useState('Design');
	const [revealVersion, setRevealVersion] = useState(0);
	const [paletteOpen, setPaletteOpen] = useState(false);
	/** Script 탭 안 오른쪽(미니맵과 우측 패널 사이) JS API 패널. 화면 XML마다 열고 닫은 상태를 기억하고, 기억이 없으면 설정(기본 열림)을 따른다. 닫아도 검색어·접힘은 jsApiView에 남는다 */
	const jsApiDefault = useEditorStore(s => s.jsApiPanel);
	const jsApiOpen = useEditorStore(s => s.jsApiPanelFile) ?? jsApiDefault;
	const setJsApiOpen = useEditorStore(s => s.setJsApiPanelFile);
	const jsApiView = useJsApiView();
	/** JS API 패널 너비(px): 끌어 놓을 때만 저장해 모든 화면이 같은 너비로 연다 */
	const jsApiWidth = useEditorStore(s => s.jsApiWidth) ?? 300;
	const jsApiPixels = useRef(jsApiWidth);
	const rightPanel = usePanelRef();
	const rightTopPanel = usePanelRef();
	const rightBottomPanel = usePanelRef();
	const [rightOpen, setRightOpen] = useState(true);
	/** 우측 상·하 패널 최대화 상태: split(분할) · top(상단 최대화, 하단 헤더만) · bottom(하단 최대화, 상단 헤더만) */
	const [rightSplit, setRightSplit] = useState<'split' | 'top' | 'bottom'>('split');
	const savedTopPct = useRef(50);
	const syncRightSplit = () => {
		const top = rightTopPanel.current, bottom = rightBottomPanel.current;
		if (!top || !bottom) { return; }
		const topCollapsed = top.isCollapsed(), bottomCollapsed = bottom.isCollapsed();
		if (topCollapsed && !bottomCollapsed) {
			setRightSplit('bottom');
		} else if (bottomCollapsed && !topCollapsed) {
			setRightSplit('top');
		} else {
			setRightSplit('split');
			const pct = top.getSize().asPercentage;
			if (pct > 10 && pct < 90) { savedTopPct.current = pct; }
		}
	};
	const restoreRightSplit = () => {
		rightTopPanel.current?.expand();
		rightBottomPanel.current?.expand();
		rightTopPanel.current?.resize(`${savedTopPct.current}%`);
		setRightSplit('split');
	};
	const toggleRightMax = (which: 'top' | 'bottom') => {
		if (rightSplit === which) {
			restoreRightSplit();
			return;
		}
		if (which === 'top') {
			rightTopPanel.current?.expand();
			rightBottomPanel.current?.collapse();
		} else {
			rightBottomPanel.current?.expand();
			rightTopPanel.current?.collapse();
		}
		setRightSplit(which);
	};
	// ERD(그림이 넓어야 함)에 들어가면 우측 패널을 접고, 나오면 들어가기 전 상태로
	const reopenRight = useRef(false);
	const showTab = (name: string) => {
		if (name === ERD_TAB && shownTab !== ERD_TAB) {
			reopenRight.current = !rightPanel.current?.isCollapsed();
			rightPanel.current?.collapse();
		} else if (name !== ERD_TAB && shownTab === ERD_TAB && reopenRight.current) {
			reopenRight.current = false;
			rightPanel.current?.expand();
		}
		setActiveTab(name);
	};
	const [settingsMenu, setSettingsMenu] = useState<HTMLElement>();
	const [themeColors, setThemeColors] = useState(false);
	/**
	 * merge: 병합 메뉴를 보이고(값은 켜짐 여부). unmerge: 병합 해제 대상 셀(있으면 메뉴를 보임). mergeOnly: 그 메뉴들만(Outline·group 셀).
	 * grid.column: 누른 칸의 열 옮기기·지우기(cells: 지울 칸들, left·right: 옮길 수 있는지)
	 */
	const [dataMenu, setDataMenu] = useState<{ x: number; y: number; index: number; merge?: boolean; unmerge?: number[]; mergeOnly?: boolean;
		/** 붙여 넣기 > 앞·뒤를 넣을 컴포넌트(복사·잘라 둔 것이 있을 때) */
		pasteAt?: number;
		wrap?: { indexes: number[]; version: number; problem?: string };
		cssRules?: number[];
		/** 이벤트 하위 메뉴 대상 컴포넌트 */
		events?: XmlNode;
		/** 소스 보기 대상(그리드 안 column 등 누른 노드 그대로) */
		source?: XmlNode;
		grid?: { hasFooter: boolean; at: number; onColumn: boolean; column?: { index: number; cells: number[]; left: boolean; right: boolean } } }>();
	const gridBindSeq = useRef(0);
	const [gridBind, setGridBind] = useState<{ id: number; grid: number; list: number }>();
	const [gridCreate, setGridCreate] = useState<{ target: XmlNode; version: number }>();
	const linkTabs = useLinkTabs(activeTab, LOADING);
	// 보고 있던 연결 탭이 지워지면 Design으로
	const shownTab = FIXED_TABS.includes(activeTab) || activeTab === ERD_TAB || linkTabs.labels.includes(activeTab) ? activeTab : 'Design';
	useTabHistory(shownTab, name => {
		if (name === shownTab) {
			setRevealVersion(version => version + 1);
		} else {
			showTab(name);
		}
	}, name => FIXED_TABS.includes(name) || name === ERD_TAB || linkTabs.labels.includes(name));
	const pendingDataCreate = useRef<{ kind: DataKind; ids: Set<string>; version: number } | undefined>(undefined);
	const scriptRef = useRef<CodeEditorHandle>(null);

	useEffect(() => {
		const onMessage = (e: MessageEvent<ToWebview>) => {
			const msg = e.data;
			if (msg.type === 'linkTabs') {
				// 보고 있던 탭의 이름이 바뀌면 새 이름으로 계속 본다
				const before = useEditorStore.getState().linkTabs;
				const renamed = (label: string) => msg.tabs.find(t => t.id === before.find(b => b.label === label)?.id)?.label;
				setActiveTab(active => msg.select ?? renamed(active) ?? active);
			}
			if (msg.type === 'reveal') {
				// 정의로 이동: 그 편집기 탭을 보인다(자리 이동은 편집기가 같은 메시지로. 처음 보는 탭이면 편집기가 생길 때 보관한 것으로)
				useEditorStore.setState({ pendingReveal: { msg, at: Date.now() } });
				const label = useEditorStore.getState().linkTabs.find(t => linkTarget(t.id) === msg.target)?.label;
				if (label) {
					setActiveTab(label);
					setRevealVersion(version => version + 1);
				}
			}
			handleMessage(msg);
		};
		window.addEventListener('message', onMessage);
		post({ type: 'ready' });
		return () => window.removeEventListener('message', onMessage);
	}, [handleMessage]);

	useComponentShortcuts();

	const root = doc?.root;
	const xmlComplete = useMemo(() => lazy(() => xmlCompletions(root, defs?.defs ?? [])), [root, defs]);
	const xmlHoverSource = useMemo(() => xmlHover(root, defs?.defs ?? []), [root, defs]);
	const jsTools = useMemo(() => scriptTools(root, defs?.defs ?? [], api?.api ?? {}, modules?.files), [root, defs, api, modules]);
	const nodePath = root && selected !== undefined ? pathTo(root, selected) : undefined, node = nodePath?.at(-1);
	// 바인딩된 그리드의 본문 셀: id를 dataList 컬럼 id 목록에서 고른다
	const cellIds = root && nodePath && boundColumnIds(root, nodePath);
	// class 값 자동완성: 화면에 적용된 CSS의 클래스(이미 받은 규칙 목록의 선택자에서. 다시 읽지 않는다)
	const classNames = useMemo(() => cssClassNames(styles?.rules ?? []), [styles?.rules]);
	const body = root && root.children.find(c => c.tag === 'body');
	const head = root?.children.find(c => c.tag === 'head');
	// 매 렌더 새 배열이면 아래 dataRoots useMemo가 매번 깨져 Data 트리가 다시 그려진다
	const { model, dataCollection, submissions } = useMemo(() => modelParts(root), [root]);
	// 브라우저 미리보기가 열려 있으면 Design 화면이 바뀔 때마다(잠깐 모아서) 새 스냅샷을 보낸다. 캔버스는 Design 탭에서만 있다
	const previewOpen = useEditorStore(s => s.browserPreview);
	// 마지막으로 보낸 CSS(styles 메시지). 그대로면 화면 HTML만 보낸다(큰 프로젝트 CSS를 매번 보내지 않게)
	const previewStyles = useRef<typeof styles>(undefined);
	useEffect(() => {
		if (!previewOpen || shownTab !== 'Design') { return; }
		const timer = setTimeout(() => {
			const page = pageSnapshot(styles?.css, styles?.imports);
			if (!page) { return; }
			if (previewStyles.current === styles) {
				post({ type: 'updateBrowserPreview', html: page.html });
			} else {
				previewStyles.current = styles;
				post({ type: 'updateBrowserPreview', ...page });
			}
		}, 250);
		return () => clearTimeout(timer);
	}, [previewOpen, shownTab, root, defs, styles]);
	const dataRoots = useMemo(() => [
		...dataCollection ? [dataCollection] : [],
		...model ? [{ index: -1, tag: 'Submission', ns: '', attrs: {}, start: -1, end: -1, children: submissions }] : [],
	], [dataCollection, submissions, model]);

	// 처음에는 한 단계만 펼침: Outline은 Body, Data는 DataCollection·Submission 루트(바로 목록이 보이게)
	const outline = useFold(n => n === body), data = useFold(n => dataRoots.includes(n));
	// 구조 편집으로 노드 번호가 바뀌면 펼침 상태·열린 메뉴·그리드 바인딩 팝업도 같은 노드로 따라간다(속성 변경만으로는 실행되지 않는다)
	const remap = useEditorStore(s => s.remap);
	useEffect(() => {
		if (!remap) { return; }
		outline.remap(remap.to);
		data.remap(remap.to);
		const latest = useEditorStore.getState().doc;
		setGridBind(cur => {
			if (!cur) { return cur; }
			const g = remap.to(cur.grid), l = remap.to(cur.list);
			return g !== undefined && l !== undefined ? { ...cur, grid: g, list: l } : undefined;
		});
		setDataMenu(cur => {
			if (!cur) { return cur; }
			const index = cur.index < 0 ? cur.index : remap.to(cur.index);
			if (index === undefined) { return undefined; }
			const grid = cur.grid && (() => {
				const at = remap.to(cur.grid.at);
				if (at === undefined) { return undefined; }
				const col = cur.grid.column && (() => {
					const ci = remap.to(cur.grid.column.index);
					const cells = cur.grid.column.cells.flatMap(i => { const n = remap.to(i); return n !== undefined ? [n] : []; });
					return ci !== undefined && cells.length ? { ...cur.grid.column, index: ci, cells } : undefined;
				})();
				return { ...cur.grid, at, column: col };
			})();
			if (cur.grid && !grid) { return undefined; }
			const wrap = cur.wrap && latest && (() => {
				const indexes = cur.wrap.indexes.flatMap(i => { const n = remap.to(i); return n !== undefined ? [n] : []; });
				return indexes.length === cur.wrap.indexes.length ? { ...cur.wrap, indexes, version: latest.version } : undefined;
			})();
			const pasteAt = cur.pasteAt !== undefined ? remap.to(cur.pasteAt) : undefined;
			const unmerge = cur.unmerge?.flatMap(i => { const n = remap.to(i); return n !== undefined ? [n] : []; });
			const latestRoot = latest?.root;
			const source = cur.source && latestRoot ? nodeAt(latestRoot, remap.to(cur.source.index)) : undefined;
			const events = cur.events && latestRoot ? nodeAt(latestRoot, remap.to(cur.events.index)) : undefined;
			return { ...cur, index, grid, wrap, pasteAt, unmerge: unmerge?.length ? unmerge : undefined, source, events };
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps -- outline·data 객체는 매 렌더 새로 만들어짐
	}, [remap]);
	const openEventHandler = useEventHandler({ doc, defs: defs?.defs, events, scriptRef, editAttr, showScript: () => setActiveTab('Script') });
	// 소스 보기 ↔ 디자인에서 보기: 노드 위치(start·end)는 원문 기준, 편집기는 CRLF를 한 글자로 센다
	const sourceRef = useRef<CodeEditorHandle>(null);
	const crlfs = useMemo(() => [...doc?.text.matchAll(/\r\n/g) ?? []].map(m => m.index), [doc?.text]);
	const showSource = (n: XmlNode) => {
		if (n.start < 0) { return; }
		const at = (i: number) => i - crlfs.filter(c => c < i).length;
		showTab('Source');
		// 닫는 태그까지 골라 범위를 보이고 커서는 여는 태그에
		requestAnimationFrame(() => sourceRef.current?.focusFound(() => ({ from: at(n.end), to: at(n.start) })));
	};
	const showInDesign = () => {
		const pos = sourceRef.current?.cursor();
		if (pos === undefined || !body) { return; }
		const offset = pos + crlfs.filter((c, k) => c - k < pos).length;
		const find = (n: XmlNode): XmlNode | undefined => n.start <= offset && offset < n.end ? n.children.map(find).find(Boolean) ?? n : undefined;
		const found = find(body);
		if (!found) {
			post({ type: 'warn', message: 'body 안의 태그에 커서를 두고 실행해 주세요.' });
			return;
		}
		setSelected(found.index);
		showTab('Design');
	};
	const goKey = useRef<(e: KeyboardEvent) => void>(undefined);
	goKey.current = e => {
		if (e.key !== 'F12' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) { return; }
		if (shownTab === 'Source' && (e.target as Element).closest?.('.code-editor')) {
			e.preventDefault();
			showInDesign();
		} else if (node && !inEditable(e)) {
			e.preventDefault();
			showSource(node);
		}
	};
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => goKey.current?.(e);
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);
	const { openSubmissionEditor, openDataPopup, openDataEditor, openGridCells, openImagePicker, openEditor, editors } = useEditorPopups(openEventHandler, () => {
		const submissionRoot = dataRoots.find(n => n.index === -1);
		if (submissionRoot) { data.reveal([submissionRoot]); }
	});
	const dataContext = (e: MouseEvent<HTMLDivElement>, n: XmlNode) => {
		// 루트(dataCollection·submission 묶음)는 추가 메뉴, 나머지는 소스 보기만
		const root = n.index === -1 || n.index === dataCollection?.index;
		if (!root && n.start < 0) { return; }
		e.preventDefault();
		setSelected(n.index);
		setDataMenu({ x: e.clientX, y: e.clientY, index: n.index, mergeOnly: !root, source: n.start >= 0 ? n : undefined });
	};
	const addData = (kind: DataKind) => {
		if (doc && dataMenu && dataCollection) {
			if (kind === 'dataMap' || kind === 'dataList') {
				pendingDataCreate.current = { kind, ids: new Set(dataCollection.children.map(c => c.attrs.id)), version: doc.version };
			}
			data.reveal([dataCollection]);
			post({ type: 'addData', version: doc.version, index: dataMenu.index, kind });
		}
		setDataMenu(undefined);
	};
	// CSS가 다시 읽히면 이전 규칙 번호가 다른 규칙을 가리킬 수 있어 CSS 보기 메뉴를 닫는다
	useEffect(() => { setDataMenu(m => m?.cssRules ? undefined : m); }, [styles]);
	useEffect(() => {
		const pending = pendingDataCreate.current;
		if (!pending || !doc || doc.version === pending.version) { return; }
		pendingDataCreate.current = undefined;
		const created = dataCollection?.children.find(c => c.tag.endsWith(`:${pending.kind}`) && c.attrs.id && !pending.ids.has(c.attrs.id));
		if (created) { openDataPopup(created.attrs.id); }
		// eslint-disable-next-line react-hooks/exhaustive-deps -- 문서 버전이 바뀔 때만 확인(openDataPopup은 매 렌더 새 함수)
	}, [doc?.version, dataCollection]);
	const bindRefTo = (index: number, value: string) => {
		if (!doc || !root) { return; }
		const target = nodeAt(root, index);
		const isGrid = isWs(target, 'gridView');
		const isList = !value.includes('.');
		if (isGrid !== isList) {
			post({ type: 'warn', message: isGrid ? 'gridView에는 dataList를 끌어다 놓아 주세요.' : 'dataList는 gridView에만 바인딩할 수 있습니다.' });
			return;
		}
		setSelected(index);
		if (isGrid) {
			const list = dataCollection?.children.find(c => isWs(c, 'dataList') && `data:${c.attrs.id}` === value);
			if (list) { setGridBind({ id: ++gridBindSeq.current, grid: index, list: list.index }); }
			return;
		}
		post({ type: 'setAttr', version: doc.version, index, name: 'ref', value });
	};
	// 고른 셀들이 여럿(Ctrl+클릭)이면 그 안에서 연 메뉴는 선택을 그대로 둬야 병합할 수 있다
	const keepsSelection = (index: number) => extra.length > 0 && (selected === index || extra.includes(index));
	/** body 안 일반 컴포넌트(구조·그리드 안 칸 말고)의 경로 */
	const componentPath = (index: number) => {
		const path = root && pathTo(root, index);
		return path && inScreenBody(path) && !path.slice(0, -1).some(p => isWs(p, 'gridView')) ? path : undefined;
	};
	/** 붙여 넣기 > 앞·뒤를 넣을 수 있는 컴포넌트: 복사·잘라 둔 것이 있고, body 안 일반 컴포넌트 */
	const pasteTarget = (index: number) => useEditorStore.getState().copied?.length ? componentPath(index)?.at(-1)?.index : undefined;
	const wrapTarget = (index: number) => {
		if (!componentPath(index)) { return undefined; }
		const { selected, extra } = useEditorStore.getState();
		const nodes = [...new Set([...extra, ...selected === undefined ? [] : [selected]])].map(i => nodeAt(root!, i));
		return { indexes: nodes.map(n => n?.index ?? -1), version: doc!.version,
			problem: nodes.some(n => !n) ? '화면 안의 컴포넌트만 선택해 주세요.' : wrapProblem(root!, nodes as XmlNode[]) };
	};
	const pasteMenu = (index: number, x: number, y: number) => {
		const pasteAt = pasteTarget(index);
		if (!keepsSelection(index)) { setSelected(index); }
		const wrap = wrapTarget(index);
		if (pasteAt === undefined && !wrap) { return false; }
		setDataMenu({ x, y, index, mergeOnly: true, pasteAt, wrap });
		return true;
	};
	const defFor = (n: XmlNode) => n.udc ? udcDef(localName(n.tag), doc?.projectUdcs?.find(p => p.name === localName(n.tag) && !p.require)) : defOf(n, defs?.defs);
	const eventTarget = (n?: XmlNode) => n && eventMenuItems(n, defFor(n)).length ? n : undefined;
	const canvasContext = (index: number, x: number, y: number, cssRules?: number[]) => {
		const path = body && pathTo(body, index);
		const grid = path?.filter(n => isWs(n, 'gridView')).at(-1), clicked = path?.at(-1);
		const cell = clicked && isMergeCell(clicked) ? clicked : undefined;
		if (!grid && !cell) {
			if (!keepsSelection(index)) { setSelected(index); }
			setDataMenu({ x, y, index, mergeOnly: true, pasteAt: pasteTarget(index), cssRules, wrap: wrapTarget(index), events: eventTarget(clicked), source: clicked });
			return;
		}
		// 여러 칸을 골라 둔 채 그 안에서 열었으면 고른 칸들, 아니면 누른 칸
		const multi = !!clicked && (!!cell || clicked === grid) && keepsSelection(clicked.index), picked = multi ? targets(useEditorStore.getState()) : cell ? [cell] : [];
		const column = grid && path && isWs(path.at(-1), 'column') ? path.at(-1) : undefined;
		if (!multi) { setSelected(grid ? grid.index : cell!.index); }
		setDataMenu({ x, y, cssRules, index: (grid ?? cell)!.index, merge: cell ? canMerge() : undefined, unmerge: cell ? picked.map(n => n.index) : undefined, mergeOnly: !grid,
			wrap: clicked === grid ? wrapTarget(index) : undefined, events: eventTarget(grid ?? cell), source: clicked,
			pasteAt: pasteTarget(cell && !multi ? cell.index : index),
			...grid && { grid: { hasFooter: grid.children.some(c => isWs(c, 'footer')), at: index, onColumn: !!column,
				column: column && { index: column.index, cells: (multi && root && gridOfCells(root, picked) === grid ? picked : [column]).map(n => n.index),
					left: canMoveGridColumn(grid, column.index, 'left'), right: canMoveGridColumn(grid, column.index, 'right') } } } });
	};
	const outlineContext = (e: MouseEvent<HTMLDivElement>, n: XmlNode) => {
		// 그리드(gridView) 안의 노드와 병합 칸은 캔버스와 같은 메뉴(칸 병합·그리드 부품·열 이동)
		const inGrid = !!body && !!pathTo(body, n.index)?.some(a => isWs(a, 'gridView'));
		if (inGrid || isMergeCell(n)) {
			e.preventDefault();
			canvasContext(n.index, e.clientX, e.clientY);
			return;
		}
		e.preventDefault();
		if (!pasteMenu(n.index, e.clientX, e.clientY)) {
			setDataMenu({ x: e.clientX, y: e.clientY, index: n.index, mergeOnly: true });
		}
		setDataMenu(menu => menu && { ...menu, events: eventTarget(n), source: n });
	};

	return (<>
		<Group orientation="horizontal" className="shell">
			<Panel minSize={200}>
				<div className="canvas-frame">
					<Tabs position={tabPosition} fixed={FIXED_TABS} revealVersion={revealVersion} end={<><button className={`tab-settings codicon codicon-settings-gear${settingsMenu ? ' active' : ''}`} title="설정" aria-label="설정" aria-haspopup="menu" aria-expanded={!!settingsMenu} draggable={false}
						// 열려 있을 때 누르면 닫기만(바깥 클릭으로 닫힌 뒤 다시 열리지 않게)
						onPointerDown={e => { if (settingsMenu) { e.stopPropagation(); } }}
						onClick={e => { const button = e.currentTarget; setSettingsMenu(open => open ? undefined : button); }} />
						<button className={`tab-panel-right codicon codicon-layout-sidebar-right${rightOpen ? ' active' : ''}`}
						title={rightOpen ? '우측 패널 접기' : '우측 패널 펼치기'} aria-label="우측 패널" aria-expanded={rightOpen} aria-controls="right-panel" draggable={false}
						onClick={() => { if (rightPanel.current?.isCollapsed()) { rightPanel.current.expand(); } else { rightPanel.current?.collapse(); } }} /></>} start={<><button className={`tab-palette codicon codicon-layout-sidebar-left${paletteOpen ? ' active' : ''}`}
						title={paletteOpen ? '팔레트 접기' : '팔레트 펼치기'} aria-label="팔레트" aria-expanded={paletteOpen} draggable={false} disabled={shownTab !== 'Design'} onClick={() => setPaletteOpen(open => !open)} />
						<button draggable={false} className={`tab-move codicon codicon-arrow-${otherSide === 'top' ? 'up' : 'down'}`}
						title={`탭을 ${otherSide === 'top' ? '위' : '아래'}로`} aria-label={`탭을 ${otherSide === 'top' ? '위' : '아래'}로`} onClick={() => setTabPosition(otherSide)} /></>} beforePinned={<><button className={`tab-jsapi codicon codicon-symbol-method${jsApiOpen ? ' active' : ''}`}
							title={jsApiOpen ? 'JS API 접기' : 'JS API 펼치기 (공통 JS·WebSquare API)'} aria-label="JS API" aria-expanded={jsApiOpen} draggable={false} disabled={shownTab !== 'Script' || !doc} onClick={() => setJsApiOpen(!jsApiOpen)} /><button className="tab-grid-create codicon codicon-table" title="그리드 만들기" aria-label="그리드 만들기" disabled={shownTab !== 'Design' || !body || !doc} onClick={() => {
								const target = root && insertTarget(root, selected === undefined ? undefined : pathTo(root, selected));
								if (target && doc) { setGridCreate({ target, version: doc.version }); }
							}} /><button className="tab-run codicon codicon-play" title="현재 화면 브라우저로 보기" aria-label="현재 화면 브라우저로 보기" draggable={false} disabled={shownTab !== 'Design' || !body}
							onClick={() => { const page = pageSnapshot(styles?.css, styles?.imports); if (page) { previewStyles.current = styles; post({ type: 'openInBrowser', ...page }); } }} /></>} pinned={[ERD_TAB]} pinnedIcons={{ [ERD_TAB]: 'type-hierarchy' }} keepMounted={['Design', 'Script', 'Source', 'API', ERD_TAB, ...linkTabs.labels]} order={tabOrder} onReorder={setTabOrder} active={shownTab} onActive={showTab} hints={linkTabs.hints} keys={linkTabs.keys} onTabMenu={linkTabs.onTabMenu} onAdd={() => post({ type: 'addTab' })} items={{
						// 숨겨도 상태·DOM을 두고(돌아올 때 다시 그리지 않음) 숨은 동안의 갱신은 낮은 우선순위로 미리 그린다. 숨은 동안 효과(관찰자·키 입력)는 멈춘다
						Design: <Activity mode={shownTab === 'Design' ? 'visible' : 'hidden'}>{doc?.error ? <p className="error">{doc.error}</p>
							: body && defs ? <Group orientation="horizontal" className="design-layout">
								{paletteOpen && <Panel key="palette" id="palette" defaultSize={220} minSize={150} maxSize={360}><PalettePane /></Panel>}
								{paletteOpen && <Separator key="palette-resizer" className="resizer" />}
								<Panel key="design-canvas" id="design-canvas" minSize={100}><div className="design-canvas">
									{styles?.error && <p className="warning" title={styles.error}>{styles.error}</p>}
									<Canvas body={body} dataCollection={dataCollection} defs={defs.defs} udcs={doc?.udcs} projectUdcs={doc?.projectUdcs} sheets={styles?.css} styleRules={styles?.rules} selected={selected} extra={extra} onSelect={setSelected} onEditText={editText}
										onSelectCells={(primary, cells) => useEditorStore.setState({ selected: primary, extra: cells.filter(i => i !== primary) })}
										onMove={move} onEditAttr={editAttr} onOpenFrame={openFrame} onOpenEditor={openEditor} onBindRef={bindRefTo} onContextMenu={canvasContext}
										onInsertComponent={(drag, index, position) => post({ type: 'insertComponent', ...drag, index, position })}
										idChoices={i => { const at = root && pathTo(root, i); return at && boundColumnIds(root, at); }} />
								</div></Panel>
							</Group>
								: LOADING}</Activity>,
						Info: doc?.error ? <p className="error">{doc.error}</p>
							: head && doc ? <InfoPane head={head} onAttr={(name, value) => editAttr(name, value, head.index)}
								onHistory={rows => post({ type: 'editHistory', version: doc.version, index: head.index, rows })} />
							: doc ? <EmptyState kind="warning">head가 없는 화면입니다.</EmptyState> : LOADING,
						[ERD_TAB]: <Suspense fallback={LOADING}><UsedTablesPane root={root} /></Suspense>,
						Script: doc ? <Group orientation="horizontal" className="script-layout"
							onLayoutChanged={(_, meta) => { if (meta.isUserInteraction) { useEditorStore.getState().setJsApiWidth(Math.round(jsApiPixels.current)); } }}>
							<Panel key="script-code" id="script-code" minSize={200}>
								<CodeEditor ref={scriptRef} target="script" lang={scriptLanguage} complete={jsTools.complete} hover={jsTools.hover} definition={jsTools.definition} signature={jsTools.signature} lint="js" text={doc.script.text} version={doc.version}
									readOnly={!!doc.script.note} notes={[api?.error, modules?.error, doc.script.note]} post={post} />
							</Panel>
							{jsApiOpen && <Separator key="jsapi-resizer" className="resizer" />}
							{jsApiOpen && <Panel key="script-jsapi" id="script-jsapi" defaultSize={jsApiWidth} minSize={220} maxSize="70%" onResize={size => { jsApiPixels.current = size.inPixels; }}>
								<aside className="script-jsapi" data-panel-font={panelFont} aria-label="JS API">
									<JsApiPane view={jsApiView} canInsert={!doc.script.note} onClose={() => setJsApiOpen(false)}
										onInsertScript={(text, snippet) => scriptRef.current?.insertAtCursor(text, snippet)} />
								</aside>
							</Panel>}
						</Group> : LOADING,
						Source: doc ? <CodeEditor ref={sourceRef} target="source" lang={XML} complete={xmlComplete} hover={xmlHoverSource} lint="xml" text={doc.text} version={doc.version} post={post} /> : LOADING,
						API: <Suspense fallback={LOADING}><TestPane root={root} script={doc?.script.text} /></Suspense>,
						...linkTabs.items,
					}} />
				</div>
			</Panel>
			<Separator className={`resizer${rightOpen ? '' : ' collapsed'}`} />
			<Panel id="right-panel" className="right-panel" panelRef={rightPanel} defaultSize={320} minSize={220} collapsible collapsedSize={0} onResize={size => setRightOpen(size.asPercentage > 0)}>
				<div className="right-panel-content" data-panel-font={panelFont} inert={!rightOpen}>
				<Group orientation="vertical">
					<Panel className="right-panel-top" panelRef={rightTopPanel} defaultSize="50%" minSize={120} collapsible collapsedSize={34} onResize={syncRightSplit}>
						<PropertyPane node={node} def={node && defFor(node)} choices={cellIds || classNames.length ? { ...cellIds && { id: cellIds }, ...classNames.length && { class: classNames } } : undefined} warning={defs?.error} designVisible={shownTab === 'Design'}
							maximized={rightSplit === 'top'} collapsed={rightSplit === 'bottom'} onToggleMaximize={() => toggleRightMax('top')} onPickImage={openImagePicker}
							onEdit={editSelected} onScript={eventName => node && openEventHandler(node, eventName)} />
					</Panel>
					<Separator className="resizer right-panel-split" />
					<Panel className="right-panel-bottom" panelRef={rightBottomPanel} defaultSize="50%" minSize={120} collapsible collapsedSize={34} onResize={syncRightSplit}>
						<TreePane body={body} dataRoots={dataRoots} model={model} dataCollection={dataCollection} outline={outline} data={data}
							maximized={rightSplit === 'bottom'} collapsed={rightSplit === 'top'} onToggleMaximize={() => toggleRightMax('bottom')}
							onOutlineContext={outlineContext} onDataContext={dataContext} onOpenEditor={openEditor} onOpenDataEditor={openDataEditor} />
					</Panel>
				</Group>
				</div>
			</Panel>
		</Group>
		{dataMenu && (() => {
			const sourceNode = dataMenu.source && root ? nodeAt(root, dataMenu.source.index) : dataMenu.source;
			const eventsNode = dataMenu.events && root ? nodeAt(root, dataMenu.events.index) : dataMenu.events;
			return <Menu key={`${dataMenu.x},${dataMenu.y}`} x={dataMenu.x} y={dataMenu.y} onClose={() => setDataMenu(undefined)}>
				{(dataMenu.cssRules || eventsNode || sourceNode) && <>
					{sourceNode && <button role="menuitem" onClick={() => { setDataMenu(undefined); showSource(sourceNode); }}>소스 보기<kbd>F12</kbd></button>}
					{eventsNode && <Submenu label="이벤트">
						{eventMenuItems(eventsNode, defFor(eventsNode)).map((item, i, items) => <Fragment key={item.name}>
							{i > 0 && item.rank !== items[i - 1].rank && <div className="menu-separator" role="separator" />}
							<button role="menuitem" title={item.handler ? `${item.handler}로 이동` : `scwin.${eventsNode.attrs.id ?? '{ID}'}_${item.name} 만들기`}
								onClick={() => { setDataMenu(undefined); openEventHandler(eventsNode, item.name); }}>
								{item.label}{item.handler && <span className="menu-detail">{item.handler}</span>}</button>
						</Fragment>)}
					</Submenu>}
					{dataMenu.cssRules && <Submenu label="CSS 보기">
						{dataMenu.cssRules.some(i => styles?.rules?.[i]) ? dataMenu.cssRules.flatMap(i => {
							const rule = styles?.rules?.[i];
							return rule ? [<button key={i} role="menuitem"
								onClick={() => { setDataMenu(undefined); post({ type: 'openCss', rules: [i] }); }}>{rule.file.split(/[\\/]/).at(-1)}</button>] : [];
						})
							: <button role="menuitem" disabled>일치하는 CSS 없음</button>}
					</Submenu>}
					{(!dataMenu.mergeOnly || dataMenu.merge !== undefined || dataMenu.pasteAt !== undefined || dataMenu.wrap) && <div className="menu-separator" role="separator" />}
				</>}
				{dataMenu.wrap && <button role="menuitem" disabled={!!dataMenu.wrap.problem} title={dataMenu.wrap.problem}
					onClick={() => { setDataMenu(undefined); useEditorStore.getState().wrap(dataMenu.wrap!.indexes, useEditorStore.getState().doc?.version ?? dataMenu.wrap!.version); }}>그룹으로 감싸기</button>}
				{dataMenu.mergeOnly ? null : dataMenu.grid ? (Object.keys(GRID_MENU) as (keyof typeof GRID_MENU)[]).filter(part => part !== 'columnLeft' || dataMenu.grid!.onColumn).map(part => <button key={part} role="menuitem" disabled={part === 'footer' && dataMenu.grid!.hasFooter}
					onClick={() => { if (doc) { post({ type: 'addGridPart', version: doc.version, index: dataMenu.index, part, at: dataMenu.grid!.at }); } setDataMenu(undefined); }}>
					{part === 'column' && dataMenu.grid!.onColumn ? '오른쪽에 Column 추가' : GRID_MENU[part]}</button>).concat(dataMenu.grid.column ? [
						<div key="column-separator" className="menu-separator" role="separator" />,
						...(['left', 'right'] as const).map(dir => <button key={dir} role="menuitem" disabled={!dataMenu.grid!.column![dir]}
							onClick={() => { setDataMenu(undefined); useEditorStore.getState().gridColumns(dir, dataMenu.index, [dataMenu.grid!.column!.index]); }}>
							열 {dir === 'left' ? '왼쪽' : '오른쪽'}으로 이동</button>),
						<button key="delete" role="menuitem" onClick={() => { setDataMenu(undefined); useEditorStore.getState().gridColumns('delete', dataMenu.index, dataMenu.grid!.column!.cells); }}>
							열 삭제<kbd>Delete</kbd></button>,
					] : [], [
						<div key="cells-separator" className="menu-separator" role="separator" />,
						<button key="cells" role="menuitem" onClick={() => { setDataMenu(undefined); const grid = body && nodeAt(body, dataMenu.index); if (grid) { openGridCells(grid); } }}>칸 속성 표…</button>,
					])
				: dataMenu.index === -1
					? <button role="menuitem" onClick={() => { setDataMenu(undefined); openSubmissionEditor(); }}>Submission 추가</button>
					: DATA_KINDS.map(kind => <button key={kind} role="menuitem" onClick={() => addData(kind)}>{kind[0].toUpperCase() + kind.slice(1)} 추가</button>)}
				{dataMenu.merge !== undefined && <>
					{!dataMenu.mergeOnly && <div className="menu-separator" role="separator" />}
					<button role="menuitem" disabled={!dataMenu.merge} onClick={() => { setDataMenu(undefined); useEditorStore.getState().merge(); }}>병합</button>
					{dataMenu.unmerge && <button role="menuitem" disabled={!canUnmerge(dataMenu.unmerge)} onClick={() => { setDataMenu(undefined); useEditorStore.getState().unmerge(dataMenu.unmerge); }}>병합 해제</button>}
				</>}
				{dataMenu.pasteAt !== undefined && <>
					{(!dataMenu.mergeOnly || dataMenu.merge !== undefined) && <div className="menu-separator" role="separator" />}
					{(['before', 'after'] as const).map(position => <button key={position} role="menuitem"
						onClick={() => { setDataMenu(undefined); useEditorStore.getState().paste(undefined, { index: dataMenu.pasteAt!, position }); }}>
						붙여 넣기 &gt; {position === 'before' ? '앞' : '뒤'}</button>)}
				</>}
			</Menu>;
		})()}
		{settingsMenu && <Menu anchor={settingsMenu} placement="bottom-end" onClose={() => setSettingsMenu(undefined)}>
			<Submenu label="패널 글꼴 변경">
				{(['ui', 'editor'] as const).map(font => <button key={font} role="menuitemradio" aria-checked={panelFont === font}
					onClick={() => { setSettingsMenu(undefined); useEditorStore.getState().setPanelFont(font); }}>
					<span className="menu-label"><span className={`codicon codicon-${panelFont === font ? 'check' : 'blank'}`} />{font === 'ui' ? 'VS Code UI' : 'VS Code Editor'}</span>
				</button>)}
			</Submenu>
			<div className="menu-separator" role="separator" />
			{SETTINGS_MENU.map((item, i) => item
				? <button key={item[0]} role="menuitem" onClick={() => {
					setSettingsMenu(undefined);
					// 테마 색 덮어쓰기는 웹뷰 팝업(settings.json은 팝업 안 링크로)
					if (item[0] === 'themeColors') { setThemeColors(true); } else { post({ type: 'settingsMenu', item: item[0] }); }
				}}>{item[1]}</button>
				: <div key={i} className="menu-separator" role="separator" />)}
			<div className="menu-separator" role="separator" />
			{/* 웹뷰 안 설정: 바로 바꾸고 메뉴는 닫는다 */}
			<button role="menuitemcheckbox" aria-checked={minimapOn} onClick={() => { setSettingsMenu(undefined); useEditorStore.getState().setMinimap(!minimapOn); }}>
				<span className="menu-label"><span className={`codicon codicon-${minimapOn ? 'check' : 'blank'}`} />코드 미니맵</span></button>
			<button role="menuitemcheckbox" aria-checked={animationOn} onClick={() => { setSettingsMenu(undefined); useEditorStore.getState().setAnimation(!animationOn); }}>
				<span className="menu-label"><span className={`codicon codicon-${animationOn ? 'check' : 'blank'}`} />애니메이션</span></button>
			<button role="menuitemcheckbox" aria-checked={blameOn} onClick={() => { setSettingsMenu(undefined); useEditorStore.getState().setCodeBlame(!blameOn); }}>
				<span className="menu-label"><span className={`codicon codicon-${blameOn ? 'check' : 'blank'}`} />코드 Git blame</span></button>
			<button role="menuitemcheckbox" aria-checked={jsApiDefault} title="Script 탭에서 JS API 패널을 처음부터 열어 둡니다. 화면마다 열고 닫은 상태는 따로 기억합니다" onClick={() => { setSettingsMenu(undefined); useEditorStore.getState().setJsApiPanel(!jsApiDefault); }}>
				<span className="menu-label"><span className={`codicon codicon-${jsApiDefault ? 'check' : 'blank'}`} />JS API 패널</span></button>
			<div className="menu-separator" role="separator" />
			{/* 안내만 하는 줄(누를 수 없음): 코드 탭 단축키(포맷은 VS Code 기본 Shift+Alt+F와 겹치지 않게 IntelliJ 키) */}
			<div className="menu-hint">Format: Ctrl+Alt+L</div>
			<div className="menu-hint">Go to Symbol: Ctrl+Shift+O</div>
			{/* Design 캔버스에서 고른 뒤의 F2(이클립스처럼). Outline에서 고른 뒤의 F2는 id 바꾸기 */}
			<div className="menu-hint">Select Parent (Design): F2</div>
		</Menu>}
		{themeColors && <Suspense><ThemeColorsEditor onClose={() => setThemeColors(false)} /></Suspense>}
		<Toast />
		{linkTabs.menu}
		{editors}
		{gridCreate && <GridCreateDialog target={gridCreate.target} version={gridCreate.version} lists={dataCollection?.children.filter(n => isWs(n, 'dataList') && !!n.attrs.id) ?? []} onClose={() => setGridCreate(undefined)} />}
		{gridBind && root && (() => {
			const grid = nodeAt(root, gridBind.grid), list = nodeAt(root, gridBind.list);
			if (!grid || !list) { return null; }
			return <GridBindDialog key={gridBind.id} gridId={grid.attrs.id ?? ''} listId={list.attrs.id ?? ''} columnCount={listColumns(list).length}
				hasContent={grid.children.some(c => /:(header|gBody)$/.test(c.tag))} onClose={() => setGridBind(undefined)}
				onConfirm={(mode, extras) => { if (doc) { post({ type: 'bindGrid', version: doc.version, index: grid.index, list: list.index, mode, extras }); } setGridBind(undefined); }} />;
		})()}
	</>);
}

createRoot(document.getElementById('root')!).render(<App />);
