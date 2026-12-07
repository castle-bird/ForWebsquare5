import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';
import { clsx } from 'clsx';
import type { ComponentDef } from '../../core/protocol';
import { EV, type XmlNode } from '../../core/xmlModel';
import { helpBlocks } from '../../core/helpText';
import { EditBox } from './editBox';
import { Tabs } from './tabs';
import { EmptyState } from './emptyState';
import { useFloating } from './floating';
import { StylePane } from './stylePane';
import { srcPickRequest, type ImagePickerRequest } from './imagePicker';
import { useEditorStore } from '../store';
import { capturePointer } from './pointerCapture';

/** suggestions: 고를 값 목록(정의의 정해진 값 포함). 목록이 길면 입력이 빠르므로 늘 직접 입력도(입력칸 + 목록) */
interface Row { name: string; attr: string; value?: string; description?: string; display?: string; suggestions?: string[]; words?: boolean }
/** 값이 공백으로 나눈 여러 낱말인 속성: 목록은 마지막 낱말 기준으로 고른다 */
const WORD_ATTRS = new Set(['class']);
type Edit = (attr: string, value: string | undefined) => void;
interface RowGroup { category: string; order: number; rows: Row[] }

/** choices: 속성별로 고를 값 목록(정의의 정해진 값 대신, 직접 입력도 됨. 예: 바인딩된 그리드 셀의 id → dataList 컬럼 id) */
function propertyGroups(node: XmlNode, def?: ComponentDef, choices: Record<string, string[]> = {}): RowGroup[] {
	const groups = new Map<string, RowGroup>();
	const add = (category: string, order: number, row: Row) => {
		const g = groups.get(category) ?? { category, order, rows: [] };
		groups.set(category, g);
		g.rows.push(row);
	};
	const known = new Set(['style']);
	for (const p of def?.properties ?? []) {
		if (!known.has(p.name)) {
			known.add(p.name);
			add(p.category, p.order, { name: p.name, attr: p.name, value: node.attrs[p.name], description: p.description, suggestions: choices[p.name] ?? (p.options?.length ? p.options : undefined), words: WORD_ATTRS.has(p.name) });
		}
	}
	for (const [k, v] of Object.entries(node.attrs)) {
		if (!known.has(k) && k !== 'xmlns' && !k.startsWith('xmlns:') && !k.startsWith(EV)) {
			add('기타', 1000, { name: k, attr: k, value: v, suggestions: choices[k], words: WORD_ATTRS.has(k) });
		}
	}
	return sortGroups(groups);
}

function eventGroups(node: XmlNode, def?: ComponentDef): RowGroup[] {
	const rows = new Map<string, Row>();
	for (const e of def?.events ?? []) {
		rows.set(e.name, { name: e.name, attr: EV + e.name, value: node.attrs[EV + e.name], description: e.description, display: e.signature });
	}
	for (const [k, v] of Object.entries(node.attrs)) {
		if (k.startsWith(EV) && !rows.has(k.slice(EV.length))) {
			rows.set(k.slice(EV.length), { name: k.slice(EV.length), attr: k, value: v });
		}
	}
	return sortGroups(new Map([['Event', { category: 'Event', order: 0, rows: [...rows.values()] }]]));
}

const CLICK_FIRST = new Set(['anchor', 'trigger', 'button']);

/** 우클릭 > 이벤트 메뉴: Event 탭과 같은 목록. 버튼류는 onclick을 맨 위로, 그다음 핸들러가 연결된 것, 나머지 */
export function eventMenuItems(node: XmlNode, def?: ComponentDef) {
	const rows = eventGroups(node, def)[0].rows;
	const first = (r: Row) => r.name === 'onclick' && !!def && CLICK_FIRST.has(def.realType) ? 0 : r.value ? 1 : 2;
	return rows.map(r => ({ name: r.name, label: r.display ?? r.name, handler: r.value, rank: first(r) })).sort((a, b) => a.rank - b.rank);
}

const sortGroups = (groups: Map<string, RowGroup>) => [...groups.values()]
	.sort((a, b) => a.order - b.order)
	.map(g => ({ ...g, rows: g.rows.sort((a, b) => a.name.localeCompare(b.name)) }));

