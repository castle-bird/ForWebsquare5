import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { clsx } from 'clsx';
import type { XmlNode } from '../../core/xmlModel';
import { boxSides, normalizeLength, parseStyle, setBoxSide, setStyle, toHexColor, type BoxSide } from '../../core/style';
import { node as nodeSelector } from '../design/canvasDom';
import { matchedCssRules, type MatchedCssRule } from '../design/cssRules';
import { post, useEditorStore } from '../store';
import { EditBox } from './editBox';

type Edit = (attr: string, value: string | undefined) => void;

interface ComputedSnapshot {
	marginTop: string; marginRight: string; marginBottom: string; marginLeft: string;
	paddingTop: string; paddingRight: string; paddingBottom: string; paddingLeft: string;
	width: string; height: string;
	display: string; position: string;
	color: string; backgroundColor: string;
	fontFamily: string; fontSize: string; fontWeight: string; lineHeight: string; textAlign: string;
	borderRadius: string; opacity: string;
}

const DISPLAY_OPTIONS = ['', 'block', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline', 'none'] as const;
const POSITION_OPTIONS = ['', 'static', 'relative', 'absolute', 'fixed', 'sticky'] as const;
const OVERFLOW_OPTIONS = ['', 'visible', 'hidden', 'auto', 'scroll'] as const;
const FLEX_DIR_OPTIONS = ['', 'row', 'column', 'row-reverse', 'column-reverse'] as const;
const JUSTIFY_OPTIONS = ['', 'flex-start', 'center', 'flex-end', 'space-between', 'space-around', 'space-evenly'] as const;
const ALIGN_ITEMS_OPTIONS = ['', 'stretch', 'flex-start', 'center', 'flex-end', 'baseline'] as const;
const FONT_WEIGHT_OPTIONS = ['', '400', '500', '600', '700', 'bold', 'normal'] as const;
const TEXT_ALIGNS: readonly { value: string; label: string; icon: string }[] = [
	{ value: 'left', label: '왼쪽 정렬', icon: 'left' },
	{ value: 'center', label: '가운데 정렬', icon: 'center' },
	{ value: 'right', label: '오른쪽 정렬', icon: 'right' },
	{ value: 'justify', label: '양쪽 정렬', icon: 'justify' },
];

function shortPx(raw: string | undefined, zeroAsDash = false): string {
	if (!raw) { return ''; }
	const m = /^(-?\d+(?:\.\d+)?)px$/.exec(raw.trim());
	if (!m) { return raw; }
	const n = Math.round(Number(m[1]) * 10) / 10;
	if (zeroAsDash && n === 0) { return '–'; }
	return `${n}px`;
}

function stepLength(current: string, fallback: string | undefined, delta: number): string {
	const source = current.trim() || fallback?.trim() || '0px';
	const m = /^(-?\d+(?:\.\d+)?)(px|%|em|rem|vw|vh)?$/.exec(source);
	if (!m) { return current; }
	const next = Math.round((Number(m[1]) + delta) * 10) / 10;
	const unit = m[2] ?? 'px';
	return next === 0 && unit === 'px' ? '0' : `${next}${unit}`;
}

function firstFont(raw: string | undefined): string {
	const first = raw?.split(',')[0]?.trim().replace(/^["']|["']$/g, '');
	return first || 'sans-serif';
}

function readComputed(el: HTMLElement): ComputedSnapshot {
	const cs = getComputedStyle(el);
	const rect = el.getBoundingClientRect();
	return {
		marginTop: cs.marginTop, marginRight: cs.marginRight, marginBottom: cs.marginBottom, marginLeft: cs.marginLeft,
		paddingTop: cs.paddingTop, paddingRight: cs.paddingRight, paddingBottom: cs.paddingBottom, paddingLeft: cs.paddingLeft,
		width: rect.width ? `${Math.round(rect.width)}px` : cs.width,
		height: rect.height ? `${Math.round(rect.height)}px` : cs.height,
		display: cs.display, position: cs.position,
		color: cs.color, backgroundColor: cs.backgroundColor,
		fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight, lineHeight: cs.lineHeight, textAlign: cs.textAlign,
		borderRadius: cs.borderRadius, opacity: cs.opacity,
	};
}

export function StylePane({ node, designVisible = true, onEdit }: { node: XmlNode; designVisible?: boolean; onEdit: Edit }) {
	const styles = useEditorStore(s => s.styles);
	const docVersion = useEditorStore(s => s.doc?.version);
	const map = useMemo(() => parseStyle(node.attrs.style), [node.attrs.style]);
	const margin = useMemo(() => boxSides(node.attrs.style, 'margin'), [node.attrs.style]);
	const padding = useMemo(() => boxSides(node.attrs.style, 'padding'), [node.attrs.style]);

	const [computed, setComputed] = useState<ComputedSnapshot>();
	const [matched, setMatched] = useState<MatchedCssRule[]>([]);
	const [hasCanvasEl, setHasCanvasEl] = useState(true);

	useEffect(() => {
		if (!designVisible) { return; }
		const frame = requestAnimationFrame(() => {
			const el = document.querySelector('.canvas-host')?.shadowRoot?.querySelector<HTMLElement>(nodeSelector(node.index));
			if (!el) {
				setHasCanvasEl(false);
				setComputed(undefined);
				setMatched([]);
				return;
			}
			setHasCanvasEl(true);
			setComputed(readComputed(el));
			setMatched(matchedCssRules(el, styles?.rules ?? [], node.attrs.style));
		});
		return () => cancelAnimationFrame(frame);
	}, [node.index, node.attrs.style, node.attrs.class, styles, docVersion, designVisible]);

	const commitProps = (props: Record<string, string | undefined>) => {
		const next = setStyle(node.attrs.style, props);
		onEdit('style', next || undefined);
	};
	const commitProp = (prop: string, value: string | undefined) => commitProps({ [prop]: value });
	const commitBox = (kind: 'margin' | 'padding', side: BoxSide, value: string | undefined) => {
		const next = setBoxSide(node.attrs.style, kind, side, value);
		onEdit('style', next || undefined);
	};

	const displayVal = map.get('display') ?? '';
	const effectiveDisplay = displayVal || computed?.display || '';
	const showFlex = effectiveDisplay === 'flex' || effectiveDisplay === 'inline-flex'
		|| map.has('flex-direction') || map.has('justify-content') || map.has('align-items') || map.has('gap');

	const positionVal = map.get('position') ?? '';
	const effectivePosition = positionVal || computed?.position || '';
	const showOffsets = (effectivePosition !== '' && effectivePosition !== 'static')
		|| map.has('top') || map.has('right') || map.has('bottom') || map.has('left') || map.has('z-index');

	const textAlignVal = map.get('text-align') ?? '';

	return (
		<div className="style-pane">
			<StyleSection title="인라인 Style" action={node.attrs.style ? <button type="button" className="icon style-clear-btn codicon codicon-clear-all" title="인라인 style 전체 지우기" aria-label="인라인 style 전체 지우기" onClick={() => onEdit('style', undefined)} /> : undefined}>
				<RawStyleField key={node.index} value={node.attrs.style} onCommit={v => onEdit('style', v)} />
			</StyleSection>

			<StyleSection title="여백 · 크기">
				<div className="style-grid">
					<StyleField label="너비 (width)">
						<StyleLengthInput aria-label="width" value={map.get('width')} placeholder={shortPx(computed?.width) || 'auto'} fallbackStep={computed?.width} onCommit={v => commitProp('width', v)} />
					</StyleField>
					<StyleField label="높이 (height)">
						<StyleLengthInput aria-label="height" value={map.get('height')} placeholder={shortPx(computed?.height) || 'auto'} fallbackStep={computed?.height} onCommit={v => commitProp('height', v)} />
					</StyleField>
				</div>
				<div className="style-field">
					<span className="style-field-label">margin (상 · 우 · 하 · 좌)</span>
					<div className="style-grid style-grid-4">
						<StyleLengthInput aria-label="margin-top" title="margin-top (상)" value={margin.top} placeholder={shortPx(computed?.marginTop, true)} fallbackStep={computed?.marginTop} onCommit={v => commitBox('margin', 'top', v)} />
						<StyleLengthInput aria-label="margin-right" title="margin-right (우)" value={margin.right} placeholder={shortPx(computed?.marginRight, true)} fallbackStep={computed?.marginRight} onCommit={v => commitBox('margin', 'right', v)} />
						<StyleLengthInput aria-label="margin-bottom" title="margin-bottom (하)" value={margin.bottom} placeholder={shortPx(computed?.marginBottom, true)} fallbackStep={computed?.marginBottom} onCommit={v => commitBox('margin', 'bottom', v)} />
						<StyleLengthInput aria-label="margin-left" title="margin-left (좌)" value={margin.left} placeholder={shortPx(computed?.marginLeft, true)} fallbackStep={computed?.marginLeft} onCommit={v => commitBox('margin', 'left', v)} />
					</div>
				</div>
				<div className="style-field">
					<span className="style-field-label">padding (상 · 우 · 하 · 좌)</span>
					<div className="style-grid style-grid-4">
						<StyleLengthInput aria-label="padding-top" title="padding-top (상)" value={padding.top} placeholder={shortPx(computed?.paddingTop, true)} fallbackStep={computed?.paddingTop} onCommit={v => commitBox('padding', 'top', v)} />
						<StyleLengthInput aria-label="padding-right" title="padding-right (우)" value={padding.right} placeholder={shortPx(computed?.paddingRight, true)} fallbackStep={computed?.paddingRight} onCommit={v => commitBox('padding', 'right', v)} />
						<StyleLengthInput aria-label="padding-bottom" title="padding-bottom (하)" value={padding.bottom} placeholder={shortPx(computed?.paddingBottom, true)} fallbackStep={computed?.paddingBottom} onCommit={v => commitBox('padding', 'bottom', v)} />
						<StyleLengthInput aria-label="padding-left" title="padding-left (좌)" value={padding.left} placeholder={shortPx(computed?.paddingLeft, true)} fallbackStep={computed?.paddingLeft} onCommit={v => commitBox('padding', 'left', v)} />
					</div>
				</div>
			</StyleSection>

			<StyleSection title="글꼴">
				<div className="style-grid">
					<StyleField label="폰트">
						<StyleTextInput aria-label="font-family" value={map.get('font-family')} placeholder={firstFont(computed?.fontFamily)} onCommit={v => commitProp('font-family', v)} />
					</StyleField>
					<StyleColorField label="글자색" prop="color" value={map.get('color')} computed={computed?.color} fallbackHex="#000000" onCommit={v => commitProp('color', v)} />
				</div>
				<div className="style-grid">
					<StyleField label="크기">
						<StyleLengthInput aria-label="font-size" value={map.get('font-size')} placeholder={shortPx(computed?.fontSize)} fallbackStep={computed?.fontSize} onCommit={v => commitProp('font-size', v)} />
					</StyleField>
					<StyleSelect label="굵기" value={map.get('font-weight') ?? ''} options={FONT_WEIGHT_OPTIONS} placeholder={computed?.fontWeight} onChange={v => commitProp('font-weight', v)} />
				</div>
				<div className="style-grid">
					<StyleField label="줄 높이">
						<StyleTextInput aria-label="line-height" value={map.get('line-height')} placeholder={shortPx(computed?.lineHeight)} onCommit={v => commitProp('line-height', v)} />
					</StyleField>
					<StyleField label="정렬">
						<div className="style-align" role="group" aria-label="text-align">
							{TEXT_ALIGNS.map(a => (
								<button key={a.value} type="button" className={clsx('style-align-btn', { active: textAlignVal === a.value })}
									title={a.label} aria-label={a.label} aria-pressed={textAlignVal === a.value}
									onClick={() => commitProp('text-align', textAlignVal === a.value ? undefined : a.value)}>
									<AlignIcon kind={a.icon} />
								</button>
							))}
						</div>
					</StyleField>
				</div>
			</StyleSection>

			<StyleSection title="배경 · 테두리">
				<StyleColorField label="배경색" prop="background-color" value={map.get('background-color')} computed={computed?.backgroundColor} fallbackHex="#FFFFFF" onCommit={v => commitProp('background-color', v)} />
				<StyleField label="테두리">
					<StyleTextInput aria-label="border" value={map.get('border')} placeholder="예: 1px solid #ccc" onCommit={v => commitProp('border', v)} />
				</StyleField>
				<div className="style-grid">
					<StyleField label="모서리">
						<StyleLengthInput aria-label="border-radius" value={map.get('border-radius')} placeholder={shortPx(computed?.borderRadius, true)} fallbackStep={computed?.borderRadius} onCommit={v => commitProp('border-radius', v)} />
					</StyleField>
					<StyleField label="투명도">
						<StyleTextInput aria-label="opacity" value={map.get('opacity')} placeholder={computed?.opacity ?? '1'} onCommit={v => commitProp('opacity', v)} />
					</StyleField>
				</div>
			</StyleSection>

			<StyleSection title="배치">
				<div className="style-grid">
					<StyleSelect label="display" value={displayVal} options={DISPLAY_OPTIONS} placeholder={computed?.display} onChange={v => commitProp('display', v)} />
					<StyleSelect label="position" value={positionVal} options={POSITION_OPTIONS} placeholder={computed?.position} onChange={v => commitProp('position', v)} />
				</div>
				{showFlex && (
					<div className="style-subgrid">
						<div className="style-grid">
							<StyleSelect label="direction" value={map.get('flex-direction') ?? ''} options={FLEX_DIR_OPTIONS} onChange={v => commitProp('flex-direction', v)} />
							<StyleField label="gap">
								<StyleLengthInput aria-label="gap" value={map.get('gap')} placeholder="0" onCommit={v => commitProp('gap', v)} />
							</StyleField>
						</div>
						<div className="style-grid">
							<StyleSelect label="justify" value={map.get('justify-content') ?? ''} options={JUSTIFY_OPTIONS} onChange={v => commitProp('justify-content', v)} />
							<StyleSelect label="align" value={map.get('align-items') ?? ''} options={ALIGN_ITEMS_OPTIONS} onChange={v => commitProp('align-items', v)} />
						</div>
					</div>
				)}
				{showOffsets && (
					<div className="style-subgrid">
						<div className="style-grid style-grid-4">
							<StyleField label="top"><StyleLengthInput aria-label="top" value={map.get('top')} onCommit={v => commitProp('top', v)} /></StyleField>
							<StyleField label="right"><StyleLengthInput aria-label="right" value={map.get('right')} onCommit={v => commitProp('right', v)} /></StyleField>
							<StyleField label="bottom"><StyleLengthInput aria-label="bottom" value={map.get('bottom')} onCommit={v => commitProp('bottom', v)} /></StyleField>
							<StyleField label="left"><StyleLengthInput aria-label="left" value={map.get('left')} onCommit={v => commitProp('left', v)} /></StyleField>
						</div>
					</div>
				)}
				<div className="style-grid">
					<StyleSelect label="overflow" value={map.get('overflow') ?? ''} options={OVERFLOW_OPTIONS} onChange={v => commitProp('overflow', v)} />
					{showOffsets && (
						<StyleField label="z-index">
							<StyleTextInput aria-label="z-index" value={map.get('z-index')} placeholder="auto" onCommit={v => commitProp('z-index', v)} />
						</StyleField>
					)}
				</div>
			</StyleSection>

			<StyleSection title={matched.length ? `적용된 CSS (${matched.length})` : '적용된 CSS'}>
				{!hasCanvasEl ? (
					<p className="style-css-empty">Design 화면에 표시되는 요소가 아닙니다.</p>
				) : !matched.length ? (
					<p className="style-css-empty">일치하는 로컬 CSS 규칙이 없습니다.</p>
				) : (
					<div className="style-css-list">
						{matched.map(item => {
							const fileName = item.rule.file.split(/[\\/]/).at(-1) ?? item.rule.file;
							const conds = [...item.rule.media.map(m => `@media ${m}`), ...item.rule.supports.map(s => `@supports ${s}`)];
							return (
								<div key={item.index} className="style-css-rule">
									<div className="style-css-head">
										<span className="style-css-sel" title={item.rule.selector}>{item.rule.selector}</span>
										<button type="button" className="style-css-link" title={`${item.rule.file}:${item.rule.line + 1}`}
											onClick={() => post({ type: 'openCss', rules: [item.index] })}>
											{fileName}:{item.rule.line + 1}
										</button>
									</div>
									{conds.length > 0 && <div className="style-css-cond">{conds.join(' · ')}</div>}
									{item.decls.length > 0 && (
										<div className="style-css-decls">
											{item.decls.map((d, i) => (
												<div key={i} className={clsx('style-css-decl', { overridden: d.overridden })}>
													<span className="style-css-prop">{d.prop}</span>: <span className="style-css-val">{d.value}</span>;
												</div>
											))}
										</div>
									)}
								</div>
							);
						})}
					</div>
				)}
			</StyleSection>
		</div>
	);
}

function StyleSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
	const [open, setOpen] = useState(true);
	return (
		<section className={clsx('style-section', { collapsed: !open })}>
			<div className="style-section-head">
				<button type="button" className="style-section-toggle" aria-expanded={open} onClick={() => setOpen(o => !o)}>
					<span className={clsx('chevron codicon', open ? 'codicon-chevron-down' : 'codicon-chevron-right')} />
					<span>{title}</span>
				</button>
				{action}
			</div>
			{open && <div className="style-section-body">{children}</div>}
		</section>
	);
}

function StyleField({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="style-field">
			<span className="style-field-label">{label}</span>
			{children}
		</div>
	);
}

function StyleSelect({ label, value, options, placeholder, onChange }: {
	label: string; value: string; options: readonly string[]; placeholder?: string; onChange(v: string | undefined): void;
}) {
	const list = value && !options.includes(value) ? [...options, value] : options;
	return (
		<StyleField label={label}>
			<select aria-label={label} className={clsx('style-ctl', { 'is-set': !!value })} value={value}
				onChange={e => onChange(e.target.value || undefined)}>
				{list.map(opt => (
					<option key={opt || '__default'} value={opt}>{opt || (placeholder ? `(${placeholder})` : '기본값')}</option>
				))}
			</select>
		</StyleField>
	);
}

function StyleLengthInput({ value, placeholder, fallbackStep, title, onCommit, 'aria-label': ariaLabel }: {
	value?: string; placeholder?: string; fallbackStep?: string; title?: string; 'aria-label': string; onCommit(v: string | undefined): void;
}) {
	const [draft, setDraft] = useState(value ?? '');
	const [focused, setFocused] = useState(false);
	const skipBlur = useRef(false);
	const shown = focused ? draft : (value ?? '');

	const commit = (raw: string) => {
		const next = normalizeLength(raw);
		if (next !== value) { onCommit(next); }
	};

	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
			e.preventDefault();
			skipBlur.current = true;
			commit(draft);
			e.currentTarget.blur();
		} else if (e.key === 'Escape') {
			e.stopPropagation();
			skipBlur.current = true;
			setDraft(value ?? '');
			e.currentTarget.blur();
		} else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
			const step = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1);
			const next = stepLength(draft, fallbackStep, step);
			if (next !== draft) {
				e.preventDefault();
				setDraft(next);
				onCommit(normalizeLength(next));
			}
		}
	};

	return (
		<input type="text" aria-label={ariaLabel} title={title} className={clsx('style-ctl', { 'is-set': !!value })}
			value={shown} placeholder={placeholder}
			onFocus={e => { setDraft(value ?? ''); setFocused(true); e.currentTarget.select(); }}
			onChange={e => setDraft(e.target.value)}
			onBlur={() => {
				setFocused(false);
				if (skipBlur.current) { skipBlur.current = false; return; }
				commit(draft);
			}}
			onKeyDown={onKeyDown} />
	);
}

