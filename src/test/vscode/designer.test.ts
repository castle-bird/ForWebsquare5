import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { isScreen, parseXml } from '../../core/xmlModel';
import { openFrame, VIEW_TYPE } from '../../extension';
import { fromWebPath, useContextPaths } from '../../project/paths';
import { registerContextPaths } from '../../vscode/resources';
import { clearAutoCache, resolvePath } from '../../vscode/setup';
import { waitFor, SCREEN } from '../helpers';

suite('xmlModel', () => {
	test('트리·순서·위치·속성', () => {
		const root = parseXml(SCREEN)!;
		const flat: string[] = [];
		const walk = (n: typeof root) => { flat.push(`${n.index}:${n.tag}`); n.children.forEach(walk); };
		walk(root);
		assert.deepStrictEqual(flat, ['0:html', '1:head', '2:w2:dataCollection', '3:w2:dataMap', '4:script', '5:body', '6:xf:group', '7:w2:textbox']);

		const group = root.children[1].children[0];
		assert.strictEqual(group.attrs.title, 'a < b');
		assert.ok(SCREEN.slice(group.start, group.end).startsWith('<xf:group id="grp_main"'));
		assert.ok(SCREEN.slice(group.start, group.end).endsWith('</xf:group>'));
		const textbox = group.children[0];
		assert.strictEqual(SCREEN.slice(textbox.start, textbox.end), '<w2:textbox id="tbx_title" label="한글"/>');
		assert.strictEqual(root.children[0].children[1].text, 'if (a < b) { scwin.x = "<tag>"; }', 'CDATA 텍스트');
		assert.strictEqual(group.text, undefined, '공백뿐이면 없음');
	});

	test('빈 문서', () => {
		assert.strictEqual(parseXml(''), undefined);
	});
});