interface Help { title: string; blocks: ReturnType<typeof helpBlocks>; anchor: HTMLElement }

interface Search { field: 'name' | 'value'; text: string }

function matcher(text: string): ((s?: string) => boolean) | undefined {
	const terms = text.split(/[\s,]+/).filter(Boolean).map(t => {
		try {
			return new RegExp(t, 'i');
		} catch {
			return new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
		}
	});
	return terms.length ? (s = '') => terms.some(r => r.test(s)) : undefined;
}

function SearchBar({ search, onChange }: { search: Search; onChange(s: Search): void }) {
	return (
		<div className="kv-search">
			<select value={search.field} onChange={e => onChange({ ...search, field: e.target.value as Search['field'] })}>
				<option value="name">Key</option>
				<option value="value">Value</option>
			</select>
			<input type="search" value={search.text} placeholder="검색 (공백·쉼표 구분)" title="공백·쉼표로 여러 개, 정규식 가능" aria-label="속성 검색"
				onChange={e => onChange({ ...search, text: e.target.value })}
				onKeyDown={e => e.key === 'Escape' && onChange({ ...search, text: '' })} />
		</div>
	);
}

export function PropertyPane({ node, def, choices, warning, designVisible = true, maximized = false, collapsed = false, onToggleMaximize, onPickImage, onEdit, onScript }: {
	node?: XmlNode; def?: ComponentDef; choices?: Record<string, string[]>; warning?: string; designVisible?: boolean;
	maximized?: boolean; collapsed?: boolean; onToggleMaximize?(): void; onPickImage?(req: ImagePickerRequest): void; onEdit: Edit; onScript?(eventName: string): void;
}) {
	const tabOrder = useEditorStore(s => s.tabOrder);
	const setTabOrder = useEditorStore(s => s.setTabOrder);
	const problemReveal = useEditorStore(s => s.problemReveal);
	const [activeTab, setActiveTab] = useState<string>();
	const [help, setHelp] = useState<Help>();
	const [keyWidth, setKeyWidth] = useState<number>();
	const [search, setSearch] = useState<Search>({ field: 'name', text: '' });
	const [highlight, setHighlight] = useState<{ attr: string; key: number }>();
	const highlightKey = useRef(0);
	useEffect(() => {
		if (!problemReveal || problemReveal.index !== node?.index) { setHighlight(undefined); return; }
		setActiveTab(problemReveal.attr.startsWith(EV) ? 'Event' : problemReveal.attr === 'style' ? 'Style' : 'Property');
		setSearch({ field: 'name', text: '' });
		setHighlight({ attr: problemReveal.attr, key: ++highlightKey.current });
		const timer = window.setTimeout(() => setHighlight(undefined), 2400);
		return () => window.clearTimeout(timer);
	}, [problemReveal, node?.index]);
	const [fading, setFading] = useState(false);
	const fadeTimer = useRef<number>(undefined);
	// 누른 Key 칸 왼쪽(자리가 없으면 오른쪽), 위아래는 화면 안으로
	const { ref: popup, style: popupStyle } = useFloating<HTMLDivElement>(help?.anchor, 'left-start', 6);

	const hide = () => {
		window.clearTimeout(fadeTimer.current);
		setHelp(undefined);
		setFading(false);
	};
	const showHelp = (e: ReactMouseEvent<HTMLElement>, row: Row) => {
		if (!row.description) {
			return;
		}
		window.clearTimeout(fadeTimer.current);
		setFading(false);
		setHelp({ title: row.name, blocks: helpBlocks(row.description), anchor: e.currentTarget });
	};

	useEffect(hide, [node?.index]); // 노드 객체는 문서가 바뀔 때마다 새로 오므로 번호로 비교
	useEffect(() => () => window.clearTimeout(fadeTimer.current), []);
	const propGroups = useMemo(() => node && propertyGroups(node, def, choices), [node, def, choices]);
	const evGroups = useMemo(() => node && eventGroups(node, def), [node, def]);
	const noSelection = <EmptyState icon="inspect" hint="Design·Outline에서 고르면 여기에 보입니다">선택한 컴포넌트 없음</EmptyState>;
	useEffect(() => {
		if (!help) {
			return;
		}
		const onDown = (e: MouseEvent) => {
			const t = e.target as Element;
			if (!popup.current?.contains(t) && !t.closest?.('.kv .key')) {
				hide();
			}
		};
		const onKey = (e: KeyboardEvent) => e.key === 'Escape' && hide();
		document.addEventListener('mousedown', onDown);
		document.addEventListener('keydown', onKey);
		return () => {
			document.removeEventListener('mousedown', onDown);
			document.removeEventListener('keydown', onKey);
		};
	}, [help, popup]);

	return (
		<div className={clsx('pane', { collapsed })}
			onMouseLeave={() => {
				if (help) {
					setFading(true);
					fadeTimer.current = window.setTimeout(hide, 300);
				}
			}}
			onMouseEnter={() => {
				window.clearTimeout(fadeTimer.current);
				setFading(false);
			}}>
			{warning && !collapsed && <p className="warning" title={warning}>{warning}</p>}
			<Tabs order={tabOrder} onReorder={setTabOrder} active={activeTab} onActive={setActiveTab} maximize={onToggleMaximize && { on: maximized, toggle: onToggleMaximize }} items={{
				Property: propGroups ? <PropertyTable nodeIndex={node?.index} groups={propGroups} search={search} onSearch={setSearch} keyWidth={keyWidth} onKeyWidth={setKeyWidth} onKeyClick={showHelp} onEdit={onEdit} highlight={highlight}
					onPickSrc={node && def?.realType === 'image' && onPickImage ? () => onPickImage(srcPickRequest(node, v => onEdit('src', v))) : undefined} /> : noSelection,
				Event: evGroups ? <PropertyTable nodeIndex={node?.index} groups={evGroups} search={search} onSearch={setSearch} keyWidth={keyWidth} onKeyWidth={setKeyWidth} onKeyClick={showHelp} onEdit={onEdit} isEvent onScript={onScript} highlight={highlight} /> : noSelection,
				Style: node ? <StylePane node={node} def={def} designVisible={designVisible && !collapsed} onPickImage={onPickImage} onEdit={onEdit} /> : noSelection,
			}} />
			{help && (
				<div ref={popup} className={clsx('help', { fading, wide: help.blocks.some(b => b.kind === 'code') })} style={popupStyle}>
					<strong>{help.title}</strong>
					{help.blocks.map((b, i) => b.kind === 'code' ? <pre key={i} className="help-code"><code>{b.text}</code></pre>
						: b.kind === 'heading' ? <div key={i} className="help-heading">{b.text}</div> : <div key={i}>{b.text}</div>)}
				</div>
			)}
		</div>
	);
}

