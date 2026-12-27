import { insertNode } from './paste';
import { assertFreeId, findNode, isWs, isXf, prefixOf, uniqueId, usedIds, VALID_ID, type XmlNode } from './xmlModel';
import { applyEdits, eolOf, escapeText, INVALID_XML_CHAR, leadOf, lineIndent, setAttribute, setText, sourceChange, startTagEnd, withAttrs, type TextEdit } from './edit';

/** Data 트리의 생성 루트: 지우면 하위 항목을 추가할 수 없으므로 보호한다. */
export const isDataRoot = (n: XmlNode) => isWs(n, 'dataCollection') || isXf(n, 'model');

/** 화면의 xf:model과 그 안의 w2:dataCollection·xf:submission 목록(Data 트리·팝업이 같은 기준으로 찾는다) */
export function modelParts(root: XmlNode | undefined) {
	const model = root && findNode(root, n => isXf(n, 'model'));
	return {
		model,
		dataCollection: model?.children.find(c => isWs(c, 'dataCollection')),
		submissions: model?.children.filter(c => isXf(c, 'submission')) ?? [],
	};
}

export const DATA_KINDS = ['dataList', 'dataMap', 'linkedDataList', 'aliasDataList', 'aliasDataMap'] as const;
export type DataKind = typeof DATA_KINDS[number];
export const DATA_TYPES = ['text', 'number', 'bigDecimal', 'date', 'time'];
export interface DataField { sourceIndex?: number; id: string; name: string; dataType: string; length: string; encYN: boolean; value?: string }

export function addDataNode(text: string, root: XmlNode, collection: XmlNode, kind: DataKind): TextEdit {
	if (!isWs(collection, 'dataCollection') || !DATA_KINDS.includes(kind)) {
		throw new Error('DataCollection에 추가할 수 없는 항목입니다.');
	}
	const prefix = collection.tag.slice(0, -'dataCollection'.length);
	const attrs = `id="${uniqueId(usedIds(root), kind)}"`;
	const xml = kind === 'dataMap' ? `<${prefix}${kind} ${attrs} baseNode="map"><${prefix}keyInfo><${prefix}key id="key1" name="name1" dataType="text"/></${prefix}keyInfo></${prefix}${kind}>`
		: kind === 'dataList' ? `<${prefix}${kind} ${attrs} baseNode="list" repeatNode="map" saveRemovedData="true"><${prefix}columnInfo><${prefix}column id="col1" name="name1" dataType="text"/></${prefix}columnInfo></${prefix}${kind}>`
			: kind === 'linkedDataList' ? `<${prefix}${kind} ${attrs} bind=""><${prefix}condition type="filter"><![CDATA[]]></${prefix}condition><${prefix}condition type="sort"><![CDATA[]]></${prefix}condition></${prefix}${kind}>`
				: `<${prefix}${kind} ${attrs} scope=""/>`;
	return insertNode(text, collection, 'inside', xml);
}

