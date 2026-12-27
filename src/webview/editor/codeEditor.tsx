// 편집 결과(codeAck)를 받기 전 입력은 모아 뒀다가 한 번에 보낸다 (빠르게 쳐도 버전이 어긋나지 않게)
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { search } from '@codemirror/search';
import { ChangeSet, Compartment, EditorSelection, EditorState, Prec, Transaction, countColumn, type Extension, type Text } from '@codemirror/state';
import { hoverTooltip, keymap, scrollPastEnd, type Command, type Tooltip } from '@codemirror/view';
import { indentLess, indentMore, redo } from '@codemirror/commands';
import { acceptCompletion, autocompletion, snippet, type CompletionSource } from '@codemirror/autocomplete';
import { getIndentUnit, indentUnit, type LanguageSupport } from '@codemirror/language';
import { diff } from '@codemirror/merge';
import type { CodeChange, CodeTarget, SignatureInfo, ToExtension, ToWebview } from '../../core/protocol';
import { extractSymbols, type CodeSymbol, type SymbolLang } from '../../core/symbols';
import type { LintSource } from '@codemirror/lint';
import { SymbolPicker } from '../ui/symbolPicker';
import { fromRemote, lintFor, posAt, remoteProblemsChanged, type LintMode } from './lint';
import { codeVars, editorBase, editorClass, followsVsCode, keepSearchMatchColors, themeOf } from './themes';
import { baseEffect, gitChanges } from './changes';
import { markdownDoc, remoteCompletion, remoteHover, remoteSignature } from './remoteCompletion';
import { signatureHelp } from './signatureHelp';
import { minimap } from './minimap';
import { indentGuides } from './indentGuides';
import { searchCount } from './searchCount';
import { blame, blameEffect } from './blame';
import { definitionHover, mapperLinks, mapperLinksEffect } from './mapperLinks';
import { jumped } from './jumps';
import { restoreOnReturn } from './focus';
import { notInComment } from './docComment';
import type { ScriptDefinition } from './completions';
import { isModKey } from '../keys';
import { useEditorStore } from '../store';

const theme = new Compartment(), readOnlyConf = new Compartment(), wrapConf = new Compartment(), langConf = new Compartment(), minimapConf = new Compartment(), blameConf = new Compartment();

/** 마우스를 올린 자리의 설명(WebSquare API 등). 없으면 null */
export type HoverSource = (view: EditorView, pos: number, side: -1 | 1) => Tooltip | null | Promise<Tooltip | null>;
/** 정의로 이동(언어 확장이 없는 편집기, Script): 그 자리의 정의 위치. 없으면 undefined */
export type DefinitionSource = (state: EditorState, pos: number) => ScriptDefinition | undefined;
/** 파라미터 힌트(언어 확장이 없는 편집기, Script): 그 자리의 함수 모양. 없으면 undefined */
export type LocalSignatureSource = (state: EditorState, pos: number) => SignatureInfo | undefined;

/**
 * 지금 내용을 next로 바꾸는 편집을 바뀐 곳만 잘게(글자 단위 비교, 아주 크면 300ms 뒤 덜 정밀하게).
 * 한 번에 크게 바꾸면 그 안의 커서·선택이 바뀐 범위 시작으로 튄다(포맷 뒤 커서가 위로 감). 잘게 바꾸면 바뀌지 않은 글자에 붙어 남는다
 */
/** 선택을 가운데 보이게. 숨은 탭이면(탭이 막 바뀜) 보일 때까지 몇 프레임 기다린다(숨은 편집기는 스크롤 위치를 못 잰다) */
const showSelection = (editor: EditorView, selection: EditorSelection, tries = 30) => {
	if (!editor.dom.offsetParent && tries > 0) {
		requestAnimationFrame(() => showSelection(editor, selection, tries - 1));
		return;
	}
	const range = selection.main;
	editor.dispatch({ selection: range.to <= editor.state.doc.length ? selection : undefined, effects: EditorView.scrollIntoView(Math.min(range.anchor, editor.state.doc.length), { y: 'center' }) });
	editor.focus();
};