function PropertyTable({ nodeIndex, groups: all, search, onSearch, keyWidth, onKeyWidth, onKeyClick, onEdit, isEvent, onScript, onPickSrc, highlight }: {
	/** 지금 고른 노드 번호: 바뀌면 칸을 새로 만들어 열어 둔 편집을 닫는다 */
	nodeIndex?: number; groups: RowGroup[]; search: Search; onSearch(s: Search): void; keyWidth?: number; onKeyWidth(w: number): void; onKeyClick(e: ReactMouseEvent<HTMLElement>, row: Row): void; onEdit: Edit;
	isEvent?: boolean; onScript?(eventName: string): void; onPickSrc?(): void; highlight?: { attr: string; key: number };
}) {
	const match = useMemo(() => matcher(search.text), [search.text]);
	const groups = match ? all.map(g => ({ ...g, rows: g.rows.filter(r => match(r[search.field])) })).filter(g => g.rows.length) : all;
	const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
	const highlightedRow = useRef<HTMLTableRowElement>(null);
	useEffect(() => {
		if (!highlight) { return; }
		const category = all.find(g => g.rows.some(r => r.attr === highlight.attr))?.category;
		if (category !== undefined) { setCollapsed(s => { const next = new Set(s); next.delete(category); return next; }); }
	}, [highlight, all]);
	useEffect(() => { highlightedRow.current?.scrollIntoView({ block: 'nearest' }); }, [highlight, collapsed, groups]);
	const toggle = (c: string) => setCollapsed(s => {
		const next = new Set(s);
		if (!next.delete(c)) {
			next.add(c);
		}
		return next;
	});
	const headers = all.length > 1;
	const open = (c: string) => !!match || !collapsed.has(c);
	return (<>
		<SearchBar search={search} onChange={onSearch} />
		{match && !groups.length && <EmptyState kind="search" hint="Esc로 검색을 지울 수 있습니다">검색 결과 없음</EmptyState>}
		<div className="kv-wrap" style={{ '--key-width': keyWidth && `${keyWidth}px` } as CSSProperties}>
			<table className="kv">
				<colgroup><col className="col-key" /><col /></colgroup>
				<thead><tr><th>Key</th><th>Value</th></tr></thead>
				{groups.map(g => (
					<tbody key={g.category}>
						{headers && (
							<tr className="category" onClick={() => toggle(g.category)}>
								<th colSpan={2}><span className={clsx('chevron codicon', open(g.category) ? 'codicon-chevron-down' : 'codicon-chevron-right')} />{g.category}</th>
							</tr>
						)}
						{/* 노드가 바뀌면 칸을 새로 만들어, 열어 둔 편집(목록 포함)이 새로 고른 노드로 넘어가 반영되지 않게 한다 */}
						{open(g.category) && g.rows.map(r => (
							<tr key={`${nodeIndex}:${r.name}`} ref={highlight?.attr === r.attr ? highlightedRow : undefined} className={clsx({ set: r.value !== undefined, 'problem-highlight': highlight?.attr === r.attr })}>
								<td key={highlight?.attr === r.attr ? highlight.key : 'key'} className={clsx('key', { 'has-help': !!r.description })} onClick={e => onKeyClick(e, r)}>{r.display ?? r.name}</td>
								<td>
									{isEvent
										? <div className="value-cell">
											<Editable value={r.value} onCommit={v => onEdit(r.attr, v)} multiline={false} />
											<button type="button" className="icon script-btn codicon codicon-code" title="Script: 없으면 만들고, 있으면 그 코드로 이동" onClick={() => onScript?.(r.name)} />
										</div>
										: onPickSrc && r.attr === 'src'
											? <div className="value-cell">
												<Editable value={r.value} onCommit={v => onEdit(r.attr, v)} multiline={false} suggestions={r.suggestions} words={r.words} />
												<button type="button" className="icon script-btn image-pick-btn codicon codicon-file-media" title="이미지 선택…" aria-label="이미지 선택" onClick={onPickSrc} />
											</div>
											: <Editable value={r.value} onCommit={v => onEdit(r.attr, v)} multiline={false} suggestions={r.suggestions} words={r.words} />}
								</td>
							</tr>
						))}
					</tbody>
				))}
			</table>
			<ColumnResizer onResize={onKeyWidth} />
		</div>
	</>);
}

