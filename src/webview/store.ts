import { create } from 'zustand';
import type { CodeTarget, ImageAsset, LinkState, PanelFont, TabPosition, ToExtension, ToWebview, XmlElementSpec } from '../core/protocol';
import { DEFAULT_LINK_EXTS, DEFAULT_LINK_TABS, type LinkTab } from '../core/links';
import type { CodeThemeState } from '../core/codeTheme';
import type { SiblingLink } from '../core/linkSuggest';
import type { Blame } from '../core/blame';
import type { MapperLinkMark } from '../core/mapperLink';
import { DEFAULT_CODE_OPTIONS, type CodeOptions } from '../core/codeOptions';
import { annotate, findNode, isWs, isXf, localName, nodeAt, parseXml, pathTo, type XmlNode } from '../core/xmlModel';
import type { DropPosition } from '../core/paste';
import { selectionIndex } from '../core/selection';
import { movedIndexes } from '../core/move';
import { leadOf, sourceChange, type TextEdit } from '../core/edit';
import { errorMessage } from '../core/errors';
import { isStructure, pasteNode } from '../core/paste';
import { nextGroupId, wrapProblem } from '../core/wrap';
import { isDataRoot } from '../core/data';
import { isMerged, mergeProblem } from '../core/merge';
import { setStyle, styleChanges } from '../core/style';
import type { TextTarget } from './design/renderers';
import { paletteKey } from '../core/palette';
import type { ComponentDef } from '../core/protocol';

declare function acquireVsCodeApi(): { postMessage(msg: ToExtension): void };
const vscode = acquireVsCodeApi();
export const post = (msg: ToExtension) => vscode.postMessage(msg);

export type Doc = Extract<ToWebview, { type: 'document' }>;
type Defs = Extract<ToWebview, { type: 'definitions' }>;
type Styles = Extract<ToWebview, { type: 'styles' }>;
type ScriptApi = Extract<ToWebview, { type: 'scriptApi' }>;
type Modules = Extract<ToWebview, { type: 'modules' }>;

