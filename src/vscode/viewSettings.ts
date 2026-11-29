// 모든 화면 공통 보기 설정(globalState): 탭 줄 위치·우측 패널 글꼴·코드 미니맵·애니메이션·Git blame·JS API 패널. 탭 목록·순서는 linkTabs.ts
import * as vscode from 'vscode';
import type { PanelFont, TabPosition } from '../core/protocol';
import { serial } from '../project/paths';

const TAB_POSITION = 'for-websquare5.tabPosition';
const PANEL_FONT = 'for-websquare5.panelFont';
const MINIMAP = 'for-websquare5.minimap';
const BLAME = 'for-websquare5.codeBlame';
const ANIMATION = 'for-websquare5.animation';
const JS_API_PANEL = 'for-websquare5.jsApiPanel';
const JS_API_PANEL_FILES = 'for-websquare5.jsApiPanelFiles';
const JS_API_FAVORITES = 'for-websquare5.jsApiFavorites';
const JS_API_WIDTH = 'for-websquare5.jsApiWidth';
const favoriteQueue = new Map<string, Promise<unknown>>();

let globalState: vscode.Memento;
let workspaceState: vscode.Memento;
const blameToggled = new vscode.EventEmitter<boolean>();
/** Git blame을 켜고 끔(모든 화면이 켜지면 다시 구해 보낸다) */
export const onBlameToggled = blameToggled.event;

export function registerViewSettings(context: vscode.ExtensionContext): void {
	globalState = context.globalState;
	workspaceState = context.workspaceState;
	context.subscriptions.push(blameToggled);
}

/** 탭 줄 위치. 모든 화면 공통, 기본 위 */
export const tabPosition = (): TabPosition => globalState.get<TabPosition>(TAB_POSITION) ?? 'top';
export const saveTabPosition = (position: TabPosition) => globalState.update(TAB_POSITION, position);
/** 우측 패널 글꼴. 모든 화면 공통, 기본 VS Code 편집기 글꼴 */
export const panelFont = (): PanelFont => globalState.get(PANEL_FONT) === 'ui' ? 'ui' : 'editor';
export const savePanelFont = (font: PanelFont) => globalState.update(PANEL_FONT, font);
/** 코드 편집기 미니맵. 모든 화면 공통, 기본 켬 */
export const minimapOn = () => globalState.get<boolean>(MINIMAP) ?? true;
export const saveMinimap = (on: boolean) => globalState.update(MINIMAP, on);
/** 애니메이션(탭 배경 이동·메뉴·팝업 열림). 모든 화면 공통, 기본 켬 */
export const animationOn = () => globalState.get<boolean>(ANIMATION) ?? true;
export const saveAnimation = (on: boolean) => globalState.update(ANIMATION, on);
/** Script 탭 JS API 패널을 처음에 열어 둠. 모든 화면 공통, 기본 켬 */
export const jsApiPanelOn = () => globalState.get<boolean>(JS_API_PANEL) ?? true;
export const saveJsApiPanel = (on: boolean) => globalState.update(JS_API_PANEL, on);
/** 화면 XML(fsPath)마다 기억한 JS API 패널 열림(작업 폴더별 workspaceState). 기본 설정과 다를 때만 남아 있고, 없으면 undefined */
export const jsApiPanelFileOn = (file: string) => workspaceState.get<Record<string, boolean>>(JS_API_PANEL_FILES)?.[file];
/** JS API 즐겨찾기(추가한 순서). 모든 화면 공통 */
export const jsApiFavorites = () => globalState.get<string[]>(JS_API_FAVORITES) ?? [];
/** 화면 여럿에서 눌러도 저장 결과가 서로 덮이지 않게 순서대로 반영한다 */
export const saveJsApiFavorite = (key: string, favorite: boolean) => serial(favoriteQueue, JS_API_FAVORITES, async () => {
	const current = jsApiFavorites();
	await globalState.update(JS_API_FAVORITES, favorite ? [...new Set([...current, key])] : current.filter(k => k !== key));
});
/** 저장 중 추가된 항목은 유지하며, 순서 변경만 반영한다 */
export const reorderJsApiFavorites = (order: string[]) => serial(favoriteQueue, JS_API_FAVORITES, async () => {
	const current = jsApiFavorites();
	await globalState.update(JS_API_FAVORITES, [...new Set([...order.filter(key => current.includes(key)), ...current])]);
});
/** Script 탭 JS API 패널 너비(px). 모든 화면 공통, 없으면 기본 너비 */
export const jsApiWidth = () => globalState.get<number>(JS_API_WIDTH);
export const saveJsApiWidth = (width: number) => globalState.update(JS_API_WIDTH, width);
/** on이 undefined면 그 화면 기억을 지워 기본 설정을 따르게 한다 */
export function saveJsApiPanelFile(file: string, on: boolean | undefined) {
	const saved = { ...workspaceState.get<Record<string, boolean>>(JS_API_PANEL_FILES) };
	if (on === undefined) { delete saved[file]; } else { saved[file] = on; }
	return workspaceState.update(JS_API_PANEL_FILES, saved);
}
/** 코드 편집기 커서 줄 끝 Git blame. 모든 화면 공통, 기본 켬. 끄면 git blame을 돌리지 않는다 */
export const blameOn = () => globalState.get<boolean>(BLAME) ?? true;
export async function saveBlame(on: boolean): Promise<void> {
	await globalState.update(BLAME, on);
	blameToggled.fire(on);
}
