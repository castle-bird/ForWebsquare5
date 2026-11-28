import { createElement, useEffect, useMemo, useState } from 'react';
import { clsx } from 'clsx';
import type { XmlNode } from '../../core/xmlModel';
import { ENGINE_PAGE, screenContext, splitContext, toWebPath, withContext } from '../../core/webPath';
import { post, useEditorStore } from '../store';
import { EmptyState } from './emptyState';
import { PopupActions, PopupTitle, usePopupWindow } from './popupWindow';

/** 이미지 피커 요청: current는 지금 값(화면 속 주소 그대로), onPick은 고른 주소(비우면 undefined) */
export interface ImagePickerRequest {
	title: string;
	current?: string;
	onPick(value: string | undefined): void;
}

/** image 컴포넌트 src 피커 요청 */
export const srcPickRequest = (node: XmlNode, onPick: (value: string | undefined) => void): ImagePickerRequest => ({
	title: `이미지 src 선택${node.attrs.id ? ` (#${node.attrs.id})` : ''}`, current: node.attrs.src, onPick,
});

const MAX_SHOWN = 200;

function folderOf(webPath: string): string {
	const slash = webPath.lastIndexOf('/');
	return slash <= 0 ? '/' : webPath.slice(0, slash);
}

/**
 * 지금 값 → 목록에서 찾을 웹 루트 기준 경로와 붙일 컨텍스트 경로.
 * `/`로 시작하는 값은 쓰던 접두사(없으면 없음)를 유지하고, 비었거나 상대 주소면 화면이 쓰는 것 → 대표 순으로 붙인다
 */
function initialChoice(current: string, contexts: readonly string[], screenText: string | undefined): { path: string; prefix: string } {
	const path = current ? toWebPath(current, ENGINE_PAGE, contexts) ?? '' : '';
	const prefix = current.startsWith('/') ? splitContext(current, contexts).context : screenContext(screenText, contexts);
	return { path, prefix };
}

export function ImagePickerDialog({ title, current, offsetIndex = 0, onConfirm, onClose }: {
	title: string; current?: string; offsetIndex?: number; onConfirm(path: string | undefined): void; onClose(): void;
}) {
	const images = useEditorStore(s => s.images);
	const contexts = useEditorStore(s => s.imageContextPaths);
	const screenText = useEditorStore(s => s.doc?.text);
	const original = current?.trim() ?? '';
	// 사용자가 고른 그림·접두사(고르기 전에는 지금 값에서 계산한 것을 보인다: 컨텍스트 경로 목록이 늦게 와도 맞게)
	const [picked, setPicked] = useState<string>();
	const [prefixPick, setPrefixPick] = useState<string>();
	const [folder, setFolder] = useState('');
	const [query, setQuery] = useState('');
	const { titleProps, resizeHandles, popupProps } = usePopupWindow({ initialOffset: offsetIndex, onClose });

	useEffect(() => { post({ type: 'findImages' }); }, []);

	const initial = useMemo(() => initialChoice(original, contexts, screenText), [original, contexts, screenText]);
	const selectedPath = picked ?? initial.path;
	const prefix = prefixPick !== undefined && (!prefixPick || contexts.includes(prefixPick)) ? prefixPick : initial.prefix;
	// 고르거나 접두사를 바꾸기 전에는 지금 값 그대로(상대·외부 주소도 확인만 누르면 바뀌지 않게)
	const changed = picked !== undefined || prefixPick !== undefined;
	const outputPath = changed ? withContext(selectedPath, prefix) : original;

	const folders = useMemo(() => images ? [...new Set(images.map(item => folderOf(item.path)))].sort() : [], [images]);
	// 고른 폴더를 맨 위에(긴 목록에서 지금 위치가 바로 보이게)
	const orderedFolders = folder ? [folder, '', ...folders.filter(dir => dir !== folder)] : ['', ...folders];

	const filtered = useMemo(() => {
		if (!images) { return undefined; }
		const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
		const matched = images.filter(item => (!folder || folderOf(item.path) === folder) && terms.every(t => item.path.toLowerCase().includes(t)));
		// 지금 값의 그림을 맨 앞에
		const hit = initial.path ? matched.findIndex(item => item.path === initial.path) : -1;
		return hit > 0 ? [matched[hit], ...matched.slice(0, hit), ...matched.slice(hit + 1)] : matched;
	}, [images, folder, query, initial.path]);
	const visible = filtered?.slice(0, MAX_SHOWN);

	const apply = (path = selectedPath, pickedNow = changed) => {
		if (pickedNow) { onConfirm(withContext(path, prefix) || undefined); }
		onClose();
	};

	return (
		<dialog {...popupProps} className="popup image-picker" aria-label={title}>
			<PopupTitle titleProps={titleProps} badge="Image" onClose={onClose}>{title}</PopupTitle>
			<div className="image-picker-body">
				<div className="image-picker-filter">
					<select aria-label="이미지 폴더 필터" className="image-picker-folder" title={folder || '전체 폴더'} value={folder} onChange={e => setFolder(e.target.value)}>
						<button type="button">{createElement('selectedcontent')}</button>
						{orderedFolders.map(dir => <option key={dir || '__all'} value={dir}>{dir || '전체 폴더'}</option>)}
					</select>
					<input type="search" aria-label="이미지 검색" value={query} placeholder="파일명 검색 (공백 구분)"
						onChange={e => setQuery(e.target.value)}
						onKeyDown={e => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery(''); } }} />
					{filtered && <span className="image-picker-count">{filtered.length > MAX_SHOWN ? `${MAX_SHOWN}/${filtered.length}개` : `${filtered.length}개`}</span>}
				</div>
				<div className="image-picker-grid-wrap">
					{!visible ? (
						<EmptyState kind="loading">이미지 목록을 불러오는 중입니다…</EmptyState>
					) : visible.length === 0 ? (
						<EmptyState kind={query || folder ? 'search' : undefined} hint={query || folder ? '폴더나 검색어를 비우면 전체 목록이 보입니다' : '직접 경로 입력은 Property·Style 칸에서 할 수 있습니다'}>
							{query || folder ? '조건에 맞는 이미지가 없습니다' : '웹 루트에 이미지 파일이 없습니다'}
						</EmptyState>
					) : (
						<div className="image-picker-grid" role="listbox" aria-label="프로젝트 이미지 목록">
							{visible.map(item => {
								const selected = selectedPath === item.path;
								return (
									<button key={item.path} type="button" role="option" aria-selected={selected}
										className={clsx('image-tile', { selected })} title={item.path}
										onClick={() => setPicked(item.path)}
										onDoubleClick={() => apply(item.path, true)}>
										<span className="image-thumb">
											<img src={item.uri} alt="" loading="lazy" />
											{selected && <span className="image-tile-check codicon codicon-pass-filled" aria-hidden="true" />}
										</span>
										<span className="image-name">{item.path.slice(item.path.lastIndexOf('/') + 1)}</span>
										<span className="image-path">{item.path}</span>
									</button>
								);
							})}
						</div>
					)}
				</div>
				<div className="image-picker-result">
					<span>적용 경로</span>
					{contexts.length > 0 && (
						<select aria-label="컨텍스트 경로" className="image-picker-prefix" title="WAS 컨텍스트 경로 접두사" value={prefix}
							onChange={e => setPrefixPick(e.target.value)}>
							<button type="button">{createElement('selectedcontent')}</button>
							{contexts.map(ctx => <option key={ctx} value={ctx}>{ctx}</option>)}
							<option value="">접두사 없음</option>
						</select>
					)}
					<span className={clsx('image-picker-value', { empty: !outputPath })} aria-label="적용 경로" title={outputPath || undefined}>
						{outputPath || '선택한 이미지가 없습니다'}
					</span>
				</div>
			</div>
			<PopupActions onClose={onClose} onApply={() => apply()} applyDisabled={!outputPath && !original}>
				{outputPath && (
					<button type="button" className="btn btn-secondary image-picker-clear" onClick={() => setPicked('')}>비우기</button>
				)}
			</PopupActions>
			{resizeHandles}
		</dialog>
	);
}