interface EditorState {
	doc?: Doc;
	defs?: Defs;
	styles?: Styles;
	api?: ScriptApi;
	modules?: Modules;
	selected?: number;
	extra: number[];
	copied?: string[];
	pendingSelect?: string;
	pendingPaste?: { version: number; change: TextEdit };
	/** 보낸 옮기기(version: 보낸 때 문서): 그 결과 문서가 오면 선택·펼침 번호를 옮긴 뒤 번호로 바꾼다(movedIndexes) */
	pendingMove?: { version: number; map: Map<number, number>; check: [number, string][] };
	/** 문서가 바뀌며 번호가 바뀌었음(펼침 상태도 따라 바꾸게, key: 매번 새 값) */
	remap?: { to(index: number): number | undefined; key: number };
	links: Record<string, LinkState>;
	linkTabs: LinkTab[];
	tabOrder?: string[];
	/** 화면 점검에서 선택한 노드의 문제 속성 */
	problemReveal?: { index: number; attr: string };
	tabPosition: TabPosition;
	/** 코드 편집기 미니맵(모든 화면 공통) */
	minimap: boolean;
	/** 애니메이션: 탭 배경 이동·메뉴·팝업 열림(모든 화면 공통) */
	animation: boolean;
	/** 이 화면의 브라우저 미리보기가 열려 있음(열려 있는 동안 화면이 바뀔 때마다 스냅샷을 보낸다) */
	browserPreview: boolean;
	panelFont: PanelFont;
	/** 코드 편집기 커서 줄 끝 Git blame(모든 화면 공통) */
	codeBlame: boolean;
	/** Script 탭 JS API 패널을 처음에 열어 둠(모든 화면 공통 기본값) */
	jsApiPanel: boolean;
	/** 이 화면에서 기본값과 다르게 열고 닫은 JS API 패널 상태(화면 XML마다 기억). 없으면 기본값을 따른다 */
	jsApiPanelFile?: boolean;
	/** JS API 즐겨찾기(jsApiFavoriteKey, 추가한 순서, 모든 화면 공통) */
	jsApiFavorites: string[];
	/** Script 탭 JS API 패널 너비(px, 모든 화면 공통). 없으면 기본 너비 */
	jsApiWidth?: number;
	/** 편집기마다 마지막으로 받은 blame(문서 버전과 함께) */
	blames: Partial<Record<CodeTarget, { version: number; data?: Blame }>>;
	paletteFavorites: string[];
	codeTheme: CodeThemeState;
	/** 테마 색 덮어쓰기 팝업이 고치는 중인 공통·이 테마 층(열린 코드 편집기 미리 보기) */
	codeThemeDraft?: Pick<CodeThemeState, 'common' | 'own'>;
	codeOptions: CodeOptions;
	gitBases: Partial<Record<CodeTarget, string>>;
	/** VS Code가 연결 파일에 낸 문제(편집기가 뜨기 전에 와도 남도록 여기에) */
	diagnostics: Partial<Record<CodeTarget, Extract<ToWebview, { type: 'diagnostics' }>>>;
	/** Mapper ↔ 매퍼 XML 이동 자리(편집기가 뜨기 전에 와도 남도록 여기에) */
	mapperLinks: Partial<Record<CodeTarget, { version: number; items: MapperLinkMark[] }>>;
	/** 연결 탭 경로 입력의 파일 검색 목록(탭 id별) */
	linkFiles: Record<string, string[]>;
	/** 지금 화면 파일 이름(확장자 없이): 연결 탭 추천의 기준 */
	linkScreen: string;
	/** 같은 폴더 화면이 탭마다 연결해 둔 파일 */
	linkSiblings: Record<string, SiblingLink[]>;
	/** 탭마다 마지막으로 연결하지 못한 이유(입력을 바꾸면 지움) */
	linkProblems: Record<string, string | undefined>;
	/** 웹 루트 안의 이미지 파일 목록과 프로젝트 컨텍스트 경로(이미지 피커) */
	images?: ImageAsset[];
	imageContextPaths: string[];
	/** 잠깐 뜨는 알림(key: 같은 글도 다시 띄움) */
	toast?: { message: string; key: number };
	/** 정의로 이동 등으로 온 reveal: 처음 보는 탭은 편집기가 나중에 생기므로 잠깐 보관했다가 생길 때 적용 */
	pendingReveal?: { msg: Extract<ToWebview, { type: 'reveal' }>; at: number };
	/** 연결할 수 있는 확장자(설정) */
	linkExts: string[];
	/** 연결한 XML의 DTD 스키마(탭 id별, 없으면 기본 MyBatis 목록) */
	xmlSchemas: Record<string, XmlElementSpec[] | undefined>;

	handleMessage: (data: ToWebview) => void;
	setSelected: (selected?: number, additive?: boolean) => void;
	/** 고른 컴포넌트의 부모를 고른다(body 위로는 안 감). 옮겼으면 true */
	selectParent: () => boolean;
	editAttr: (name: string, value: string | undefined, index?: number) => void;
	editSelected: (name: string, value: string | undefined) => void;
	/** also: 같은 노드의 다른 속성도 함께(그리드 헤더 칸의 너비·높이) */
	editText: (t: TextTarget, value: string, also?: { name: string; value?: string }[]) => void;
	openFrame: (index: number) => void;
	/** clip: 복사·붙여넣기 이벤트의 클립보드. 화면(웹뷰)마다 store가 따로라 다른 화면 XML로 붙여 넣으려면 클립보드를 거친다 */
	copy: (clip?: DataTransfer | null) => boolean;
	/** at: 우클릭한 컴포넌트의 앞·뒤에(없으면 고른 것 기준 기본 자리) */
	paste: (clip?: DataTransfer | null, at?: { index: number; position: 'before' | 'after' }) => boolean;
	cut: (clip?: DataTransfer | null) => boolean;
	/** 고른 셀을 하나로 병합(표·그리드). 못 하면 이유를 알리고 false */
	merge: () => boolean;
	/** 병합 풀기: cells(없으면 고른 노드) 중 병합된 셀 */
	unmerge: (cells?: number[]) => boolean;
	/** 그리드(grid) 칸들의 열 지우기, 또는 첫 칸의 열 옮기기 */
	gridColumns: (op: 'delete' | 'left' | 'right', grid: number, cells: number[]) => void;
	wrap: (indexes: number[], version: number) => void;
	del: () => boolean;
	move: (dragged: number, target: number, position: DropPosition) => void;
	setTabOrder: (order: string[]) => void;
	setTabPosition: (position: TabPosition) => void;
	setMinimap: (on: boolean) => void;
	setAnimation: (on: boolean) => void;
	setPanelFont: (font: PanelFont) => void;
	setCodeBlame: (on: boolean) => void;
	setJsApiPanel: (on: boolean) => void;
	setJsApiPanelFile: (open: boolean) => void;
	toggleJsApiFavorite: (key: string) => void;
	reorderJsApiFavorites: (keys: string[]) => void;
	setJsApiWidth: (width: number) => void;
	togglePaletteFavorite: (component: ComponentDef) => void;
	reorderPaletteFavorites: (keys: string[]) => void;
}