export function editDataFields(text: string, root: XmlNode, node: XmlNode, fields: DataField[], id?: string): TextEdit | undefined {
	const map = isWs(node, 'dataMap');
	const list = isWs(node, 'dataList');
	if (!map && !list) { throw new Error('DataMap 또는 DataList만 편집할 수 있습니다.'); }
	const prefix = prefixOf(node.tag);
	const infoTag = prefix + (map ? 'keyInfo' : 'columnInfo');
	const rowTag = prefix + (map ? 'key' : 'column');
	const info = node.children.find(c => c.tag === infoTag);
	if (!info) { throw new Error(`${infoTag}가 없습니다. Source 탭에서 확인해 주세요.`); }
	if (info.children.some(c => c.tag !== rowTag)) { throw new Error('keyInfo/columnInfo 안에 다른 내용이 있어 Source 탭에서 편집해야 합니다.'); }
	const originals = new Map(info.children.filter(c => c.tag === rowTag).map(c => [c.index, c]));
	const ids = new Set<string>();
	for (const field of fields) {
		if ([field.name, field.value ?? ''].some(value => INVALID_XML_CHAR.test(value))) { throw new Error('XML에 사용할 수 없는 문자가 있습니다.'); }
		if (!VALID_ID.test(field.id) || ids.has(field.id)) { throw new Error(`ID가 비어 있거나 중복되었거나 XML 이름으로 사용할 수 없습니다: ${field.id}`); }
		if (!DATA_TYPES.includes(field.dataType)) { throw new Error(`지원하지 않는 dataType: ${field.dataType}`); }
		if (field.length && !/^\d+$/.test(field.length)) { throw new Error('length는 0 이상의 정수여야 합니다.'); }
		ids.add(field.id);
		if (field.sourceIndex !== undefined && !originals.has(field.sourceIndex)) { throw new Error('원본 행이 변경되었습니다. 다시 열어 주세요.'); }
	}
	let idEdit: TextEdit | undefined;
	if (id !== undefined && id !== node.attrs.id) {
		assertFreeId(root, id, `올바른 ID를 입력해 주세요: ${id}`, node);
		idEdit = setAttribute(text, node, 'id', id);
	}
	const openEnd = startTagEnd(text, info.start);
	const selfClosing = text[openEnd - 1] === '/';
	const innerEnd = selfClosing ? openEnd + 1 : text.lastIndexOf('</', info.end - 1);
	let rest = text.slice(openEnd + 1, innerEnd);
	for (const child of [...info.children].reverse()) { rest = rest.slice(0, child.start - openEnd - 1) + rest.slice(child.end - openEnd - 1); }
	if (rest.trim()) { throw new Error('keyInfo/columnInfo 안에 다른 내용이 있어 Source 탭에서 편집해야 합니다.'); }
	const indent = leadOf(text, info.start) ?? '';
	const eol = eolOf(text);
	const rowXml = fields.map(field => {
		const original = field.sourceIndex === undefined ? undefined : originals.get(field.sourceIndex);
		const raw = original ? text.slice(original.start, original.end) : `<${rowTag}/>`;
		return withAttrs(raw, [
			['id', field.id], ['name', field.name], ['dataType', field.dataType],
			['length', field.length || undefined], ['encYN', field.encYN ? 'true' : undefined],
		]);
	});
	const infoOpen = text.slice(info.start, openEnd + 1).replace(/\s*\/?>$/, '>');
	const infoXml = rowXml.length
		? `${infoOpen}${eol}${rowXml.map(raw => `${indent}\t${raw}`).join(eol)}${eol}${indent}</${infoTag}>`
		: selfClosing ? text.slice(info.start, info.end) : `${infoOpen}</${infoTag}>`;
	const replacements = [{ start: info.start, end: info.end, replacement: infoXml }, ...idEdit ? [idEdit] : []];
	const data = map ? node.children.find(c => c.tag === `${prefix}data`) : undefined;
	const values = new Map(data?.children.map(c => [c.tag, c]) ?? []);
	const oldId = (f: DataField) => (f.sourceIndex === undefined ? undefined : originals.get(f.sourceIndex)?.attrs.id) ?? f.id;
	const previousIds = new Set([...originals.values()].map(c => c.attrs.id));
	const keptOldIds = new Set(fields.map(oldId));
	const changedValue = fields.some(f => {
		const prev = oldId(f);
		return (f.value !== undefined && f.value !== (values.get(prev)?.text ?? '')) || (prev !== f.id && values.has(prev));
	});
	const removedValue = [...previousIds].some(pid => !keptOldIds.has(pid) && values.has(pid));
	if (map && (changedValue || removedValue)) {
		const dataTagEnd = data ? startTagEnd(text, data.start) : -1;
		const dataSelfClosing = data ? text[dataTagEnd - 1] === '/' : false;
		if (data) {
			const from = dataTagEnd + 1;
			const to = dataSelfClosing ? from : text.lastIndexOf('</', data.end - 1);
			let remaining = text.slice(from, to);
			for (const child of [...data.children].reverse()) { remaining = remaining.slice(0, child.start - from) + remaining.slice(child.end - from); }
			if (remaining.trim()) { throw new Error('w2:data 안에 다른 내용이 있어 Source 탭에서 편집해야 합니다.'); }
		}
		const valueRows = fields.filter(f => f.value || values.has(oldId(f))).map(f => {
			const old = values.get(oldId(f));
			if (old) {
				if (old.children.length && f.value !== undefined && f.value !== (old.text ?? '')) { throw new Error(`${f.id} 값에 하위 노드가 있어 Source 탭에서 편집해야 합니다.`); }
				const change = f.value === undefined ? undefined : setText(text, old, f.value);
				let raw = change ? text.slice(old.start, change.start) + change.replacement + text.slice(change.end, old.end) : text.slice(old.start, old.end);
				if (old.tag !== f.id) {
					raw = `<${f.id}${raw.slice(1 + old.tag.length)}`;
					const close = raw.lastIndexOf('</');
					if (close >= 0) { raw = `${raw.slice(0, close + 2)}${f.id}${raw.slice(close + 2 + old.tag.length)}`; }
				}
				return raw;
			}
			return `<${f.id}>${escapeText(f.value ?? '')}</${f.id}>`;
		});
		for (const child of data?.children ?? []) {
			if (!previousIds.has(child.tag) && !ids.has(child.tag)) { valueRows.push(text.slice(child.start, child.end)); }
		}
		const dataOpen = data ? text.slice(data.start, dataTagEnd + 1).replace(/\s*\/?>$/, '>') : `<${prefix}data use="true">`;
		const dataXml = `${dataOpen}${valueRows.length ? `${eol}${valueRows.map(raw => `${indent}\t${raw}`).join(eol)}${eol}${indent}` : ''}</${prefix}data>`;
		if (data) { replacements.push({ start: data.start, end: data.end, replacement: dataXml }); }
		else {
			const insertAt = text.lastIndexOf('</', node.end - 1);
			const lineStart = text.lastIndexOf('\n', insertAt - 1) + 1;
			if (/^[ \t]*$/.test(text.slice(lineStart, insertAt))) {
				replacements.push({ start: lineStart, end: lineStart, replacement: `${indent}${dataXml}${eol}` });
			} else {
				replacements.push({ start: insertAt, end: insertAt, replacement: `${eol}${indent}${dataXml}${eol}${lineIndent(text, node.start)}` });
			}
		}
	}
	const updated = applyEdits(text.slice(node.start, node.end), replacements.map(r => ({ ...r, start: r.start - node.start, end: r.end - node.start })));
	const change = sourceChange(text.slice(node.start, node.end), updated);
	return change && { ...change, start: change.start + node.start, end: change.end + node.start };
}

