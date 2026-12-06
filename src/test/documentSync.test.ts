import * as assert from 'assert';
import * as path from 'path';
import { runInNewContext } from 'vm';
import { build, type Plugin } from 'esbuild';
import type { ToExtension, ToWebview } from '../core/protocol';

const src = path.resolve(__dirname, '../../src');

/**
 * ScreenSession을 실제 core·resources와 함께 묶고, VS Code API와 디스크를 읽는 모듈(project/*, 다른 vscode/*)만 mocks로 바꾼다.
 * mocks에 없는 모듈은 빈 객체다(부르면 그 자리에서 실패)
 */
async function loadSession(mocks: Record<string, unknown>) {
	const real = new Set(['vscode/screenSession', 'vscode/resources', 'project/paths']);
	const mock: Plugin = {
		name: 'mock',
		setup(build) {
			build.onResolve({ filter: /.*/ }, args => {
				const key = args.path === 'vscode' ? 'vscode'
					: args.path.startsWith('.') ? path.relative(src, path.resolve(args.resolveDir, args.path)).replaceAll('\\', '/') : undefined;
				return key && (key === 'vscode' || /^(project|vscode)\//.test(key)) && !real.has(key) ? { path: key, namespace: 'mock' } : undefined;
			});
			build.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: `module.exports = mocks[${JSON.stringify(args.path)}] ?? {};`, loader: 'js' }));
		},
	};
	const { outputFiles } = await build({ entryPoints: [path.join(src, 'vscode/screenSession.ts')], bundle: true, write: false, platform: 'node', format: 'cjs', plugins: [mock], logLevel: 'silent' });
	const module = { exports: {} as { ScreenSession: new (...args: unknown[]) => unknown } };
	runInNewContext(outputFiles[0].text, { module, exports: module.exports, mocks, require, setTimeout, clearTimeout, setImmediate });
	return module.exports.ScreenSession;
}