/** 클립보드에 넣는 복사한 노드(XML 조각 목록, JSON) 형식 */
const CLIP_NODES = 'application/x-websquare5-nodes';

const fromClip = (clip: DataTransfer | null | undefined): string[] | undefined => {
	try {
		const items: unknown = JSON.parse(clip?.getData(CLIP_NODES) || 'null');
		return Array.isArray(items) && items.length && items.every(i => typeof i === 'string') ? items as string[] : undefined;
	} catch {
		return undefined;
	}
};

/** 태그·자식 수가 모두 같으면 노드 번호가 그대로다(속성·텍스트만 바뀐 편집) */
const sameShape = (a: XmlNode, b: XmlNode): boolean => a.tag === b.tag && a.children.length === b.children.length
	&& a.children.every((c, i) => sameShape(c, b.children[i]));

/** 문자 비교로 구한 바뀐 범위를 태그 시작('<')부터로 넓힌다(같은 요소가 이어지면 범위가 태그 중간에서 시작해 엉뚱한 요소로 이어지므로) */
const tagChange = (before: string, after: string): TextEdit | undefined => {
	const change = sourceChange(before, after);
	const start = change && Math.max(0, before.lastIndexOf('<', change.start));
	return change && { start: start!, end: change.end, replacement: before.slice(start, change.start) + change.replacement };
};

/** 확장이 root 없이 보낸 document 메시지를 웹뷰에서 파싱·정의 연결·부착(frames·urls)해 완성한다 */
function hydrateDocument(raw: Doc, defs: ComponentDef[] | undefined): Doc {
	if (raw.root || raw.error) {
		return raw;
	}
	try {
		const root = parseXml(raw.text);
		if (root) {
			if (defs?.length || raw.udcs?.length) {
				annotate(root, defs ?? [], new Set(raw.udcs));
			}
			if (raw.frames || raw.urls || raw.styleUrls) {
				const attach = (n: XmlNode) => {
					const f = raw.frames?.[n.index];
					if (f) {
						if (f.frame) { n.frame = f.frame; }
						if (f.frameError) { n.frameError = f.frameError; }
					}
					const url = raw.urls?.[n.index];
					if (url) { n.url = url; }
					const renderStyle = raw.styleUrls?.[n.index];
					if (renderStyle) { n.renderStyle = renderStyle; }
					n.children.forEach(attach);
				};
				attach(root);
			}
		}
		return { ...raw, root };
	} catch (e) {
		return { ...raw, error: String(e), script: { text: '', note: String(e) } };
	}
}

