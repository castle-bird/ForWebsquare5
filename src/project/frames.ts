import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { DomUtils } from 'htmlparser2';
import { defOf, isWs, kid, localName, parseXml, WEBSQUARE_NS, type XmlNode } from '../core/xmlModel';
import { annotate, readComponents, type ComponentDef } from './components';
import { readWebConfig } from './config';
import { decodeXml } from './encoding';
import { ENGINE_PAGE } from '../core/webPath';
import { contextPathsOf, exists, fromWebPath, webPath } from './paths';
import type { ProjectUdc, PropertyDef } from '../core/protocol';

const MAX_DEPTH = 5;

export async function resolveSrc(rawSrc: string, file: string, webRoot?: string): Promise<string | undefined> {
	const src = rawSrc.replace(/[?#].*$/, '');
	const candidates = webRoot
		? [fromWebPath(webRoot, src, webPath(webRoot, file)), fromWebPath(webRoot, src, ENGINE_PAGE)]
		: [path.resolve(path.dirname(file), src)];
	for (const c of candidates) {
		if (await exists(c)) {
			return c;
		}
	}
	return undefined;
}

const FRAME_TYPES = new Set(['wframe', 'content']);

/** 하위 화면 원문. 상위 화면은 입력할 때마다 다시 보내므로 바뀐 파일(수정 시각·크기)만 다시 읽는다. 트리는 annotate가 고치므로 원문만 둔다 */
const texts = new Map<string, { mtimeMs: number; size: number; text: string }>();

async function readScreen(file: string): Promise<string> {
	const { mtimeMs, size } = await stat(file);
	const hit = texts.get(file);
	if (hit?.mtimeMs === mtimeMs && hit.size === size) {
		return hit.text;
	}
	const text = decodeXml(await readFile(file));
	texts.set(file, { mtimeMs, size, text });
	return text;
}

export type UdcFiles = ReadonlyMap<string, string | undefined>;

/** UDC 이름: 참조 파일 본문 최상위 요소의 pluginName(주석 속 JSON은 복사된 채 틀린 경우가 많아 보지 않는다) */
async function pluginNameOf(file: string): Promise<string | undefined> {
	const body = kid(parseXml(await readScreen(file)), 'body');
	return body?.children.find(node => node.attrs.pluginName?.trim())?.attrs.pluginName.trim();
}

async function udcFiles(requires: readonly { as?: string; src?: string }[], resolve: (src: string) => string | undefined | Promise<string | undefined>): Promise<UdcFiles> {
	const registrations = await Promise.all(requires.map(async ({ as, src }) => {
		let name = as?.trim();
		let file: string | undefined;
		if (src?.trim()) {
			try {
				file = await resolve(src.trim());
				if (!name && file) {
					name = await pluginNameOf(file);
				}
			} catch {
				file = undefined;
			}
		}
		return name ? [name, file] as const : undefined;
	}));
	return new Map(registrations.filter(entry => entry !== undefined));
}

export async function configUdcs(webRoot: string): Promise<UdcFiles> {
	const udc = DomUtils.findOne(e => e.name === 'udc', (await readWebConfig(webRoot)).children);
	const requires = udc ? DomUtils.findAll(e => e.name === 'require', udc.children).map(e => e.attribs) : [];
	return udcFiles(requires, src => fromWebPath(webRoot, src, ENGINE_PAGE));
}

export interface RegistryUdc { name: string; file: string; display: string; src: string; properties: PropertyDef[] }

/** Eclipse 프로젝트(웹 루트부터 위로 3단계까지, `.project`가 있는 폴더에서 멈춤)의 UDC 등록부 */
async function registryFile(webRoot: string): Promise<string | undefined> {
	for (let dir = path.resolve(webRoot), depth = 0; depth < 4; depth++, dir = path.dirname(dir)) {
		const file = path.join(dir, '.settings', 'udc', 'udc.xml');
		if (await exists(file)) {
			return file;
		}
		if (dir === path.dirname(dir) || await exists(path.join(dir, '.project'))) {
			return undefined;
		}
	}
	return undefined;
}

const registries = new Map<string, { key: string; result: Promise<RegistryUdc[]> }>();

/**
 * 프로젝트 UDC 등록부(.settings/udc/udc.xml, Studio 팔레트 목록)의 udcComponent 항목.
 * 태그 이름은 등록부의 id가 아니라 displaySrc 파일의 pluginName이다. 파일·이름을 못 찾은 항목, 같은 id·이름의 중복은 뺀다.
 * 등록부 수정 시각·컨텍스트 경로가 그대로면 읽은 결과를 다시 쓴다
 */
export async function registryUdcs(webRoot: string): Promise<RegistryUdc[]> {
	const file = await registryFile(webRoot);
	if (!file) {
		return [];
	}
	const key = `${(await stat(file)).mtimeMs}|${contextPathsOf(webRoot).join('|')}`;
	const hit = registries.get(file);
	if (hit?.key === key) {
		return hit.result;
	}
	const result = (async () => {
		const ids = new Set<string>(), names = new Set<string>();
		const components = readComponents(decodeXml(await readFile(file))).filter(({ attrs }) =>
			attrs.udcComponent === 'true' && attrs.displaySrc?.trim() && !ids.has(attrs.id) && ids.add(attrs.id));
		const entries = await Promise.all(components.map(async ({ attrs, def }) => {
			try {
				const src = attrs.displaySrc.trim(), udcFile = fromWebPath(webRoot, src, ENGINE_PAGE);
				const name = await pluginNameOf(udcFile);
				return name ? { name, file: udcFile, display: def.display ?? name, src, properties: def.properties } : undefined;
			} catch {
				return undefined;
			}
		}));
		return entries.filter((e): e is RegistryUdc => !!e && !names.has(e.name) && !!names.add(e.name));
	})();
	registries.set(file, { key, result });
	result.catch(() => { if (registries.get(file)?.result === result) { registries.delete(file); } });
	return result;
}

/**
 * 등록부 UDC 중 화면에 선언된 파일은 표시 이름·속성 목록만, 아직 선언되지 않은 것은 넣을 때 더할 require(src)와 함께.
 * 같은 이름이 다른 파일로 선언됐거나 같은 파일이 다른 이름(as)으로 선언된 항목은 빼서 require가 겹치지 않게 한다(파일은 컨텍스트 경로를 뗀 실제 경로로 비교)
 */
export function projectUdcList(registry: readonly RegistryUdc[], declared: UdcFiles): ProjectUdc[] {
	const files = new Set(declared.values());
	return registry.flatMap(({ name, file, display, src, properties }): ProjectUdc[] =>
		declared.has(name) ? declared.get(name) === file ? [{ name, display, properties }] : []
			: files.has(file) ? [] : [{ name, display, properties: [], require: src }]);
}

/** 상위 선언(config.xml·부모 화면) 위에 화면 head의 WebSquare require를 덮어 합친 UDC(이름 → 파일) */
export async function declaredUdcs(root: XmlNode, file: string, webRoot: string | undefined, inherited: UdcFiles): Promise<UdcFiles> {
	const requires = kid(root, 'head')?.children.filter(n => isWs(n, 'require')).map(n => n.attrs) ?? [];
	const local = requires.length ? await udcFiles(requires, src => resolveSrc(src, file, webRoot)) : undefined;
	return local?.size ? new Map([...inherited, ...local]) : inherited;
}

/** 화면에서 선언한 UDC를 우선하고, UDC·프레임 body를 연결한 뒤 웹뷰가 쓸 UDC(이름 → 파일)를 돌려준다. */
export async function attachFrames(root: XmlNode, file: string, webRoot: string | undefined, defs: ComponentDef[], inheritedUdcs: UdcFiles = new Map(), stack: string[] = [file]): Promise<UdcFiles> {
	const udcs = await declaredUdcs(root, file, webRoot, inheritedUdcs);
	annotate(root, defs, new Set(udcs.keys()));
	const frames: { node: XmlNode; src: string; udcFile?: string }[] = [];
	const walk = (n: XmlNode) => {
		if (n.attrs.src && FRAME_TYPES.has(defOf(n, defs)?.realType ?? '')) {
			frames.push({ node: n, src: n.attrs.src });
		} else if (n.udc && n.ns === WEBSQUARE_NS) {
			const udcFile = udcs.get(localName(n.tag));
			if (udcFile) { frames.push({ node: n, src: n.tag, udcFile }); }
		}
		n.children.forEach(walk);
	};
	walk(root);
	await Promise.all(frames.map(async ({ node: n, src, udcFile }) => {
		try {
			const target = udcFile ?? await resolveSrc(src, file, webRoot);
			if (!target) {
				n.frameError = `화면을 찾지 못함: ${src}`;
				return;
			}
			if (stack.includes(target) || stack.length > MAX_DEPTH) {
				n.frameError = '순환 참조 또는 중첩이 너무 깊음';
				return;
			}
			const child = parseXml(await readScreen(target));
			const body = kid(child, 'body');
			if (!child || !body) {
				n.frameError = 'body가 없는 화면';
				return;
			}
			await attachFrames(child, target, webRoot, defs, udcs, [...stack, target]);
			n.frame = body;
		} catch {
			n.frameError = `읽기 실패: ${src}`;
		}
	}));
	return udcs;
}