const changesTo = (editor: EditorView, next: string) => {
	const doc = editor.state.doc.toString(), target = editor.state.toText(next).toString();
	return diff(doc, target, { timeout: 300 }).map(c => ({ from: c.fromA, to: c.toA, insert: target.slice(c.fromB, c.toB) }));
};

/** Tab(VS Code처럼): 선택이 없으면 커서 자리에 다음 들여쓰기 칸까지 공백, 선택이 있으면 그 줄들을 들여쓴다. Shift+Tab은 줄 내어쓰기 */
const insertIndent: Command = view => {
	const { state } = view;
	if (state.readOnly) {
		return false;
	}
	if (state.selection.ranges.some(r => !r.empty)) {
		return indentMore(view);
	}
	const unit = getIndentUnit(state);
	view.dispatch(state.update(state.changeByRange(range => {
		const line = state.doc.lineAt(range.head);
		const insert = ' '.repeat(unit - countColumn(line.text.slice(0, range.head - line.from), state.tabSize) % unit);
		return { changes: { from: range.head, insert }, range: EditorSelection.cursor(range.head + insert.length) };
	}), { scrollIntoView: true, userEvent: 'input.indent' }));
	return true;
};

// 다시 하기: CodeMirror 기본은 Windows에서 Ctrl+Y만(Ctrl+Shift+Z는 macOS·Linux) → VS Code처럼 둘 다
const keys = Prec.high(keymap.of([{ key: 'Tab', run: acceptCompletion }, { key: 'Tab', run: insertIndent, shift: indentLess }, { key: 'Mod-Shift-z', run: redo, preventDefault: true }]));

// 들여쓰기 단위는 파일과 상관없이 공백 4칸(포맷과 같음, CodeMirror 기본은 2칸). Tab·자동 들여쓰기·들여쓰기 가이드 간격이 이 단위를 따른다
const indent = indentUnit.of('    ');

// Ctrl+F 찾기·바꾸기 창은 위에(VS Code처럼). 기본은 아래. 입력칸 옆에 몇 번째/찾은 개수
const searchTop = [search({ top: true }), searchCount];

/**
 * 선택이 있으면 cm-has-selection(style.css가 현재 줄 배경을 걷음): 선택 색은 줄 뒤 층이라
 * 테마의 현재 줄 색이 불투명하면(IntelliJ Dark 등) 그 줄의 선택(단어 더블클릭)이 가려진다
 */
const selectionClass = EditorView.editorAttributes.compute(['selection'], (s): Record<string, string> => s.selection.main.empty ? {} : { class: 'cm-has-selection' });

const completion = autocompletion({
	// 기본 100ms 기다림 없이 VS Code처럼 바로(연결 탭은 결과가 완전하면 이어 치는 글자를 다시 묻지 않고 거른다)
	activateOnTypingDelay: 0,
	positionInfo(view, list, _option, info, space) {
		const spaceLeft = list.left - space.left, spaceRight = space.right - list.right;
		const left = spaceRight < Math.min(info.right - info.left, spaceLeft);
		const maxHeight = Math.max(160, Math.min(360, view.dom.getBoundingClientRect().bottom - list.top - 8));
		return {
			style: `top: 0px; max-width: ${Math.min(500, left ? spaceLeft : spaceRight)}px; max-height: ${maxHeight}px;`,
			class: `cm-completionInfo-${left ? 'left' : 'right'}`,
		};
	},
});

