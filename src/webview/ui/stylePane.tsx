import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { clsx } from 'clsx';
import type { ComponentDef } from '../../core/protocol';
import { nodeAt, type XmlNode } from '../../core/xmlModel';
import { boxSides, extractCssUrl, formatCssUrl, normalizeLength, parseStyle, setBoxSide, setStyle, styleCapabilities, toHexColor, type BoxSide, type BoxSides } from '../../core/style';
import { node as nodeSelector } from '../design/canvasDom';
import { matchedCssRules, type MatchedCssRule } from '../design/cssRules';
import { post, useEditorStore } from '../store';
import { EditBox } from './editBox';
import { EmptyState } from './emptyState';
import type { ImagePickerRequest } from './imagePicker';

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
const DISPLAY_LEAF_OPTIONS = ['', 'block', 'inline-block', 'inline', 'none'] as const;
const POSITION_OPTIONS = ['', 'static', 'relative', 'absolute', 'fixed', 'sticky'] as const;
const OVERFLOW_OPTIONS = ['', 'visible', 'hidden', 'auto', 'scroll'] as const;
const FLEX_DIR_OPTIONS = ['', 'row', 'column', 'row-reverse', 'column-reverse'] as const;
const JUSTIFY_OPTIONS = ['', 'flex-start', 'center', 'flex-end', 'space-between', 'space-around', 'space-evenly'] as const;
const ALIGN_ITEMS_OPTIONS = ['', 'stretch', 'flex-start', 'center', 'flex-end', 'baseline'] as const;
const FONT_WEIGHT_OPTIONS = ['', '400', '500', '600', '700', 'bold', 'normal'] as const;
const BG_SIZE_OPTIONS = ['', 'cover', 'contain', 'auto', '100% 100%'] as const;
const BG_REPEAT_OPTIONS = ['', 'no-repeat', 'repeat', 'repeat-x', 'repeat-y'] as const;
const BOX_SIDES: readonly BoxSide[] = ['top', 'right', 'bottom', 'left'];
/** inline 요소는 위아래 margin이 배치에 영향을 주지 않는다 */
const INLINE_SIDES: readonly BoxSide[] = ['left', 'right'];
const SIDE_LABELS: Record<BoxSide, string> = { top: '상', right: '우', bottom: '하', left: '좌' };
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

