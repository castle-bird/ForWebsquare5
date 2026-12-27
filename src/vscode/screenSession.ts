// 디자이너 화면 하나(웹뷰 패널 하나)의 수명: 리소스 읽기·문서 보내기·Git 기준·편집 대기열·웹뷰 메시지 처리
import * as path from 'node:path';
import * as vscode from 'vscode';
import { localName, nodeAt, parseXml, WEBSQUARE_NS } from '../core/xmlModel';
import { editableScript } from '../core/edit';
import { errorMessage } from '../core/errors';
import { stylesheetHrefs } from '../core/style';
import type { NodeEdit } from '../core/nodeEdit';
import type { CodeTarget, ProjectUdc, SettingsMenuItem, ToExtension, ToWebview } from '../core/protocol';
import { ENGINE_PAGE, splitContext } from '../core/webPath';
import { GENERATED_DIRS, contextPathsOf, fromWebPath, serial } from '../project/paths';
import { configUdcs, declaredUdcs, resolveSrc, type UdcFiles } from '../project/frames';
import { loadApiDocs } from '../project/apiDocs';
import type { ComponentDef } from '../project/components';
import { warmWpack } from '../project/wpack';
import { BrowserPreview } from './browserPreview';
import { openCss } from './css';
import { onDidChangeInstall, resolvePath, type SetupKey } from './setup';
import { applyCodeEdit, applyNodeEdit, formatCode } from './documentEdit';
import { LinkedFiles, type LinkMessage } from './links';
import { UsedTablesStore, type TablesMessage } from './tables';
import { ApiTestSession, type ApiTestMessage } from './apiTest';
import { saveTabOrder, tabOrder } from './linkTabs';
import { blameOn, jsApiFavorites, jsApiPanelFileOn, jsApiPanelOn, jsApiWidth, minimapOn, onBlameToggled, panelFont, reorderJsApiFavorites, saveBlame, saveJsApiFavorite, saveJsApiPanel, saveJsApiPanelFile, saveJsApiWidth, saveMinimap, savePanelFont, saveAnimation, saveTabPosition, animationOn, tabPosition } from './viewSettings';
import { linkIdOf } from '../core/links';
import { findPaletteDef, PROJECT_UDC } from '../core/palette';
import { codeTheme, saveCustomizations } from './codeTheme';
import { affectsCodeOptions, codeOptions } from './codeOptions';
import { blameFeed, blameText, onGitChange, stagedText } from './gitBase';
import { lineOfOffset, sliceBlame } from '../core/blame';
import { insertFromPalette, paletteFavorites, savePaletteFavorite, reorderPaletteFavorites } from './palette';
import { openAction } from './actionMapping';
import { affectsContextPaths, documentMessage, loadDefinitions, loadImages, loadStyles, loadModules } from './resources';

export const VIEW_TYPE = 'for-websquare5.designer';

/** 톱니바퀴 메뉴 → VS Code 명령. 웹뷰는 이 목록에 있는 것만 부른다 */
const SETTINGS_MENU: Record<SettingsMenuItem, [string, ...unknown[]]> = {
	codeTheme: ['for-websquare5.codeTheme'],
	importCodeTheme: ['for-websquare5.importCodeTheme'],
	themeColors: ['workbench.action.openSettingsJson', { revealSetting: { key: 'for-websquare5.codeThemeCustomizations', edit: true } }],
	sqlDialect: ['workbench.action.openSettings', '@id:for-websquare5.sqlDialect'],
	setup: ['for-websquare5.setup'],
	settings: ['workbench.action.openSettings', '@ext:castle-bird.for-websquare5'],
};

/** 웹 루트 바로 아래의 생성 폴더는 공통 JS·CSS 다시 읽기에서 제외 */
const NOT_MODULE_DIR = new RegExp(`^[\\\\/]?(?:${GENERATED_DIRS}|_wpack(?:babel)?_?)[\\\\/]`, 'i');
const normPath = (p: string) => (path.sep === '\\' ? path.resolve(p).toLowerCase() : path.resolve(p));