/** 컬럼·키를 직접 갖는 데이터(dataMap·dataList) */
export const isDataNode = (n: XmlNode) => isWs(n, 'dataMap') || isWs(n, 'dataList');

/** 데이터 노드(dataList·dataMap·linkedDataList·alias…) */
export const isDataKind = (node: XmlNode) => DATA_KINDS.some(kind => isWs(node, kind));

/** 데이터 노드 id(from → to, 그대로면 같은 값)와 그 안 컬럼·키 id(옛 → 새) 바꾸기 */
export interface DataRename { from: string; to: string; columns?: Map<string, string> }

// id에 올 수 있는 글자: 영문·숫자·_·.·-(VALID_ID)
const idPattern = (id: string) => id.replace(/[.-]/g, '\\$&');

/**
 * 데이터 id·컬럼 id를 바꿀 때 가리키는 곳도 바꾸는 편집. Script 안 참조(dlt_a.getRowCount())는 그대로
 * - "data:"로 시작하는 속성 값(ref·nodeset·dataList·target, `data:json,["dlt_a"]`·`{"id":"dlt_a"}` 포함)의 데이터 id와 `data:dlt_a.col`의 컬럼
 * - linkedDataList의 bind
 * - 그 dataList에 바인딩된 gridView 본문(gBody) column id, 그 데이터에 바인딩된 itemset의 label·value ref(컬럼 이름)
 * 더 긴 이름(dlt_a2·col2)은 안 건드린다
 */
export function renameDataRefs(text: string, root: XmlNode, { from, to, columns }: DataRename): TextEdit[] {
	const token = new RegExp(String.raw`(?<![\w.-])` + idPattern(from) + String.raw`(?![\w-])`, 'g');
	const column = columns?.size ? new RegExp(String.raw`(?<![\w.-])` + idPattern(from) + String.raw`\.(` + [...columns.keys()].map(idPattern).join('|') + String.raw`)(?![\w.-])`, 'g') : undefined;
	const bound = `data:${from}`;
	const edits: TextEdit[] = [];
	const ancestors: XmlNode[] = [];
	/** scope: 이 데이터에 바인딩된 그리드 안·그 본문 안·itemset 안 */
	const walk = (node: XmlNode, scope?: 'grid' | 'gridBody' | 'itemset') => {
		const local = (name: string, value: string) => columns && (scope === 'gridBody' && name === 'id' && isWs(node, 'column')
			|| scope === 'itemset' && name === 'ref') ? columns.get(value) : undefined;
		for (const [name, value] of Object.entries(node.attrs)) {
			const next = value.startsWith('data:') ? (column ? value.replace(column, (_m, c: string) => `${from}.${columns!.get(c)}`) : value).replace(token, () => to)
				: name === 'bind' && value === from && isDataKind(node) ? to : local(name, value) ?? value;
			const edit = next !== value ? setAttribute(text, node, name, next, ancestors) : undefined;
			if (edit) { edits.push(edit); }
		}
		const inner = isWs(node, 'gridView') ? (node.attrs.dataList === bound ? 'grid' : undefined)
			: isXf(node, 'itemset') ? (node.attrs.nodeset === bound ? 'itemset' : undefined)
			: scope === 'grid' && isWs(node, 'gBody') ? 'gridBody' : scope;
		ancestors.push(node);
		node.children.forEach(c => walk(c, inner));
		ancestors.pop();
	};
	walk(root);
	return edits;
}