export function StylePane({ node, def, designVisible = true, onPickImage, onEdit }: {
	node: XmlNode; def?: ComponentDef; designVisible?: boolean; onPickImage?(req: ImagePickerRequest): void; onEdit: Edit;
}) {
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
	const caps = useMemo(() => styleCapabilities(node, def?.realType, effectiveDisplay || undefined), [node, def?.realType, effectiveDisplay]);

	if (!caps.editable && !node.attrs.style) {
		return <EmptyState icon="symbol-color" hint="Design 화면의 시각 컴포넌트를 선택해 주세요">스타일을 적용할 수 없는 요소입니다</EmptyState>;
	}

	// 기존 인라인 style에 이미 값이 적혀 있으면 숨기지 않아 확인·제거할 수 있게 보존한다
	const hasMargin = !!(margin.top || margin.right || margin.bottom || margin.left);
	const hasPadding = !!(padding.top || padding.right || padding.bottom || padding.left);
	const showWidth = caps.width || map.has('width');
	const showHeight = caps.height || map.has('height');
	const showMargin = caps.marginX || caps.marginY || hasMargin;
	const showMarginY = caps.marginY || !!(margin.top || margin.bottom);
	const showPadding = caps.padding || hasPadding;
	const showSpacing = showWidth || showHeight || showMargin || showPadding;

	const showTypography = caps.typography || map.has('font-family') || map.has('color') || map.has('font-size') || map.has('font-weight') || map.has('line-height') || map.has('text-align');
	const showLineHeight = caps.lineHeight || map.has('line-height');
	const showTextAlign = caps.textAlign || map.has('text-align');

	const bgImageVal = map.get('background-image');
	const hasBgImageProps = !!bgImageVal || map.has('background-size') || map.has('background-repeat') || map.has('background-position');
	const showBgColor = caps.backgroundColor || map.has('background-color');
	const showBgImage = caps.backgroundImage || hasBgImageProps;
	const showBorder = caps.border || map.has('border');
	const showBorderRadius = caps.borderRadius || map.has('border-radius');
	const showOpacity = caps.opacity || map.has('opacity');
	const showAppearance = showBgColor || showBgImage || showBorder || showBorderRadius || showOpacity;

	const showDisplay = caps.display || map.has('display');
	const showPosition = caps.position || map.has('position');
	const showFlex = (caps.flexContainer && (effectiveDisplay === 'flex' || effectiveDisplay === 'inline-flex'))
		|| map.has('flex-direction') || map.has('justify-content') || map.has('align-items') || map.has('gap');
	const positionVal = map.get('position') ?? '';
	const effectivePosition = positionVal || computed?.position || '';
	const showOffsets = (showPosition && effectivePosition !== '' && effectivePosition !== 'static')
		|| map.has('top') || map.has('right') || map.has('bottom') || map.has('left') || map.has('z-index');
	const showOverflow = caps.overflow || map.has('overflow');
	const showLayout = showDisplay || showPosition || showFlex || showOffsets || showOverflow;

	const textAlignVal = map.get('text-align') ?? '';
	const displayOptions = caps.flexContainer ? DISPLAY_OPTIONS : DISPLAY_LEAF_OPTIONS;

	return (
		<div className="style-pane">
			<StyleSection title="인라인 Style" action={node.attrs.style ? <button type="button" className="icon style-clear-btn codicon codicon-clear-all" title="인라인 style 전체 지우기" aria-label="인라인 style 전체 지우기" onClick={() => onEdit('style', undefined)} /> : undefined}>
				<RawStyleField key={node.index} value={node.attrs.style} onCommit={v => onEdit('style', v)} />
			</StyleSection>

			{showSpacing && (
				<StyleSection title="여백 · 크기">
					{(showWidth || showHeight) && (
						<div className="style-grid">
							{showWidth && (
								<StyleField label="너비 (width)">
									<StyleLengthInput aria-label="width" value={map.get('width')} placeholder={shortPx(computed?.width) || 'auto'} fallbackStep={computed?.width} onCommit={v => commitProp('width', v)} />
								</StyleField>
							)}
							{showHeight && (
								<StyleField label="높이 (height)">
									<StyleLengthInput aria-label="height" value={map.get('height')} placeholder={shortPx(computed?.height) || 'auto'} fallbackStep={computed?.height} onCommit={v => commitProp('height', v)} />
								</StyleField>
							)}
						</div>
					)}
					{showMargin && <BoxInputs kind="margin" sides={showMarginY ? BOX_SIDES : INLINE_SIDES} values={margin} computed={computed} onCommit={(side, v) => commitBox('margin', side, v)} />}
					{showPadding && <BoxInputs kind="padding" sides={BOX_SIDES} values={padding} computed={computed} onCommit={(side, v) => commitBox('padding', side, v)} />}
				</StyleSection>
			)}

			{showTypography && (
				<StyleSection title="글꼴">
					<div className="style-grid">
						<StyleField label="폰트">
							<StyleTextInput aria-label="font-family" value={map.get('font-family')} placeholder={firstFont(computed?.fontFamily)} onCommit={v => commitProp('font-family', v)} />
						</StyleField>
						<StyleColorField key={node.index} label="글자색" prop="color" value={map.get('color')} computed={computed?.color} fallbackHex="#000000" onCommit={v => commitProp('color', v)} />
					</div>
					<div className="style-grid">
						<StyleField label="크기">
							<StyleLengthInput aria-label="font-size" value={map.get('font-size')} placeholder={shortPx(computed?.fontSize)} fallbackStep={computed?.fontSize} onCommit={v => commitProp('font-size', v)} />
						</StyleField>
						<StyleSelect label="굵기" value={map.get('font-weight') ?? ''} options={FONT_WEIGHT_OPTIONS} placeholder={computed?.fontWeight} onChange={v => commitProp('font-weight', v)} />
					</div>
					{(showLineHeight || showTextAlign) && (
						<div className="style-grid">
							{showLineHeight && (
								<StyleField label="줄 높이">
									<StyleTextInput aria-label="line-height" value={map.get('line-height')} placeholder={shortPx(computed?.lineHeight)} onCommit={v => commitProp('line-height', v)} />
								</StyleField>
							)}
							{showTextAlign && (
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
							)}
						</div>
					)}
				</StyleSection>
			)}

			{showAppearance && (
				<StyleSection title="배경 · 테두리">
					{showBgColor && (
						<StyleColorField key={node.index} label="배경색" prop="background-color" value={map.get('background-color')} computed={computed?.backgroundColor} fallbackHex="#FFFFFF" onCommit={v => commitProp('background-color', v)} />
					)}
					{showBgImage && (
						<StyleField label="배경 이미지">
							<div className="style-img-row">
								<StyleTextInput aria-label="background-image" value={bgImageVal} placeholder="예: url(/cm/img/bg.png)"
									onCommit={v => commitProp('background-image', formatCssUrl(v))} />
								{onPickImage && (
									<button type="button" className="icon style-img-pick codicon codicon-file-media" title="배경 이미지 선택…" aria-label="배경 이미지 선택"
										onClick={() => onPickImage({
											title: '배경 이미지 선택',
											current: extractCssUrl(bgImageVal),
											onPick: v => {
												const state = useEditorStore.getState();
												const latest = state.doc?.root && state.selected !== undefined ? nodeAt(state.doc.root, state.selected) : undefined;
												const next = setStyle(latest?.attrs.style, { 'background-image': formatCssUrl(v) });
												onEdit('style', next || undefined);
											},
										})} />
								)}
								{bgImageVal && (
									<button type="button" className="icon style-prop-clear codicon codicon-close" title="배경 이미지 지우기" aria-label="배경 이미지 지우기"
										onClick={() => commitProp('background-image', undefined)} />
								)}
							</div>
						</StyleField>
					)}
					{showBgImage && hasBgImageProps && (
						<div className="style-subgrid">
							<div className="style-grid">
								<StyleSelect label="크기" value={map.get('background-size') ?? ''} options={BG_SIZE_OPTIONS} onChange={v => commitProp('background-size', v)} />
								<StyleSelect label="반복" value={map.get('background-repeat') ?? ''} options={BG_REPEAT_OPTIONS} onChange={v => commitProp('background-repeat', v)} />
							</div>
							<StyleField label="위치">
								<StyleTextInput aria-label="background-position" value={map.get('background-position')} placeholder="예: center" onCommit={v => commitProp('background-position', v)} />
							</StyleField>
						</div>
					)}
					{showBorder && (
						<StyleField label="테두리">
							<StyleTextInput aria-label="border" value={map.get('border')} placeholder="예: 1px solid #ccc" onCommit={v => commitProp('border', v)} />
						</StyleField>
					)}
					{(showBorderRadius || showOpacity) && (
						<div className="style-grid">
							{showBorderRadius && (
								<StyleField label="모서리">
									<StyleLengthInput aria-label="border-radius" value={map.get('border-radius')} placeholder={shortPx(computed?.borderRadius, true)} fallbackStep={computed?.borderRadius} onCommit={v => commitProp('border-radius', v)} />
								</StyleField>
							)}
							{showOpacity && (
								<StyleField label="투명도">
									<StyleTextInput aria-label="opacity" value={map.get('opacity')} placeholder={computed?.opacity ?? '1'} onCommit={v => commitProp('opacity', v)} />
								</StyleField>
							)}
						</div>
					)}
				</StyleSection>
			)}

			{showLayout && (
				<StyleSection title="배치">
					{(showDisplay || showPosition) && (
						<div className="style-grid">
							{showDisplay && <StyleSelect label="display" value={displayVal} options={displayOptions} placeholder={computed?.display} onChange={v => commitProp('display', v)} />}
							{showPosition && <StyleSelect label="position" value={positionVal} options={POSITION_OPTIONS} placeholder={computed?.position} onChange={v => commitProp('position', v)} />}
						</div>
					)}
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
								{BOX_SIDES.map(side => <StyleField key={side} label={side}><StyleLengthInput aria-label={side} value={map.get(side)} onCommit={v => commitProp(side, v)} /></StyleField>)}
							</div>
						</div>
					)}
					{(showOverflow || showOffsets) && (
						<div className="style-grid">
							{showOverflow && <StyleSelect label="overflow" value={map.get('overflow') ?? ''} options={OVERFLOW_OPTIONS} onChange={v => commitProp('overflow', v)} />}
							{showOffsets && (
								<StyleField label="z-index">
									<StyleTextInput aria-label="z-index" value={map.get('z-index')} placeholder="auto" onCommit={v => commitProp('z-index', v)} />
								</StyleField>
							)}
						</div>
					)}
				</StyleSection>
			)}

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