suite('디자이너 편집 동기화', () => {
	test('구조·팝업 편집 버전 검사를 직렬화하고 읽는 동안 바뀐 문서는 보내지 않음', async () => {
		const document = { version: 1, uri: { fsPath: 'C:/web/main.xml' }, getText: () => '<html xmlns:w2="http://www.inswave.com/websquare"><body><group/></body></html>' };
		const sent: ToWebview[] = [], applied: ToExtension[] = [];
		const inserted: string[] = [];
		const disposable = { dispose() {} }, event = () => disposable;
		let receive!: (msg: ToExtension) => void, dispose!: () => void;
		let release!: () => void, releaseFrames!: () => void;
		let blockEdit = true, blockFrames = false, frameStarted = false;
		const paused = new Promise<void>(resolve => { release = resolve; });
		const frames = new Promise<void>(resolve => { releaseFrames = resolve; });
		const ScreenSession = await loadSession({
			vscode: {
				Uri: { file: (s: string) => s, joinPath: (...s: string[]) => s.join('/') },
				RelativePattern: class {},
				workspace: { createFileSystemWatcher: () => ({ ...disposable, onDidChange: event, onDidCreate: event, onDidDelete: event }), onDidChangeConfiguration: event, onDidChangeTextDocument: event, onDidSaveTextDocument: event },
				window: { showErrorMessage() {}, showWarningMessage() {} },
			},
			'project/frames': {
				configUdcs: async () => new Map(), registryUdcs: async () => [], projectUdcList: () => [], udcDocs: async () => new Map(),
				attachFrames: async () => { if (blockFrames) { frameStarted = true; await frames; } return new Set(['projectWidget']); },
			},
			'project/components': { annotate() {} },
			'project/styles': { stylesheetFiles: async () => [] },
			'project/modules': { engineModules: async () => ({ files: [], failed: [] }) },
			'project/apiDocs': { loadApiDocs: async () => ({ api: {} }) },
			'vscode/setup': { resolvePath: async () => undefined, offerSetup() {}, onDidChangeInstall: event },
			'vscode/links': { LinkedFiles: class { handle() { return false; } dispose() {} } },
			'vscode/tables': { UsedTablesStore: class { handle() { return false; } dispose() {} } },
			'vscode/apiTest': { ApiTestSession: class { handle() { return false; } dispose() {} } },
			'vscode/browserPreview': { BrowserPreview: class { update() {} dispose() {} } },
			'vscode/gitBase': { onGitChange: event, blameFeed: () => ({ schedule() {}, dispose() {} }) },
			'vscode/viewSettings': { onBlameToggled: event },
			'vscode/palette': { insertFromPalette: async (_doc: unknown, def: { id: string }) => { inserted.push(def.id); } },
			'vscode/documentEdit': { applyNodeEdit: async (_doc: unknown, msg: ToExtension) => {
				applied.push(msg);
				if (blockEdit) { await paused; }
				document.version++;
				return true;
			} },
		});
		const panel = { webview: {
			asWebviewUri: (uri: string) => uri,
			postMessage: async (msg: ToWebview) => { sent.push(msg); return true; },
			onDidReceiveMessage: (fn: typeof receive) => { receive = fn; return disposable; },
		}, onDidDispose: (fn: () => void) => { dispose = fn; } };
		new ScreenSession(document, panel, 'C:/web', { globalState: {}, workspaceState: {}, tablesFolder: 'storage', broadcast() {} });
		const settle = () => new Promise<void>(resolve => setImmediate(resolve));
		try {
			receive({ type: 'editChoices', version: 1, index: 2, popup: 'p', fields: {} } as ToExtension);
			receive({ type: 'delete', version: 1, index: 2 });
			await settle();
			assert.strictEqual(applied.length, 1, '첫 적용 중에는 두 번째 편집을 시작하지 않음');
			release();
			await settle();
			assert.strictEqual(applied.length, 1, '대기 뒤 버전이 달라진 삭제는 거부');
			assert.ok(sent.some(msg => msg.type === 'popupAck' && msg.ok));
			assert.ok(sent.some(msg => msg.type === 'document' && msg.version === 2));
			const widget = { id: 'projectWidget', ns: 'http://www.inswave.com/websquare', realType: 'udc' };
			receive({ type: 'insertComponent', version: 1, component: widget, position: 'inside' });
			receive({ type: 'insertComponent', version: 2, component: { ...widget, id: 'missingWidget' }, position: 'inside' });
			receive({ type: 'insertComponent', version: 2, component: widget, position: 'inside' });
			await settle();
			assert.deepStrictEqual(inserted, ['projectWidget'], '현재 버전의 등록 UDC만 삽입');
			blockEdit = false;
			blockFrames = true;
			receive({ type: 'delete', version: 2, index: 2 });
			await settle();
			assert.ok(frameStarted);
			document.version++;
			sent.length = 0;
			releaseFrames();
			await settle();
			assert.ok(!sent.some(msg => msg.type === 'document'), '비동기 frame 읽기 중 바뀐 버전은 보내지 않음');
		} finally { release(); releaseFrames(); dispose(); }
	});

	test('부가 리소스(loadApiDocs·engineModules·LinkedFiles.reload)는 ready 후 첫 document 전송 뒤에 호출됨', async () => {
		const document = { version: 1, uri: { fsPath: 'C:/web/main.xml' }, getText: () => '<html xmlns:w2="http://www.inswave.com/websquare"><body><group/></body></html>' };
		const events: string[] = [];
		const disposable = { dispose() {} }, event = () => disposable;
		let receive!: (msg: ToExtension) => void, dispose!: () => void;
		const ScreenSession = await loadSession({
			vscode: {
				Uri: { file: (s: string) => s, joinPath: (...s: string[]) => s.join('/') },
				RelativePattern: class {},
				workspace: { createFileSystemWatcher: () => ({ ...disposable, onDidChange: event, onDidCreate: event, onDidDelete: event }), onDidChangeConfiguration: event, onDidChangeTextDocument: event, onDidSaveTextDocument: event },
				window: { showErrorMessage() {}, showWarningMessage() {} },
			},
			'project/frames': { configUdcs: async () => new Map(), registryUdcs: async () => [], projectUdcList: () => [], udcDocs: async () => new Map(), attachFrames: async () => new Set() },
			'project/components': { annotate() {} },
			'project/styles': { stylesheetFiles: async () => [] },
			'project/modules': { engineModules: async () => { events.push('engineModules'); return { files: [], failed: [] }; } },
			'project/apiDocs': { loadApiDocs: async () => { events.push('loadApiDocs'); return { api: {} }; } },
			'vscode/setup': { resolvePath: async () => undefined, offerSetup() {}, onDidChangeInstall: event },
			'vscode/links': { LinkedFiles: class { handle() { return false; } reload() { events.push('links.reload'); return Promise.resolve(); } dispose() {} } },
			'vscode/tables': { UsedTablesStore: class { handle() { return false; } dispose() {} } },
			'vscode/apiTest': { ApiTestSession: class { handle() { return false; } dispose() {} } },
			'vscode/browserPreview': { BrowserPreview: class { update() {} dispose() {} } },
			'vscode/gitBase': { onGitChange: event, blameFeed: () => ({ schedule() {}, dispose() {} }), stagedText: async () => undefined },
			'vscode/viewSettings': { tabPosition: () => 'top', panelFont: () => 'ui', minimapOn: () => false, animationOn: () => false, blameOn: () => false, jsApiPanelOn: () => true, jsApiPanelFileOn: () => undefined, jsApiFavorites: () => [], jsApiWidth: () => undefined, onBlameToggled: event },
			'vscode/linkTabs': { tabOrder: () => [] },
			'vscode/palette': { paletteFavorites: () => [] },
			'vscode/codeTheme': { codeTheme: () => ({}) },
			'vscode/codeOptions': { codeOptions: () => ({}) },
		});
		const panel = { webview: {
			asWebviewUri: (uri: string) => uri,
			postMessage: async (msg: ToWebview) => { events.push(`post:${msg.type}`); return true; },
			onDidReceiveMessage: (fn: typeof receive) => { receive = fn; return disposable; },
		}, onDidDispose: (fn: () => void) => { dispose = fn; } };
		new ScreenSession(document, panel, 'C:/web', { globalState: {}, workspaceState: {}, tablesFolder: 'storage', broadcast() {} });
		const settle = () => new Promise<void>(resolve => setImmediate(resolve));
		try {
			await settle();
			assert.strictEqual(events.length, 0, '생성 시점에는 부가 리소스를 읽지 않음');
			receive({ type: 'ready' });
			await settle();
			const docIdx = events.indexOf('post:document');
			const linksIdx = events.indexOf('links.reload');
			const apiIdx = events.indexOf('loadApiDocs');
			const modulesIdx = events.indexOf('engineModules');
			assert.ok(docIdx >= 0, '첫 document가 전송되어야 함');
			assert.ok(linksIdx > docIdx, 'LinkedFiles.reload는 첫 document 전송 뒤에 호출됨');
			assert.ok(apiIdx > docIdx, 'loadApiDocs는 첫 document 전송 뒤에 호출됨');
			assert.ok(modulesIdx > docIdx, 'engineModules는 첫 document 전송 뒤에 호출됨');
		} finally { dispose(); }
	});

	test('CSS 파일·화면 참조·공통 CSS 설정 변경을 열린 화면의 styles에 반영함', async () => {
		const fs = await import('node:fs');
		const os = await import('node:os');
		const webRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ws5-css-hot-'));
		const usedCss = path.join(webRoot, 'used.css');
		const otherCss = path.join(webRoot, 'other.css');
		fs.writeFileSync(usedCss, '.a { color: red; }');
		fs.writeFileSync(otherCss, '.x { color: gray; }');
		let xmlText = '<?xml-stylesheet type="text/css" href="/used.css"?><html xmlns:w2="http://www.inswave.com/websquare"><body><group/></body></html>';
		const document = { version: 1, uri: { fsPath: path.join(webRoot, 'main.xml') }, getText: () => xmlText };
		const sent: ToWebview[] = [];
		const disposable = { dispose() {} }, event = () => disposable;
		let onWatcherChange!: (uri: { fsPath: string }) => void;
		let onSave!: (doc: { uri: { fsPath: string } }) => void;
		let onDocChange!: (e: { document: unknown }) => void;
		let onConfigChange!: (e: { affectsConfiguration(key: string): boolean }) => void;
		let designImports: string[] | undefined;
		let dispose!: () => void;
		let styleLoadCalls = 0;
		const ScreenSession = await loadSession({
			vscode: {
				Uri: { file: (s: string) => ({ fsPath: s, toString: () => s }), joinPath: (...s: string[]) => s.join('/') },
				RelativePattern: class {},
				workspace: {
					createFileSystemWatcher: () => ({
						...disposable,
						onDidChange: (fn: typeof onWatcherChange) => { onWatcherChange = fn; return disposable; },
						onDidCreate: event,
						onDidDelete: event,
					}),
					onDidChangeConfiguration: (fn: typeof onConfigChange) => { onConfigChange = fn; return disposable; },
					getConfiguration: () => ({ get: (key: string) => key === 'designEarlyImportList' ? designImports : undefined }),
					onDidChangeTextDocument: (fn: typeof onDocChange) => { onDocChange = fn; return disposable; },
					onDidSaveTextDocument: (fn: typeof onSave) => { onSave = fn; return disposable; },
				},
				window: { showErrorMessage() {}, showWarningMessage() {} },
			},
			'project/frames': { configUdcs: async () => new Map(), registryUdcs: async () => [], projectUdcList: () => [], udcDocs: async () => new Map(), attachFrames: async () => new Set() },
			'project/components': { annotate() {} },
			'project/styles': {
				stylesheetFiles: async (_root: string, _screen: string, text: string, _engine?: string, _skin?: string, setting?: string[]) => {
					styleLoadCalls++;
					const hrefs = new Set(setting);
					hrefs.add('/used.css');
					if (text.includes('other.css')) { hrefs.add('/other.css'); }
					return Array.from(hrefs, href => ({ file: path.join(webRoot, href), root: webRoot }));
				},
				scopeCss: (css: string) => css,
			},
			'vscode/codeOptions': { affectsCodeOptions: () => false },
			'project/modules': { engineModules: async () => ({ files: [], failed: [] }) },
			'project/apiDocs': { loadApiDocs: async () => ({ api: {} }) },
			'vscode/setup': { resolvePath: async () => undefined, offerSetup() {}, onDidChangeInstall: event },
			'vscode/links': { LinkedFiles: class { handle() { return false; } dispose() {} } },
			'vscode/tables': { UsedTablesStore: class { handle() { return false; } dispose() {} } },
			'vscode/apiTest': { ApiTestSession: class { handle() { return false; } dispose() {} } },
			'vscode/browserPreview': { BrowserPreview: class { update() {} dispose() {} } },
			'vscode/gitBase': { onGitChange: event, blameFeed: () => ({ schedule() {}, dispose() {} }) },
			'vscode/viewSettings': { onBlameToggled: event },
		});
		const panel = { webview: {
			asWebviewUri: (uri: { fsPath: string }) => uri.fsPath,
			postMessage: async (msg: ToWebview) => { sent.push(msg); return true; },
			onDidReceiveMessage: event,
		}, onDidDispose: (fn: () => void) => { dispose = fn; } };
		new ScreenSession(document, panel, webRoot, { globalState: {}, workspaceState: {}, tablesFolder: 'storage', broadcast() {} });
		const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
		const waitUntil = async (pred: () => boolean, timeout = 1500) => {
			const end = Date.now() + timeout;
			while (!pred() && Date.now() < end) { await wait(15); }
		};
		try {
			// 초기 로드 완료 대기
			await waitUntil(() => styleLoadCalls >= 1);
			await wait(20);
			assert.strictEqual(styleLoadCalls, 1);

			// 무관한 CSS 변경은 다시 읽지 않음
			onWatcherChange({ fsPath: otherCss });
			await wait(180); // styles 디바운스(120ms) 초과 대기
			assert.strictEqual(styleLoadCalls, 1, '참조하지 않는 CSS 변경은 무시');

			// 참조 중인 CSS 수정 + 저장 시 즉시 새 styles 전송
			fs.writeFileSync(usedCss, '.a { color: blue; }');
			onSave({ uri: { fsPath: usedCss } });
			await waitUntil(() => sent.some(m => m.type === 'styles'));
			const latest = sent.filter(m => m.type === 'styles').at(-1);
			assert.deepStrictEqual(latest && latest.type === 'styles' ? { css: [...latest.css], error: latest.error } : latest,
				{ css: ['.a { color: blue; }'], error: undefined }, '수정된 CSS가 즉시 전송됨');

			// 화면 XML의 <?xml-stylesheet?> 변경 시에도 styles 재로드
			sent.length = 0;
			xmlText = '<?xml-stylesheet type="text/css" href="/used.css"?><?xml-stylesheet type="text/css" href="/other.css"?><html xmlns:w2="http://www.inswave.com/websquare"><body><group/></body></html>';
			document.version++;
			onDocChange({ document });
			await waitUntil(() => sent.some(m => m.type === 'styles'));
			const added = sent.filter(m => m.type === 'styles').at(-1);
			assert.deepStrictEqual(added && added.type === 'styles' ? [...added.css] : added,
				['.a { color: blue; }', '.x { color: gray; }'], 'xml-stylesheet 추가 시 새 CSS 반영');

			for (const [setting, expected] of [
				[['/other.css'], ['.x { color: gray; }', '.a { color: blue; }']],
				[[], ['.a { color: blue; }', '.x { color: gray; }']],
			]) {
				sent.length = 0;
				designImports = setting;
				onConfigChange({ affectsConfiguration: key => key === 'for-websquare5.designEarlyImportList' });
				await waitUntil(() => sent.some(m => m.type === 'styles'));
				const changed = sent.filter(m => m.type === 'styles').at(-1);
				assert.deepStrictEqual(changed?.type === 'styles' ? [...changed.css] : undefined, expected);
			}
		} finally {
			dispose();
			fs.rmSync(webRoot, { recursive: true, force: true });
		}
	});
});
