// 코드 편집기 미니맵(막대형): 글자 대신 낱말마다 그 색의 막대를 그린다(VS Code minimap.renderCharacters: false처럼).
// 큰 흐름·오류 위치 보기용. 미니맵에 그릴 범위까지 문법을 읽고(유휴 시간에 최대 4ms씩), 준비되면 색칠한다.
// 입력은 잠깐 멈춘 뒤, 스크롤은 프레임당 한 번 다시 그린다. 숨은 탭은 그리지 않는다
import { ensureSyntaxTree, foldedRanges, highlightingFor, language, syntaxTree } from '@codemirror/language';
import { forEachDiagnostic } from '@codemirror/lint';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import type { EditorState } from '@codemirror/state';
import { highlightTree, type Highlighter } from '@lezer/highlight';
import { capturePointer } from '../ui/pointerCapture';
import { changedRanges, changesVersion } from './changes';

/** 미니맵 폭(CSS px). 글자 하나 1px, 줄 하나 LINE px */
const MINIMAP_WIDTH = 72;
const LINE = 2;
const PAD = 4;
/** 입력이 이만큼 멈추면 다시 그림 */
const TYPING_DELAY = 150;
/** 오류·경고 색: 오른쪽 끝 표시, 줄 배경 */
const MARK = { error: '#f14c4c', other: '#cca700' };
const LINE_TINT = { error: 'rgba(244, 71, 71, .35)', other: 'rgba(204, 167, 0, .3)' };
const severity = (d: { severity: string }) => d.severity === 'error' ? 'error' : 'other';
/** 탭은 다음 탭 칸까지 */
const nextColumn = (col: number, ch: string | undefined, tab: number) => ch === '\t' ? col + tab - col % tab : col + 1;
const parseRgb = (css: string): [number, number, number] | undefined => {
	const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(css);
	return m ? [+m[1], +m[2], +m[3]] : undefined;
};
/** 밝은 테마의 어두운 기본 글자색인지 판별(미니맵 막대 명암 보정용) */
const isDarkColor = (css: string) => {
	const rgb = parseRgb(css);
	return !!rgb && (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000 < 128;
};
/** 무채색(검정·회색·흰색) 토큰인지 판별: 기본 글자·주석 등은 강조 색보다 옅게 그려 뭉침을 줄인다 */
const isNeutralColor = (css: string) => {
	const rgb = parseRgb(css);
	return !!rgb && Math.max(...rgb) - Math.min(...rgb) < 22;
};

/**
 * 미니맵 줄(row, 1부터) ↔ 문서 줄. 접은 곳은 편집기처럼 첫 줄만 남기고 나머지 줄을 뺀다(VS Code처럼).
 * 그러지 않으면 접힌 곳을 지나며 스크롤할 때 그림이 접힌 줄 수만큼 툭 건너뛴다
 */
class Rows {
	/** 숨은 문서 줄 구간(양끝 포함, 순서대로·겹치지 않게) */
	readonly hidden: [number, number][] = [];
	readonly total: number;
	constructor(state: EditorState) {
		const { doc } = state;
		foldedRanges(state).between(0, doc.length, (from, to) => {
			const a = doc.lineAt(from).number + 1, b = doc.lineAt(to).number, last = this.hidden.at(-1);
			if (b < a) { return; }
			if (last && a <= last[1] + 1) { last[1] = Math.max(last[1], b); } else { this.hidden.push([a, b]); }
		});
		this.total = doc.lines - this.hidden.reduce((sum, [a, b]) => sum + b - a + 1, 0);
	}
	/** 문서 줄 → 미니맵 줄. 숨은 줄이면 그 접기의 첫 줄 */
	row(line: number): number {
		let skipped = 0;
		for (const [a, b] of this.hidden) {
			if (line < a) { break; }
			if (line <= b) { return a - 1 - skipped; }
			skipped += b - a + 1;
		}
		return line - skipped;
	}
	/** 미니맵 줄 → 문서 줄 */
	line(row: number): number {
		let line = row;
		for (const [a, b] of this.hidden) {
			if (line < a) { break; }
			line += b - a + 1;
		}
		return line;
	}
	visible(line: number): boolean {
		return !this.hidden.some(([a, b]) => line >= a && line <= b);
	}
}

const minimapPlugin = ViewPlugin.fromClass(class {
	readonly dom: HTMLElement;
	readonly canvas: HTMLCanvasElement;
	readonly slider: HTMLElement;
	readonly resize: ResizeObserver;
	/** 미니맵 맨 위에 그린 자리(0부터 센 미니맵 줄, 소수) */
	offset = 0;
	/** 접기를 뺀 줄 대응(문서·접기가 바뀔 때만 다시 만든다) */
	rowsOf?: { doc: EditorState['doc']; folds: ReturnType<typeof foldedRanges>; rows: Rows };
	frame = 0;
	idle = 0;
	parseTo = 0;
	parsedTo = 0;
	tree?: ReturnType<typeof syntaxTree>;
	timer = 0;
	/** 테마가 바뀌면 비움: 문법 class → 색 */
	colors = new Map<string, string>();
	probe: HTMLElement;
	readonly onScroll = () => this.schedule();
	drag?: { y: number; top: number; scale: number };
	/** 그린 오류 표시·Git 변경(바뀌면 다시 그림) */
	problems = '';
	changes: unknown = null;
	/** Git 변경 색(테마가 바뀔 때만 잰다): 추가·수정·삭제 */
	changeColors = { added: '', modified: '', deleted: '' };
	/** 막대를 미리 그려 둔 그림(보이는 줄 위아래로 한 화면씩 더). 스크롤은 여기서 잘라 붙이기만 한다 */
	tile = document.createElement('canvas');
	tileStart = 0;
	tileRows = 0;
	/** 그림을 다시 그려야 함(문서·테마·오류·크기가 바뀜) */
	stale = true;
	/** 스크롤바 폭·기본 글자색: 크기·테마가 바뀔 때만 잰다(스크롤마다 레이아웃·스타일 계산을 하지 않게) */
	scrollbar = 0;
	textColor = '';
	/** 입력 중(이 시각까지)에는 그림을 새로 그리지 않고 있던 것을 쓴다: 키마다 높이·화면 범위가 바뀌어 그리기가 불려도 */
	typingUntil = 0;

	constructor(readonly view: EditorView) {
		this.dom = document.createElement('div');
		this.dom.className = 'cm-minimap';
		this.canvas = this.dom.appendChild(document.createElement('canvas'));
		this.slider = this.dom.appendChild(Object.assign(document.createElement('div'), { className: 'cm-minimap-slider' }));
		this.probe = Object.assign(document.createElement('span'), { className: 'cm-minimap-probe' });
		view.dom.appendChild(this.dom);
		this.resize = new ResizeObserver(() => { this.stale = true; this.schedule(); });
		this.resize.observe(this.dom);
		view.scrollDOM.addEventListener('scroll', this.onScroll, { passive: true });
		this.dom.addEventListener('pointerdown', this.onDown);
		this.schedule();
	}

	update(u: ViewUpdate) {
		if (u.transactions.some(tr => tr.reconfigured)) { this.colors.clear(); this.textColor = ''; this.stale = true; }
		if (u.geometryChanged) { this.textColor = ''; this.stale = true; }
		// 접거나 펼치면 그릴 줄이 바뀐다
		if (foldedRanges(u.startState) !== foldedRanges(u.state)) { this.stale = true; this.schedule(); }
		if (u.docChanged || u.startState.facet(language) !== u.state.facet(language)) {
			cancelIdleCallback(this.idle); this.idle = 0; this.parsedTo = 0; this.parseTo = 0; this.tree = undefined;
		}
		if (u.docChanged) {
			this.stale = true;
			// 입력 중에는 막대 자리만 맞추고(슬라이더) 다시 그리기는 잠깐 뒤에
			this.typingUntil = performance.now() + TYPING_DELAY;
			clearTimeout(this.timer);
			this.timer = window.setTimeout(() => this.schedule(), TYPING_DELAY);
		} else if (problemsOf(u.state) !== this.problems || changesVersion(u.state) !== this.changes) {
			this.stale = true;
			this.schedule();
		} else if (u.geometryChanged || u.viewportChanged || u.transactions.some(tr => tr.reconfigured)) {
			this.schedule();
		}
	}

	rows(): Rows {
		const { state } = this.view, folds = foldedRanges(state), cached = this.rowsOf;
		if (cached?.doc === state.doc && cached.folds === folds) { return cached.rows; }
		const rows = new Rows(state);
		this.rowsOf = { doc: state.doc, folds, rows };
		return rows;
	}

	schedule() {
		if (this.frame) { return; }
		this.frame = requestAnimationFrame(() => { this.frame = 0; this.draw(); });
	}

	/** 미니맵 배치: 문서가 다 들어가면 1번 줄부터, 아니면 슬라이더가 스크롤 비율만큼 내려가고 그 밑에 보이는 줄이 오게 */
	layout() {
		// 실제 높이를 내림: clientHeight는 반올림이라 화면 배율 125% 등(소수 px)에서 실제보다 커서 맨 끝 슬라이더가 삐져나간다(바깥 스크롤바)
		const v = this.view, sc = v.scrollDOM, height = Math.floor(this.dom.getBoundingClientRect().height), lines = this.rows(), total = lines.total;
		const rows = Math.floor(height / LINE);
		// 화면 맨 위 줄(0부터, 그 줄 안에서 내려간 만큼 소수). 정수 줄로만 맞추면 스크롤 중에 그림이 한 줄씩 앞뒤로 튀어 움찔거린다
		const block = v.lineBlockAtHeight(sc.scrollTop);
		const first = lines.row(v.state.doc.lineAt(block.from).number) - 1 + Math.min(1, Math.max(0, (sc.scrollTop - block.top) / Math.max(1, block.height)));
		// 슬라이더 높이는 화면에 들어가는 줄 수로 고정(걸친 줄 수로 재면 40↔41로 바뀌며 높이가 흔들린다)
		const sliderRows = Math.max(1, Math.min(rows, Math.round(sc.clientHeight / v.defaultLineHeight))), sliderHeight = sliderRows * LINE;
		const place = (offset: number, sliderTop: number) => ({ offset, start: Math.floor(offset) + 1, rows, sliderTop: Math.min(Math.max(0, sliderTop), height - sliderHeight), sliderHeight });
		if (total <= rows) {
			return { ...place(0, first * LINE), lines, fits: true };
		}
		// 슬라이더는 스크롤 비율만큼 내려가고, 그림은 슬라이더 안에 보이는 줄이 오게 옮긴다(맨 끝에서 마지막 줄이 미니맵 바닥). 슬라이더는 미니맵 밖으로 안 나감(바깥 스크롤바)
		const range = Math.max(1, sc.scrollHeight - sc.clientHeight), ratio = Math.min(1, sc.scrollTop / range);
		const offset = Math.min(Math.max(0, first - ratio * (height - sliderHeight) / LINE), total - height / LINE);
		return { ...place(offset, (first - offset) * LINE), lines, fits: false };
	}

	draw() {
		const v = this.view;
		// 숨은 탭(display:none): 보일 때 크기가 바뀌며 다시 불린다
		if (!v.dom.offsetParent) { return; }
		if (!this.textColor) {
			this.textColor = getComputedStyle(v.contentDOM).color;
			const css = getComputedStyle(this.dom);
			for (const kind of ['added', 'modified', 'deleted'] as const) { this.changeColors[kind] = css.getPropertyValue(`--minimap-${kind}`).trim(); }
			// 스크롤바 왼쪽, 스크롤 영역 높이만(위 검색창 같은 패널을 가리지 않게). 스크롤바 폭은 테마·OS마다 다름
			const sc = v.scrollDOM;
			this.scrollbar = sc.offsetWidth - sc.clientWidth;
			Object.assign(this.dom.style, { right: `${this.scrollbar}px`, top: `${sc.offsetTop}px`, bottom: `${v.dom.clientHeight - sc.offsetTop - sc.offsetHeight}px` });
		}
		const { offset, start, rows, sliderTop, sliderHeight, lines } = this.layout();
		this.offset = offset;
		Object.assign(this.slider.style, { top: `${sliderTop}px`, height: `${sliderHeight}px` });
		const ratio = window.devicePixelRatio || 1, width = this.dom.clientWidth, height = this.dom.clientHeight;
		if (width <= 0 || height <= 0) { return; }
		if (this.canvas.width !== Math.round(width * ratio) || this.canvas.height !== Math.round(height * ratio)) {
			// 보이는 크기는 CSS(100%)가 미니맵에 맞춘다: clientHeight는 반올림이라 배율 125% 등에서 px로 박으면 1px 미만 삐져나가 바깥 스크롤이 생긴다
			Object.assign(this.canvas, { width: Math.round(width * ratio), height: Math.round(height * ratio) });
			this.stale = true;
		}
		const total = lines.total;
		const typing = performance.now() < this.typingUntil && this.tileRows > 0;
		if ((this.stale && !typing) || start < this.tileStart || Math.min(total + 1, start + rows + 1) > this.tileStart + this.tileRows) {
			this.paintTile(Math.max(1, start - rows), Math.min(total, start + rows * 2), width, ratio, lines);
		}
		const g = this.canvas.getContext('2d')!;
		g.setTransform(1, 0, 0, 1, 0, 0);
		g.clearRect(0, 0, this.canvas.width, this.canvas.height);
		// 소수 줄만큼 옮겨 붙이되 장치 픽셀에 맞춘다(소수 픽셀이면 막대가 흐려진다)
		const y = Math.round((offset + 1 - this.tileStart) * LINE * ratio), h = Math.min(this.canvas.height, this.tile.height - y);
		if (h > 0) { g.drawImage(this.tile, 0, y, this.tile.width, h, 0, 0, this.tile.width, h); }
		// 오른쪽 끝: 파일 전체에서의 오류·경고 위치(미니맵이 다 안 들어가도 보이게)
		g.setTransform(ratio, 0, 0, ratio, 0, 0);
		forEachDiagnostic(v.state, (d, dFrom) => {
			g.fillStyle = MARK[severity(d)];
			g.fillRect(width - 3, Math.min(height - 3, (lines.row(v.state.doc.lineAt(dFrom).number) - 1) / total * height), 3, 3);
		});
	}

	/**
	 * first~last 미니맵 줄의 막대를 미리 그림에 그린다. 그림이 그대로 쓸 만하면(내용이 안 바뀜) 겹치는 줄은 옮겨 붙이고 새로 보이는 줄만 그린다
	 * (스크롤로 범위를 벗어날 때 한 프레임이 길어지지 않게)
	 */
	paintTile(first: number, last: number, width: number, ratio: number, lines = this.rows()) {
		const state = this.view.state;
		this.parse(state.doc.line(lines.line(last)).to);
		const tree = this.tree ?? syntaxTree(state);
		const old = this.tile, oldFirst = this.tileStart, oldLast = this.tileStart + this.tileRows - 1;
		const reuse = !this.stale && this.tileRows > 0 && old.width === Math.round(width * ratio) && first <= oldLast && last >= oldFirst;
		const tile = document.createElement('canvas');
		Object.assign(tile, { width: Math.round(width * ratio), height: Math.max(1, Math.round((last - first + 1) * LINE * ratio)) });
		const g = tile.getContext('2d')!;
		if (reuse) {
			g.drawImage(old, 0, (oldFirst - first) * LINE * ratio);
			if (first < oldFirst) { this.paintLines(g, first, first, oldFirst - 1, width, ratio, tree, lines); }
			if (last > oldLast) { this.paintLines(g, first, oldLast + 1, last, width, ratio, tree, lines); }
		} else {
			this.paintLines(g, first, first, last, width, ratio, tree, lines);
		}
		this.tile = tile;
		this.stale = false;
		this.problems = problemsOf(this.view.state);
		this.changes = changesVersion(this.view.state);
		this.tileStart = first;
		this.tileRows = last - first + 1;
	}

	/** 스크롤 프레임 밖에서 필요한 범위만 파싱한다. 완료될 때 한 번 다시 색칠한다. */
	parse(to: number) {
		if (to <= this.parsedTo || !this.view.state.facet(language)) { return; }
		this.parseTo = Math.max(this.parseTo, to);
		if (this.idle) { return; }
		this.idle = requestIdleCallback(deadline => {
			this.idle = 0;
			if (!this.view.dom.offsetParent || performance.now() < this.typingUntil) { this.stale = true; return; }
			const budget = Math.min(4, deadline.timeRemaining());
			if (budget < 1) { this.parse(this.parseTo); return; }
			const tree = ensureSyntaxTree(this.view.state, this.parseTo, budget);
			if (!tree) { this.parse(this.parseTo); return; }
			this.tree = tree;
			this.parsedTo = this.parseTo;
			this.stale = true;
			this.schedule();
		});
	}

	/** 그림(첫 미니맵 줄 top) 위에 r0~r1 미니맵 줄의 막대를 그린다. 접혀 숨은 문서 줄은 건너뛴다 */
	paintLines(g: CanvasRenderingContext2D, top: number, r0: number, r1: number, width: number, ratio: number, tree: ReturnType<typeof syntaxTree>, lines: Rows) {
		const v = this.view, doc = v.state.doc, tab = v.state.tabSize, cols = width - PAD - 4;
		const a = lines.line(r0), b = lines.line(r1), yOf = (n: number) => (lines.row(n) - top) * LINE;
		// 줄마다 1 장치픽셀 이상 여백이 남도록 막대 높이를 픽셀 경계에 맞춘다(줄끼리 뭉쳐 보이지 않게)
		const barH = Math.max(1, Math.floor(LINE * ratio * .55)) / ratio;
		const lightTheme = isDarkColor(this.textColor);
		const plainAlpha = lightTheme ? .28 : .36;
		const syntaxAlpha = lightTheme ? .52 : .62;
		g.setTransform(ratio, 0, 0, ratio, 0, 0);
		g.globalAlpha = 1;
		const from = doc.line(a).from, to = doc.line(b).to;
		// 오류·경고 줄: 옅은 배경
		forEachDiagnostic(v.state, (d, dFrom) => {
			const n = doc.lineAt(dFrom).number;
			if (dFrom < from || dFrom > to || !lines.visible(n)) { return; }
			g.fillStyle = LINE_TINT[severity(d)];
			g.fillRect(0, yOf(n), width, LINE);
		});
		// Git 변경: 왼쪽 끝 막대(VS Code 미니맵 거터처럼). 삭제는 지워진 자리(줄 위 경계)에 짧은 선
		for (const { from: c0, to: c1, kind } of changedRanges(v.state)) {
			if (c1 < a || c0 > b) { continue; }
			g.fillStyle = this.changeColors[kind];
			if (kind === 'deleted') { g.fillRect(0, yOf(c0) - 1, PAD - 1, 2); continue; }
			for (let n = Math.max(a, c0), end = Math.min(b, c1); n <= end; n++) {
				if (lines.visible(n)) { g.fillRect(0, yOf(n), 2, LINE); }
			}
		}
		// 한 줄 안에서 순서대로 열 위치를 이어 계산해 중복 스캔을 피한다
		let curLineNo = -1, curIndex = 0, curCol = 0;
		const colAt = (line: { number: number; from: number; text: string }, pos: number) => {
			const target = pos - line.from;
			if (curLineNo !== line.number || target < curIndex) {
				curLineNo = line.number; curIndex = 0; curCol = 0;
			}
			while (curIndex < target && curIndex < line.text.length && curCol < cols) {
				curCol = nextColumn(curCol, line.text[curIndex++], tab);
			}
			return curCol;
		};
		// 겹치지 않게 한 번만 그린다(기본색 위에 문법색을 덧칠하면 밝은 테마에서 검게 뭉친다). 공백으로 나눠 낱말 모양을 살린다
		const paintRange = (start: number, end: number, color: string, alpha: number) => {
			if (start >= end) { return; }
			g.fillStyle = color;
			g.globalAlpha = alpha;
			for (let n = doc.lineAt(start).number, endLine = doc.lineAt(end).number; n <= endLine; n++) {
				if (!lines.visible(n)) { continue; }
				const line = doc.line(n), s0 = Math.max(start, line.from), e0 = Math.min(end, line.to);
				if (s0 >= e0) { continue; }
				let col = colAt(line, s0);
				if (col >= cols) { continue; }
				const y = yOf(n), fromI = s0 - line.from, toI = e0 - line.from;
				let run = -1;
				for (let i = fromI; i <= toI && col <= cols; i++) {
					const ch = i < toI ? line.text[i] : undefined;
					const space = ch === undefined || ch === ' ' || ch === '\t';
					if (space && run >= 0) { g.fillRect(PAD + run, y, Math.min(col, cols) - run, barH); run = -1; }
					else if (!space && run < 0) { run = col; }
					if (i < toI) { col = nextColumn(col, ch, tab); }
				}
				if (run >= 0) { g.fillRect(PAD + run, y, Math.min(col, cols) - run, barH); }
				curLineNo = line.number; curIndex = toI; curCol = col;
			}
		};
		const highlighter: Highlighter = { style: tags => highlightingFor(v.state, tags) };
		let cursor = from;
		highlightTree(tree, highlighter, (s, e, cls) => {
			const s0 = Math.max(s, from), e0 = Math.min(e, to);
			if (s0 > cursor) { paintRange(cursor, s0, this.textColor, plainAlpha); }
			if (e0 > s0) {
				const c = this.color(cls);
				paintRange(s0, e0, c, c === this.textColor || isNeutralColor(c) ? plainAlpha : syntaxAlpha);
			}
			if (e0 > cursor) { cursor = e0; }
		}, from, to);
		if (cursor < to) { paintRange(cursor, to, this.textColor, plainAlpha); }
		g.globalAlpha = 1;
	}

	/** 문법 class의 글자색: 편집기(테마 범위) 안, 편집 영역 밖에 잠깐 넣어 잰다(편집 영역은 CodeMirror가 변화를 지켜봄). 테마가 바뀌면 다시 */
	color(cls: string) {
		let c = this.colors.get(cls);
		if (!c) {
			this.probe.className = `cm-minimap-probe ${cls}`;
			this.dom.appendChild(this.probe);
			c = getComputedStyle(this.probe).color;
			this.probe.remove();
			this.colors.set(cls, c);
		}
		return c;
	}

	/** 슬라이더 끌기: 스크롤. 다른 곳 클릭: 그 줄이 가운데 오게 */
	readonly onDown = (e: PointerEvent) => {
		if (e.button !== 0) { return; }
		e.preventDefault();
		const v = this.view, sc = v.scrollDOM, rect = this.dom.getBoundingClientRect(), y = e.clientY - rect.top;
		const { sliderTop, sliderHeight, fits, lines } = this.layout();
		if (y < sliderTop || y > sliderTop + sliderHeight) {
			const line = lines.line(Math.min(lines.total, Math.max(1, Math.floor(this.offset + y / LINE) + 1)));
			const block = v.lineBlockAt(v.state.doc.line(line).from);
			sc.scrollTop = block.top - sc.clientHeight / 2;
		}
		const total = lines.total;
		// 끈 픽셀 → 스크롤: 다 들어가면 줄 비율, 아니면 슬라이더가 움직일 수 있는 거리 비율
		const scale = fits ? sc.scrollHeight / (total * LINE) : Math.max(1, sc.scrollHeight - sc.clientHeight) / Math.max(1, rect.height - sliderHeight);
		this.drag = { y: e.clientY, top: sc.scrollTop, scale };
		capturePointer({ currentTarget: this.dom, pointerId: e.pointerId });
		this.dom.classList.add('dragging');
		const stop = new AbortController(), { signal } = stop;
		const up = () => { this.drag = undefined; this.dom.classList.remove('dragging'); stop.abort(); };
		this.dom.addEventListener('pointermove', ev => { if (this.drag) { sc.scrollTop = this.drag.top + (ev.clientY - this.drag.y) * this.drag.scale; } }, { signal });
		this.dom.addEventListener('pointerup', up, { signal });
		this.dom.addEventListener('pointercancel', up, { signal });
	};

	destroy() {
		this.resize.disconnect();
		cancelAnimationFrame(this.frame);
		cancelIdleCallback(this.idle);
		clearTimeout(this.timer);
		this.view.scrollDOM.removeEventListener('scroll', this.onScroll);
		this.dom.remove();
	}
});

/** 오류·경고 위치 요약(몇 개 안 됨): 바뀌었으면 다시 그린다 */
function problemsOf(state: EditorView['state']) {
	let sig = '';
	forEachDiagnostic(state, (d, from) => { sig += `${from}${d.severity[0]},`; });
	return sig;
}

/** 켜면: 미니맵 + 그 폭만큼 내용 오른쪽 여백(줄바꿈도 그 앞에서) */
export const minimap = [minimapPlugin, EditorView.theme({ '.cm-scroller': { paddingRight: `${MINIMAP_WIDTH}px` } })];