/** margin·padding 방향별 길이 칸. 비운 칸에는 지금 그려진 값을 흐리게 보인다 */
function BoxInputs({ kind, sides, values, computed, onCommit }: {
	kind: 'margin' | 'padding'; sides: readonly BoxSide[]; values: BoxSides; computed?: ComputedSnapshot; onCommit(side: BoxSide, v: string | undefined): void;
}) {
	return (
		<div className="style-field">
			<span className="style-field-label">{kind} ({sides.map(s => SIDE_LABELS[s]).join(' · ')})</span>
			<div className={clsx('style-grid', sides.length === 4 && 'style-grid-4')}>
				{sides.map(side => {
					const shown = computed?.[`${kind}${side[0].toUpperCase()}${side.slice(1)}` as keyof ComputedSnapshot];
					return <StyleLengthInput key={side} aria-label={`${kind}-${side}`} title={`${kind}-${side} (${SIDE_LABELS[side]})`} value={values[side]}
						placeholder={shortPx(shown, true)} fallbackStep={shown} onCommit={v => onCommit(side, v)} />;
				})}
			</div>
		</div>
	);
}

/** 길이 칸: 숫자만 치면 px, ↑↓(Shift는 10씩)로 바로 증감, 누르면 전체 선택 */
function StyleLengthInput(props: Omit<Parameters<typeof StyleTextInput>[0], 'length'>) {
	return <StyleTextInput {...props} length />;
}

