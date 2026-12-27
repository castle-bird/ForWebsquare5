import type { CssRuleSource } from '../core/protocol';
import { stylesheetHrefs } from '../core/style';
import { ENGINE_PAGE } from '../core/webPath';
import { readdir, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { DomUtils } from 'htmlparser2';
import postcss, { CssSyntaxError, type Root } from 'postcss';
import safeParse from 'postcss-safe-parser';
import selectorParser from 'postcss-selector-parser';
import valueParser from 'postcss-value-parser';
import { readWebConfig } from './config';
import { fromWebPath, numeric, webPath } from './paths';

async function stylesheetConfig(webRoot: string) {
	const attrs = DomUtils.findOne(e => e.name === 'stylesheet', (await readWebConfig(webRoot)).children)?.attribs;
	return attrs?.enable === 'false' ? undefined : attrs;
}

/**
 * 기본 스킨 CSS 파일 후보(앞이 우선). skinPath(설정 for-websquare5.skinPath, 웹 루트 기준 폴더)를 지정하면 그것만,
 * 비면 `websquare/_websquare_/skin` → `websquare/skin`
 */
const skinFiles = (root: string, value: string, skinPath = '') => {
	const folder = skinPath.split(/[\\/]/).filter(Boolean).join('/');
	return folder ? [fromWebPath(root, `${folder}/${value}`, '/')] : ['_websquare_/skin/', 'skin/'].map(dir => fromWebPath(root, dir + value, ENGINE_PAGE));
};
const isFile = (file: string) => stat(file).then(info => info.isFile(), () => false);
async function firstFile(files: string[]): Promise<string | undefined> {
	for (const file of files) {
		if (await isFile(file)) {
			return file;
		}
	}
	return undefined;
}

/** 웹 루트에 기본 스킨이 없으면 요청한 CSS가 있는 설치본 엔진을 최신순으로 찾는다(엔진은 skinPath 없이 기본 위치). */
export async function findEngineRoot(installRoot: string, webRoot: string, skinPath?: string): Promise<string | undefined> {
	const skin = (await stylesheetConfig(webRoot))?.value;
	if (!skin || await firstFile(skinFiles(webRoot, skin, skinPath))) {
		return undefined;
	}
	const plugins = path.join(installRoot, 'plugins');
	const names = (await readdir(plugins).catch(() => [] as string[])).filter(n => n.startsWith('com.inswave.websquare.webapp.engine_')).sort(numeric);
	for (const name of names.reverse()) {
		const root = path.join(plugins, name);
		if (await firstFile(skinFiles(root, skin))) {
			return root;
		}
	}
	return undefined;
}

/** 화면에 적용할 CSS 파일과 그 파일의 웹 루트(CSS url() 기준). 기본 스킨이 웹 루트에 없으면 engineRoot(설치본 엔진)에서. 파일로 바꿀 수 없는 주소는 invalid에 */
export async function stylesheetFiles(webRoot: string, screenFile: string, screenText: string, engineRoot?: string, skinPath?: string, designEarlyImportList?: unknown, invalid?: string[]): Promise<{ file: string; root: string }[]> {
	const config = await stylesheetConfig(webRoot);
	const designImports = Array.isArray(designEarlyImportList)
		? designEarlyImportList.filter((href): href is string => typeof href === 'string').map(href => href.trim()).filter(Boolean)
		: [];
	const earlyImports = designImports.length ? designImports : (config?.earlyImportList ?? '').split(',').map(s => s.trim()).filter(Boolean);
	let skin: { file: string; root: string } | undefined;
	if (config?.value) {
		try {
			const files = skinFiles(webRoot, config.value, skinPath);
			const local = await firstFile(files);
			skin = { file: local ?? files[0], root: webRoot };
			const fallback = !local && engineRoot ? await firstFile(skinFiles(engineRoot, config.value)) : undefined;
			if (fallback && engineRoot) {
				skin = { file: fallback, root: engineRoot };
			}
		} catch {
			invalid?.push(skinPath ? `${skinPath}/${config.value}` : config.value);
		}
	}
	const screenUrl = webPath(webRoot, screenFile);
	const importBase = designImports.length ? '/' : screenUrl;
	// 웹 루트 밖·외부 주소 항목은 그것만 빼고 invalid에 남긴다(나머지 CSS·스킨은 그대로 적용)
	const toFile = (href: string, from: string) => {
		try {
			return [fromWebPath(webRoot, href, from)];
		} catch {
			invalid?.push(href);
			return [];
		}
	};
	const files = new Set([
		...earlyImports.flatMap(href => toFile(href, importBase)),
		...stylesheetHrefs(screenText).flatMap(href => toFile(href, screenUrl)),
	]);
	if (skin) { files.delete(skin.file); }
	return [...skin ? [skin] : [], ...Array.from(files, file => ({ file, root: webRoot }))];
}

export function scopeCss(css: string, file: string, webRoot: string, toUri: (fsPath: string) => string, imports?: string[], errors?: string[], sources?: CssRuleSource[]): string {
	const root = parse(css, file, errors);
	const base = webPath(webRoot, file);
	root.walkAtRules(/^import$/i, a => {
		const first = valueParser(a.params).nodes.find(n => n.type !== 'space' && n.type !== 'comment');
		const href = first?.type === 'function' && first.value.toLowerCase() === 'url'
			? first.nodes.find(n => n.type !== 'space' && n.type !== 'comment')?.value : first?.value;
		if (href && /^https:\/\//i.test(href)) {
			imports?.push(href);
		}
		a.remove();
	});
	root.walkRules(rule => {
		const selector = rule.selector;
		let match = '';
		try {
			rule.selector = selectorParser(selectors => {
				selectors.walkPseudos(n => { if (n.value.toLowerCase() === ':root') { n.value = ':host'; } });
				selectors.walkTags(n => {
					const tag = n.value.toLowerCase();
					if (tag === 'html') { n.replaceWith(selectorParser.pseudo({ value: ':host' })); }
					if (tag === 'body') { n.replaceWith(selectorParser.className({ value: 'wse-page' })); }
				});
				if (sources) {
					const matcher = selectors.clone();
					matcher.walkPseudos(n => { if (n.value.toLowerCase() === ':host') { n.replaceWith(selectorParser.className({ value: 'wse-view' })); } });
					match = matcher.toString();
				}
			}).processSync(rule.selector);
		} catch (e) {
			errors?.push(`${path.basename(file)}${rule.source?.start ? `:${rule.source.start.line}` : ''}: ${e instanceof Error ? e.message : String(e)}`);
			return;
		}
		if (sources && rule.source?.start) {
			const decls: [string, string][] = [];
			for (const node of rule.nodes) {
				if (node.type === 'decl') {
					decls.push([node.prop, node.important ? `${node.value} !important` : node.value]);
				}
			}
			if (decls.length) {
				const media: string[] = [], supports: string[] = [];
				let keyframes = false;
				for (let parent: typeof rule.parent | Root['parent'] = rule.parent; parent; parent = parent.parent) {
					if (parent.type !== 'atrule') { continue; }
					const atName = parent.name.toLowerCase();
					if (atName === 'media') { media.push(parent.params); }
					if (atName === 'supports') { supports.push(parent.params); }
					keyframes ||= atName.endsWith('keyframes');
				}
				if (!keyframes) {
					sources.push({ file, line: rule.source.start.line - 1, ch: rule.source.start.column - 1, selector, match, media, supports, decls });
				}
			}
		}

	});
	root.walkDecls(decl => {
		decl.value = rewriteUrls(decl.value, url => toUri(fromWebPath(webRoot, url, base))) ?? decl.value;
	});
	return root.toString();
}

/** 인라인 style의 로컬 url(...)을 웹뷰 주소로(엔진 페이지 기준). 바뀐 url이 없으면 undefined */
export function resolveStyleUrls(style: string, webRoot: string, toUri: (fsPath: string) => string): string | undefined {
	return rewriteUrls(style, url => toUri(fromWebPath(webRoot, url, ENGINE_PAGE)));
}

/**
 * CSS 값의 로컬 url(...)을 resolve 결과로 바꾼다(data:·외부 주소·#은 그대로). 바뀐 url이 없으면 undefined.
 * resolve가 던지는 url(웹 루트 밖·잘못된 경로)은 그것만 그대로 둔다(CSS 전체가 빠지지 않게)
 */
function rewriteUrls(value: string, resolve: (url: string) => string): string | undefined {
	if (!/url\s*\(/i.test(value)) { return undefined; }
	const parsed = valueParser(value);
	let changed = false;
	parsed.walk(n => {
		if (n.type !== 'function' || n.value.toLowerCase() !== 'url') { return; }
		const parts = n.nodes.filter(child => child.type !== 'space' && child.type !== 'comment');
		const url = parts.length === 1 ? parts[0] : undefined;
		if (!url || (url.type !== 'word' && url.type !== 'string') || /^(data:|[a-z]+:\/\/|#)/i.test(url.value)) { return; }
		try {
			n.nodes = valueParser(JSON.stringify(resolve(url.value))).nodes;
			changed = true;
		} catch {
			// 그 url만 그대로
		}
	});
	return changed ? valueParser.stringify(parsed.nodes) : undefined;
}

function parse(css: string, file: string, errors?: string[]): Root {
	try {
		return postcss.parse(css, { from: file });
	} catch (e) {
		if (!(e instanceof CssSyntaxError)) { throw e; }
		errors?.push(`${e.line}줄 ${e.reason}`);
		// 타입은 postcss 공통 Parser(Root | Document)지만 CSS 파서는 항상 Root
		return safeParse(css, { from: file }) as Root;
	}
}
