import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { DndContext, PointerSensor, useDraggable, useSensor, useSensors, type DragEndEvent, type DragMoveEvent } from '@dnd-kit/core';
import { moveTab, orderTabs } from '../../core/links';
export interface TabHint { title?: string; dirty?: boolean; unlinked?: boolean; error?: boolean }

type Drop = { target: string; after: boolean };

/** 배경 알약을 탭 버튼 자리로 옮긴다(탭 줄 기준 좌표). 버튼이 없으면 숨긴다. snap이면 이동 애니메이션 없이 바로 */
function place(pill: HTMLElement | null, button: HTMLElement | null | undefined, snap: boolean) {
	if (!pill) {
		return;
	}
	if (!button) {
		pill.style.opacity = '0';
		return;
	}
	const transform = `translate(${button.offsetLeft}px, ${button.offsetTop}px)`, width = `${button.offsetWidth}px`, height = `${button.offsetHeight}px`;
	// 탭 줄은 문서가 바뀔 때마다 다시 그려진다: 자리가 같으면 스타일을 건드리지 않는다
	if (pill.style.opacity === '1' && pill.style.transform === transform && pill.style.width === width && pill.style.height === height) {
		return;
	}
	snap ||= pill.style.opacity !== '1';
	if (snap) {
		pill.style.transition = 'none';
	}
	Object.assign(pill.style, { transform, width, height, opacity: '1' });
	if (snap) {
		void pill.offsetWidth;
		pill.style.transition = '';
	}
}

function revealTab(viewport: HTMLElement | null, button: HTMLElement | null | undefined) {
	if (!viewport || !button || !viewport.contains(button)) {
		return;
	}
	const left = button.offsetLeft, right = left + button.offsetWidth;
	if (left < viewport.scrollLeft || button.offsetWidth > viewport.clientWidth) {
		viewport.scrollLeft = left;
	} else if (right > viewport.scrollLeft + viewport.clientWidth) {
		viewport.scrollLeft = right - viewport.clientWidth;
	}
}