export interface CodeEditorHandle {
	appendAndFocus(text: string, cursorOffset: number): void;
	/** 현재 커서(선택) 위치에 글자를 넣고 포커스한다. template(CodeMirror 스니펫)이 있으면 그것으로 넣어 자리를 Tab으로 옮겨 다닌다. 읽기 전용이거나 편집기가 없으면 false */
	insertAtCursor(text: string, template?: string): boolean;
	/** 이 편집기 글자(줄바꿈은 \n)에서 찾은 범위를 골라 to(커서) 쪽을 보인다. 원문 위치를 넘기면 CRLF 파일에서 줄 수만큼 밀린다 */
	focusFound(find: (text: string) => { from: number; to: number } | undefined): void;
	/** 커서 위치(편집기 글자 기준) */
	cursor(): number | undefined;
}

export const CodeEditor = forwardRef<CodeEditorHandle, {
	target: CodeTarget; lang: LanguageSupport; complete: CompletionSource; hover?: HoverSource; definition?: DefinitionSource; signature?: LocalSignatureSource; lint?: LintMode;
	/** Ctrl+Shift+O 기호 빠른 이동 언어(없으면 lint 기준으로 추론) */
	symbolLang?: SymbolLang;
	text: string; version: number;
	/** VS Code 언어 확장의 자동완성을 먼저 쓴다(연결 탭). 없으면 complete */
	remote?: boolean;
	/** 붙여넣은 뒤 VS Code 언어 확장으로 빠진 import를 넣는다(Java 연결 탭) */
	autoImport?: boolean;
	readOnly?: boolean; notes?: (string | undefined)[]; post(msg: ToExtension): void;
}>(function CodeEditor({ target, lang, complete, hover, definition, signature, lint, symbolLang, text, version, remote = false, autoImport = false, readOnly = false, notes = [], post }, ref) {
	const host = useRef<HTMLDivElement>(null);
	const view = useRef<EditorView>(null);
	const source = useRef(complete);
	const hoverSource = useRef(hover);
	const definitionSource = useRef(definition);
	/** 정의를 물을 때의 선택(연결 탭): 답(reveal)이 이 편집기로 오면 뒤로 가기 자리 */
	const jumpFrom = useRef<EditorSelection>(undefined);
	const signatureSource = useRef(signature);
	const languageOf = useRef<(l: LanguageSupport) => Extension>(() => []);
	const sync = useRef<{ base: number; inFlight: boolean; remote: boolean; conflict: boolean; queued?: [ChangeSet, Text]; formatId: number; formatting?: { id: number; doc: Text }; formatAfter?: boolean; importsAfter?: boolean }>(
		{ base: version, inFlight: false, remote: false, conflict: false, formatId: 0 });
	const [conflict, setConflict] = useState(false);
	const [symbols, setSymbols] = useState<CodeSymbol[]>();
	/** VS Code가 낸 문제(연결 탭)와 그 연결 파일 버전 */
	const diagnostics = useEditorStore(s => s.diagnostics[target]);
	const remoteProblems = useRef(diagnostics);
	const mapperLinkData = useEditorStore(s => s.mapperLinks[target]);
	const lintRef = useRef(lint);
	const symbolLangRef = useRef<SymbolLang | undefined>(symbolLang ?? (lint === 'js' ? 'js' : lint === 'xml' ? 'xml' : undefined));
	const savedTheme = useEditorStore(s => s.codeTheme), themeDraft = useEditorStore(s => s.codeThemeDraft);
	const codeTheme = useMemo(() => themeDraft ? { ...savedTheme, ...themeDraft } : savedTheme, [savedTheme, themeDraft]);
	const gitBase = useEditorStore(s => s.gitBases[target]);
	const wordWrap = useEditorStore(s => s.codeOptions.wordWrap);
	const minimapOn = useEditorStore(s => s.minimap);
	const blameOn = useEditorStore(s => s.codeBlame);
	const blameData = useEditorStore(s => s.blames[target]);
	const themeState = useRef(codeTheme);

	const send = (changes: ChangeSet, doc: Text) => {
		const at = (pos: number) => {
			const line = doc.lineAt(pos);
			return [line.number - 1, pos - line.from];
		};
		const list: CodeChange[] = [];
		changes.iterChanges((from, to, _fromB, _toB, inserted) => {
			const [fromLine, fromCh] = at(from), [toLine, toCh] = at(to);
			list.push({ fromLine, fromCh, toLine, toCh, insert: inserted.toString() });
		});
		sync.current.inFlight = true;
		post({ type: 'setCode', target, version: sync.current.base, changes: list });
	};

	const load = (next: string, v: number) => {
		const editor = view.current!, s = sync.current;
		const changes = changesTo(editor, next);
		s.remote = true;
		try {
			if (changes.length) {
				editor.dispatch({ changes, annotations: Transaction.addToHistory.of(false) });
			}
		} finally {
			s.remote = false;
		}
		s.base = v;
	};

	const format = (editor: EditorView) => {
		const s = sync.current;
		s.formatAfter = s.inFlight;
		if (!s.inFlight && !s.conflict && !editor.state.readOnly) {
			const id = ++s.formatId;
			s.formatting = { id, doc: editor.state.doc };
			s.importsAfter = false; // 포맷에 import 추가가 들어 있다
			const { from, to } = editor.state.selection.main;
			post({ type: 'format', target, version: s.base, id, ...(from < to ? { range: { from, to } } : {}) });
		}
	};

	/** 붙여넣은 글이 반영된 뒤 빠진 import만 넣는다(포맷은 안 함). 그사이 문서가 바뀌면 결과를 버린다 */
	const addImports = (editor: EditorView) => {
		const s = sync.current;
		s.importsAfter = s.inFlight;
		if (!s.inFlight && !s.conflict && !editor.state.readOnly) {
			const id = ++s.formatId;
			s.formatting = { id, doc: editor.state.doc };
			post({ type: 'format', target, version: s.base, id, imports: true });
		}
	};

	useEffect(() => {
		// 연결 탭 마우스 올림 설명·정의로 이동은 언어 확장 결과. 보낸 편집이 아직 반영 전이면 묻지 않는다(위치가 어긋남)
		const syncedNow = () => {
			const s = sync.current;
			return s.inFlight || s.queued || s.conflict ? undefined : s.base;
		};
		/** 보낸 편집이 모두 반영돼 확장 문서와 내용이 같아질 때까지 잠깐 기다린 뒤(최대 1초) 그 버전. 충돌 중이면 undefined */
		const whenSynced = async (aborted?: () => boolean) => {
			const s = sync.current;
			for (let i = 0; i < 50 && (s.inFlight || s.queued) && !aborted?.(); i++) {
				await new Promise(r => setTimeout(r, 20));
			}
			return syncedNow();
		};
		const local: CompletionSource = context => source.current(context);
		// 주석 안에서는 자동완성 없음(. 뒤 포함)
		const autocomplete = notInComment(remote ? remoteCompletion(target, post, context => whenSynced(() => context.aborted), local) : local);
		// 언어와 그 자동완성은 함께 바꾼다(SQL 방언 설정이 바뀌면 언어가 새로 온다)
		languageOf.current = l => [l, l.language.data.of({ autocomplete })];
		// 연결 탭 문법 검사 = VS Code가 그 파일에 낸 문제. 보낸 편집이 반영돼 같은 버전의 결과가 올 때까지 잠깐 기다리고(최대 2초), 안 오면 마지막 결과
		const remoteLint: LintSource | undefined = remote ? async view => {
			const s = sync.current;
			for (let i = 0; i < 40 && (s.inFlight || s.queued || remoteProblems.current?.version !== s.base); i++) {
				await new Promise(r => setTimeout(r, 50));
			}
			return remoteProblems.current ? fromRemote(view.state.doc, remoteProblems.current.items) : [];
		} : undefined;
		const remoteHoverSource = remote ? remoteHover(target, post, syncedNow) : undefined;
		// 파라미터 힌트: 연결 탭은 언어 확장, 그 밖(Script 등)은 signature가 있을 때
		const signatures: Extension = remote ? signatureHelp(remoteSignature(target, post, whenSynced), markdownDoc)
			: signature ? signatureHelp((view, pos) => signatureSource.current?.(view.state, pos), markdownDoc) : [];
		// 정의로 이동. Script 등(definition): 이 편집기 안이면 그 이름을 선택, 공통 JS면 확장이 그 파일을 연다.
		// 연결 탭(remote): 방금 입력한 편집이 반영된 뒤 언어 확장에 묻는다
		const goToDefinition = async (view: EditorView, pos: number) => {
			if (!remote) {
				const found = definitionSource.current?.(view.state, pos);
				if (!found) {
					useEditorStore.setState({ toast: { message: '정의를 찾지 못했습니다.', key: Date.now() } });
				} else if ('from' in found) {
					const from = view.state.selection;
					const to = EditorSelection.create([EditorSelection.range(found.from, found.to)]);
					showSelection(view, to);
					jumped(() => showSelection(view, from), () => showSelection(view, to));
				} else {
					post({ type: 'openModule', ...found });
				}
				return;
			}
			const version = await whenSynced();
			if (version !== undefined) {
				// 이 편집기로 돌아오는 reveal이면(같은 파일 안 정의) 뒤로 가기 기록에 남긴다
				jumpFrom.current = view.state.selection;
				const line = view.state.doc.lineAt(pos);
				post({ type: 'definition', target, version, line: line.number - 1, ch: pos - line.from });
			}
		};
		// VS Code처럼 Ctrl(macOS Cmd)+클릭·F12 = 정의로 이동, 커서 추가는 Alt+클릭. Ctrl+hover 밑줄·커서와 매퍼 줄 옆 아이콘도 함께
		const definitionKeys: Extension = remote || definition ? [
			EditorView.clickAddsSelectionRange.of(e => e.altKey),
			Prec.high(keymap.of([{ key: 'F12', run: view => (void goToDefinition(view, view.state.selection.main.head), true) }])),
			EditorView.domEventHandlers({
				mousedown: (e, view) => {
					const pos = e.button === 0 && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey ? view.posAtCoords({ x: e.clientX, y: e.clientY }) : null;
					if (pos === null) {
						return false;
					}
					e.preventDefault();
					view.dispatch({ selection: { anchor: pos } });
					void goToDefinition(view, pos);
					return true;
				},
			}),
			...(remote ? [mapperLinks((view, pos) => { void goToDefinition(view, pos); })] : []),
			definitionHover({
				remote,
				isXml: () => lintRef.current === 'xml',
				hasDefinition: definition ? (state, pos) => !!definitionSource.current?.(state, pos) : undefined,
			}),
		] : [];
		const openSymbols = (ed: EditorView) => {
			const langKind = symbolLangRef.current;
			setSymbols(langKind ? extractSymbols(ed.state.doc.toString(), langKind) : []);
		};
		const symbolKey = Prec.high(keymap.of([{ key: 'Mod-Shift-o', run: ed => (openSymbols(ed), true), preventDefault: true }]));
		const editor = new EditorView({
			parent: host.current!,
			doc: text,
			extensions: [
				basicSetup, scrollPastEnd(), searchTop, selectionClass, keys, symbolKey, completion, indent, indentGuides(), lintFor(lint, remoteLint),
				langConf.of(languageOf.current(lang)),
				wrapConf.of(wordWrap ? EditorView.lineWrapping : []),
				minimapConf.of(minimapOn ? minimap : []),
				blameConf.of(blameOn ? blame : []),
				hoverTooltip((view, pos, side) => hoverSource.current?.(view, pos, side) ?? remoteHoverSource?.(view, pos) ?? null),
				definitionKeys, gitChanges, signatures,
				theme.of(themeOf(codeTheme)),
				readOnlyConf.of(EditorState.readOnly.of(readOnly)),
				// 실행 취소·다시 실행은 CodeMirror만: VS Code 웹뷰는 키를 VS Code에도 넘겨서 문서까지 한 번 더 되돌리고
				// 그러면 CodeMirror가 보낸 되돌리기가 옛 버전 기준이 돼 충돌한다. 키 전달은 window에서 받으므로 편집기에서 멈춘다.
				// (handler는 키맵이 먼저 처리하면 안 불리므로 항상 불리는 observer로)
				EditorView.domEventObservers({
					keydown: e => {
						if (isModKey(e, 'z') || isModKey(e, 'y')) {
							e.stopPropagation();
						}
					},
				}),
				EditorView.theme({ '&': { height: '100%' } }),
				editorBase,
				EditorView.updateListener.of(u => {
					const s = sync.current;
					if (!u.docChanged || s.remote || s.conflict) {
						return;
					}
					if (s.inFlight) {
						s.queued = s.queued ? [s.queued[0].compose(u.changes), s.queued[1]] : [u.changes, u.startState.doc];
					} else {
						send(u.changes, u.startState.doc);
					}
					if (autoImport && u.transactions.some(tr => tr.isUserEvent('input.paste'))) {
						s.importsAfter = true; // 보낸 편집이 반영(codeAck)되면 넣는다
					}
				}),
			],
		});
		view.current = editor;
		/** 정의로 이동·Controller로 이동: 그 범위를 선택하고 보인다 */
		const reveal = (data: Extract<ToWebview, { type: 'reveal' }>) => {
			// 범위를 선택(끝이 없거나 빈 범위면 그 자리 단어): 커서만 가면 어디로 갔는지 잘 안 보인다
			const pos = posAt(editor.state.doc, data.line, data.ch);
			const given = data.endLine !== undefined && data.endCh !== undefined ? posAt(editor.state.doc, data.endLine, data.endCh) : pos;
			const word = given > pos ? undefined : editor.state.wordAt(pos);
			const anchor = word?.from ?? pos, head = word?.to ?? given;
			const from = jumpFrom.current, to = EditorSelection.create([EditorSelection.range(anchor, head)]);
			jumpFrom.current = undefined;
			showSelection(editor, to);
			if (from) {
				jumped(() => showSelection(editor, from), () => showSelection(editor, to));
			}
		};
		// 처음 보는 탭이면 편집기가 탭이 보인 뒤에 생겨 reveal 메시지를 못 받았다: 방금 온 것이면 적용
		const pending = useEditorStore.getState().pendingReveal;
		if (pending?.msg.target === target && Date.now() - pending.at < 3000) {
			useEditorStore.setState({ pendingReveal: undefined });
			reveal(pending.msg);
		}
		keepSearchMatchColors();
		// VS Code 테마를 따라갈 때만 VS Code 밝음/어두움 전환을 따른다
		const observer = new MutationObserver(() => {
			if (followsVsCode(themeState.current)) {
				editor.dispatch({ effects: theme.reconfigure(themeOf(themeState.current)) });
				keepSearchMatchColors();
			}
		});
		observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
		const onMessage = ({ data }: MessageEvent<ToWebview>) => {
			const s = sync.current;
			// 정의로 이동: 다른 탭이면 탭이 보이게 바뀐 뒤(숨은 편집기는 스크롤 위치를 못 잰다) 그 자리로
			if (data.type === 'reveal' && data.target === target) {
				useEditorStore.setState({ pendingReveal: undefined });
				reveal(data);
				return;
			}
			if (data.type === 'reveal') {
				// 정의가 다른 탭이면 탭 바뀜이 기록된다
				jumpFrom.current = undefined;
			}
			// 숨은 탭(display:none)이면 offsetParent가 없다
			if (data.type === 'formatKey') {
				if (editor.dom.offsetParent) {
					format(editor);
				}
				return;
			}
			if (data.type === 'gotoSymbolKey') {
				if (editor.dom.offsetParent) {
					openSymbols(editor);
				}
				return;
			}
			if (data.type === 'formatted' && data.target === target) {
				if (data.id !== undefined && s.formatting?.id !== data.id) { return; }
				const changes = data.text !== undefined && s.formatting?.doc === editor.state.doc ? changesTo(editor, data.text) : [];
				s.formatting = undefined;
				if (changes.length) {
					editor.dispatch({ changes, userEvent: 'format' });
				}
				return;
			}
			if (data.type !== 'codeAck' || data.target !== target) {
				return;
			}
			s.inFlight = false;
			if (!data.ok) {
				s.conflict = true;
				s.queued = undefined;
				s.formatAfter = false;
				s.importsAfter = false;
				setConflict(true);
				return;
			}
			s.base = data.version;
			if (s.queued) {
				const [changes, doc] = s.queued;
				s.queued = undefined;
				send(changes, doc);
			} else {
				if (blameRef.current.on && blameRef.current.data?.version === s.base) {
					editor.dispatch({ effects: blameEffect(blameRef.current.data.data) });
				}
				if (s.formatAfter) {
					format(editor);
				} else if (s.importsAfter) {
					addImports(editor);
				}
			}
		};
		window.addEventListener('message', onMessage);
		const stopRestoring = restoreOnReturn(editor);
		return () => {
			window.removeEventListener('message', onMessage);
			observer.disconnect();
			stopRestoring();
			editor.destroy();
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps -- 편집기는 한 번만 만들고 아래 effect들로 갱신
	}, []);

	useImperativeHandle(ref, () => ({
		appendAndFocus(text, cursorOffset) {
			const editor = view.current;
			if (!editor) {
				return;
			}
			const end = editor.state.doc.length;
			const pos = end + cursorOffset;
			editor.dispatch({ changes: { from: end, insert: text }, selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
			editor.focus();
		},
		insertAtCursor(text, template) {
			const editor = view.current;
			if (!editor || editor.state.readOnly) {
				return false;
			}
			const { from, to } = editor.state.selection.main;
			if (template) {
				snippet(template)(editor, null, from, to);
			} else {
				editor.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } });
			}
			editor.dispatch({ effects: EditorView.scrollIntoView(editor.state.selection.main.head, { y: 'center' }) });
			editor.focus();
			return true;
		},
		focusFound(find) {
			const editor = view.current;
			const found = editor && find(editor.state.doc.toString());
			if (!editor || !found) {
				return;
			}
			const { from, to } = found;
			editor.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(to, { y: 'center' }) });
			editor.focus();
		},
		cursor: () => view.current?.state.selection.main.head,
	}), []);

	useEffect(() => {
		source.current = complete;
	}, [complete]);
	useEffect(() => {
		hoverSource.current = hover;
	}, [hover]);
	useEffect(() => {
		definitionSource.current = definition;
		signatureSource.current = signature;
		lintRef.current = lint;
		symbolLangRef.current = symbolLang ?? (lint === 'js' ? 'js' : lint === 'xml' ? 'xml' : undefined);
	}, [definition, signature, lint, symbolLang]);
	// 처음 값은 편집기를 만들 때 이미 넣었다
	const applied = useRef({ lang, wordWrap, minimapOn, blameOn, readOnly });
	useEffect(() => {
		if (applied.current.lang !== lang) {
			applied.current.lang = lang;
			view.current?.dispatch({ effects: langConf.reconfigure(languageOf.current(lang)) });
		}
	}, [lang]);
	useEffect(() => {
		if (applied.current.wordWrap !== wordWrap) {
			applied.current.wordWrap = wordWrap;
			view.current?.dispatch({ effects: wrapConf.reconfigure(wordWrap ? EditorView.lineWrapping : []) });
		}
	}, [wordWrap]);
	useEffect(() => {
		if (applied.current.minimapOn !== minimapOn) {
			applied.current.minimapOn = minimapOn;
			view.current?.dispatch({ effects: minimapConf.reconfigure(minimapOn ? minimap : []) });
		}
	}, [minimapOn]);
	useEffect(() => {
		view.current?.dispatch({ effects: baseEffect(gitBase) });
	}, [gitBase]);
	const blameRef = useRef({ on: blameOn, data: blameData });
	blameRef.current = { on: blameOn, data: blameData };
	// blame: 켜고 끄기, 표는 지금 편집기 내용과 같은 문서 버전일 때만(보낸 편집이 아직 반영 전이면 줄이 어긋난다)
	useEffect(() => {
		const v = view.current, s = sync.current;
		if (!v) { return; }
		const effects = [];
		if (applied.current.blameOn !== blameOn) {
			applied.current.blameOn = blameOn;
			effects.push(blameConf.reconfigure(blameOn ? blame : []));
		}
		if (blameOn && blameData && blameData.version === s.base && !s.inFlight && !s.queued && !s.conflict) {
			effects.push(blameEffect(blameData.data));
		}
		if (effects.length) { v.dispatch({ effects }); }
	}, [blameOn, blameData]);
	useEffect(() => {
		remoteProblems.current = diagnostics;
		view.current?.dispatch({ effects: remoteProblemsChanged.of(null) });
	}, [diagnostics]);
	useEffect(() => {
		if (themeState.current !== codeTheme) {
			themeState.current = codeTheme;
			view.current?.dispatch({ effects: theme.reconfigure(themeOf(codeTheme)) });
			keepSearchMatchColors();
		}
	}, [codeTheme]);
	useEffect(() => {
		if (applied.current.readOnly !== readOnly) {
			applied.current.readOnly = readOnly;
			view.current?.dispatch({ effects: readOnlyConf.reconfigure(EditorState.readOnly.of(readOnly)) });
		}
	}, [readOnly]);
	// 다른 곳(Design·VS Code)에서 바뀐 문서. 보낸 편집이 처리 중이면 그 결과(ack)가 기준이라 건너뛴다.
	useEffect(() => {
		const s = sync.current;
		if (!s.inFlight && !s.conflict && version > s.base) {
			load(text, version);
		}
	}, [text, version]);
	// Mapper ↔ 매퍼 XML 줄 옆 아이콘·Ctrl+hover 범위: 지금 문서 버전과 맞을 때 반영(비어 있으면 지움)
	useEffect(() => {
		const v = view.current, s = sync.current;
		if (!v || !remote) { return; }
		if (!mapperLinkData || !mapperLinkData.items.length) {
			v.dispatch({ effects: mapperLinksEffect([]) });
		} else if (mapperLinkData.version === s.base && !s.inFlight && !s.queued && !s.conflict) {
			v.dispatch({ effects: mapperLinksEffect(mapperLinkData.items) });
		}
	}, [mapperLinkData, remote, version]);

	const closeSymbols = () => {
		setSymbols(undefined);
		view.current?.focus();
	};
	const jumpToSymbol = (sym: CodeSymbol) => {
		setSymbols(undefined);
		const editor = view.current;
		if (!editor) { return; }
		const from = editor.state.selection;
		const to = EditorSelection.create([EditorSelection.range(sym.from, sym.to)]);
		showSelection(editor, to);
		jumped(() => showSelection(editor, from), () => showSelection(editor, to));
	};

	return <div className={editorClass(codeTheme)} style={codeVars(codeTheme)}>
		{notes.filter(Boolean).map(n => <div key={n} className="code-banner">{n}</div>)}
		{conflict && <div className="code-banner">원본이 다른 곳에서 바뀌어 이후 입력은 반영되지 않았습니다. 필요한 부분을 복사한 뒤 다시 불러와 주세요.
			<button onClick={() => {
				load(text, version);
				sync.current.conflict = false;
				setConflict(false);
			}}>다시 불러오기</button></div>}
		{symbols && <SymbolPicker symbols={symbols} onChoose={jumpToSymbol} onClose={closeSymbols} />}
		<div ref={host} className="code-host" />
	</div>;
});