/** Enter·포커스 이동으로 반영, Esc로 취소. 비우면 그 속성을 지운다 */
function StyleTextInput({ value, placeholder, title, length, fallbackStep, onCommit, 'aria-label': ariaLabel }: {
	value?: string; placeholder?: string; title?: string; 'aria-label': string; length?: boolean; fallbackStep?: string; onCommit(v: string | undefined): void;
}) {
	const [draft, setDraft] = useState(value ?? '');
	const [focused, setFocused] = useState(false);
	const skipBlur = useRef(false);
	const normalize = (raw: string) => length ? normalizeLength(raw) : raw.trim() || undefined;
	const commit = (raw: string) => {
		const next = normalize(raw);
		if (next !== value) { onCommit(next); }
	};
	const close = (input: HTMLInputElement, save: boolean) => {
		skipBlur.current = true;
		if (save) { commit(draft); } else { setDraft(value ?? ''); }
		input.blur();
	};

	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
			e.preventDefault();
			close(e.currentTarget, true);
		} else if (e.key === 'Escape') {
			e.stopPropagation();
			close(e.currentTarget, false);
		} else if (length && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
			const next = stepLength(draft, fallbackStep, (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1));
			if (next !== draft) {
				e.preventDefault();
				setDraft(next);
				onCommit(normalizeLength(next));
			}
		}
	};

	return (
		<input type="text" aria-label={ariaLabel} title={title} className={clsx('style-ctl', { 'is-set': !!value })}
			value={focused ? draft : (value ?? '')} placeholder={placeholder}
			onFocus={e => { setDraft(value ?? ''); setFocused(true); if (length) { e.currentTarget.select(); } }}
			onChange={e => setDraft(e.target.value)}
			onBlur={() => {
				setFocused(false);
				if (skipBlur.current) { skipBlur.current = false; return; }
				commit(draft);
			}}
			onKeyDown={onKeyDown} />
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