function StyleTextInput({ value, placeholder, onCommit, 'aria-label': ariaLabel }: {
	value?: string; placeholder?: string; 'aria-label': string; onCommit(v: string | undefined): void;
}) {
	const [draft, setDraft] = useState(value ?? '');
	const [focused, setFocused] = useState(false);
	const skipBlur = useRef(false);
	const shown = focused ? draft : (value ?? '');

	const commit = (raw: string) => {
		const trimmed = raw.trim();
		const next = trimmed || undefined;
		if (next !== value) { onCommit(next); }
	};

	return (
		<input type="text" aria-label={ariaLabel} className={clsx('style-ctl', { 'is-set': !!value })}
			value={shown} placeholder={placeholder}
			onFocus={() => { setDraft(value ?? ''); setFocused(true); }}
			onChange={e => setDraft(e.target.value)}
			onBlur={() => {
				setFocused(false);
				if (skipBlur.current) { skipBlur.current = false; return; }
				commit(draft);
			}}
			onKeyDown={e => {
				if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
					e.preventDefault();
					skipBlur.current = true;
					commit(draft);
					e.currentTarget.blur();
				} else if (e.key === 'Escape') {
					e.stopPropagation();
					skipBlur.current = true;
					setDraft(value ?? '');
					e.currentTarget.blur();
				}
			}} />
	);
}