function ColumnResizer({ onResize }: { onResize(width: number): void }) {
	const drag = useRef<{ x: number; width: number; max: number }>(undefined);
	return <div className="col-resizer"
		onPointerDown={e => {
			const table = e.currentTarget.parentElement!.querySelector('table')!;
			drag.current = { x: e.clientX, width: table.querySelector('th')!.offsetWidth, max: table.offsetWidth - 60 };
			capturePointer(e);
		}}
		onPointerMove={e => {
			const d = drag.current;
			if (d) {
				onResize(Math.min(d.max, Math.max(60, d.width + e.clientX - d.x)));
			}
		}}
		onPointerUp={() => drag.current = undefined}
		onPointerCancel={() => drag.current = undefined} />;
}

function Editable({ value, onCommit, multiline, suggestions, words }: {
	value?: string; onCommit(v: string | undefined): void; multiline?: boolean; suggestions?: string[]; words?: boolean;
}) {
	const [editing, setEditing] = useState(false);
	const [initialHeight, setInitialHeight] = useState<number>();
	const divRef = useRef<HTMLDivElement>(null);

	const startEditing = () => {
		if (divRef.current) {
			setInitialHeight(divRef.current.offsetHeight);
		}
		setEditing(true);
	};

	if (editing) {
		return <EditBox value={value ?? ''} multiline={multiline} initialHeight={initialHeight} suggestions={suggestions} words={words} onCommit={v => onCommit(v === '' ? undefined : v)} onClose={() => setEditing(false)} />;
	}
	return <div ref={divRef} className={clsx('value', suggestions && 'has-list')} title={value}
		onClick={startEditing}>{value}</div>;
}

