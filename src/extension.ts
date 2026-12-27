import * as vscode from 'vscode';
import { isScreen, parseXml, type XmlNode } from './core/xmlModel';
import type { ToWebview } from './core/protocol';
import { findWebRoot } from './project/paths';
import { xmlEncoding } from './project/encoding';
import { disposeBrowserPreviews } from './vscode/browserPreview';
import { disposeWpack } from './project/wpack';
import { registerSetup, resolvePath } from './vscode/setup';
import { findEngineRoot } from './project/styles';
import { detectContexts, registerContextPaths } from './vscode/resources';
import { registerLinks } from './vscode/links';
import { registerViewSettings } from './vscode/viewSettings';
import { registerCodeTheme } from './vscode/codeTheme';
import { createScreen } from './vscode/createScreen';
import { registerSqlCompletion } from './vscode/sqlCompletion';
import { registerMapperLink } from './vscode/mapperLink';
import { registerScreenOpen, rememberScreenEditor } from './vscode/screenOpen';
import { registerWpack } from './vscode/wpack';
import { registerApiTest } from './vscode/apiTest';
import { ScreenSession, VIEW_TYPE } from './vscode/screenSession';

export { openFrame, VIEW_TYPE } from './vscode/screenSession';

export function activate(context: vscode.ExtensionContext) {
	registerContextPaths(context);
	registerSetup(context);
	registerWpack(context);
	registerViewSettings(context);
	registerLinks(context);
	registerSqlCompletion(context);
	registerMapperLink(context);
	registerApiTest(context);
	registerCodeTheme(context, msg => panels.forEach(p => void Promise.resolve(p.webview.postMessage(msg)).catch(() => undefined)));
	context.subscriptions.push(
		vscode.commands.registerCommand('for-websquare5.createFile', createScreen),
		vscode.window.registerCustomEditorProvider(VIEW_TYPE, new DesignerProvider(context.extensionUri, context.globalState, context.workspaceState, context.storageUri ?? context.globalStorageUri), {
			webviewOptions: { retainContextWhenHidden: true },
		}),
		// 포맷 단축키(Ctrl+Alt+L)·기호로 이동(Ctrl+Shift+O): 웹뷰는 VS Code 키 바인딩으로 받아 보이는 편집기에 전달.
		vscode.commands.registerCommand('for-websquare5.format', () => {
			const panel = [...panels].find(p => p.active);
			if (panel) { void Promise.resolve(panel.webview.postMessage({ type: 'formatKey' } satisfies ToWebview)).catch(() => undefined); }
		}),
		vscode.commands.registerCommand('for-websquare5.gotoSymbol', () => {
			const panel = [...panels].find(p => p.active);
			if (panel) { void Promise.resolve(panel.webview.postMessage({ type: 'gotoSymbolKey' } satisfies ToWebview)).catch(() => undefined); }
		}),
	);
	registerScreenOpen(context, VIEW_TYPE);
}

const panels = new Set<vscode.WebviewPanel>();

/** 모든 화면 공통 설정(탭 순서·위치)을 바꾼 화면 말고 다른 화면에 */
function broadcast(from: vscode.WebviewPanel, msg: ToWebview) {
	panels.forEach(p => { if (p !== from) { void Promise.resolve(p.webview.postMessage(msg)).catch(() => undefined); } });
}

class DesignerProvider implements vscode.CustomTextEditorProvider {
	/** tablesFolder: ERD 사용 테이블 기본 저장 폴더(확장 전용, 이 PC) */
	constructor(private readonly extensionUri: vscode.Uri, private readonly globalState: vscode.Memento,
		private readonly workspaceState: vscode.Memento, private readonly tablesFolder: vscode.Uri) {}

