import { createElement, useState, type CSSProperties, type ReactNode } from 'react';
import { clsx } from 'clsx';
import styleToJs from 'style-to-js';
import imageIcon from '@vscode/codicons/src/icons/file-media.svg';
import linkIcon from '@vscode/codicons/src/icons/link.svg';
import operatorIcon from '@vscode/codicons/src/icons/symbol-operator.svg';
import noteIcon from '@vscode/codicons/src/icons/note.svg';
import treeIcon from '@vscode/codicons/src/icons/list-tree.svg';
import lockIcon from '@vscode/codicons/src/icons/lock.svg';
import miscIcon from '@vscode/codicons/src/icons/symbol-misc.svg';
import unfoldIcon from '@vscode/codicons/src/icons/unfold.svg';
import checklistIcon from '@vscode/codicons/src/icons/checklist.svg';
import searchIcon from '@vscode/codicons/src/icons/search.svg';
import upIcon from '@vscode/codicons/src/icons/chevron-up.svg';
import downIcon from '@vscode/codicons/src/icons/chevron-down.svg';
import leftIcon from '@vscode/codicons/src/icons/chevron-left.svg';
import rightIcon from '@vscode/codicons/src/icons/chevron-right.svg';
import uploadIcon from '@vscode/codicons/src/icons/cloud-upload.svg';
import type { ComponentDef } from '../../core/protocol';
import { defOf, isWs, kid, kids, localName, WEBSQUARE_NS, XFORMS_NS, type XmlNode } from '../../core/xmlModel';
import { columnLayout } from '../../core/grid';
import { COMPONENT_ICONS } from '../../core/icons';
import { FusionChart } from './chart';