export function Tabs({ items, actions, start, end, beforePinned, fixed, pinned = [], pinnedIcons = {}, position = 'top', keepMounted = [], active: activeProp, onActive, order, onReorder, hints, onTabMenu, onAdd, maximize, keys = {}, revealVersion }: {
	items: Record<string, ReactNode>; actions?: Record<string, ReactNode>;
	/** 탭 줄 맨 앞(탭 앞)에 둘 것 */
	start?: ReactNode; end?: ReactNode;
	/** 고정 탭 바로 앞(탭 줄 오른쪽 묶음의 맨 앞)에 둘 것 */
	beforePinned?: ReactNode; position?: 'top' | 'bottom'; keepMounted?: string[];
	/** 왼쪽에 고정할 탭. 지정하면 나머지 탭만 스크롤하고 각 영역 안에서 순서를 바꾼다 */
	fixed?: readonly string[];
	/** 탭 줄 오른쪽(end 앞)에 고정할 탭(ERD 등). 끌어 순서 바꾸기·저장 순서에서 빠진다 */
	pinned?: string[];
	pinnedIcons?: Record<string, string>;
	active?: string; onActive?(name: string): void;
	/** 연결 편집기가 이미 활성 상태인 경우에도 탭 위치를 다시 표시한다 */
	revealVersion?: number;
	/** onReorder가 있으면 탭을 끌어 순서를 바꾼다 */
	order?: readonly string[]; onReorder?(order: string[]): void;
	hints?: Record<string, TabHint>; onTabMenu?(name: string, e: MouseEvent): void;
	/** 있으면 탭 끝에 + 버튼 */
	onAdd?(): void;
	/** 있으면 탭 줄 끝에 최대화/복원 버튼, 탭 줄 빈 곳 더블클릭도 같은 동작 */
	maximize?: { on: boolean; toggle(): void };
	/** 이름이 바뀌어도 내용(편집기)을 그대로 두는 탭별 고정 키. 없으면 이름 */
	keys?: Record<string, string>;
}) {
	const ordered = orderTabs(Object.keys(items).filter(n => !pinned.includes(n)), order);
	const leftTabs = ordered.filter(n => fixed?.includes(n));
	const otherTabs = ordered.filter(n => !fixed?.includes(n));
	const names = [...leftTabs, ...otherTabs];
	const all = [...names, ...pinned.filter(n => n in items)];
	const [activeState, setActiveState] = useState(names[0]);
	const active = activeProp ?? activeState;
	const setActive = onActive ?? setActiveState;
	// 한 번이라도 연 탭(keepMounted면 이후 숨기기만). 클릭뿐 아니라 바깥에서 active를 바꾼 경우(Event script 버튼 → Script)도 남겨야
	// 다른 탭으로 갈 때 편집기가 버려지지 않는다(커서·Ctrl+Z 기록 유지). 렌더 중 갱신은 React가 권하는 파생 상태 방식
	const keyOf = (name: string) => keys[name] ?? name;
	const [visited, setVisited] = useState<string[]>([keyOf(active)]);
	if (!visited.includes(keyOf(active))) {
		setVisited([...visited, keyOf(active)]);
	}
	const [drop, setDrop] = useState<Drop>();
	const buttons = useRef(new Map<string, HTMLElement>());
	const viewportRef = useRef<HTMLDivElement>(null);
	const trackRef = useRef<HTMLDivElement>(null);
	const [{ overflow, left, right }, setScroll] = useState({ overflow: false, left: false, right: false });
	const scrollable = fixed !== undefined;
	const refreshScroll = useCallback(() => {
		const viewport = viewportRef.current, track = trackRef.current;
		if (!viewport?.parentElement || !track) {
			return;
		}
		// 화살표가 이미 차지한 폭을 포함해 비교해야 공간이 넓어졌을 때 화살표가 다시 숨는다.
		const overflow = track.offsetWidth > viewport.parentElement.clientWidth;
		const left = overflow && viewport.scrollLeft > 0.5;
		const right = overflow && viewport.scrollWidth - viewport.clientWidth - viewport.scrollLeft > 0.5;
		setScroll(previous => previous.overflow === overflow && previous.left === left && previous.right === right ? previous : { overflow, left, right });
	}, []);
	const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
	// 끄는 탭 가운데가 놓인 탭 기준 앞·뒤. dnd-kit의 over는 마지막 이동보다 늦게 갱신될 수 있어 탭 위치로 직접 잰다
	const dropOf = (e: DragMoveEvent | DragEndEvent): Drop | undefined => {
		const rect = e.active.rect.current.translated;
		if (!rect) {
			return undefined;
		}
		const x = rect.left + rect.width / 2;
		const fromScroll = scrollable && !leftTabs.includes(String(e.active.id));
		const viewport = viewportRef.current?.getBoundingClientRect();
		if (viewport && (fromScroll ? x < viewport.left || x > viewport.right : x >= viewport.left)) {
			return undefined;
		}
		const candidates = scrollable ? fromScroll ? otherTabs : leftTabs : names;
		const others = candidates.filter(n => n !== e.active.id).flatMap(n => {
			const r = buttons.current.get(n)?.getBoundingClientRect();
			return r && (!fromScroll || !viewport || (r.right > viewport.left && r.left < viewport.right)) ? [{ n, r }] : [];
		});
		if (!others.length) {
			return undefined;
		}
		const hit = others.find(({ r }) => x < r.right) ?? others.at(-1)!;
		const d = { target: hit.n, after: x > hit.r.left + hit.r.width / 2 };
		// 제자리면 표시도 바꾸기도 하지 않는다
		return moveTab(names, String(e.active.id), d.target, d.after).join() === names.join() ? undefined : d;
	};
	// 탭 뒤 배경: 고른 탭 알약(current)과 마우스가 올라간 탭 알약(hover)이 탭 사이를 미끄러져 따라다닌다
	const barRef = useRef<HTMLElement>(null);
	const currentPill = useRef<HTMLSpanElement>(null);
	const hoverPill = useRef<HTMLSpanElement>(null);
	const scrollCurrentPill = useRef<HTMLSpanElement>(null);
	const scrollHoverPill = useRef<HTMLSpanElement>(null);
	const hovered = useRef<HTMLElement | null>(null);
	const refresh = (snap = false) => {
		const current = barRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
		const hover = hovered.current?.isConnected ? hovered.current : null;
		const placeInTrack = (barPill: HTMLSpanElement | null, trackPill: HTMLSpanElement | null, button: HTMLElement | null | undefined) => {
			const inTrack = !!trackRef.current?.contains(button ?? null);
			place(barPill, inTrack ? null : button, snap);
			place(trackPill, inTrack ? button : null, snap);
		};
		placeInTrack(currentPill.current, scrollCurrentPill.current, current);
		placeInTrack(hoverPill.current, scrollHoverPill.current, hover);
	};
	const hover = (button: HTMLElement | null) => {
		if (button !== hovered.current) {
			hovered.current = button;
			refresh();
		}
	};
	useLayoutEffect(() => refresh());
	const tabList = JSON.stringify(all);
	useLayoutEffect(() => {
		const viewport = viewportRef.current, track = trackRef.current;
		if (!viewport?.parentElement || !track) {
			return;
		}
		const observer = new ResizeObserver(() => {
			revealTab(viewport, track.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'));
			refreshScroll();
		});
		observer.observe(viewport.parentElement);
		observer.observe(viewport);
		observer.observe(track);
		const wheel = (e: WheelEvent) => {
			if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) {
				return;
			}
			const scale = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? viewport.clientWidth : 1;
			const before = viewport.scrollLeft;
			viewport.scrollLeft += e.deltaY * scale;
			if (viewport.scrollLeft !== before) {
				e.preventDefault();
			}
		};
		viewport.addEventListener('wheel', wheel, { passive: false });
		refreshScroll();
		return () => {
			viewport.removeEventListener('wheel', wheel);
			observer.disconnect();
		};
	}, [position, scrollable, refreshScroll]);
	useLayoutEffect(() => {
		revealTab(viewportRef.current, buttons.current.get(active));
	}, [active, position, tabList, revealVersion]);
	useEffect(() => {
		// 창·글꼴 크기로 탭 자리가 바뀌면 애니메이션 없이 따라붙는다
		const observer = new ResizeObserver(() => refresh(true));
		observer.observe(barRef.current!);
		barRef.current!.querySelectorAll('[role="tab"]').forEach(tab => observer.observe(tab));
		return () => observer.disconnect();
	}, [position, tabList]);
	const onDragEnd = (e: DragEndEvent) => {
		const d = dropOf(e);
		setDrop(undefined);
		if (d && onReorder) {
			onReorder(moveTab(names, String(e.active.id), d.target, d.after));
		}
	};
	const renderTabs = (tabs: string[]) => tabs.map(n => <Tab key={n} name={n} active={n === active} hint={hints?.[n]} draggable={!!onReorder} buttons={buttons.current}
		drop={drop?.target === n ? drop.after ? 'after' : 'before' : undefined}
		onClick={() => { revealTab(viewportRef.current, buttons.current.get(n)); setActive(n); }}
		onContextMenu={onTabMenu && (e => onTabMenu(n, e))} />);
	const scrollBy = (direction: number) => {
		const viewport = viewportRef.current!;
		viewport.scrollBy({ left: direction * viewport.clientWidth * 0.75, behavior: viewport.closest('[data-animation="off"]') ? 'auto' : 'smooth' });
	};
	const bar = (
		<nav ref={barRef} className="tab-bar" role="tablist"
			onPointerOver={e => {
				const target = e.target as HTMLElement;
				if (target !== e.currentTarget && target !== trackRef.current && target !== viewportRef.current) {
					hover(target.closest<HTMLElement>('[role="tab"]'));
				}
			}}
			onPointerLeave={() => hover(null)}
			onDoubleClick={maximize && (e => { if (!(e.target as HTMLElement).closest('button')) { maximize.toggle(); } })}>
			{start}
			<span ref={hoverPill} className="tab-pill hover" aria-hidden />
			<span ref={currentPill} className="tab-pill current" aria-hidden />
			<DndContext sensors={sensors} onDragStart={() => hover(null)} onDragMove={e => setDrop(dropOf(e))} onDragEnd={onDragEnd} onDragCancel={() => setDrop(undefined)}>
				{renderTabs(leftTabs)}
				{scrollable && leftTabs.length > 0 && otherTabs.length > 0 && <span className="tab-divider" aria-hidden="true" />}
				{scrollable ? <div className="tab-scroll-area">
					<div ref={viewportRef} className="tab-scroll-viewport" onScroll={e => {
						refreshScroll();
						if (e.currentTarget.matches(':hover')) {
							hover(e.currentTarget.querySelector('[role="tab"]:hover'));
						}
					}}>
						<div ref={trackRef} className="tab-scroll-track">
							<span ref={scrollHoverPill} className="tab-pill hover" aria-hidden />
							<span ref={scrollCurrentPill} className="tab-pill current" aria-hidden />
							{renderTabs(otherTabs)}
						</div>
					</div>
					{overflow && <>
						<button type="button" className="tab-scroll-arrow codicon codicon-chevron-left" title="연결 탭을 왼쪽으로 스크롤합니다." aria-label="연결 탭을 왼쪽으로 스크롤" disabled={!left} onClick={() => scrollBy(-1)} />
						<button type="button" className="tab-scroll-arrow codicon codicon-chevron-right" title="연결 탭을 오른쪽으로 스크롤합니다." aria-label="연결 탭을 오른쪽으로 스크롤" disabled={!right} onClick={() => scrollBy(1)} />
					</>}
				</div> : renderTabs(otherTabs)}
			</DndContext>
			{onAdd && <button className="tab-add codicon codicon-add" title="연결 탭을 추가합니다." aria-label="탭 추가" onClick={onAdd} />}
			<span className="tab-actions">{actions?.[active]}</span>
			{beforePinned}
			{all.slice(names.length).map(n => <button key={n} role="tab" aria-selected={n === active} aria-label={n} title={n} className={clsx('tab-pinned', { active: n === active, 'tab-pinned-icon': !!pinnedIcons[n] })} onClick={() => setActive(n)}>{pinnedIcons[n] && <span className={`codicon codicon-${pinnedIcons[n]}`} aria-hidden="true" />}<span className={pinnedIcons[n] ? 'tab-icon-label' : undefined}>{n}</span></button>)}
			{end}
			{maximize && <button type="button" className={clsx('icon pane-maximize codicon', maximize.on ? 'codicon-screen-normal' : 'codicon-screen-full')}
				title={maximize.on ? '원래 크기로 복원' : '최대화'} aria-label={maximize.on ? '원래 크기로 복원' : '최대화'} aria-pressed={maximize.on} onClick={maximize.toggle} />}
		</nav>
	);
	return (
		<>
			{position === 'top' && bar}
			{all.filter(n => n === active || (keepMounted.includes(n) && visited.includes(keyOf(n)))).map(n =>
				<div key={keyOf(n)} className="tab-body" role="tabpanel" hidden={n !== active}>{items[n]}</div>)}
			{position === 'bottom' && bar}
		</>
	);
}

function Tab({ name, active, hint, draggable, buttons, drop, onClick, onContextMenu }: {
	name: string; active: boolean; hint?: TabHint; draggable: boolean; buttons: Map<string, HTMLElement>; drop?: 'before' | 'after';
	onClick(): void; onContextMenu?(e: MouseEvent): void;
}) {
	const drag = useDraggable({ id: name, disabled: !draggable });
	return <button ref={node => {
		drag.setNodeRef(node);
		if (node) { buttons.set(name, node); } else { buttons.delete(name); }
	}} {...draggable && { ...drag.attributes, ...drag.listeners }}
		role="tab" aria-selected={active} title={hint?.title}
		className={clsx({
			active, markable: !!hint, dirty: hint?.dirty, unlinked: hint?.unlinked, 'has-error': hint?.error,
			dragging: drag.isDragging,
		}, drop && `drop-${drop}`)}
		style={drag.transform ? { transform: `translateX(${drag.transform.x}px)` } : undefined}
		onClick={onClick} onContextMenu={onContextMenu}>{name}</button>;
}