type Message<K extends ToExtension['type']> = Extract<ToExtension, { type: K }>;
/** 연결 탭·ERD 저장소가 직접 받는 메시지를 뺀 모든 메시지에 처리기가 있어야 한다(새 메시지를 추가하면 여기서 컴파일 오류) */
type Handlers = { [K in Exclude<ToExtension['type'], LinkMessage['type'] | TablesMessage['type'] | ApiTestMessage['type']>]: (msg: Message<K>) => void };
type PopupEdit = Message<'editDataFields' | 'addSubmission' | 'editSubmission' | 'editChoices' | 'editGridCells' | 'createGrid'>;

/** 확장 전체가 공유하는 저장소와 다른 화면에 알리기 */
export interface SessionHost {
	globalState: vscode.Memento;
	workspaceState: vscode.Memento;
	/** ERD 사용 테이블 기본 저장 폴더(확장 전용, 이 PC) */
	tablesFolder: vscode.Uri;
	/** 모든 화면 공통 설정(탭 순서·위치 등)을 이 화면 말고 다른 화면에 */
	broadcast(msg: ToWebview): void;
}

export class ScreenSession {
	/** 닫힌 뒤 늦게 끝난 작업(문서 전송·Git 기준 등)이 보내도 오류 없이 버린다 */
	private disposed = false;
	/** 마지막으로 다 읽은 정의(아직이면 undefined). 문서는 이것으로 보내고, 첫 정의를 기다리다 먼저 보냈으면(earlySent) 빈 목록으로 보낸다 */
	private defsNow: ComponentDef[] | undefined;
	private earlySent = false;
	private definitions: ReturnType<typeof loadDefinitions>;
	private api?: ReturnType<ScreenSession['loadApi']>;
	private styles: ReturnType<typeof loadStyles>;
	/** 현재 화면에 적용된 CSS 파일 경로(정규화). 감시 이벤트에서 이 화면과 무관한 CSS 변경을 거른다 */
	private styleFiles = new Set<string>();
	private stylesLoaded = false;
	private stylesLatest = 0;
	/** 화면 XML의 <?xml-stylesheet?> 목록 시그니처: 바뀔 때만 CSS 목록을 다시 읽는다 */
	private styleHrefs: string;
	private modules?: ReturnType<typeof loadModules>;
	private secondaryStarted = false;
	private udcs: Promise<UdcFiles>;
	private paletteUdcs?: { version: number; names: string[]; project?: ProjectUdc[] };
	/** 문서 보내기는 wframe 화면 읽기 등으로 걸리는 시간이 다르다: 늦게 끝난 옛 요청이 새 문서를 덮지 않게 마지막 요청만 보낸다 */
	private latest = 0;
	/** 변경 표시 기준(Git 스테이지 내용): Source는 화면 XML 전체, Script는 그 안의 Script 본문. 바뀐 것만 보낸다 */
	private bases: { source?: string; script?: string } = {};
	/**
	 * 편집기 변경분은 문서마다 받은 순서대로 하나씩: 버전 확인과 적용 사이에 다른 편집이 끼지 않게.
	 * 화면 XML(Source·Script)과 연결 파일은 따로 줄 세운다(느린 Java 포맷이 화면 편집을 막지 않게)
	 */
	private readonly codeQueues = new Map<string, Promise<unknown>>();
	private readonly timers: { document?: NodeJS.Timeout; git?: NodeJS.Timeout; modules?: NodeJS.Timeout; styles?: NodeJS.Timeout; early?: NodeJS.Timeout } = {};
	private readonly browserPreview: BrowserPreview;
	private readonly links: LinkedFiles;
	private readonly usedTables: UsedTablesStore;
	private readonly apiTest: ApiTestSession;
	private readonly xmlBlame: ReturnType<typeof blameFeed>;
	private readonly subs: vscode.Disposable[];

