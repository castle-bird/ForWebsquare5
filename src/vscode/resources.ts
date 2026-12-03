import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { defOf, parseXml, type XmlNode } from '../core/xmlModel';
import { scriptBody } from '../core/edit';
import { errorMessage } from '../core/errors';
import type { CssRuleSource, ToWebview } from '../core/protocol';
import { ENGINE_PAGE, contextPaths } from '../core/webPath';
import { contextPathsOf, fromWebPath, useContextPaths } from '../project/paths';
import { detectContextPaths } from '../project/contextPath';
import { findWebImages } from '../project/images';
import { resolveStyleUrls, scopeCss, stylesheetFiles } from '../project/styles';
import { attachFrames, projectUdcList, registryUdcs, udcDocs, type UdcFiles } from '../project/frames';
import { engineModules } from '../project/modules';
import { loadComponents, type ComponentDef } from '../project/components';
import { offerSetup, resolvePath } from './setup';

let warnedNoDefs = false;

/** 웹뷰로 보낼 화면 XML: 원문·Script 본문과 디스크·웹뷰 주소가 필요한 부가 정보(연결 화면·이미지 주소·UDC 목록). 노드 트리는 웹뷰에서 파싱해 IPC 직렬화 크기를 줄인다 */
export async function documentMessage(document: vscode.TextDocument, webview: vscode.Webview, webRoot: string, defs: ComponentDef[], udcs: UdcFiles): Promise<Extract<ToWebview, { type: 'document' }>> {
	const base = { type: 'document', version: document.version, text: document.getText() } as const;
	try {
		const root = parseXml(base.text);
		const body = root ? scriptBody(base.text, root) : 'XML을 읽지 못했습니다.';
		const script = typeof body === 'string' ? { text: '', note: body } : { text: body.text };
		const [declared, registry] = root ? await Promise.all([attachFrames(root, document.uri.fsPath, webRoot, defs, udcs), registryUdcs(webRoot).catch(() => [])]) : [];
		const names = declared ? [...declared.keys()] : [];
		const projectUdcs = registry && projectUdcList(registry, declared!, await udcDocs(declared!));
		const frames: Record<number, { frame?: XmlNode; frameError?: string }> = {};
		const urls: Record<number, string> = {};
		const styleUrls: Record<number, string> = {};
		const toUri = (p: string) => webview.asWebviewUri(vscode.Uri.file(p)).toString();
		// 화면 속 이미지 주소는 엔진 페이지 기준(컨텍스트 경로를 뗀다). 웹 루트 밖·외부·잘못된 주소는 그 이미지만 비워 둔다
		const imageUrl = (src: string) => {
			try {
				return toUri(fromWebPath(webRoot, src, ENGINE_PAGE));
			} catch {
				return undefined;
			}
		};
		if (root) {
			// 하위 화면 노드는 frame에 실어 보내므로 노드에 직접, 이 화면 노드는 index별 표로(웹뷰가 파싱한 트리에 붙인다)
			const resolve = (n: XmlNode, inFrame = false) => {
				const url = defOf(n, defs)?.realType === 'image' && n.attrs.src ? imageUrl(n.attrs.src) : undefined;
				const renderStyle = n.attrs.style ? resolveStyleUrls(n.attrs.style, webRoot, toUri) : undefined;
				if (inFrame) {
					if (url) { n.url = url; }
					if (renderStyle) { n.renderStyle = renderStyle; }
				} else {
					if (url) { urls[n.index] = url; }
					if (renderStyle) { styleUrls[n.index] = renderStyle; }
					if (n.frame || n.frameError) {
						frames[n.index] = { ...n.frame && { frame: n.frame }, ...n.frameError && { frameError: n.frameError } };
					}
				}
				n.children.forEach(c => resolve(c, inFrame));
				if (n.frame) { resolve(n.frame, true); }
			};
			resolve(root);
		}
		return {
			...base, script,
			...names.length && { udcs: names },
			...projectUdcs?.length && { projectUdcs },
			...Object.keys(frames).length && { frames },
			...Object.keys(urls).length && { urls },
			...Object.keys(styleUrls).length && { styleUrls },
		};
	} catch (e) {
		return { ...base, error: String(e), script: { text: '', note: String(e) } };
	}
}

export async function loadDefinitions(uri: vscode.Uri, webRoot?: string): Promise<{ defs: ComponentDef[]; error?: string }> {
	try {
		const source = await resolvePath('componentDefinitionFile', uri, webRoot);
		if (!source) {
			if (!warnedNoDefs) {
				warnedNoDefs = true;
				void offerSetup('componentDefinitionFile', '컴포넌트 정의 파일(WebSquareConfig.xml)을 찾지 못해 Property·Event 목록이 비어 있습니다.', uri, webRoot);
			}
			return { defs: [], error: '컴포넌트 정의(WebSquareConfig.xml)를 찾지 못했습니다. (F1 → WebSquare5: 환경 설정)' };
		}
		return { defs: await loadComponents(source) };
	} catch (e) {
		return { defs: [], error: `컴포넌트 정의 읽기 실패: ${errorMessage(e)}` };
	}
}

/**
 * 파일별 CSS 변환 결과. 글자·웹뷰 주소 모양·컨텍스트 경로가 그대로면 다시 파싱하지 않는다
 * (큰 테마 CSS는 변환에 수백 ms가 걸리고 그동안 확장 호스트가 멈춘다. 화면을 열 때마다 반복하지 않게)
 */
const scopedCss = new Map<string, { text: string; uriBase: string; contexts: string; css: string; imports: string[]; errors: string[]; rules: CssRuleSource[] }>();

/** 웹 루트별 자동 감지한 컨텍스트 경로(설정이 비었을 때만 쓴다) */
const detected = new Map<string, string[]>();

