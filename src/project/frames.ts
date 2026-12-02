import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { DomUtils } from 'htmlparser2';
import { defOf, isWs, kid, localName, parseXml, WEBSQUARE_NS, type XmlNode } from '../core/xmlModel';
import { annotate, type ComponentDef } from './components';
import { readWebConfig } from './config';
import { decodeXml } from './encoding';
import { ENGINE_PAGE } from '../core/webPath';
import { exists, fromWebPath, webPath } from './paths';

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

async function udcFiles(requires: readonly { as?: string; src?: string }[], resolve: (src: string) => string | undefined | Promise<string | undefined>): Promise<UdcFiles> {
	const registrations = await Promise.all(requires.map(async ({ as, src }) => {
		let name = as?.trim();
		let file: string | undefined;
		if (src?.trim()) {
			try {
				file = await resolve(src.trim());
				if (!name && file) {
					const body = kid(parseXml(await readScreen(file)), 'body');
					name = body?.children.find(node => node.attrs.pluginName?.trim())?.attrs.pluginName.trim();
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

/** 화면에서 선언한 UDC를 우선하고, UDC·프레임 body를 연결한 뒤 웹뷰가 쓸 UDC 이름을 돌려준다. */
export async function attachFrames(root: XmlNode, file: string, webRoot: string | undefined, defs: ComponentDef[], inheritedUdcs: UdcFiles = new Map(), stack: string[] = [file]): Promise<Set<string>> {
	const requires = kid(root, 'head')?.children.filter(n => isWs(n, 'require')).map(n => n.attrs) ?? [];
	const localUdcs = requires.length ? await udcFiles(requires, src => resolveSrc(src, file, webRoot)) : undefined;
	const udcs = localUdcs?.size ? new Map([...inheritedUdcs, ...localUdcs]) : inheritedUdcs;
	const names = new Set(udcs.keys());
	annotate(root, defs, names);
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
	return names;
}