	async resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): Promise<void> {
		let disposed = false;
		panel.onDidDispose(() => { disposed = true; panels.delete(panel); });
		const webRoot = await findWebRoot(document.uri.fsPath);
		if (disposed) { return; }
		let parsed: XmlNode | undefined;
		try {
			parsed = parseXml(document.getText());
		} catch {
		}
		const encoded = !webRoot || !parsed || !isScreen(parsed) || await matchEncoding(document);
		if (disposed) { return; }
		if (!encoded) {
			// 텍스트로 연 뒤 다시 디자이너로 돌리지 않게 표시한다
			rememberScreenEditor(document);
			void vscode.window.showWarningMessage('화면 XML이 선언된 인코딩과 다르게 열려 있어 텍스트 편집기로 엽니다. 이대로 저장하면 한글이 깨질 수 있으니, 저장하지 않은 변경을 정리한 뒤 상태 표시줄의 인코딩을 눌러 "인코딩하여 다시 열기(Reopen with Encoding)"로 맞춰 주세요.');
		}
		if (!webRoot || !parsed || !isScreen(parsed) || !encoded) {
			// 화면이 아니면 같은 자리에서 텍스트로 바꾼다. 탐색기 한 번 클릭처럼 미리보기로 열린 경우는 포커스를 탐색기에 남긴다(F2 이름 바꾸기 등)
			const tab = vscode.window.tabGroups.all.flatMap(g => g.tabs.map(t => ({ g, t })))
				.find(({ g, t }) => g.viewColumn === panel.viewColumn && t.input instanceof vscode.TabInputCustom && t.input.viewType === VIEW_TYPE && t.input.uri.toString() === document.uri.toString());
			await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default',
				tab ? { viewColumn: tab.g.viewColumn, preview: tab.t.isPreview, preserveFocus: tab.t.isPreview } : undefined);
			if (!disposed) { panel.dispose(); }
			return;
		}

		rememberScreenEditor(document);
		panels.add(panel);
		const dist = vscode.Uri.joinPath(this.extensionUri, 'dist');
		// 웹 루트에 기본 스킨이 없으면 설치본 엔진에서 읽는다. 웹뷰 허용 폴더는 나중에 바꾸면 웹뷰가 다시 그려지므로 열 때 정한다(이미 고른 설치본만, 자동 탐색은 기다리지 않음)
		// 컨텍스트 경로 자동 감지는 화면 리소스(CSS·이미지·프레임) 주소를 풀기 전에 끝낸다
		const [install] = await Promise.all([resolvePath('eclipseInstallPath', document.uri, webRoot).catch(() => undefined), detectContexts(webRoot)]);
		if (disposed) { return; }
		const skinPath = vscode.workspace.getConfiguration('for-websquare5', document.uri).get<string>('skinPath');
		const engineRoot = install && await findEngineRoot(install, webRoot, skinPath).catch(() => undefined);
		if (disposed) { return; }
		panel.webview.options = { enableScripts: true, localResourceRoots: [dist, vscode.Uri.file(webRoot), ...engineRoot ? [vscode.Uri.file(engineRoot)] : []] };
		panel.webview.html = html(panel.webview, dist);
		new ScreenSession(document, panel, webRoot, {
			globalState: this.globalState, workspaceState: this.workspaceState, tablesFolder: this.tablesFolder,
			broadcast: msg => broadcast(panel, msg),
		}, engineRoot).warmWpack();
	}
}

/**
 * 옛 EUC-KR 화면을 UTF-8로(files.encoding 기본값) 또는 UTF-8 화면을 EUC-KR로 읽었으면 고쳐 저장할 때 한글 바이트가 깨진다.
 * XML 선언·바이트에 맞는 인코딩으로 다시 읽는다. 저장 안 한 변경이 있어 다시 읽지 못하면 false
 */
async function matchEncoding(document: vscode.TextDocument): Promise<boolean> {
	if (document.uri.scheme !== 'file') {
		return true;
	}
	const bytes = await vscode.workspace.fs.readFile(document.uri).then(undefined, () => undefined);
	const want = bytes && xmlEncoding(bytes);
	const matched = () => !want || document.encoding.replace(/bom$/, '') === want;
	if (!matched() && !document.isDirty) {
		await vscode.workspace.openTextDocument(document.uri, { encoding: want }).then(undefined, () => undefined);
	}
	return matched();
}

function html(webview: vscode.Webview, dist: vscode.Uri): string {
	const nonce = crypto.randomUUID().replaceAll('-', '');
	const uri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(dist, f));
	// style·font의 https:는 프로젝트 CSS가 @import하는 외부 웹 폰트용. 스크립트는 nonce만
	return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} https: 'nonce-${nonce}'; font-src ${webview.cspSource} https:; img-src ${webview.cspSource} data:; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${uri('webview.css')}">
</head>
<body>
<div id="root"></div>
<script type="module" nonce="${nonce}" src="${uri('webview.js')}"></script>
</body>
</html>`;
}

export function deactivate() {
	disposeWpack();
	disposeBrowserPreviews();
}
