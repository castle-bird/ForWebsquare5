import type { ComponentDef } from './protocol';
import { eolOf, indentUnit, type TextEdit } from './edit';
import { insertNode, isContainer, type InsertPosition } from './paste';
import { gridColumnXml } from './grid';
import { setStyle } from './style';
import { isWs, localName, nsPrefix, uniqueId, usedIds, VALID_ID, WEBSQUARE_NS, XFORMS_NS, type XmlNode } from './xmlModel';

export const paletteKey = (def: Pick<ComponentDef, 'id' | 'ns' | 'realType'>) => JSON.stringify([def.ns, def.id, def.realType]);

export const INSERT_POSITION_LABELS: Record<InsertPosition, string> = { first: '하위 맨 앞', inside: '하위 맨 뒤', before: '앞', after: '뒤' };

const isBody = (n: XmlNode) => localName(n.tag) === 'body';

const DATA_TYPE = /^(alias)?(linked)?data(map|list)$/i;

export function paletteDefs(defs: ComponentDef[], udcs: readonly string[] = []): ComponentDef[] {
	const entries = defs.filter(d => !d.hidden && d.category && d.display && !d.parents.length && d.realType !== 'body' && !DATA_TYPE.test(d.realType));
	if (!udcs.length) { return entries; }
	const engineNames = new Set(defs.filter(d => d.ns === WEBSQUARE_NS).map(d => d.id));
	for (const id of new Set(udcs)) {
		if (VALID_ID.test(id) && !engineNames.has(id)) {
			entries.push({ id, ns: WEBSQUARE_NS, realType: 'udc', display: id, category: 'UDC', parents: [], bases: [], properties: [], events: [] });
		}
	}
	return entries;
}

/** 웹뷰가 보낸 컴포넌트(id·ns·realType)에 맞는 팔레트 정의 */
export const findPaletteDef = (defs: ComponentDef[], component: Pick<ComponentDef, 'id' | 'ns' | 'realType'> | undefined, udcs?: readonly string[]) =>
	component && paletteDefs(defs, udcs).find(d => paletteKey(d) === paletteKey(component));

export function matchPalette(defs: ComponentDef[], query: string): ComponentDef[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	return defs.filter(d => {
		const hay = `${d.display} ${d.id} ${d.realType} ${d.category}`.toLowerCase();
		return words.every(w => hay.includes(w));
	});
}

export function insertTarget(root: XmlNode, path: XmlNode[] | undefined): XmlNode | undefined {
	const body = root.children.find(isBody);
	if (!body || !path?.includes(body)) {
		return body;
	}
	return path.find(n => isWs(n, 'gridView')) ?? path.at(-1);
}

export const insertPositions = (target: XmlNode): InsertPosition[] =>
	isBody(target) ? ['first', 'inside']
		: isContainer(target) ? ['first', 'inside', 'before', 'after'] : ['before', 'after'];

/** 컨테이너 중앙은 안쪽, 가장자리는 앞·뒤. body에는 형제를 만들지 않는다. */
export function componentDropPosition(target: XmlNode, ratio: number): InsertPosition {
	if (isBody(target)) { return 'inside'; }
	if (isContainer(target) && ratio >= 0.25 && ratio <= 0.75) { return 'inside'; }
	return ratio < 0.5 ? 'before' : 'after';
}

export function insertComponent(text: string, root: XmlNode, target: XmlNode, position: InsertPosition, def: ComponentDef, size?: Record<string, string>): { edit: TextEdit; id: string } {
	const prefix = (ns: string) => {
		const p = nsPrefix(root, ns);
		if (p === undefined) { throw new Error(`화면에 ${ns} 네임스페이스 선언이 없어 넣을 수 없습니다.`); }
		return p;
	};
	const p = prefix(def.ns);
	const used = usedIds(root);
	const next = (base: string) => uniqueId(used, base);
	const id = next(def.realType === 'udc' ? def.id : def.realType);
	const eol = eolOf(text);
	const unit = indentUnit(text);
	const style = size && Object.keys(size).length ? ` style="${setStyle(undefined, size)}"` : '';
	const x = () => prefix(XFORMS_NS);
	const choices = () => [`<${x()}choices></${x()}choices>`];
	const shape: Record<string, () => { attrs?: string; children?: string[] }> = {
		selectbox: () => ({ attrs: ' appearance="minimal"', children: choices() }),
		multiselect: () => ({ attrs: ' appearance="minimal"' }),
		radio: () => ({ attrs: ' selectedIndex="-1" appearance="full"' }),
		checkbox: () => ({ attrs: ' selectedindex="-1" appearance="full"' }),
		trigger: () => ({ attrs: ' type="button" class=""', children: [`<${x()}label><![CDATA[]]></${x()}label>`] }),
		anchor: () => ({ attrs: ' outerDiv="false"', children: [`<${x()}label><![CDATA[Insert Text]]></${x()}label>`] }),
		checkcombobox: () => ({ attrs: ' chooseOption="false" displayMode="label" submenuSize="auto" allOption="false" disabled="false" direction="auto"' }),
		image: () => ({ attrs: ' src=""' }),
		iframe: () => ({ attrs: ' src=""' }),
		textbox: () => ({ attrs: ' label=""' }),
		upload: () => ({ attrs: ' imageStyle="position:absolute;vertical-align:middle;word-wrap:break-word" inputStyle="vertical-align:middle;word-wrap:break-word"' }),
		gridView: () => ({
			attrs: ' checkAllType="false" defaultCellHeight="20" dataList=""',
			children: [`<${p}caption id="${next('caption')}" value="this is a grid caption."/>`, ...[['header', 'header'], ['gBody', 'gBody']].flatMap(([part, base]) => [
				`<${p}${part} id="${next(base)}">`,
				`${unit}<${p}row id="${next('row')}">`,
				`${unit}${unit}${gridColumnXml(p, `id="${next('column')}" value=""`)}`,
				`${unit}</${p}row>`,
				`</${p}${part}>`,
			])],
		}),
		tabControl: () => ({ attrs: ' alwaysDraw="false"', children: [`<${p}tabs id="${next('tabs')}" disabled="false"></${p}tabs>`, `<${p}content id="${next('content')}" alwaysDraw="false"></${p}content>`] }),
	};
	const { attrs = '', children } = shape[def.realType]?.() ?? {};
	const open = `<${p}${def.id} id="${id}"${style}${attrs}`;
	const xml = children
		? [`${open}>`, ...children.map(line => unit + line), `</${p}${def.id}>`].join(eol)
		: `${open}/>`;
	return { edit: insertNode(text, target, position, xml), id };
}