function StyleColorField({ label, prop, value, computed, fallbackHex, onCommit }: {
	label: string; prop: string; value?: string; computed?: string; fallbackHex: string; onCommit(v: string | undefined): void;
}) {
	const [picking, setPicking] = useState<string>();
	const timer = useRef<number>(undefined);
	const pending = useRef<string>(undefined);
	const commitRef = useRef(onCommit);
	commitRef.current = onCommit;

	useEffect(() => () => { clearTimeout(timer.current); }, []);

	const flush = () => {
		clearTimeout(timer.current);
		if (pending.current !== undefined) {
			const next = pending.current;
			pending.current = undefined;
			commitRef.current(next);
		}
		setPicking(undefined);
	};

	const onPick = (hex: string) => {
		setPicking(hex);
		pending.current = hex;
		clearTimeout(timer.current);
		timer.current = window.setTimeout(() => {
			if (pending.current !== undefined) {
				const next = pending.current;
				pending.current = undefined;
				commitRef.current(next);
			}
		}, 150);
	};

	const shownText = picking ?? value;
	const computedHex = toHexColor(computed);
	const swatchHex = toHexColor(shownText) ?? computedHex ?? fallbackHex.toLowerCase();
	const placeholder = (computedHex ?? fallbackHex).toUpperCase();

	return (
		<StyleField label={label}>
			<div className="style-color-row">
				<input type="color" aria-label={`${prop} 색상 선택`} className={clsx('style-swatch', { 'is-inherited': !shownText })}
					value={swatchHex} onChange={e => onPick(e.target.value)} onBlur={flush} />
				<StyleTextInput aria-label={prop} value={shownText} placeholder={placeholder} onCommit={onCommit} />
				{value && (
					<button type="button" className="icon style-prop-clear codicon codicon-close" title={`${prop} 지우기`} aria-label={`${prop} 지우기`}
						onClick={() => onCommit(undefined)} />
				)}
			</div>
		</StyleField>
	);
}

