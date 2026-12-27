// API 탭 Body(요청·응답)용 CodeMirror 편집기: JSON·XML 문법 색, 들여쓰기 안내선(indentGuides), Tab/Shift+Tab 들여쓰기, 코드 테마 연동
import { useEffect, useRef } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { Compartment, EditorSelection, EditorState, Prec, countColumn, type Extension } from '@codemirror/state';
import { keymap, placeholder as cmPlaceholder, type Command } from '@codemirror/view';
import { indentLess, indentMore, redo } from '@codemirror/commands';
import { StreamLanguage, foldService, getIndentUnit, indentUnit } from '@codemirror/language';
import { xml } from '@codemirror/lang-xml';
import { tags as t } from '@lezer/highlight';
import { indentGuides } from '../editor/indentGuides';
import { codeVars, editorBase, editorClass, themeOf } from '../editor/themes';
import { isModKey } from '../keys';
import { useEditorStore } from '../store';

export type ApiCodeLang = 'json' | 'xml' | 'raw';

/** JSON 문법 색·자동 들여쓰기(표준 JSON + {{변수}} 자리 표시 지원, 새 패키지 없이 @codemirror/language StreamLanguage 사용) */
const jsonLanguage = StreamLanguage.define<{ depth: number }>({
	name: 'json',
	startState: () => ({ depth: 0 }),
	copyState: s => ({ depth: s.depth }),
	token(stream, state) {
		if (stream.eatSpace()) { return null; }
		if (stream.match(/^\{\{[^}]*\}\}/)) { return 'variable'; }
		const ch = stream.peek();
		if (ch === '"') {
			stream.next();
			while (!stream.eol()) {
				const c = stream.next();
				if (c === '\\') { stream.next(); } else if (c === '"') { break; }
			}
			return stream.match(/^\s*:/, false) ? 'property' : 'string';
		}
		if (stream.match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?=$|[\s,}\]])/)) { return 'number'; }
		if (stream.match(/^(?:true|false)(?=$|[\s,}\]])/)) { return 'bool'; }
		if (stream.match(/^null(?=$|[\s,}\]])/)) { return 'null'; }
		stream.next();
		if (ch === '{' || ch === '[') { state.depth++; return ch === '{' ? 'brace' : 'bracket'; }
		if (ch === '}' || ch === ']') { state.depth = Math.max(0, state.depth - 1); return ch === '}' ? 'brace' : 'bracket'; }
		return null;
	},
	indent: (state, textAfter, cx) => Math.max(0, state.depth - (/^\s*[}\]]/.test(textAfter) ? 1 : 0)) * cx.unit,
	tokenTable: {
		property: t.propertyName,
		string: t.string,
		number: t.number,
		bool: t.bool,
		null: t.null,
		variable: t.variableName,
		brace: t.brace,
		bracket: t.squareBracket,
	},
	languageData: { closeBrackets: { brackets: ['"', '[', '{'] } },
});

/** 대용량 JSON(예: 수 MB 응답)에서 접기 탐색이 UI를 멈추지 않도록 상한을 둔다 */
const MAX_FOLD_SCAN = 128 * 1024;

/** JSON 객체({})·배열([]) 여러 줄 접기·펼치기(문자열 안 괄호는 무시, iterRange로 대용량 응답도 복사 없이 탐색) */
const jsonFold = foldService.of((state, lineStart, lineEnd) => {
	if (lineEnd >= state.doc.length || lineEnd - lineStart > MAX_FOLD_SCAN) { return null; }
	const line = state.doc.sliceString(lineStart, lineEnd);
	const openers: { pos: number; close: string }[] = [];
	let inStr = false, esc = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (inStr) {
			if (esc) { esc = false; } else if (ch === '\\') { esc = true; } else if (ch === '"') { inStr = false; }
		} else if (ch === '"') {
			inStr = true;
		} else if (ch === '{' || ch === '[') {
			openers.push({ pos: lineStart + i, close: ch === '{' ? '}' : ']' });
		} else if ((ch === '}' || ch === ']') && openers.at(-1)?.close === ch) {
			openers.pop();
		}
	}
	const opener = openers.at(-1);
	if (!opener) { return null; }
	const stack = [opener.close];
	const iter = state.doc.iterRange(opener.pos + 1);
	let pos = opener.pos + 1;
	let scanned = 0;
	inStr = false;
	esc = false;
	while (!iter.next().done) {
		const chunk = iter.value;
		for (let i = 0; i < chunk.length; i++, pos++) {
			if (++scanned > MAX_FOLD_SCAN) { return null; }
			const ch = chunk[i];
			if (inStr) {
				if (esc) { esc = false; } else if (ch === '\\') { esc = true; } else if (ch === '"') { inStr = false; }
			} else if (ch === '"') {
				inStr = true;
			} else if (ch === '{' || ch === '[') {
				stack.push(ch === '{' ? '}' : ']');
			} else if (ch === '}' || ch === ']') {
				if (stack.at(-1) !== ch) { return null; }
				stack.pop();
				if (!stack.length) { return pos > lineEnd ? { from: opener.pos + 1, to: pos } : null; }
			}
		}
	}
	return null;
});

const langFor = (lang: ApiCodeLang): Extension => lang === 'json' ? [jsonLanguage, jsonFold] : lang === 'xml' ? xml() : [];