	constructor(private readonly document: vscode.TextDocument, private readonly panel: vscode.WebviewPanel,
		private readonly webRoot: string, private readonly host: SessionHost, private readonly engineRoot?: string) {
		this.browserPreview = new BrowserPreview(document, panel.webview, webRoot, on => void this.post({ type: 'browserPreview', on }), this.engineRoot);
		this.definitions = this.trackDefinitions();
		this.styleHrefs = stylesheetHrefs(document.getText()).join('\n');
		this.styles = this.loadCurrentStyles();
		const loadUdcs = () => configUdcs(webRoot).catch(() => new Map<string, string | undefined>());
		this.udcs = loadUdcs();
		this.links = new LinkedFiles(document, this.post);
		this.usedTables = new UsedTablesStore(document.uri, host.workspaceState, vscode.Uri.joinPath(host.tablesFolder, 'used-tables'), this.post);
		this.apiTest = new ApiTestSession(document.uri.fsPath, this.post, file => void vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false }));
		this.xmlBlame = blameFeed(() => this.sendBlame());
		// 공통 JS(config.xml engine module)·프로젝트 CSS·config.xml이 바뀌면 다시 읽어 캔버스·미리보기·자동완성에 즉시 반영한다
		const resourceWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(webRoot), '{**/*.js,**/*.css,websquare/config.xml}'));
		const reloadModules = () => {
			if (!this.modules && !this.secondaryStarted) {
				return;
			}
			clearTimeout(this.timers.modules);
			this.timers.modules = setTimeout(() => {
				this.modules = loadModules(webRoot);
				void this.modules.then(this.post);
			}, 300);
		};
		const onResourceChange = (uri: vscode.Uri, styleDelay = 120) => {
			const rel = path.relative(webRoot, uri.fsPath);
			if (rel.startsWith('..') || path.isAbsolute(rel) || NOT_MODULE_DIR.test(rel)) {
				return;
			}
			const isConfig = rel.replaceAll('\\', '/').toLowerCase() === 'websquare/config.xml';
			const isCss = /\.css$/i.test(uri.fsPath);
			const isJs = /\.js$/i.test(uri.fsPath);
			if (isConfig || (isCss && (!this.stylesLoaded || this.styleFiles.has(normPath(uri.fsPath))))) {
				this.scheduleStylesReload(styleDelay);
			}
			if (isConfig || isJs) {
				reloadModules();
			}
			if (isConfig) {
				this.udcs = loadUdcs();
				void this.sendDocument();
			}
		};
		resourceWatcher.onDidChange(uri => onResourceChange(uri));
		resourceWatcher.onDidCreate(uri => onResourceChange(uri));
		resourceWatcher.onDidDelete(uri => onResourceChange(uri));
		this.subs = [
			resourceWatcher,
			vscode.workspace.onDidSaveTextDocument(saved => {
				if (saved !== document && saved.uri.fsPath) {
					onResourceChange(saved.uri, 50);
				}
			}),
			vscode.workspace.onDidChangeConfiguration(e => {
				const changed = (key: SetupKey) => e.affectsConfiguration(`for-websquare5.${key}`, document.uri);
				if (affectsCodeOptions(e)) {
					void this.post({ type: 'codeOptions', ...codeOptions() });
				}
				const eclipse = changed('eclipseInstallPath');
				if (eclipse || changed('componentDefinitionFile')) {
					this.reloadDefinitions();
				}
				if (eclipse || changed('apiDocumentationPath')) {
					this.reloadApi();
				}
				// 컨텍스트 경로가 바뀌면 웹 경로로 찾는 CSS·공통 JS·프레임·이미지를 다시 읽는다
				if (affectsContextPaths(e, document.uri)) {
					this.reloadStyles();
					this.udcs = loadUdcs();
					if (this.modules) {
						this.modules = loadModules(webRoot);
						void this.modules.then(this.post);
					}
					void this.sendDocument();
				} else if (e.affectsConfiguration('for-websquare5.skinPath', document.uri)
					|| e.affectsConfiguration('for-websquare5.designEarlyImportList', document.uri)) {
					this.reloadStyles();
				}
			}),
			// 설정 없이 설치 폴더를 자동으로 찾았거나 기억한 위치가 바뀌면: 정의·API를 다시 읽고 변환기를 미리 띄운다
			onDidChangeInstall(() => {
				this.reloadDefinitions();
				this.reloadApi();
				this.warmWpack();
			}),
			// Git 상태는 저장할 때마다도 바뀌어 자주 불린다 → 모아서
			onGitChange(() => {
				clearTimeout(this.timers.git);
				this.timers.git = setTimeout(() => void this.sendBases().then(() => this.links.sendBases()), 500);
				// 커밋·체크아웃하면 blame도 바뀐다
				this.xmlBlame.schedule();
				this.links.scheduleBlame();
			}),
			vscode.workspace.onDidChangeTextDocument(e => {
				if (e.document === document) {
					clearTimeout(this.timers.document);
					this.timers.document = setTimeout(() => void this.sendDocument(), 300);
					const nextHrefs = stylesheetHrefs(document.getText()).join('\n');
					if (nextHrefs !== this.styleHrefs) {
						this.styleHrefs = nextHrefs;
						this.scheduleStylesReload(300);
					}
					this.xmlBlame.schedule();
				}
			}),
			onBlameToggled(on => { if (on) { this.xmlBlame.schedule(0); this.links.scheduleBlame(0); } }),
			panel.webview.onDidReceiveMessage((msg: ToExtension) => this.receive(msg)),
		];
		panel.onDidDispose(() => this.dispose());
	}

	private readonly post = async (msg: ToWebview) => {
		try {
			return !this.disposed && await this.panel.webview.postMessage(msg);
		} catch {
			return false;
		}
	};

	private readonly toast = (message: string) => void this.post({ type: 'toast', message });

	/** 저장하자마자 변환되게 wpack 상주 변환을 미리 띄운다 */
	warmWpack(): void {
		void resolvePath('wpackExecutable', this.document.uri, this.webRoot).then(warmWpack).catch(() => undefined);
	}

	private trackDefinitions() {
		const loading = loadDefinitions(this.document.uri, this.webRoot);
		void loading.then(d => { if (this.definitions === loading) { this.defsNow = d.defs; } });
		return loading;
	}

	private loadApi() {
		return resolvePath('apiDocumentationPath', this.document.uri, this.webRoot).then(loadApiDocs);
	}

	private ensureApi() {
		return (this.api ??= this.loadApi());
	}

	private ensureModules() {
		return (this.modules ??= loadModules(this.webRoot));
	}

	private loadCurrentStyles() {
		const request = this.stylesLatest;
		return loadStyles(this.document, this.panel.webview, this.webRoot, this.engineRoot, files => {
			if (this.disposed || request !== this.stylesLatest) { return; }
			this.styleFiles = new Set(files.map(normPath));
			this.stylesLoaded = true;
		});
	}

	private reloadStyles() {
		const request = ++this.stylesLatest;
		const loading = this.loadCurrentStyles();
		this.styles = loading;
		void loading.then(msg => {
			if (!this.disposed && request === this.stylesLatest) {
				void this.post(msg);
			}
		});
	}

	private scheduleStylesReload(ms = 120) {
		clearTimeout(this.timers.styles);
		this.timers.styles = setTimeout(() => this.reloadStyles(), ms);
	}

	private reloadDefinitions() {
		this.definitions = this.trackDefinitions();
		void this.definitions.then(d => this.disposed ? undefined : this.post({ type: 'definitions', ...d })).then(() => this.disposed ? undefined : this.sendDocument());
	}

	private reloadApi() {
		this.api = this.loadApi();
		void this.api.then(result => this.disposed ? undefined : this.post({ type: 'scriptApi', ...result }));
	}

	private async sendDocument() {
		if (this.disposed) { return; }
		const request = ++this.latest;
		const defs = this.defsNow ?? (this.earlySent ? [] : (await this.definitions).defs);
		if (this.disposed) { return; }
		const msg = await documentMessage(this.document, this.panel.webview, this.webRoot, defs, await this.udcs);
		if (!this.disposed && request === this.latest && msg.version === this.document.version) {
			this.paletteUdcs = msg.udcs?.length || msg.projectUdcs?.length ? { version: msg.version, names: msg.udcs ?? [], project: msg.projectUdcs } : undefined;
			await this.post(msg);
		}
	}

	/** 편집 직후: 디바운스 없이 바로 최신 문서를 보낸다 */
	private refresh() {
		clearTimeout(this.timers.document);
		return this.sendDocument();
	}

	private async sendBases() {
		const staged = await stagedText(this.document.uri);
		let script: string | undefined;
		try {
			script = staged === undefined ? undefined : editableScript(staged)?.text;
		} catch {
		}
		const next = { source: staged, script };
		for (const target of ['source', 'script'] as const) {
			if (next[target] !== this.bases[target]) {
				await this.post({ type: 'gitBase', target, text: next[target] });
			}
		}
		this.bases = next;
	}

	/** Git blame(켰을 때만): Source는 화면 XML 전체, Script는 그 안 Script 본문 줄만. 그 사이 문서가 바뀌었으면 보내지 않는다(다음 차례에) */
	private async sendBlame() {
		if (!blameOn()) { return; }
		const document = this.document, version = document.version, text = document.getText();
		const data = await blameText(document.uri, text);
		if (document.version !== version) { return; }
		let script: typeof data;
		try {
			const body = data && editableScript(text);
			script = body ? sliceBlame(data, lineOfOffset(text, body.start), lineOfOffset(body.text, body.text.length) + 1) : undefined;
		} catch {
		}
		await this.post({ type: 'blame', target: 'source', version, data });
		await this.post({ type: 'blame', target: 'script', version, data: script });
	}

	private queue(target: CodeTarget, job: () => Promise<void>) {
		return serial(this.codeQueues, linkIdOf(target) === undefined ? 'xml' : target, job);
	}

	private receive(msg: ToExtension) {
		if (this.usedTables.handle(msg) || this.links.handle(msg) || this.apiTest.handle(msg)) {
			return;
		}
		(this.handlers[msg.type] as (msg: ToExtension) => void)(msg);
	}

	/** 공통 설정 저장 후 다른 화면에도 같은 상태를 알린다 */
	private share(save: () => unknown, msg: ToWebview) {
		void save();
		this.host.broadcast(msg);
	}

	/** 웹뷰가 옛 버전을 보고 보낸 편집은 버린다. 어느 쪽이든 최신 문서를 디바운스 없이 바로 다시 보낸다 */
	private nodeEdit(msg: NodeEdit) {
		void this.queue('source', async () => {
			if (msg.version === this.document.version) { await applyNodeEdit(this.document, msg, this.toast); }
			await this.refresh();
		}).catch(e => vscode.window.showErrorMessage(`변경 실패: ${errorMessage(e)}`));
	}

	/** 팝업 편집: 실제 적용 결과를 그 팝업(popup 키)에 알린다 */
	private popupEdit(msg: PopupEdit) {
		void this.queue('source', async () => {
			const ok = msg.version === this.document.version && await applyNodeEdit(this.document, msg, this.toast);
			await this.post({ type: 'popupAck', popup: msg.popup, ok, ...!ok && { error: '문서가 바뀌었습니다. 팝업을 다시 열어 주세요.' } });
			await this.refresh();
		}).catch(e => { void this.post({ type: 'popupAck', popup: msg.popup, ok: false, error: errorMessage(e) }); });
	}

	private ready() {
		const post = this.post;
		clearTimeout(this.timers.early);
		this.secondaryStarted = false;
		void post({ type: 'tabOrder', order: tabOrder() ?? [] });
		void post({ type: 'tabPosition', position: tabPosition() });
		void post({ type: 'panelFont', font: panelFont() });
		void post({ type: 'minimap', on: minimapOn() });
		void post({ type: 'animation', on: animationOn() });
		void post({ type: 'codeBlame', on: blameOn() });
		void post({ type: 'jsApiPanel', on: jsApiPanelOn() });
		void post({ type: 'jsApiPanelFile', on: jsApiPanelFileOn(this.document.uri.fsPath) });
		void post({ type: 'jsApiFavorites', keys: jsApiFavorites() });
		void post({ type: 'jsApiWidth', width: jsApiWidth() });
		void post({ type: 'paletteFavorites', keys: paletteFavorites(this.host.globalState) });
		void post({ type: 'codeTheme', ...codeTheme() });
		void post({ type: 'codeOptions', ...codeOptions() });
		this.bases = {};
		const startSecondary = () => {
			if (this.secondaryStarted || this.disposed) { return; }
			this.secondaryStarted = true;
			void this.sendBases();
			void this.links.reload(undefined, true);
			this.xmlBlame.schedule(0);
			void this.ensureApi().then(result => post({ type: 'scriptApi', ...result }));
			void this.ensureModules().then(post);
		};
		// 정의가 늦으면(설치 폴더 자동 탐색·디스크가 바쁠 때) 기다리지 않고 문서부터 보여 준다. 정의가 오면 아래에서 다시 보낸다
		this.timers.early = setTimeout(() => {
			const styles = this.styles;
			void styles.then(async s => {
				if (this.defsNow || this.disposed) { return; }
				this.earlySent = true;
				if (this.styles === styles) { void post(s); }
				void post({ type: 'definitions', defs: [], error: 'WebSquare5 컴포넌트 정의를 불러오는 중입니다…' });
				await this.sendDocument();
				startSecondary();
			});
		}, 1000);
		const styles = this.styles;
		void Promise.all([this.definitions, styles]).then(async ([d, s]) => {
			clearTimeout(this.timers.early);
			this.timers.early = undefined;
			if (this.disposed) { return; }
			void post({ type: 'definitions', ...d });
			if (this.styles === styles) { void post(s); }
			await this.sendDocument();
			startSecondary();
		});
	}

	private readonly handlers: Handlers = {
		ready: () => this.ready(),
		setCode: msg => {
			const { target } = msg, linkId = linkIdOf(target), document = this.document;
			const ack = (ok: boolean, version = document.version) => this.post({ type: 'codeAck', target, ok, version });
			void this.queue(target, async () => {
				if (linkId !== undefined) {
					const result = await this.links.edit(linkId, msg.version, msg.changes);
					await ack(result.ok, result.version);
				} else {
					await ack(msg.version === document.version && await applyCodeEdit(document, target, msg.changes));
				}
			}).catch(e => {
				void ack(false, linkId !== undefined ? msg.version : document.version);
				void vscode.window.showErrorMessage(`변경 실패: ${errorMessage(e)}`);
			});
		},
		format: msg => {
			// 포맷은 언어 서버·확장 활성화 대기로 수 초~수십 초 걸릴 수 있어 편집 대기열 밖에서 실행하고, 끝난 뒤 버전이 바뀌었으면 결과를 버린다
			void (async () => {
				const linkId = linkIdOf(msg.target);
				let text: string | undefined;
				if (linkId !== undefined) {
					text = await (msg.imports ? this.links.addImports(linkId, msg.version) : this.links.format(linkId, msg.version, msg.range));
				} else if (msg.version === this.document.version && !msg.imports) {
					const formatted = await formatCode(this.document, msg.target);
					if (this.document.version === msg.version) { text = formatted; }
				}
				await this.post({ type: 'formatted', target: msg.target, id: msg.id, text });
			})().catch(e => {
				void this.post({ type: 'formatted', target: msg.target, id: msg.id });
				if (msg.imports) { return; }
				const reason = errorMessage(e).split('\n')[0];
				void vscode.window.showErrorMessage(`포맷 실패: ${reason}`);
			});
		},
		// 순서 변경은 정의가 필요 없다. 추가·해제는 이 화면 정의에 있는 컴포넌트만
		reorderPaletteFavorites: msg => this.savePalette(Array.isArray(msg.keys) && msg.keys.every(key => typeof key === 'string')
			? reorderPaletteFavorites(this.host.globalState, msg.keys) : Promise.resolve()),
		setPaletteFavorite: msg => this.savePalette(this.definitions.then(({ defs }) => {
			const def = findPaletteDef(defs, msg.component, this.paletteUdcs?.names, this.paletteUdcs?.project);
			return def && typeof msg.favorite === 'boolean' ? savePaletteFavorite(this.host.globalState, def, msg.favorite) : undefined;
		})),
		insertComponent: msg => {
			void this.queue('source', async () => {
				const { defs } = await this.definitions;
				const udcs = this.paletteUdcs?.version === msg.version ? this.paletteUdcs : undefined;
				const def = findPaletteDef(defs, msg.component, udcs?.names, udcs?.project);
				if (def && msg.version === this.document.version) {
					const require = def.category === PROJECT_UDC ? udcs?.project?.find(p => p.name === def.id)?.require : undefined;
					const id = await insertFromPalette(this.document, def, msg.index, this.webRoot, msg.position, msg.version, require);
					if (id) { await this.post({ type: 'select', id }); }
				} else {
					void vscode.window.showWarningMessage(def ? '문서가 바뀌었습니다. 다시 넣어 주세요.' : '팔레트 컴포넌트 정의를 찾지 못했습니다.');
				}
				await this.refresh();
			}).catch(e => { void vscode.window.showErrorMessage(`컴포넌트 넣기 실패: ${errorMessage(e)}`); });
		},
		saveThemeCustomizations: msg => {
			void saveCustomizations(msg.common, msg.own).catch(e => vscode.window.showErrorMessage(`테마 색 저장 실패: ${errorMessage(e)}`));
		},
		settingsMenu: msg => {
			const command = SETTINGS_MENU[msg.item];
			if (command) { void vscode.commands.executeCommand(...command); }
		},
		warn: msg => { void vscode.window.showWarningMessage(msg.message); },
		openCss: msg => {
			void this.styles.then(s => openCss(s.rules ?? [], msg.rules)).catch(e => vscode.window.showErrorMessage(`CSS 이동 실패: ${errorMessage(e)}`));
		},
		findImages: () => {
			void loadImages(this.webRoot, this.panel.webview).catch((): ToWebview => ({ type: 'images', items: [] })).then(this.post);
		},
		openInBrowser: msg => {
			void this.browserPreview.open(msg).catch(e => vscode.window.showErrorMessage(`브라우저로 열기 실패: ${errorMessage(e)}`));
		},
		updateBrowserPreview: msg => this.browserPreview.update(msg),
		openFrame: msg => void this.udcs.then(udcs => openFrame(this.document, msg.index, this.webRoot, udcs)),
		openAction: msg => {
			// 컨텍스트 경로가 붙은 주소(/myapp/user/list.do)는 떼고 Controller 매핑과 맞춘다
			const action = splitContext(msg.action.trim(), contextPathsOf(this.webRoot)).path;
			void openAction(this.document, action, (uri, range) => this.links.reveal(uri, range), this.toast)
				.catch(e => vscode.window.showErrorMessage(`Controller 열기 실패: ${errorMessage(e)}`));
		},
		// Script 정의로 이동(공통 JS): config.xml에서 읽은 공통 JS 목록에 있는 경로만 연다
		openModule: msg => {
			void this.ensureModules().then(async ({ files }) => {
				if (!files.some(f => f.path === msg.path)) { return; }
				const range = new vscode.Range(msg.line, msg.ch, msg.endLine, msg.endCh);
				await vscode.window.showTextDocument(vscode.Uri.file(fromWebPath(this.webRoot, msg.path, ENGINE_PAGE)), { selection: range });
			}).catch(e => vscode.window.showErrorMessage(`공통 JS 열기 실패: ${errorMessage(e)}`));
		},
		setTabOrder: msg => this.share(() => saveTabOrder(msg.order), { type: 'tabOrder', order: msg.order }),
		setTabPosition: msg => this.share(() => saveTabPosition(msg.position), { type: 'tabPosition', position: msg.position }),
		setCodeBlame: msg => this.share(() => saveBlame(msg.on), { type: 'codeBlame', on: msg.on }),
		setPanelFont: msg => {
			if (msg.font === 'ui' || msg.font === 'editor') { this.share(() => savePanelFont(msg.font), { type: 'panelFont', font: msg.font }); }
		},
		setMinimap: msg => this.share(() => saveMinimap(msg.on), { type: 'minimap', on: msg.on }),
		setAnimation: msg => this.share(() => saveAnimation(msg.on), { type: 'animation', on: msg.on }),
		setJsApiPanel: msg => this.share(() => saveJsApiPanel(msg.on), { type: 'jsApiPanel', on: msg.on }),
		setJsApiFavorite: msg => {
			if (typeof msg.key === 'string' && typeof msg.favorite === 'boolean') { this.saveJsApiFavorites(saveJsApiFavorite(msg.key, msg.favorite)); }
		},
		reorderJsApiFavorites: msg => {
			if (Array.isArray(msg.keys) && msg.keys.every(key => typeof key === 'string')) { this.saveJsApiFavorites(reorderJsApiFavorites(msg.keys)); }
		},
		setJsApiWidth: msg => {
			if (Number.isFinite(msg.width) && msg.width > 0) { this.share(() => saveJsApiWidth(Math.round(msg.width)), { type: 'jsApiWidth', width: Math.round(msg.width) }); }
		},
		setJsApiPanelFile: msg => void saveJsApiPanelFile(this.document.uri.fsPath, typeof msg.on === 'boolean' ? msg.on : undefined),
		navigate: msg => void vscode.commands.executeCommand(msg.back ? 'workbench.action.navigateBack' : 'workbench.action.navigateForward'),
		editDataFields: msg => this.popupEdit(msg),
		addSubmission: msg => this.popupEdit(msg),
		editSubmission: msg => this.popupEdit(msg),
		editChoices: msg => this.popupEdit(msg),
		editGridCells: msg => this.popupEdit(msg),
		createGrid: msg => this.popupEdit(msg),
		setAttr: msg => this.nodeEdit(msg),
		setText: msg => this.nodeEdit(msg),
		paste: msg => this.nodeEdit(msg),
		wrap: msg => this.nodeEdit(msg),
		delete: msg => this.nodeEdit(msg),
		mergeCells: msg => this.nodeEdit(msg),
		unmergeCells: msg => this.nodeEdit(msg),
		gridColumns: msg => this.nodeEdit(msg),
		move: msg => this.nodeEdit(msg),
		addData: msg => this.nodeEdit(msg),
		editHistory: msg => this.nodeEdit(msg),
		bindGrid: msg => this.nodeEdit(msg),
		addGridPart: msg => this.nodeEdit(msg),
	};

	/** JS API 즐겨찾기 저장 후 다른 화면에 알린다. 실패하면 이 화면을 저장된 상태로 되돌린다 */
	private saveJsApiFavorites(save: Promise<unknown>) {
		void save.then(() => this.host.broadcast({ type: 'jsApiFavorites', keys: jsApiFavorites() }), e => {
			void this.post({ type: 'jsApiFavorites', keys: jsApiFavorites() });
			void vscode.window.showErrorMessage(`즐겨찾기 저장 실패: ${errorMessage(e)}`);
		});
	}

	private savePalette(save: Promise<unknown>) {
		void save.then(async () => {
			const state: ToWebview = { type: 'paletteFavorites', keys: paletteFavorites(this.host.globalState) };
			await this.post(state);
			this.host.broadcast(state);
		}).catch(e => {
			void this.post({ type: 'paletteFavorites', keys: paletteFavorites(this.host.globalState) });
			void vscode.window.showErrorMessage(`즐겨찾기 저장 실패: ${errorMessage(e)}`);
		});
	}

	private dispose() {
		this.disposed = true;
		clearTimeout(this.timers.document);
		clearTimeout(this.timers.git);
		clearTimeout(this.timers.modules);
		clearTimeout(this.timers.styles);
		clearTimeout(this.timers.early);
		this.xmlBlame.dispose();
		this.browserPreview.dispose();
		this.subs.forEach(s => s.dispose());
		void this.links.dispose();
		this.usedTables.dispose();
		this.apiTest.dispose();
	}
}

/** wframe·content는 src, UDC는 선언(config.xml + 화면 head require)의 참조 파일을 디자이너로 연다 */
export async function openFrame(document: vscode.TextDocument, index: number, webRoot?: string, configUdcs: UdcFiles = new Map()): Promise<void> {
	const root = parseXml(document.getText());
	const node = root && nodeAt(root, index);
	const name = node ? localName(node.tag) : '';
	const udcs = node?.ns === WEBSQUARE_NS ? await declaredUdcs(root!, document.uri.fsPath, webRoot, configUdcs) : undefined;
	const src = node?.attrs.src;
	const target = udcs?.has(name) ? udcs.get(name) : src && await resolveSrc(src, document.uri.fsPath, webRoot);
	if (target) {
		await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(target), VIEW_TYPE, { preview: false });
	} else {
		void vscode.window.showWarningMessage(udcs?.has(name) ? `UDC 파일을 찾지 못했습니다: ${name}` : src ? `연결 화면을 찾지 못했습니다: ${src}` : '연결된 화면(src)이 없습니다.');
	}
}