function RawStyleField({ value, onCommit }: { value?: string; onCommit(v: string | undefined): void }) {
	const [editing, setEditing] = useState(false);
	const [initialHeight, setInitialHeight] = useState<number>();
	const divRef = useRef<HTMLDivElement>(null);

	const startEditing = () => {
		if (divRef.current) {
			setInitialHeight(divRef.current.offsetHeight);
		}
		setEditing(true);
	};

	return (
		<div className="style-raw">
			{editing ? (
				<EditBox value={value ?? ''} className="style-value" multiline initialHeight={initialHeight}
					onCommit={v => onCommit(v === '' ? undefined : v)} onClose={() => setEditing(false)} />
			) : (
				<div ref={divRef} className="value style-value" title={value} onClick={startEditing}>{value}</div>
			)}
		</div>
	);
}

function AlignIcon({ kind }: { kind: string }) {
	return (
		<svg width="13" height="11" viewBox="0 0 13 11" aria-hidden="true">
			{kind === 'left' && <><rect x="0" y="1" width="12" height="1.5" /><rect x="0" y="4.75" width="8" height="1.5" /><rect x="0" y="8.5" width="10" height="1.5" /></>}
			{kind === 'center' && <><rect x="0.5" y="1" width="12" height="1.5" /><rect x="2.5" y="4.75" width="8" height="1.5" /><rect x="1.5" y="8.5" width="10" height="1.5" /></>}
			{kind === 'right' && <><rect x="1" y="1" width="12" height="1.5" /><rect x="5" y="4.75" width="8" height="1.5" /><rect x="3" y="8.5" width="10" height="1.5" /></>}
			{kind === 'justify' && <><rect x="0.5" y="1" width="12" height="1.5" /><rect x="0.5" y="4.75" width="12" height="1.5" /><rect x="0.5" y="8.5" width="12" height="1.5" /></>}
		</svg>
	);
}