suite('designer', () => {
	test('컨텍스트 경로: 기존 문자열·배열을 읽고 새 목록은 같은 범위에서 우선함', async () => {
		const config = vscode.workspace.getConfiguration('for-websquare5');
		const target = vscode.ConfigurationTarget.Global;
		const previous = config.inspect('contextPath')?.globalValue;
		const previousList = config.inspect('contextPaths')?.globalValue;
		const subscriptions: vscode.Disposable[] = [];
		registerContextPaths({ subscriptions } as vscode.ExtensionContext);
		const root = path.join(os.tmpdir(), 'ws5-context-setting');
		const resolve = (href: string) => fromWebPath(root, href, '/');
		try {
			await config.update('contextPaths', undefined, target);
			await config.update('contextPath', '/legacy', target);
			assert.strictEqual(resolve('/legacy/css/base.css'), path.join(root, 'css/base.css'));
			await config.update('contextPath', ['/legacy', '/second'], target);
			assert.strictEqual(resolve('/second/css/base.css'), path.join(root, 'css/base.css'));
			await config.update('contextPaths', ['/new'], target);
			assert.strictEqual(resolve('/new/css/base.css'), path.join(root, 'css/base.css'));
			assert.strictEqual(resolve('/legacy/css/base.css'), path.join(root, 'legacy/css/base.css'));
			await config.update('contextPaths', ['/'], target);
			assert.strictEqual(resolve('/new/css/base.css'), path.join(root, 'new/css/base.css'));
		} finally {
			await config.update('contextPaths', previousList, target);
			await config.update('contextPath', previous, target);
			subscriptions.forEach(d => d.dispose());
			useContextPaths(() => []);
		}
	});

	test('웹 루트 안 화면 XML은 폴더와 상관없이 디자이너로, 다른 XML은 텍스트 편집기 그대로', async function () {
		this.timeout(20000); // 탭 전환을 기다린다
		// 웹 루트 = websquare/config.xml 있는 폴더. 화면은 ui가 아닌 cm/xml 아래에 둔다
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws5-'));
		fs.mkdirSync(path.join(dir, 'websquare'));
		fs.writeFileSync(path.join(dir, 'websquare', 'config.xml'), '<WebSquare/>');
		fs.mkdirSync(path.join(dir, 'cm', 'xml'), { recursive: true });
		const screen = path.join(dir, 'cm', 'xml', 'TEST001.xml');
		fs.writeFileSync(screen, SCREEN);
		const other = path.join(dir, 'cm', 'xml', 'mapper.xml');
		fs.writeFileSync(other, '<mapper namespace="x"/>');

		const activeInput = () => vscode.window.tabGroups.activeTabGroup.activeTab?.input;
		await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(screen));
		await waitFor(() => activeInput() instanceof vscode.TabInputCustom);
		const input = activeInput();
		assert.ok(input instanceof vscode.TabInputCustom, `화면 XML이 디자이너로 바뀌지 않음: ${input?.constructor.name}, trusted=${vscode.workspace.isTrusted}, active=${vscode.window.activeTextEditor?.document.uri.toString()}`);
		assert.strictEqual(input.viewType, VIEW_TYPE);
		// 이 화면의 텍스트 탭만 센다(다른 테스트 파일이 연 탭은 상관없음)
		assert.strictEqual(vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => t.input instanceof vscode.TabInputText && t.input.uri.toString() === vscode.Uri.file(screen).toString()).length, 0, '텍스트 탭은 닫힘');

		// 디자이너에서 "텍스트 편집기로 다시 열기"를 하면 다시 디자이너로 되돌리지 않는다 (루프 방지)
		await vscode.commands.executeCommand('workbench.action.reopenTextEditor');
		await new Promise(r => setTimeout(r, 1500));
		assert.ok(activeInput() instanceof vscode.TabInputText, '다시 열기 → 텍스트는 그대로 텍스트');

		await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(other));
		await new Promise(r => setTimeout(r, 1000));
		assert.ok(activeInput() instanceof vscode.TabInputText, '다른 XML은 텍스트 편집기');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');

		// 탐색기 한 번 클릭처럼 미리보기로 연 화면 아닌 XML: 같은 자리의 미리보기 텍스트 탭 하나로 남는다
		await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(other), { preview: true, preserveFocus: true });
		await waitFor(() => activeInput() instanceof vscode.TabInputText);
		await new Promise(r => setTimeout(r, 1000));
		const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => (t.input instanceof vscode.TabInputText || t.input instanceof vscode.TabInputCustom) && t.input.uri.toString() === vscode.Uri.file(other).toString());
		assert.deepStrictEqual(tabs.map(t => [t.input instanceof vscode.TabInputText, t.isPreview]), [[true, true]], '텍스트 미리보기 탭 하나');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	test('파일 검색의 텍스트 열기 경로도 디자이너로 전환하고 수동 텍스트 열기는 유지', async function () {
		this.timeout(20000);
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws5-text-open-'));
		fs.mkdirSync(path.join(dir, 'websquare'));
		fs.writeFileSync(path.join(dir, 'websquare', 'config.xml'), '<WebSquare/>');
		const uri = vscode.Uri.file(path.join(dir, 'screen.xml'));
		fs.writeFileSync(uri.fsPath, SCREEN);
		await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: true });
		const active = () => vscode.window.tabGroups.activeTabGroup.activeTab?.input;
		await waitFor(() => active() instanceof vscode.TabInputCustom);
		const input = active();
		assert.ok(input instanceof vscode.TabInputCustom && input.viewType === VIEW_TYPE);
		await waitFor(() => !vscode.window.tabGroups.all.flatMap(g => g.tabs).some(t => t.input instanceof vscode.TabInputText && t.input.uri.toString() === uri.toString()));
		await vscode.commands.executeCommand('workbench.action.reopenTextEditor');
		await new Promise(resolve => setTimeout(resolve, 500));
		assert.ok(active() instanceof vscode.TabInputText, '명시적 텍스트 전환은 유지');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	test('연결 화면 열기: wframe src·UDC 선언 파일을 화면 기준으로 풀어 디자이너 새 탭으로', async function () {
		this.timeout(20000);
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws5-open-'));
		fs.mkdirSync(path.join(dir, 'websquare'));
		fs.writeFileSync(path.join(dir, 'websquare', 'config.xml'), '<WebSquare/>');
		fs.mkdirSync(path.join(dir, 'ui'));
		fs.writeFileSync(path.join(dir, 'ui', 'SUB.xml'), SCREEN);
		const main = path.join(dir, 'ui', 'MAIN.xml');
		fs.writeFileSync(path.join(dir, 'ui', 'UDC.xml'), '<html xmlns:w2="http://www.inswave.com/websquare" xmlns:xf="http://www.w3.org/2002/xforms"><body><xf:group pluginName="myUdc"/></body></html>');
		fs.writeFileSync(main, '<html xmlns:w2="http://www.inswave.com/websquare"><head><w2:require src="UDC.xml"/></head><body><w2:wframe src="SUB.xml?x=1"/><w2:myUdc/></body></html>');
		const opened = async (index: number) => {
			await openFrame(await vscode.workspace.openTextDocument(vscode.Uri.file(main)), index, dir);
			const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
			assert.ok(input instanceof vscode.TabInputCustom && input.viewType === VIEW_TYPE, '디자이너로 열림');
			await vscode.commands.executeCommand('workbench.action.closeAllEditors');
			return input.uri.fsPath.toLowerCase();
		};
		// 문서만 열고(탭 없음) wframe(노드 4번)의 src를 화면 위치 기준으로 푼다. ?쿼리는 무시
		assert.strictEqual(await opened(4), path.join(dir, 'ui', 'SUB.xml').toLowerCase());
		// UDC(노드 5번)는 src 속성 없이 head require의 pluginName으로 찾은 파일
		assert.strictEqual(await opened(5), path.join(dir, 'ui', 'UDC.xml').toLowerCase());
	});

	test('isScreen: 최상위 html + 웹스퀘어 namespace(접두사 무관)', () => {
		assert.ok(isScreen(parseXml(SCREEN)));
		assert.ok(isScreen(parseXml('<html xmlns:ws="http://www.inswave.com/websquare"/>')), '접두사가 w2가 아니어도');
		assert.ok(!isScreen(parseXml('<html xmlns="http://www.w3.org/1999/xhtml"/>')), '일반 XHTML');
		assert.ok(!isScreen(parseXml('<WebSquare xmlns:w2="http://www.inswave.com/websquare"/>')), '엔진 설정');
	});

	test('환경 설정: 명령 등록, Eclipse 설치 폴더 미지정이면 도구 3개 못 찾음', async () => {
		assert.ok((await vscode.commands.getCommands(true)).includes('for-websquare5.setup'));
		const outside = vscode.Uri.file(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ws5-setup-')), 'A.xml'));
		for (const key of ['componentDefinitionFile', 'wpackExecutable', 'apiDocumentationPath'] as const) {
			assert.strictEqual(await resolvePath(key, outside), undefined, `${key}: Eclipse 폴더 미지정`);
		}
	});

	test('환경 설정: Eclipse 설치 폴더만 지정하면 그 밑에서 이름 상관없이 도구 3개 자동 탐색', async () => {
		// 플러그인 폴더 이름을 임의로 지어 이름 가정이 없음을 확인
		const eclipseRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ws5-eclipse-'));
		const configDir = path.join(eclipseRoot, 'weird.plugin.name_1.0', 'config', '9.9.9.9');
		fs.mkdirSync(configDir, { recursive: true });
		fs.writeFileSync(path.join(configDir, 'WebSquareConfig.xml'), '<WebSquare/>');
		const wpackDir = path.join(eclipseRoot, 'another.plugin', 'node', 'node_modules', 'w-pack');
		fs.mkdirSync(wpackDir, { recursive: true });
		fs.writeFileSync(path.join(wpackDir, 'index.js'), '');
		const apiDir = path.join(eclipseRoot, 'help.plugin', 'html', 'websquare', 'html');
		fs.mkdirSync(path.join(apiDir, '$p'), { recursive: true });
		fs.writeFileSync(path.join(apiDir, 'index.html'), '');

		const uri = vscode.Uri.file(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ws5-setup-')), 'A.xml'));
		const config = vscode.workspace.getConfiguration('for-websquare5');
		await config.update('eclipseInstallPath', eclipseRoot, vscode.ConfigurationTarget.Global);
		try {
			assert.strictEqual(await resolvePath('componentDefinitionFile', uri), path.join(configDir, 'WebSquareConfig.xml'));
			assert.strictEqual(await resolvePath('wpackExecutable', uri), path.join(wpackDir, 'index.js'));
			assert.strictEqual(await resolvePath('apiDocumentationPath', uri), apiDir);
			// 예전 PC·옛 개발팩 경로처럼 없는 경로가 저장돼 있으면 무시하고 자동 탐색
			await config.update('apiDocumentationPath', path.join(eclipseRoot, 'gone', 'docs', 'API'), vscode.ConfigurationTarget.Global);
			assert.strictEqual(await resolvePath('apiDocumentationPath', uri), apiDir, '없는 설정 경로 → 자동 탐색');
			// 있는 경로면 설정값이 우선
			await config.update('apiDocumentationPath', eclipseRoot, vscode.ConfigurationTarget.Global);
			assert.strictEqual(await resolvePath('apiDocumentationPath', uri), eclipseRoot, '있는 설정 경로 우선');
		} finally {
			await config.update('apiDocumentationPath', undefined, vscode.ConfigurationTarget.Global);
			await config.update('eclipseInstallPath', undefined, vscode.ConfigurationTarget.Global);
		}
	});

	test('환경 설정: 자동 탐색은 폴더당 한 번만 뒤지고, 설정이 바뀌면 다시 뒤진다', async () => {
		const eclipseRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ws5-eclipse-'));
		const wpackDir = path.join(eclipseRoot, 'plugin', 'w-pack');
		fs.mkdirSync(wpackDir, { recursive: true });
		fs.writeFileSync(path.join(wpackDir, 'index.js'), '');
		const uri = vscode.Uri.file(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ws5-setup-')), 'A.xml'));
		const config = vscode.workspace.getConfiguration('for-websquare5');
		await config.update('eclipseInstallPath', eclipseRoot, vscode.ConfigurationTarget.Global);
		try {
			assert.strictEqual(await resolvePath('wpackExecutable', uri), path.join(wpackDir, 'index.js'));
			// 도구 위치는 실행 중 안 바뀐다는 전제 — 폴더가 사라져도 같은 세션에선 캐시된 경로를 그대로 돌려준다(다시 뒤지지 않음)
			fs.rmSync(wpackDir, { recursive: true, force: true });
			assert.strictEqual(await resolvePath('wpackExecutable', uri), path.join(wpackDir, 'index.js'), '캐시된 경로 유지');
			// 설정이 바뀌면(registerSetup의 onDidChangeConfiguration) 캐시를 비워 다시 뒤진다
			clearAutoCache();
			assert.strictEqual(await resolvePath('wpackExecutable', uri), undefined, '캐시를 비우면 실제로 없는 경로를 다시 확인');
		} finally {
			await config.update('eclipseInstallPath', undefined, vscode.ConfigurationTarget.Global);
		}
	});

	test('인코딩: EUC-KR 화면은 UTF-8 기본 설정에서도, UTF-8 화면은 euckr 설정에서도 선언대로 읽고 저장해 한글 바이트를 지킨다', async function () {
		this.timeout(30000);
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws5-encoding-'));
		fs.mkdirSync(path.join(dir, 'websquare'));
		fs.writeFileSync(path.join(dir, 'websquare', 'config.xml'), '<WebSquare/>');
		const files = vscode.workspace.getConfiguration('files');
		const screen = (encoding: string, label: Buffer) => Buffer.concat([
			Buffer.from(`<?xml version="1.0" encoding="${encoding}"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:w2="http://www.inswave.com/websquare"><head></head><body><w2:textbox id="tbx_a" label="`),
			label, Buffer.from('" style="width:100px;"/></body></html>\n')]);
		// 디자이너로 열어 한글과 무관한 속성만 고쳐 저장한 바이트
		const roundTrip = async (name: string, bytes: Buffer) => {
			const uri = vscode.Uri.file(path.join(dir, name));
			fs.writeFileSync(uri.fsPath, bytes);
			await vscode.commands.executeCommand('vscode.open', uri);
			const find = () => vscode.workspace.textDocuments.find(d => d.uri.fsPath === uri.fsPath);
			await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputCustom && find()?.getText().includes('한글') === true);
			const doc = find()!;
			assert.ok(doc.getText().includes('label="한글"'), `${name}: 한글로 읽음 (${doc.encoding})`);
			const at = doc.getText().indexOf('100px');
			const edit = new vscode.WorkspaceEdit();
			edit.replace(uri, new vscode.Range(doc.positionAt(at), doc.positionAt(at + 3)), '200');
			await vscode.workspace.applyEdit(edit);
			await doc.save();
			await vscode.commands.executeCommand('workbench.action.closeAllEditors');
			return fs.readFileSync(uri.fsPath);
		};
		const euckr = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]), utf8 = Buffer.from('한글');
		try {
			assert.deepStrictEqual(await roundTrip('legacy.xml', screen('EUC-KR', euckr)), Buffer.from(screen('EUC-KR', euckr).toString('latin1').replace('100px', '200px'), 'latin1'));
			await files.update('encoding', 'euckr', vscode.ConfigurationTarget.Global);
			assert.deepStrictEqual(await roundTrip('modern.xml', screen('UTF-8', utf8)), Buffer.from(screen('UTF-8', utf8).toString().replace('100px', '200px')));
			// euckr 기본 설정에서도 createFile(contents)로 만든 UTF-8 새 화면이 경고 없이 디자이너로 열린다
			const created = vscode.Uri.file(path.join(dir, 'created.xml'));
			const createEdit = new vscode.WorkspaceEdit();
			createEdit.createFile(created, { overwrite: false, ignoreIfExists: false, contents: new TextEncoder().encode(screen('UTF-8', utf8).toString()) });
			assert.ok(await vscode.workspace.applyEdit(createEdit));
			await vscode.commands.executeCommand('vscode.open', created, { preview: false });
			await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputCustom
				&& vscode.workspace.textDocuments.find(d => d.uri.fsPath === created.fsPath)?.encoding.replace(/bom$/, '') === 'utf8');
			assert.ok(vscode.workspace.textDocuments.find(d => d.uri.fsPath === created.fsPath)?.getText().includes('label="한글"'));
			await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		} finally {
			await files.update('encoding', undefined, vscode.ConfigurationTarget.Global);
		}
	});
});