export const useEditorStore = create<EditorState>((set, get) => ({
	doc: undefined,
	defs: undefined,
	styles: undefined,
	api: undefined,
	modules: undefined,
	selected: undefined,
	extra: [],
	links: {},
	linkTabs: DEFAULT_LINK_TABS,
	codeTheme: { theme: 'vscode' },
	codeOptions: DEFAULT_CODE_OPTIONS,
	gitBases: {},
	tabPosition: 'top',
	minimap: true,
	animation: true,
	browserPreview: false,
	panelFont: 'editor',
	codeBlame: true,
	jsApiPanel: true,
	jsApiFavorites: [],
	blames: {},
	paletteFavorites: [],
	diagnostics: {},
	mapperLinks: {},
	linkFiles: {},
	linkScreen: '',
	linkSiblings: {},
	linkProblems: {},
	linkExts: DEFAULT_LINK_EXTS,
	xmlSchemas: {},
	imageContextPaths: [],

	handleMessage: (incoming) => {
		if (incoming.type === 'document') {
			const { doc, defs, pendingSelect, pendingMove, pendingPaste, selected } = get();
			const data = hydrateDocument(incoming, defs?.defs);
			const added = pendingSelect && data.root && findNode(data.root, n => n.attrs.id === pendingSelect);
			// 옮긴 결과 문서: 옮긴 노드가 계산한 번호에 그대로 있을 때만(다른 변경이 섞였으면 번호를 믿을 수 없다)
			const moved = pendingMove && data.version !== pendingMove.version && data.root
				&& pendingMove.check.every(([old, tag]) => nodeAt(data.root!, pendingMove.map.get(old))?.tag === tag) ? pendingMove.map : undefined;
			const change = pendingPaste?.version === doc?.version ? pendingPaste?.change : undefined;
			// 구조가 바뀌면(붙여넣기·삭제·추가·Undo 등) 펼침 상태도 같은 노드를 따라간다(번호 그대로면 엉뚱한 줄이 접히거나 펼쳐진다).
			// 붙여넣기 외에는 바뀐 문자 범위로 위치를 추적해 ID 없는 같은 속성 요소(td 등)도 놓치지 않게 한다
			const reshaped = !moved && doc?.root && data.root && !sameShape(doc.root, data.root);
			const edit = reshaped ? change ?? tagChange(doc!.text, data.text) : undefined;
			const to = moved ? (i: number) => moved.get(i) : reshaped ? (i: number) => selectionIndex(doc!, data, i, edit) : undefined;
			set({ doc: data, selected: doc ? selectionIndex(doc, data, selected, change) : undefined,
					// 다중 선택도 같은 규칙으로 따라간다(속성을 연달아 고칠 수 있게). 못 찾은 항목은 뺀다
					extra: get().extra.flatMap(i => (moved ? moved.get(i) : doc ? selectionIndex(doc, data, i, change) : undefined) ?? []),
				...pendingPaste && data.version !== pendingPaste.version && { pendingPaste: undefined },
				...pendingMove && data.version !== pendingMove.version && { pendingMove: undefined },
				...moved && { selected: selected === undefined ? undefined : moved.get(selected) },
				...to && { remap: { to, key: Date.now() } },
				...added && { selected: added.index, extra: [], pendingSelect: undefined } });
		} else if (incoming.type === 'select') {
			set({ pendingSelect: incoming.id });
		} else if (incoming.type === 'definitions') {
			const { doc } = get();
			if (doc?.root) {
				const root = structuredClone(doc.root);
				annotate(root, incoming.defs, new Set(doc.udcs));
				set({ defs: incoming, doc: { ...doc, root } });
			} else {
				set({ defs: incoming });
			}
		} else if (incoming.type === 'styles') {
			set({ styles: incoming });
		} else if (incoming.type === 'scriptApi') {
			set({ api: incoming });
		} else if (incoming.type === 'modules') {
			set({ modules: incoming });
		} else if (incoming.type === 'linked') {
			set({ links: { ...get().links, [incoming.kind]: incoming } });
		} else if (incoming.type === 'linkTabs') {
			set({ linkTabs: incoming.tabs, linkExts: incoming.exts });
		} else if (incoming.type === 'xmlSchema') {
			set({ xmlSchemas: { ...get().xmlSchemas, [incoming.kind]: incoming.elements } });
		} else if (incoming.type === 'toast') {
			set({ toast: { message: incoming.message, key: Date.now() } });
		} else if (incoming.type === 'linkProblem') {
			set({ linkProblems: { ...get().linkProblems, [incoming.kind]: incoming.message } });
		} else if (incoming.type === 'files') {
			set({ linkFiles: { ...get().linkFiles, [incoming.kind]: incoming.files }, linkScreen: incoming.screen ?? '', linkSiblings: { ...get().linkSiblings, [incoming.kind]: incoming.siblings ?? [] } });
		} else if (incoming.type === 'images') {
			set({ images: incoming.items, imageContextPaths: incoming.contextPaths ?? [] });
		} else if (incoming.type === 'gitBase') {
			set({ gitBases: { ...get().gitBases, [incoming.target]: incoming.text } });
		} else if (incoming.type === 'diagnostics') {
			set({ diagnostics: { ...get().diagnostics, [incoming.target]: incoming } });
		} else if (incoming.type === 'mapperLinks') {
			set({ mapperLinks: { ...get().mapperLinks, [incoming.target]: { version: incoming.version, items: incoming.items } } });
		} else if (incoming.type === 'codeTheme') {
			const { type: _type, ...theme } = incoming;
			set({ codeTheme: theme });
		} else if (incoming.type === 'codeOptions') {
			set({ codeOptions: { wordWrap: incoming.wordWrap, sqlDialect: incoming.sqlDialect, fontFeatures: incoming.fontFeatures } });
		} else if (incoming.type === 'paletteFavorites') {
			set({ paletteFavorites: incoming.keys });
		} else if (incoming.type === 'tabOrder') {
			// 1.29.0의 Test 탭은 API 탭이 됐다(연결 탭은 Test라는 이름을 쓸 수 없었으므로 Test는 늘 이 탭)
			set({ tabOrder: incoming.order.map(name => name === 'Test' ? 'API' : name) });
		} else if (incoming.type === 'tabPosition') {
			set({ tabPosition: incoming.position });
		} else if (incoming.type === 'panelFont') {
			set({ panelFont: incoming.font });
		} else if (incoming.type === 'minimap') {
			set({ minimap: incoming.on });
		} else if (incoming.type === 'animation') {
			set({ animation: incoming.on });
		} else if (incoming.type === 'browserPreview') {
			set({ browserPreview: incoming.on });
		} else if (incoming.type === 'codeBlame') {
			set({ codeBlame: incoming.on });
		} else if (incoming.type === 'jsApiPanel') {
			set({ jsApiPanel: incoming.on });
		} else if (incoming.type === 'jsApiPanelFile') {
			set({ jsApiPanelFile: incoming.on });
		} else if (incoming.type === 'jsApiFavorites') {
			set({ jsApiFavorites: incoming.keys });
		} else if (incoming.type === 'jsApiWidth') {
			set({ jsApiWidth: incoming.width });
		} else if (incoming.type === 'blame') {
			set({ blames: { ...get().blames, [incoming.target]: { version: incoming.version, data: incoming.data } } });
		}
	},

	selectParent: () => {
		const { doc, selected } = get();
		const path = doc?.root && selected !== undefined ? pathTo(doc.root, selected) : undefined;
		const body = path?.findIndex(n => localName(n.tag) === 'body') ?? -1;
		if (!path || body < 0 || path.length - 1 <= body) { return false; }
		get().setSelected(path[path.length - 2].index);
		return true;
	},

	setSelected: (selected, additive) => {
		set({ pendingSelect: undefined, problemReveal: undefined });
		if (!additive || selected === undefined) {
			set({ selected, extra: [] });
			return;
		}
		const { selected: primary, extra } = get();
		const current = primary === undefined ? extra : [...extra, primary];
		if (current.includes(selected)) {
			const rest = current.filter(i => i !== selected);
			set({ selected: rest.at(-1), extra: rest.slice(0, -1) });
		} else {
			set({ selected, extra: current });
		}
	},

	editAttr: (name, value, index = get().selected) => {
		const { doc } = get();
		const root = doc?.root;
		const node = root && nodeAt(root, index);
		if (doc && node) {
			post({ type: 'setAttr', version: doc.version, index: node.index, name, value });
		}
	},

	/** Property 창: 선택한 컴포넌트 모두에(id는 겹치면 안 돼 마지막 선택만). style은 바뀐 CSS 속성만 각자의 style에 */
	editSelected: (name, value) => {
		const { doc, selected, extra } = get();
		const root = doc?.root, node = root && nodeAt(root, selected);
		if (!doc || !root || !node) {
			return;
		}
		const changes = name === 'style' ? styleChanges(node.attrs.style, value) : undefined;
		const more = name === 'id' || (changes && !Object.keys(changes).length) ? [] : extra.flatMap(index => {
			const other = index !== node.index ? nodeAt(root, index) : undefined;
			const next = other && (changes ? setStyle(other.attrs.style, changes) || undefined : value);
			return other && next !== other.attrs[name] ? [{ index, value: next }] : [];
		});
		post({ type: 'setAttr', version: doc.version, index: node.index, name, value, ...more.length && { more } });
	},

	editText: (t, value, also) => {
		const { doc } = get();
		if (doc) {
			post(t.attr
				? { type: 'setAttr', version: doc.version, index: t.index, name: t.attr, value: value || undefined, ...also?.length ? { also } : {} }
				: { type: 'setText', version: doc.version, index: t.index, value });
		}
	},

	openFrame: (index) => {
		post({ type: 'openFrame', index });
	},

	copy: (clip) => {
		const { doc } = get();
		const nodes = targets(get());
		if (!doc || !nodes.length) {
			return false;
		}
		if (nodes.some(isStructure)) {
			post({ type: 'warn', message: '화면 구조(xf:model 등)는 복사할 수 없습니다. 안의 submission·dataMap·컴포넌트를 골라 복사해 주세요.' });
			return false;
		}
		const copied = nodes.map(node => (leadOf(doc.text, node.start) ?? '') + doc.text.slice(node.start, node.end));
		set({ copied });
		// 다른 화면용(이 확장만 읽는 형식) + 글자로(Source·다른 편집기에 붙여 넣기)
		clip?.setData(CLIP_NODES, JSON.stringify(copied));
		clip?.setData('text/plain', copied.map(xml => xml.trim()).join('\n'));
		return true;
	},

	paste: (clip, at) => {
		const { doc, selected } = get();
		const copied = fromClip(clip) ?? get().copied;
		// Data 트리의 Submission 루트(번호 -1)는 xf:model에 붙여 넣는다
		const index = at?.index ?? (selected === -1 && doc?.root ? findNode(doc.root, n => isXf(n, 'model'))?.index : selected);
		const path = doc?.root && pathTo(doc.root, index);
		if (!doc || !copied || !path || path.length < 2 || index === undefined) {
			return false;
		}
		try {
			set({ pendingPaste: { version: doc.version, change: pasteNode(doc.text, doc.root!, path.at(-1)!, copied, at?.position) } });
		} catch (error) {
			post({ type: 'warn', message: errorMessage(error) });
			return true;
		}
		post({ type: 'paste', version: doc.version, index, xml: copied, ...at && { position: at.position } });
		return true;
	},

	wrap: (indexes, version) => {
		const { doc } = get(), root = doc?.root;
		if (!doc || !root || doc.version !== version) { return; }
		const nodes = indexes.map(i => nodeAt(root, i));
		if (nodes.some(n => !n)) { return; }
		const components = (nodes as XmlNode[]).sort((a, b) => a.start - b.start);
		const problem = wrapProblem(root, components);
		if (problem) { post({ type: 'warn', message: problem }); return; }
		const [first, ...more] = components;
		post({ type: 'wrap', version: doc.version, index: first.index, ...more.length && { more: more.map(n => n.index) } });
		set({ selected: first.index, extra: [], pendingSelect: nextGroupId(root) });
	},

	del: () => {
		const { doc, gridColumns, selected, extra } = get();
		const [node, ...more] = targets(get());
		if (selected === -1 || extra.includes(-1) || [node, ...more].some(n => n && isDataRoot(n))) {
			return true;
		}
		if (!doc || !node) {
			return false;
		}
		// 그리드 칸만 골랐으면 칸 하나가 아니라 그 열을 지운다(header·gBody 등 모든 행, 행·열이 어긋나지 않게)
		const grid = gridOfCells(doc.root!, [node, ...more]);
		if (grid) {
			gridColumns('delete', grid.index, [node, ...more].map(n => n.index));
			return true;
		}
		post({ type: 'delete', version: doc.version, index: node.index, ...more.length && { more: more.map(n => n.index) } });
		set({ selected: pathTo(doc.root!, node.index)!.at(-2)!.index, extra: [] });
		return true;
	},

	cut: (clip) => {
		const { copy, del } = get();
		return copy(clip) && del();
	},

	unmerge: (cells) => {
		const { doc } = get();
		const merged = mergedCells(get(), cells);
		if (!doc || !merged.length) {
			if (doc) { post({ type: 'warn', message: '병합된 셀을 골라 주세요.' }); }
			return false;
		}
		post({ type: 'unmergeCells', version: doc.version, index: merged[0].index, more: merged.slice(1).map(n => n.index) });
		set({ selected: merged[0].index, extra: [] });
		return true;
	},

	gridColumns: (op, grid, cells) => {
		const { doc } = get();
		if (!doc || !cells.length) {
			return;
		}
		post({ type: 'gridColumns', version: doc.version, index: grid, cells, op });
		// 지우면 그리드를, 옮기면 그 칸을 고른 채로(옮긴 뒤 번호가 바뀌므로 그리드)
		set({ selected: grid, extra: [] });
	},

	merge: () => {
		const { doc } = get();
		const nodes = targets(get());
		if (!doc?.root || !nodes.length) {
			return false;
		}
		const problem = mergeProblem(doc.root, nodes);
		if (problem) {
			post({ type: 'warn', message: problem });
			return false;
		}
		post({ type: 'mergeCells', version: doc.version, index: nodes[0].index, more: nodes.slice(1).map(n => n.index) });
		// 왼쪽 위 셀(문서에서 가장 앞)이 남는다. 그 앞 노드 번호는 안 바뀐다
		set({ selected: nodes[0].index, extra: [] });
		return true;
	},

	move: (dragged, target, position) => {
		const { doc } = get();
		if (doc) {
			const group = targets(get()).map(n => n.index);
			const more = group.includes(dragged) ? group.filter(i => i !== dragged) : [];
			const map = doc.root && movedIndexes(doc.root, [dragged, ...more], target, position);
			const check = [dragged, ...more].map(i => [i, (doc.root && nodeAt(doc.root, i)?.tag) ?? ''] as [number, string]);
			set({ pendingMove: map ? { version: doc.version, map, check } : undefined });
			post({ type: 'move', version: doc.version, dragged, target, position, ...more.length && { more } });
		}
	},

	// 탭 줄(Design… · Property/Event · Outline/Data)마다 이름이 달라 한 목록에 같이 둔다: 바꾼 줄의 순서 + 다른 줄의 순서는 그대로
	setTabOrder: (order) => {
		const merged = [...order, ...(get().tabOrder ?? []).filter(n => !order.includes(n))];
		set({ tabOrder: merged });
		post({ type: 'setTabOrder', order: merged });
	},

	reorderPaletteFavorites: (keys) => {
		set({ paletteFavorites: keys });
		post({ type: 'reorderPaletteFavorites', keys });
	},
	togglePaletteFavorite: (def) => {
		const key = paletteKey(def), current = get().paletteFavorites, favorite = !current.includes(key);
		set({ paletteFavorites: favorite ? [...current, key] : current.filter(k => k !== key) });
		post({ type: 'setPaletteFavorite', component: { id: def.id, ns: def.ns, realType: def.realType }, favorite });
	},

	setTabPosition: (position) => {
		set({ tabPosition: position });
		post({ type: 'setTabPosition', position });
	},

	setPanelFont: (font) => {
		set({ panelFont: font });
		post({ type: 'setPanelFont', font });
	},
	setMinimap: (on) => {
		set({ minimap: on });
		post({ type: 'setMinimap', on });
	},
	setAnimation: (on) => {
		set({ animation: on });
		post({ type: 'setAnimation', on });
	},

	setCodeBlame: (on) => {
		set({ codeBlame: on });
		post({ type: 'setCodeBlame', on });
	},
	// 메뉴에서 기본값을 바꾸면 지금 화면은 기억을 지우고 바로 따른다(다른 화면은 기억이 없을 때만 따른다)
	setJsApiPanel: (on) => {
		if (get().jsApiPanelFile !== undefined) {
			post({ type: 'setJsApiPanelFile' });
		}
		set({ jsApiPanel: on, jsApiPanelFile: undefined });
		post({ type: 'setJsApiPanel', on });
	},
	toggleJsApiFavorite: (key) => {
		const current = get().jsApiFavorites, favorite = !current.includes(key);
		set({ jsApiFavorites: favorite ? [...current, key] : current.filter(k => k !== key) });
		post({ type: 'setJsApiFavorite', key, favorite });
	},
	reorderJsApiFavorites: (keys) => {
		set({ jsApiFavorites: keys });
		post({ type: 'reorderJsApiFavorites', keys });
	},
	setJsApiWidth: (width) => {
		if (width === get().jsApiWidth) { return; }
		set({ jsApiWidth: width });
		post({ type: 'setJsApiWidth', width });
	},
	// 이 화면에서 열고 닫기: 기본값과 같으면 기억을 지운다(브라우저 사이트별 확대와 같은 방식)
	setJsApiPanelFile: (open) => {
		const on = open === get().jsApiPanel ? undefined : open;
		set({ jsApiPanelFile: on });
		post({ type: 'setJsApiPanelFile', ...on !== undefined && { on } });
	},
}));