const CLASS: Record<string, string> = { gridView: 'grid', tabControl: 'tabcontrol' };
const CONTAINERS = new Set(['group', 'section', 'article', 'nav', 'aside']);
const ATTR: Record<string, string> = { colspan: 'colSpan', rowspan: 'rowSpan', for: 'htmlFor', value: 'defaultValue', readonly: 'readOnly', maxlength: 'maxLength' };
const XHTML = 'http://www.w3.org/1999/xhtml';
const FORBIDDEN_TAGS = new Set(['html', 'head', 'body', 'script', 'style', 'iframe', 'title', 'meta', 'link']);
const VALID_TAG = /^[a-z][a-z0-9-]*$/;
const safeTag = (tag: string) => VALID_TAG.test(tag) && !FORBIDDEN_TAGS.has(tag) ? tag : 'div';
const UNSAFE_ATTRS = new Set(['style', 'key', 'ref', 'children', 'dangerouslySetInnerHTML']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

type Renderer = (node: XmlNode, className: string, defs: ComponentDef[]) => ReactNode;

/** 글자 속 <br>·<br/>·<br /> 를 실제 줄바꿈 요소로(엔진은 label을 HTML로 넣는다). React가 이스케이프하지 않게 innerHTML 대신 요소로 나눈다 */
const BREAK = /<br\s*\/?>/i;
const BREAKS = new RegExp(BREAK, 'gi');
function withBreaks(value: string | undefined): ReactNode {
	if (value === undefined || !BREAK.test(value)) { return value; }
	return value.split(BREAKS).flatMap((part, i) => i ? [<br key={`b${i}`} />, part] : [part]);
}

/** 편집 상자용: <br/> ↔ 줄바꿈(Shift+Enter) */
export const breaksToNewlines = (value: string) => value.replace(BREAKS, '\n');
export const newlinesToBreaks = (value: string) => value.replace(/\r\n|\r|\n/g, '<br/>');

const text = (tag: string): Renderer => (n, c) => el(n, tag, c, withBreaks(labelOf(n)));

const RENDERERS: Record<string, Renderer> = {
	body: (n, c, d) => el(n, 'div', c, children(n, d)),
	trigger: (n, c) => el(n, 'input', c, undefined, { type: 'button', value: labelOf(n) ?? '', readOnly: true, tabIndex: -1 }),
	// 정의에서 숨긴(visible=false) 컴포넌트지만 이미 쓴 화면은 그린다. 자식(iframe 등)은 엔진이 쓰지 않으므로 그리지 않는다
	button: (n, c) => el(n, 'button', clsx(c, { w2button_disabled: n.attrs.disabled === 'true' }), <span className="w2button_label">{withBreaks(labelOf(n))}</span>, { type: 'button', tabIndex: -1 }),
	// 엔진은 테두리 없는 iframe: 크기·자리만 보이도록 점선 자리 상자에 src를 적는다. src 화면은 불러오지 않는다
	iframe: (n, c) => el(n, 'div', clsx(c, 'wse-iframe'), undefined, { 'data-src': n.attrs.src || undefined }),
	input: (n, c) => el(n, 'input', c, undefined, { type: 'text', value: n.attrs.value ?? '', readOnly: true, tabIndex: -1 }),
	secret: (n, c) => el(n, 'input', c, undefined, { type: 'password', value: '', readOnly: true, tabIndex: -1 }),
	textarea: (n, c) => el(n, 'textarea', c, undefined, { value: '', readOnly: true, tabIndex: -1 }),
	span: text('span'),
	label: text('span'),
	anchor,
	textbox: (n, c) => el(n, tagname(n), c, withBreaks(labelOf(n)), attributes(n)),
	selectbox: (n, c) => combo(n, c, 'w2selectbox'),
	autoComplete: (n, c) => combo(n, c, 'w2autoComplete'),
	checkcombobox: (n, c) => combo(n, c, 'w2checkcombobox'),
	// 아래는 엔진 DOM을 따르지 않은 자체 모양(wse-*): 크기·자리만 맞춘다
	multiselect: (n, c) => el(n, 'div', clsx(c, 'wse-listbox'), items(n).map((item, i) => <div key={i}>{item.label}</div>)),
	spinner: (n, c) => el(n, 'div', clsx(c, 'wse-spinner'), <>
		<input value={n.attrs.value ?? ''} readOnly tabIndex={-1} />
		<span><img src={upIcon} alt="" /><img src={downIcon} alt="" /></span>
	</>),
	searchbox: (n, c) => el(n, 'div', clsx(c, 'wse-searchbox'), <><input readOnly tabIndex={-1} /><img src={searchIcon} alt="" /></>),
	output: text('span'),
	calendar: monthCalendar,
	multiupload: (n, c) => el(n, 'div', clsx(c, 'wse-image-empty wse-multiupload'), <span><img src={uploadIcon} alt="" />Multiupload</span>),
	radio: (n, c) => choices(n, c, 'radio'),
	checkbox: (n, c) => choices(n, c, 'checkbox'),
	inputCalendar: calendar,
	pageList,
	gridView: grid,
	wframe: (n, c, d) => el(n, 'div', clsx(c, { 'wse-todo': !n.frame }), n.frame && frameChildren(n.frame, d), {
		'data-wse-frame': '',
		'data-tag': n.frame ? undefined : `${n.tag} ${n.attrs.src ?? ''}${n.frameError ? ' — ' + n.frameError : ''}`,
	}),
	tabControl: (n, c, d) => <TabControl key={n.index} node={n} className={c} defs={d} />,
	image: (n, c) => n.url ? el(n, 'img', c, undefined, { src: n.url, alt: n.attrs.alt })
		: el(n, 'div', clsx(c, 'wse-image-empty'), <span><img src={imageIcon} alt="" />Image</span>),
	generator: (n, _c, d) => el(n, tagname(n), n.attrs.class ?? '', children(n, d)),
	upload,
	treeview: (n, c) => el(n, 'div', c, treeNodes(kids(n, 'node'), 1)),
	accordion: (n, c, d) => <Accordion key={n.index} node={n} className={c} defs={d} />,
	fusionchart: (n, c) => el(n, 'div', c, <FusionChart node={n} />),
};

const NODE_CACHE = 10000;
let cachedDefs: ComponentDef[] | undefined;
let frameDepth = 0;
const renderedNodes = new Map<number, { node: XmlNode; element: ReactNode }>();

function sameAttrs(a: Record<string, string>, b: Record<string, string>): boolean {
	const keysA = Object.keys(a), keysB = Object.keys(b);
	if (keysA.length !== keysB.length) { return false; }
	for (let i = 0; i < keysA.length; i++) {
		const k = keysA[i];
		if (a[k] !== b[k] || (a[k] === undefined && !(k in b))) { return false; }
	}
	return true;
}

function sameSubtree(a: XmlNode, b: XmlNode): boolean {
	if (a === b) { return true; }
	if (a.index !== b.index || a.tag !== b.tag || a.ns !== b.ns || a.def !== b.def
		|| a.udc !== b.udc || a.text !== b.text || a.url !== b.url || a.renderStyle !== b.renderStyle || a.frameError !== b.frameError
		|| a.children.length !== b.children.length || !sameAttrs(a.attrs, b.attrs)) {
		return false;
	}
	if (a.frame !== b.frame && (!a.frame || !b.frame || !sameSubtree(a.frame, b.frame))) {
		return false;
	}
	for (let i = 0; i < a.children.length; i++) {
		if (!sameSubtree(a.children[i], b.children[i])) { return false; }
	}
	return true;
}

export function render(node: XmlNode, defs: ComponentDef[]): ReactNode {
	if (cachedDefs !== defs) {
		cachedDefs = defs;
		renderedNodes.clear();
	}
	const cacheable = frameDepth === 0 && localName(node.tag).toLowerCase() !== 'body';
	if (cacheable) {
		const hit = renderedNodes.get(node.index);
		if (hit && sameSubtree(hit.node, node)) {
			return hit.element;
		}
	}
	const element = renderNode(node, defs);
	if (cacheable) {
		if (renderedNodes.size >= NODE_CACHE) {
			renderedNodes.clear();
		}
		renderedNodes.set(node.index, { node, element });
	}
	return element;
}

function renderNode(node: XmlNode, defs: ComponentDef[]): ReactNode {
	const def = defOf(node, defs);
	if (node.udc && node.frame) {
		return el(node, 'div', node.attrs.class ?? '', frameChildren(node.frame, defs), { 'data-wse-frame': 'udc' });
	}
	if (!def && node.ns === XHTML) {
		// html·head·body·script·style·iframe 등은 React 19 문서 호이스팅·실행 위험이 있어 div로 그린다
		const tag = safeTag(localName(node.tag).toLowerCase());
		return el(node, tag, node.attrs.class ?? '', children(node, defs));
	}
	if (!def) {
		return engineIgnores(node, defs) ? null : el(node, 'div', 'wse-unknown', children(node, defs), {
			'data-tag': node.frameError ? `${node.tag} — ${node.frameError}` : node.tag,
		});
	}
	const type = def.realType;
	const className = clsx(`w2${CLASS[type] ?? type}`, node.attrs.class);
	const renderer = RENDERERS[type];
	if (renderer) {
		return renderer(node, className, defs);
	}
	if (CONTAINERS.has(type)) {
		const kids = children(node, defs);
		return el(node, tagname(node), className, node.text ? [withBreaks(node.text), ...kids ?? []] : kids, attributes(node));
	}
	return el(node, 'div', clsx(className, 'wse-todo'), undefined, { 'data-tag': node.tag + (node.attrs.src ? ' ' + node.attrs.src : '') });
}

/**
 * 엔진과 같은 구조: outerDiv(엔진 기본 true)면 div.w2anchor(id·style) 안에 a, false면 a.w2anchor2 한 겹.
 * href는 링크 모양(:link)만 맞추는 자리 값이고, 캔버스가 클릭 이동을 막는다
 */
function anchor(n: XmlNode, className: string) {
	const link = { href: '#', title: n.attrs.title || undefined, tabIndex: -1, draggable: false };
	return n.attrs.outerDiv === 'false'
		? el(n, 'a', clsx('w2anchor2', n.attrs.class), withBreaks(labelOf(n)), link)
		: el(n, 'div', className, <a {...link}>{withBreaks(labelOf(n))}</a>);
}

function combo(n: XmlNode, className: string, p: string) {
	return el(n, 'div', className, (
		<table className={`${p}_table_main`}><tbody>
			<tr className={`${p}_row ${p}_row_main`}>
				<td className={`${p}_col_label`}><div className={`${p}_label`}>{comboLabel(n)}</div></td>
				<td className={`${p}_col_button`} />
			</tr>
		</tbody></table>
	));
}

function comboLabel(n: XmlNode) {
	if (n.attrs.chooseOption === 'true') {
		return n.attrs.chooseOptionLabel || '-선택-';
	}
	return n.attrs.allOption === 'true' ? '-전체-' : items(n)[0]?.label ?? '';
}

function choices(n: XmlNode, className: string, kind: 'radio' | 'checkbox') {
	return el(n, 'div', className, items(n).map((item, i) => (
		<div key={i} className={`w2${kind}_item w2${kind}_item_${i}`}>
			<input className={`w2${kind}_input`} type={kind} checked={false} readOnly tabIndex={-1} />
			<label className={`w2${kind}_label`}>{item.label}</label>
		</div>
	)));
}

function calendar(n: XmlNode) {
	const className = clsx('w2inputCalendar_div', `w2inputCalendar_type_${n.attrs.calendarValueType || 'yearMonthDate'}`, n.attrs.class);
	return el(n, 'div', className, <>
		<div className="w2inputCalendar_div_input" style={{ width: 'calc(100% - 26px)', height: '100%' }}>
			<input className="w2inputCalendar_divInput" style={{ width: 'calc(100% - 2px)', height: 'calc(100% - 2px)' }} value="" readOnly tabIndex={-1} />
		</div>
		<div className="w2inputCalendar_div_img"><button className="w2inputCalendar_button" type="button" tabIndex={-1}>달력에서 선택</button></div>
	</>);
}

/** 펼쳐진 달력: 이번 달, 앞뒤 달 날짜는 흐리게 */
function monthCalendar(n: XmlNode, className: string) {
	const now = new Date(), y = now.getFullYear(), m = now.getMonth();
	const first = new Date(y, m, 1).getDay(), last = new Date(y, m + 1, 0).getDate();
	const week = (w: number) => Array.from({ length: 7 }, (_, i) => w * 7 + i - first + 1);
	return el(n, 'div', clsx(className, 'wse-calendar'), <>
		<div className="wse-calendar-head"><img src={leftIcon} alt="" /><span>{y}.{String(m + 1).padStart(2, '0')}</span><img src={rightIcon} alt="" /></div>
		<table>
			<thead><tr>{[...'일월화수목금토'].map(d => <th key={d}>{d}</th>)}</tr></thead>
			<tbody>{[0, 1, 2, 3, 4, 5].map(w => <tr key={w}>{week(w).map(d => (
				<td key={d} className={clsx({ out: d < 1 || d > last, today: d === now.getDate() })}>{new Date(y, m, d).getDate()}</td>
			))}</tr>)}</tbody>
		</table>
	</>);
}

function pageList(n: XmlNode, className: string) {
	const raw = Number(n.attrs.pageSize);
	const count = Number.isFinite(raw) && raw > 0 ? Math.min(100, Math.floor(raw)) : 10;
	const pages = Array.from({ length: count }, (_, i) => i + 1);
	return el(n, 'div', className, (
		<table className="w2pageList_table"><tbody><tr>
			<td className="w2pageList_control_pagePrev w2pageList_col_prevPage" />
			<td className="w2pageList_control_prev w2pageList_col_prev" />
			{pages.map(p => (
				<td key={p} className="w2pageList_col_label">
					<div className={clsx('w2pageList_control_label', p === 1 ? 'w2pageList_label_selected' : 'w2pageList_label')}>{p}</div>
				</td>
			))}
			<td className="w2pageList_control_next w2pageList_col_next" />
			<td className="w2pageList_control_pageNext w2pageList_col_nextPage" />
		</tr></tbody></table>
	));
}

function grid(n: XmlNode, className: string) {
	const headerRows = kids(kid(n, 'header'), 'row');
	const bodyRows = kids(kid(n, 'gBody'), 'row');
	const columnsOf = (r: XmlNode) => kids(r, 'column').filter(visible);
	const { cells } = columnLayout([headerRows, bodyRows], columnsOf);
	const widthCells: (XmlNode | undefined)[] = [];
	for (const col of [...headerRows, ...bodyRows].flatMap(columnsOf)) {
		const p = cells.get(col)!;
		if (p.span === 1) { widthCells[p.start] ??= col; }
	}
	const columnCount = Math.max(0, ...[...cells.values()].map(p => p.start + p.span));
	const rowNum = n.attrs.rowNumVisible === 'true';
	const rowStatus = n.attrs.rowStatusVisible === 'true';
	const fixed = (key: 'rowNumber' | 'rowStatus', tag: 'th' | 'td', rows: number, text: ReactNode) => createElement(tag, {
		key,
		'data-wse': kid(n, tag === 'th' ? 'header' : 'gBody')?.index,
		rowSpan: rows > 1 ? rows : undefined,
		className: tag === 'th' ? `gridHeaderTDDefault gridHeaderTDDefault_${key}` : `gridBodyDefault gridBodyDefault_${key}`,
	}, tag === 'th' ? <span className="w2grid_span">{text}</span> : text);
	const widths = [...rowNum ? [num(n.attrs.rowNumWidth, 40)] : [], ...rowStatus ? [num(n.attrs.rowStatusWidth, 40)] : [], ...Array.from({ length: columnCount }, (_, i) => num(widthCells[i]?.attrs.width, 70))];
	const total = widths.reduce((sum, w) => sum + w, 0);
	const fit = !!n.attrs.autoFit && n.attrs.autoFit !== 'none', fitLast = n.attrs.autoFit === 'lastColumn';
	const tableStyle = { tableLayout: 'fixed', borderCollapse: 'collapse', width: fit ? '100%' : total, minWidth: fitLast ? total : undefined } as const;
	const colgroup = <colgroup>
		{widths.map((w, i) => <col key={i} style={{ width: fitLast && i === widths.length - 1 ? undefined : w }} />)}
	</colgroup>;
	const resizeCol = (c: XmlNode) => {
		const p = cells.get(c);
		return p && widthCells[p.start] === c ? widths.length - columnCount + p.start : undefined;
	};
	const footer = kid(n, 'footer');
	return el(n, 'div', className, (<>
		<table className="gridHeaderTableDefault" style={tableStyle}>
			{colgroup}
			<thead className="gridHeaderTableDefault" data-wse={kid(n, 'header')?.index}>
				{headerRows.map((r, i) => {
					const rowStyle = nodeStyle(r);
					return (
						<tr key={r.index} data-wse={r.index} style={rowStyle} data-wse-row-height={rowStyle?.height ? '' : undefined} className={clsx(`gridHeaderStyle_${i}`, r.attrs.class)}>
							{i === 0 && rowNum && fixed('rowNumber', 'th', headerRows.length, n.attrs.rowNumHeaderValue || 'No')}
							{i === 0 && rowStatus && fixed('rowStatus', 'th', headerRows.length, n.attrs.rowStatusHeaderValue || '상태')}
							{columnsOf(r).map(c => cell('th', c, 'gridHeaderTDDefault gridHeaderTDDefault_data', resizeCol(c)))}
						</tr>
					);
				})}
			</thead>
			<tbody data-wse={kid(n, 'gBody')?.index}>
				{bodyRows.map((r, i) => (
					<tr key={r.index} data-wse={r.index} style={nodeStyle(r)} className={clsx('grid_body_row', r.attrs.class)}>
						{i === 0 && rowNum && fixed('rowNumber', 'td', bodyRows.length, 1)}
						{i === 0 && rowStatus && fixed('rowStatus', 'td', bodyRows.length, '')}
						{columnsOf(r).map(c => cell('td', c, 'gridBodyDefault gridBodyDefault_data', resizeCol(c)))}
					</tr>
				))}
				{kids(n, 'subTotal').flatMap(s => kids(s, 'row').map(r => extraRow(r, s.attrs.subtotalClass ?? 'gridSubtotalDefault', rowNum, rowStatus)))}
			</tbody>
		</table>
		{footer && <table className="gridFooterTableDefault" style={{ ...tableStyle, marginTop: 'auto', flex: 'none' }}>
			{colgroup}
			<tbody>{kids(footer, 'row').map(r => extraRow(r, 'gridFooterTDDefault', rowNum, rowStatus))}</tbody>
		</table>}
	</>), { style: { ...nodeStyle(n), overflow: 'auto', ...footer && { display: 'flex', flexDirection: 'column', alignItems: 'flex-start' } } });
}

function extraRow(r: XmlNode, className: string, rowNum: boolean, rowStatus: boolean) {
	return <tr key={r.index} data-wse={r.index} style={nodeStyle(r)} className={clsx(className, r.attrs.class)}>
		{rowNum && <td className={className} />}
		{rowStatus && <td className={className} />}
		{kids(r, 'column').filter(visible).map(c => cell('td', c, className))}
	</tr>;
}

/**
 * 다단 그리드 헤더 높이 보정:
 * 1) CSS `.gridHeaderTableDefault { height: ... }`나 번호 칸(`rowSpan=N`)의 단일 행 높이가 여러 행으로 쪼개지는 현상을 막기 위해
 *    1행만 남긴 상태로 CSS 단일 헤더 행 높이를 잰다(rowSpan>1 셀의 인라인 높이는 총 높이일 수 있어 측정 중 제외).
 * 2) XML `<w2:row style="height:...">`로 행 높이를 직접 지정한 행은 유지하고, 높이가 없는 행만 가장 큰 행 높이에 맞춘다
 */
export function fitGridHeaders(root: ParentNode) {
	root.querySelectorAll<HTMLTableSectionElement>('.w2grid thead').forEach(head => {
		const rows = [...head.rows];
		if (rows.length < 2) { return; }
		rows.forEach(r => {
			if (!r.hasAttribute('data-wse-row-height')) {
				r.style.height = '';
			}
		});
		const current = rows.map(r => r.offsetHeight);
		const hidden = rows.slice(1).map(r => {
			const prev = r.style.display;
			r.style.display = 'none';
			return [r, prev] as const;
		});
		const spanned = [...rows[0].cells].filter(c => c.rowSpan > 1 && c.style.height).map(c => {
			const prev = c.style.height;
			c.style.height = '';
			return [c, prev] as const;
		});
		const singleRow = rows[0].offsetHeight;
		spanned.forEach(([c, prev]) => { c.style.height = prev; });
		hidden.forEach(([r, prev]) => { r.style.display = prev; });
		const tallest = Math.max(...current, singleRow);
		rows.forEach(r => {
			if (r.hasAttribute('data-wse-row-height')) { return; }
			r.style.height = `${tallest}px`;
		});
	});
}

const INPUT_ICONS: Record<string, string> = {
	link: linkIcon, image: imageIcon, textImage: imageIcon, expression: operatorIcon, textarea: noteIcon, drilldown: treeIcon,
	secret: lockIcon, custom: miscIcon, spinner: unfoldIcon, checkcombobox: checklistIcon, autoComplete: searchIcon,
};

function cell(tag: 'th' | 'td', col: XmlNode, className: string, resizeCol?: number) {
	const type = col.attrs.inputType;
	const icon = tag === 'td' && type ? INPUT_ICONS[type] : undefined;
	const content = type === 'checkbox' ? <><input type="checkbox" checked={false} readOnly tabIndex={-1} /><label className="w2checkbox_label">{col.attrs.checkboxLabel}</label></>
		: tag === 'td' && type === 'radio' ? <input type="radio" checked={false} readOnly tabIndex={-1} />
		: tag === 'td' && type === 'button' ? <button type="button" style={{ width: '100%', height: '100%' }} tabIndex={-1}>{col.attrs.value}</button>
			: icon ? <>{col.attrs.value && <span className="w2grid_span">{col.attrs.value}</span>}<img className="wse-input-icon" src={icon} alt="" title={type} /></>
			: <><span className="w2grid_span">{col.attrs.value ||' '}</span></>;
	return createElement(tag, {
		key: col.index,
		'data-wse': col.index,
		'data-wse-resize': resizeCol,
		className: clsx(className, tag === 'td' && type && type !== 'text' && `gridBodyDefault_${type}`, icon && 'wse-has-input-icon', col.attrs.class),
		style: nodeStyle(col),
		colSpan: Number(col.attrs.colSpan) > 1 ? Number(col.attrs.colSpan) : undefined,
		rowSpan: Number(col.attrs.rowSpan) > 1 ? Number(col.attrs.rowSpan) : undefined,
	}, content);
}

function TabControl({ node, className, defs }: { node: XmlNode; className: string; defs: ComponentDef[] }) {
	const tabs = kids(node, 'tabs');
	const contents = kids(node, 'content');
	const [active, setActive] = useState(Number(node.attrs.selectedIndex) || 0);
	const content = contents[active];
	return el(node, 'div', className, <>
		<ul className="w2tabcontrol_tabhost">
			{tabs.map((t, i) => (
				<li key={t.index} data-wse={t.index} style={nodeStyle(t)} onClick={() => setActive(i)}
					className={clsx('w2tabcontrol_li', `w2tabcontrol_li_${i + 1}`, { 'w2tabcontrol_active w2tabcontrol_selected': i === active }, t.attrs.class)}>
					<div className="w2tabcontrol_tab_center"><a>{t.attrs.label}</a></div>
					<div className="w2tabcontrol_tab_left" />
					<div className="w2tabcontrol_tab_right" />
				</li>
			))}
		</ul>
		<div className="w2tabcontrol_container">
			{content && (
				<div className="w2tabcontrol_contents" style={{ display: 'block', visibility: 'visible' }}>
					<div data-wse={content.index} style={nodeStyle(content)} data-wse-frame={content.attrs.src ? '' : undefined}
						className={clsx('w2group w2tabcontrol_contents_wrapper w2tabcontrol_contents_wrapper_selected', { 'wse-todo': !!content.frameError }, content.attrs.class)}
						data-tag={content.frameError && `${content.tag} ${content.attrs.src} — ${content.frameError}`}>
						{content.frame ? frameChildren(content.frame, defs) : children(content, defs)}
					</div>
				</div>
			)}
		</div>
	</>);
}

function upload(node: XmlNode, className: string) {
	const box = nodeStyle(node), inputStyle = style(node.attrs.inputStyle);
	const height = typeof box?.height === 'string' && /^\d+(\.\d+)?px$/.test(box.height) ? parseFloat(box.height) : undefined;
	return el(node, 'div', className, (
		<form><fieldset>
			<input className="w2upload_input" type="text" readOnly tabIndex={-1} style={{ width: 'calc(100% - 49px)', ...inputStyle }}
				data-wse-fit-height={height !== undefined && !inputStyle?.height ? height : undefined} />
			<span className="w2upload_image" style={style(node.attrs.imageStyle)}>
				{/* 파일 선택 입력은 자리만 차지한다. 눌려 보이는 "No file chosen" 툴팁·손가락 커서가 안 생기게 포인터를 받지 않고, 줄 바닥 여백이 생기지 않게 block */}
				<input className="w2upload_fakeInput" type="file" disabled tabIndex={-1}
					style={{ display: 'block', margin: 0, padding: 0, opacity: 0.01, width: 16, pointerEvents: 'none', ...height !== undefined && { height } }} />
			</span>
		</fieldset></form>
	), { style: { position: 'relative', ...box } });
}

const UPLOAD_CHROME = ['borderTopWidth', 'borderBottomWidth', 'paddingTop', 'paddingBottom'] as const;

/**
 * upload input 높이: 엔진은 만든 뒤, 테마 CSS가 input 높이를 주지 않으면(스킨은 height:0) 컨테이너 높이에서 input의 실제 테두리·안쪽 여백을 뺀 값을 넣는다.
 * 엔진을 실행하지 않으므로 캔버스가 문서·CSS가 바뀔 때 같은 규칙으로 맞춘다. 테두리·여백은 테마마다 달라 적용된 CSS에서 잰다.
 * 지난번 넣은 높이를 먼저 지워야 테마 CSS의 높이만 보인다
 */
export function fitUploadInputs(root: ParentNode) {
	root.querySelectorAll<HTMLInputElement>('input[data-wse-fit-height]').forEach(input => {
		input.style.height = '';
		const s = getComputedStyle(input);
		if (parseFloat(s.height) > 0) { return; }
		const chrome = UPLOAD_CHROME.reduce((sum, k) => sum + (parseFloat(s[k]) || 0), 0);
		input.style.height = `${Math.max(0, Number(input.dataset.wseFitHeight) - chrome)}px`;
	});
}

function treeNodes(nodes: XmlNode[], depth: number): ReactNode {
	return nodes.map((node, i) => {
		const sub = kids(node, 'node'), leaf = !sub.length, last = i === nodes.length - 1;
		const label = kid(node, 'label')?.text ?? '';
		return (
			<div key={node.index} className="w2treeview_group" data-label={label}>
				<table className={clsx('w2treeview_node w2treeview_table_node', leaf ? 'w2treeview_leaf' : 'w2treeview_notleaf',
					{
						'w2treeview_last_leaf': leaf && last,
						'w2treeview_first_sibling': i === 0 && !last,
						'w2treeview_last_sibling': last,
					},
					'w2treeview_open_child')}><tbody>
					<tr className={`w2treeview_row_parent w2treeview_row_depth${depth}`}>
						<td className="w2treeview_col_icon_navi"><div className="w2treeview_icon_navi" /></td>
						<td className="w2treeview_none" />
						<td className="w2treeview_col_label"><span className="w2treeview_label">{label}</span></td>
					</tr>
					{!leaf && (
						<tr className="w2treeview_row_child">
							<td className={last ? `w2treeview_noguideline w2treeview_col_depth${depth}` : `w2treeview_guideline w2treeview_row_depth${depth}`} />
							<td colSpan={2}><div className="w2treeview_child">{treeNodes(sub, depth + 1)}</div></td>
						</tr>
					)}
				</tbody></table>
			</div>
		);
	});
}

function Accordion({ node, className, defs }: { node: XmlNode; className: string; defs: ComponentDef[] }) {
	const [open, setOpen] = useState(new Set([0]));
	const toggle = (i: number) => setOpen(s => {
		const next = new Set(s);
		if (!next.delete(i)) {
			next.add(i);
		}
		return next;
	});
	return el(node, 'div', className, (
		<div>
			{kids(node, 'panels').map((p, i) => {
				const title = kid(p, 'panelTitle'), content = kid(p, 'panelContent');
				return (
					<div key={p.index} data-wse={p.index} style={nodeStyle(p)} className={clsx('w2panels', p.attrs.class)}>
						<div className="w2panels_title" role="button" aria-expanded={open.has(i)} onClick={() => toggle(i)}>
							<div className={clsx('w2panels_title_image', { 'w2panels_title_image_open': open.has(i) })} />
							{title && <span data-wse={title.index} style={nodeStyle(title)} className={clsx('w2panel_title_text', title.attrs.class)}>{title.attrs.label}</span>}
						</div>
						{content && (
							<div data-wse={content.index} style={nodeStyle(content)}
								className={clsx('w2group w2panels_content_closed', { 'w2panels_content_open': open.has(i) }, content.attrs.class)}>
								{children(content, defs)}
							</div>
						)}
					</div>
				);
			})}
		</div>
	));
}

const nodeStyle = (n: XmlNode) => style(n.renderStyle ?? n.attrs.style);

function el(n: XmlNode, tag: string, className: string, content?: ReactNode, extra?: object) {
	return createElement(tag, { key: n.index, 'data-wse': n.index, id: n.attrs.id || undefined, style: nodeStyle(n), className, ...extra }, VOID.has(tag) ? undefined : content);
}

/** 자식이 없으면 undefined: void 요소(`<col>` 등)에 빈 배열을 주면 React가 에러를 낸다 */
function children(n: XmlNode, defs: ComponentDef[]) {
	const list = n.children.filter(c => !isWs(c, 'attributes')).map(c => render(c, defs));
	return list.length ? list : undefined;
}

function frameChildren(frame: XmlNode, defs: ComponentDef[]) {
	frameDepth++;
	try {
		return children(frame, defs);
	} finally {
		frameDepth--;
	}
}

function attributes(n: XmlNode) {
	const entries: [string, string][] = [];
	for (const a of kid(n, 'attributes')?.children ?? []) {
		const raw = localName(a.tag);
		const key = ATTR[raw] ?? raw;
		if (UNSAFE_ATTRS.has(key) || /^on/i.test(key) || /^data-wse/i.test(key)) { continue; }
		entries.push([key, a.text ?? '']);
	}
	return Object.fromEntries(entries);
}

function items(n: XmlNode) {
	return kids(kid(n, 'choices'), 'item').map(i => ({ label: kid(i, 'label')?.text ?? '' }));
}

const labelOf = (n: XmlNode) => n.attrs.label ?? kid(n, 'label')?.text ?? n.text;
const tagname = (n: XmlNode) => safeTag(n.attrs.tagname?.trim().toLowerCase() ?? 'div');
const visible = (col: XmlNode) => col.attrs.hidden !== 'true';
const num = (v: string | undefined, fallback: number) => Number(v) || fallback;

/**
 * 같은 style 글자는 읽은 객체를 다시 쓴다: 문서가 바뀔 때마다 화면 전체를 다시 그리므로 매번 파싱하지 않고,
 * 같은 객체라 React가 그 style 비교도 건너뛴다. 받는 쪽은 펼쳐 쓰거나 그대로 넘길 뿐 고치지 않는다
 */
const styles = new Map<string, CSSProperties | undefined>();
const STYLE_CACHE = 5000;

function style(text?: string): CSSProperties | undefined {
	if (!text) {
		return undefined;
	}
	if (styles.has(text)) {
		return styles.get(text);
	}
	let parsed: CSSProperties | undefined;
	try {
		parsed = styleToJs(text) as CSSProperties;
	} catch {
	}
	if (styles.size >= STYLE_CACHE) {
		styles.clear();
	}
	styles.set(text, parsed);
	return parsed;
}

export interface TextTarget { index: number; attr?: string; value?: string }

const LABELED = new Set(['textbox', 'span', 'anchor', 'tabs', 'output', 'button']);

export function textTarget(node: XmlNode, def?: ComponentDef): TextTarget | undefined {
	const type = def?.realType;
	if (node.attrs.label !== undefined) {
		return { index: node.index, attr: 'label', value: node.attrs.label };
	}
	const label = kid(node, 'label');
	if (type && label && !CONTAINERS.has(type)) {
		return { index: label.index, value: label.text };
	}
	if (type === 'column') {
		const input = node.attrs.inputType ?? 'text';
		return input === 'text' || input === 'button' ? { index: node.index, attr: 'value', value: node.attrs.value } : undefined;
	}
	if (type && LABELED.has(type)) {
		return { index: node.index, attr: 'label' };
	}
	const textual = type ? CONTAINERS.has(type) || type === 'label' : node.ns === XHTML;
	const onlyText = node.children.every(c => localName(c.tag) === 'attributes');
	return textual && (node.text !== undefined || onlyText) ? { index: node.index, value: node.text } : undefined;
}

export function outlineChildren(node: XmlNode, defs: ComponentDef[]): XmlNode[] {
	const type = defOf(node, defs)?.realType;
	const caption = type && !CONTAINERS.has(type) ? kid(node, 'label') : undefined;
	return node.children.filter(c => !['attributes', 'choices'].includes(localName(c.tag)) && c !== caption && !engineIgnores(c, defs));
}

const engineIgnores = (n: XmlNode, defs: ComponentDef[]) =>
	n.def === undefined && !n.udc && defs.length > 0 && (n.ns === WEBSQUARE_NS || n.ns === XFORMS_NS);

export function outlineIcon(node: XmlNode, defs: ComponentDef[]): string {
	const type = defOf(node, defs)?.realType;
	return (type && COMPONENT_ICONS[type]) || (node.ns === XHTML ? 'code' : 'symbol-misc');
}