/** Tab(VS Code처럼): 포커스를 넘기지 않고 커서 자리에 다음 들여쓰기 칸까지 공백 삽입, 선택이 있으면 선택 줄 들여쓰기 */
const insertIndent: Command = view => {
	const { state } = view;
	if (state.readOnly) { return false; }
	if (state.selection.ranges.some(r => !r.empty)) { return indentMore(view); }
	const unit = getIndentUnit(state);
	view.dispatch(state.update(state.changeByRange(range => {
		const line = state.doc.lineAt(range.head);
		const insert = ' '.repeat(unit - countColumn(line.text.slice(0, range.head - line.from), state.tabSize) % unit);
		return { changes: { from: range.head, insert }, range: EditorSelection.cursor(range.head + insert.length) };
	}), { scrollIntoView: true, userEvent: 'input.indent' }));
	return true;
};

const editKeys = Prec.high(keymap.of([
	{ key: 'Tab', run: insertIndent, shift: indentLess },
	{ key: 'Mod-Shift-z', run: redo, preventDefault: true },
]));

/** 선택이 있으면 cm-has-selection(style.css가 현재 줄 배경을 걷어 Shift+Home·Shift+End 등 단일 줄 선택이 가려지지 않게) */
const selectionClass = EditorView.editorAttributes.compute(['selection'], (s): Record<string, string> => s.selection.main.empty ? {} : { class: 'cm-has-selection' });

const compactTheme = EditorView.theme({
	'&': { height: '100%' },
	'.cm-scroller': { overflow: 'auto' },
	'.cm-content': { padding: '6px 0' },
	'.cm-gutters': { borderRight: '1px solid color-mix(in srgb, var(--vscode-panel-border) 60%, transparent)' },
});

export function ApiCodeEditor({ value, lang, placeholder, readOnly = false, ariaLabel, onChange }: {
	value: string; lang: ApiCodeLang; placeholder?: string; readOnly?: boolean; ariaLabel: string; onChange?(value: string): void;
}) {
	const codeTheme = useEditorStore(s => s.codeTheme);
	const wordWrap = useEditorStore(s => s.codeOptions.wordWrap);
	const host = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView>(undefined);
	const onChangeRef = useRef(onChange);
	const external = useRef(false);
	const themeRef = useRef(codeTheme);
	const initial = useRef({ value, lang, placeholder, readOnly, ariaLabel, wordWrap });
	const comps = useRef({
		lang: new Compartment(),
		theme: new Compartment(),
		wrap: new Compartment(),
		placeholder: new Compartment(),
	});

	useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
	useEffect(() => { themeRef.current = codeTheme; }, [codeTheme]);

	useEffect(() => {
		const init = initial.current, c = comps.current;
		const view = new EditorView({
			parent: host.current!,
			doc: init.value,
			extensions: [
				basicSetup,
				editorBase,
				compactTheme,
				selectionClass,
				indentUnit.of('  '),
				EditorState.tabSize.of(2),
				indentGuides(),
				EditorView.contentAttributes.of({ 'aria-label': init.ariaLabel }),
				c.lang.of(langFor(init.lang)),
				c.theme.of(themeOf(themeRef.current)),
				c.wrap.of(init.wordWrap ? EditorView.lineWrapping : []),
				c.placeholder.of(init.placeholder ? cmPlaceholder(init.placeholder) : []),
				...(init.readOnly
					? [EditorState.readOnly.of(true)]
					: [editKeys, EditorView.domEventObservers({
						keydown: e => { if (isModKey(e, 'z') || isModKey(e, 'y')) { e.stopPropagation(); } },
					}), EditorView.updateListener.of(u => {
						// 바깥 값(다른 요청을 열 때)을 넣은 변경은 사용자 입력이 아니다 → 알리면 고친 것으로 잡힌다
						if (u.docChanged && !external.current) { onChangeRef.current?.(u.state.doc.toString()); }
					})]),
			],
		});
		viewRef.current = view;
		const observer = new MutationObserver(() => {
			if (themeRef.current.theme === 'vscode' && themeRef.current.dark === undefined) {
				view.dispatch({ effects: c.theme.reconfigure(themeOf(themeRef.current)) });
			}
		});
		observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
		return () => {
			observer.disconnect();
			view.destroy();
			viewRef.current = undefined;
		};
	}, []);

	useEffect(() => {
		const view = viewRef.current;
		if (!view || value === view.state.doc.toString()) { return; }
		external.current = true;
		try { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } }); } finally { external.current = false; }
	}, [value]);

	useEffect(() => {
		viewRef.current?.dispatch({ effects: comps.current.lang.reconfigure(langFor(lang)) });
	}, [lang]);

	useEffect(() => {
		viewRef.current?.dispatch({ effects: comps.current.theme.reconfigure(themeOf(codeTheme)) });
	}, [codeTheme]);

	useEffect(() => {
		viewRef.current?.dispatch({ effects: comps.current.wrap.reconfigure(wordWrap ? EditorView.lineWrapping : []) });
	}, [wordWrap]);

	useEffect(() => {
		viewRef.current?.dispatch({ effects: comps.current.placeholder.reconfigure(placeholder ? cmPlaceholder(placeholder) : []) });
	}, [placeholder]);

	return <div ref={host} className={`${editorClass(codeTheme)} api-test-editor${readOnly ? ' readonly' : ''}`} style={codeVars(codeTheme)} />;
}