/** 지금 고른 셀들을 병합할 수 있는지 */
export function canMerge(): boolean {
	const state = useEditorStore.getState(), root = state.doc?.root;
	return !!root && !mergeProblem(root, targets(state));
}

/** 모두 같은 gridView의 칸(column)이면 그 그리드 */
export function gridOfCells(root: XmlNode, cells: XmlNode[]): XmlNode | undefined {
	const grids = cells.map(c => { const path = pathTo(root, c.index); return path && isWs(path.at(-1), 'column') ? path.find(n => isWs(n, 'gridView')) : undefined; });
	return grids[0] && grids.every(g => g === grids[0]) ? grids[0] : undefined;
}

/** cells(없으면 고른 노드) 중 병합된 셀 */
function mergedCells(state: EditorState, cells?: number[]): XmlNode[] {
	const root = state.doc?.root;
	return root ? (cells?.map(i => nodeAt(root, i)).filter((n): n is XmlNode => !!n) ?? targets(state)).filter(n => isMerged(root, n)) : [];
}

/** 병합을 풀 수 있는 셀이 있는지(메뉴 켜짐). cells가 없으면 고른 노드 */
export const canUnmerge = (cells?: number[]) => mergedCells(useEditorStore.getState(), cells).length > 0;

/** 지금 고른 노드들(문서 순서, 안에 든 것은 제외) */
export function targets({ doc, selected, extra }: EditorState): XmlNode[] {
	const root = doc?.root;
	if (!root) { return []; }
	const nodes = [...extra, ...selected === undefined ? [] : [selected]]
		.map(i => pathTo(root, i)).filter(path => path && path.length > 2).map(path => path!.at(-1)!);
	return nodes.filter(n => !nodes.some(o => o !== n && o.start <= n.start && n.end <= o.end)).sort((a, b) => a.start - b.start);
}