/** 디자이너를 열 때: 프로젝트 배포 설정(Eclipse Tomcat·WTP·Spring Boot)에서 컨텍스트 경로를 다시 찾아 둔다 */
export async function detectContexts(webRoot: string): Promise<void> {
	detected.set(webRoot, await detectContextPaths(webRoot).catch(() => []));
}

export function affectsContextPaths(e: vscode.ConfigurationChangeEvent, uri?: vscode.Uri): boolean {
	return e.affectsConfiguration('for-websquare5.contextPaths', uri) || e.affectsConfiguration('for-websquare5.contextPath', uri);
}

/**
 * 웹 루트별 컨텍스트 경로: 설정(`/`만 적으면 ROOT로 고정) → 없으면 자동 감지.
 * 경로를 계산할 때마다 설정을 읽지 않게 기억하고, 설정이 바뀌면 비운다
 */
export function registerContextPaths(context: vscode.ExtensionContext): void {
	const configured = new Map<string, string[] | undefined>();
	useContextPaths(root => {
		if (!configured.has(root)) {
			const settings = vscode.workspace.getConfiguration('for-websquare5', vscode.Uri.file(root));
			const paths = settings.inspect<unknown>('contextPaths');
			const legacy = settings.inspect<unknown>('contextPath');
			const value = [
				paths?.workspaceFolderValue, legacy?.workspaceFolderValue,
				paths?.workspaceValue, legacy?.workspaceValue,
				paths?.globalValue, legacy?.globalValue, legacy?.defaultValue,
			].find(value => value !== undefined);
			const set = (Array.isArray(value) ? value : [value]).some(v => typeof v === 'string' && v.trim());
			configured.set(root, set ? contextPaths(value) : undefined);
		}
		return configured.get(root) ?? detected.get(root) ?? [];
	});
	context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
		if (affectsContextPaths(e)) {
			configured.clear();
		}
	}));
}

/** engineRoot: 웹 루트에 기본 스킨이 없을 때 대신 읽을 설치본 엔진 폴더(웹뷰 localResourceRoots에 들어 있어야 한다) */
export async function loadStyles(document: vscode.TextDocument, webview: vscode.Webview, webRoot: string, engineRoot?: string, onFiles?: (files: string[]) => void): Promise<Extract<ToWebview, { type: 'styles' }>> {
	const css: string[] = [], rules: CssRuleSource[] = [], imports: string[] = [], failed: string[] = [], broken: string[] = [];
	try {
		const settings = vscode.workspace.getConfiguration('for-websquare5', document.uri);
		const files = await stylesheetFiles(webRoot, document.uri.fsPath, document.getText(), engineRoot,
			settings.get<string>('skinPath'), settings.get('designEarlyImportList'), failed);
		onFiles?.(files.map(f => f.file));
		const texts = await Promise.all(files.map(({ file }) => readFile(file, 'utf8').catch(() => undefined)));
		const toUri = (p: string) => webview.asWebviewUri(vscode.Uri.file(p)).toString();
		for (let i = 0; i < files.length; i++) {
			const { file, root } = files[i], text = texts[i];
			const key = `${root}\n${file}`, uriBase = toUri(root), contexts = contextPathsOf(root).join('\n');
			if (text === undefined) {
				scopedCss.delete(key);
				failed.push(path.relative(root, file));
				continue;
			}
			let scoped = scopedCss.get(key);
			if (scoped?.text !== text || scoped.uriBase !== uriBase || scoped.contexts !== contexts) {
				const fileImports: string[] = [], errors: string[] = [], fileRules: CssRuleSource[] = [];
				scoped = { text, uriBase, contexts, css: scopeCss(text, file, root, toUri, fileImports, errors, fileRules), imports: fileImports, errors, rules: fileRules };
				scopedCss.set(key, scoped);
			}
			css.push(scoped.css);
			imports.push(...scoped.imports);
			rules.push(...scoped.rules);
			broken.push(...scoped.errors.map(e => `${path.relative(root, file)} ${e}`));
		}
	} catch (e) {
		return { type: 'styles', css, rules, imports, error: `websquare/config.xml 읽기 실패: ${errorMessage(e)}` };
	}
	const error = [
		failed.length && `CSS를 읽지 못함: ${failed.join(', ')}`,
		broken.length && `CSS 문법 오류(그 부분만 빼고 적용): ${broken.join(', ')}`,
	].filter(Boolean).join(' / ');
	return { type: 'styles', css, rules, imports, ...error && { error } };
}

export async function loadModules(webRoot: string): Promise<Extract<ToWebview, { type: 'modules' }>> {
	try {
		const { files, failed } = await engineModules(webRoot);
		return { type: 'modules', files, ...failed.length && { error: `공통 JS를 읽지 못함: ${failed.join(', ')}` } };
	} catch (e) {
		return { type: 'modules', files: [], error: `공통 JS 목록(websquare/config.xml) 읽기 실패: ${errorMessage(e)}` };
	}
}

/** 이미지 피커: 웹 루트 안 이미지(웹 루트 기준 경로·썸네일 주소)와 새 주소에 붙일 컨텍스트 경로 */
export async function loadImages(webRoot: string, webview: vscode.Webview): Promise<Extract<ToWebview, { type: 'images' }>> {
	// 이미 웹 루트 기준 경로라 컨텍스트 경로를 떼는 fromWebPath를 거치지 않는다
	const items = (await findWebImages(webRoot)).map(web => ({ path: web, uri: webview.asWebviewUri(vscode.Uri.file(path.join(webRoot, web))).toString() }));
	return { type: 'images', items, contextPaths: [...contextPathsOf(webRoot)] };
}
