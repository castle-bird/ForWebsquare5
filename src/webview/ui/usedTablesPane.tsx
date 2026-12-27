// ERD 탭 > 사용 테이블: 화면이 쓰는 DB 테이블·메모·그룹을 그림(ERD) 안에서 바로 적고 잇는다(ui/usedTablesDiagram.tsx).
// 저장은 확장이 이 PC의 고른 폴더에 화면별 JSON으로(고칠 때마다 잠깐 모았다가). 화면 XML은 건드리지 않는다
import { useCallback, useEffect, useRef, useState } from 'react';
import { applyDataFlow, dataFlow } from '../../core/dataFlow';
import { errorMessage } from '../../core/errors';
import { isMapperXml } from '../../core/mapperFormat';
import type { UsedTables } from '../../core/tables';
import type { ToWebview } from '../../core/protocol';
import type { XmlNode } from '../../core/xmlModel';
import { post, useEditorStore } from '../store';
import { isUndoRedo } from '../keys';
import { UsedTablesDiagram } from './usedTablesDiagram';
import { EmptyState } from './emptyState';

type Status = Omit<Extract<ToWebview, { type: 'usedTables' }>, 'type'>;
export type Edit = (next: UsedTables | ((current: UsedTables) => UsedTables)) => void;
const SAVE_DELAY = 400;
/** 되돌리기 칸 수 */
const HISTORY = 200;

/**
 * 확장과 주고받기: 처음에 읽고(저장 폴더를 안 골랐으면 status.folder 없음), change는 바로 그리고 잠깐 모았다가 저장. 닫힐 때 남은 것 저장.
 * 그림 편집은 이 웹뷰 안에서만 되돌린다(VS Code Undo는 화면 XML 것). 확장이 새로 읽어 보내면 기록을 비운다.
 * 바깥에서 JSON을 고쳐 다시 읽은 것(external)은 그대로 그리고, 반영 전 그림으로 되돌릴 수 있다(되돌리면 그 그림을 저장)
 */
function useUsedTables() {
	const [status, setStatus] = useState<Status>();
	const [data, setData] = useState<UsedTables>();
	const current = useRef<UsedTables>(undefined);
	const folderRef = useRef<string>(undefined);
	const past = useRef<UsedTables[]>([]);
	const future = useRef<UsedTables[]>([]);
	const timer = useRef<number>(undefined);
	const pending = useRef<{ data: UsedTables; folder?: string }>(undefined);
	const flush = useCallback(() => {
		clearTimeout(timer.current);
		if (pending.current) { post({ type: 'saveUsedTables', data: pending.current.data, folder: pending.current.folder }); pending.current = undefined; }
	}, []);
	const show = useCallback((next: UsedTables) => {
		current.current = next;
		setData(next);
		pending.current = { data: next, folder: folderRef.current };
		clearTimeout(timer.current);
		timer.current = window.setTimeout(flush, SAVE_DELAY);
	}, [flush]);
	const change = useCallback<Edit>(next => {
		const before = current.current;
		if (!before) { return; }
		const after = typeof next === 'function' ? next(before) : next;
		if (after === before) { return; }
		past.current = [...past.current.slice(1 - HISTORY), before];
		future.current = [];
		show(after);
	}, [show]);
	const step = useCallback((back: boolean) => {
		const [from, to] = back ? [past, future] : [future, past];
		const next = from.current.at(-1);
		if (!next || !current.current) { return; }
		from.current = from.current.slice(0, -1);
		to.current = [...to.current, current.current];
		show(next);
	}, [show]);
	useEffect(() => {
		const on = (e: MessageEvent<ToWebview>) => {
			if (e.data.type !== 'usedTables') { return; }
			const { type: _, external, ...next } = e.data;
			const switched = next.folder !== folderRef.current;
			folderRef.current = next.folder;
			setStatus(next);
			if (!next.data) {
				if (switched) { clearTimeout(timer.current); pending.current = undefined; }
				return;
			}
			clearTimeout(timer.current);
			pending.current = undefined;
			if (external) {
				// 바깥에서 고친 JSON이 이긴다: 아직 안 보낸 그림 수정이 그걸 덮지 않게 버리고, 반영 전 그림은 되돌리기로 돌아갈 수 있게 남긴다
				if (current.current) { past.current = [...past.current.slice(1 - HISTORY), current.current]; }
			} else {
				past.current = [];
			}
			future.current = [];
			current.current = next.data;
			setData(next.data);
		};
		window.addEventListener('message', on);
		post({ type: 'loadUsedTables' });
		return () => { window.removeEventListener('message', on); flush(); };
	}, [flush]);
	return { status, data, folderRef, change, undo: () => step(true), redo: () => step(false), canUndo: past.current.length > 0, canRedo: future.current.length > 0 };
}

export function UsedTablesPane({ root }: { root?: XmlNode }) {
	const { status, data, folderRef, change, undo, redo, canUndo, canRedo } = useUsedTables();
	const [focusIds, setFocusIds] = useState<{ ids: string[]; key: number }>();
	const [extracting, setExtracting] = useState(false);

	const addDataFlow = useCallback(() => {
		if (!data) { return; }
		const flows = dataFlow(root);
		if (!flows.length) {
			useEditorStore.setState({ toast: { message: '이 화면에는 Submission이 없습니다.', key: Date.now() } });
			return;
		}
		const { data: next, ids } = applyDataFlow(data, flows);
		if (JSON.stringify(next) !== JSON.stringify(data)) {
			change(next);
		}
		setFocusIds({ ids, key: Date.now() });
	}, [data, root, change]);

	const extractFromMapper = useCallback(async () => {
		if (!data || extracting) { return; }
		const { links, codeOptions } = useEditorStore.getState();
		const xmls = Object.values(links).flatMap(l => l.text && isMapperXml(l.text) ? [l.text] : []);
		if (!xmls.length) {
			useEditorStore.setState({ toast: { message: '연결된 MyBatis 매퍼 XML 파일이 없습니다. Mybatis 탭에서 매퍼 XML을 먼저 연결해 주세요.', key: Date.now() } });
			return;
		}
		const startFolder = folderRef.current;
		setExtracting(true);
		try {
			const { extractMapperTables, applyMapperTables } = await import('../../core/sqlTables');
			const extracted = await extractMapperTables(xmls, codeOptions.sqlDialect);
			if (folderRef.current !== startFolder) { return; }
			let result: ReturnType<typeof applyMapperTables> | undefined;
			change(latest => {
				result = applyMapperTables(latest, extracted);
				return result.added || result.updated || result.linksAdded ? result.data : latest;
			});
			if (!result) { return; }
			if (result.added || result.updated || result.linksAdded) {
				if (result.ids.length) { setFocusIds({ ids: result.ids, key: Date.now() }); }
				const parts = [
					result.added ? `테이블 ${result.added}개 추가` : '',
					result.updated ? `${result.updated}개 갱신` : '',
					result.linksAdded ? `관계 ${result.linksAdded}개 연결` : '',
				].filter(Boolean);
				const note = extracted.failed ? ` (해석하지 못한 구문 ${extracted.failed}건 제외)` : '';
				useEditorStore.setState({ toast: { message: `매퍼에서 ${parts.join(', ')}했습니다.${note}`, key: Date.now() } });
			} else {
				const message = extracted.failed && !extracted.tables.length
					? `매퍼 SQL을 해석하지 못했습니다. (실패 ${extracted.failed}건)`
					: '새로 추가하거나 갱신할 테이블이 없습니다.';
				useEditorStore.setState({ toast: { message, key: Date.now() } });
			}
		} catch (e) {
			useEditorStore.setState({ toast: { message: `매퍼 테이블 추출에 실패했습니다: ${errorMessage(e)}`, key: Date.now() } });
		} finally {
			setExtracting(false);
		}
	}, [data, extracting, folderRef, change]);

	if (!status) { return <EmptyState kind="loading">불러오는 중…</EmptyState>; }
	if (!status.folder) {
		return <div className="used-tables-setup">
			<h3>사용 테이블 저장 위치</h3>
			<p>화면 XML에는 넣지 않고, 이 PC의 폴더에 화면마다 JSON 파일로 저장합니다. 한 번 고르면 이 작업 공간에서 기억합니다.</p>
			<div className="setup-actions">
				<button type="button" className="btn btn-primary" onClick={() => post({ type: 'chooseTablesFolder', pick: true })}>폴더 고르기…</button>
				<button type="button" className="btn btn-secondary" onClick={() => post({ type: 'chooseTablesFolder', pick: false })}>기본 위치 사용</button>
			</div>
		</div>;
	}
	if (!data) { return <EmptyState kind="loading">불러오는 중…</EmptyState>; }

	return <div className="used-tables"
		// 입력칸의 Ctrl+Z·Y는 입력칸 것만: VS Code로 넘어가면 화면 XML 문서가 되돌려진다
		onKeyDown={e => { if (isUndoRedo(e.nativeEvent)) { e.stopPropagation(); } }}>
		<div className="used-tables-bar">
			<span className="title">사용 테이블</span>
			<span className="where" title={status.file}>{status.file}</span>
			<button type="button" className="btn-tool" title="현재 화면의 Submission·dataList·dataMap·Controller 흐름 그리기" aria-label="데이터 흐름" onClick={addDataFlow}>
				<span className="codicon codicon-repo-forked" aria-hidden="true" />데이터 흐름
			</button>
			<button type="button" className="btn-tool" title="연결된 MyBatis 매퍼 XML의 SQL에서 사용 테이블·CRUD·조인 추출" aria-label="매퍼 테이블" disabled={extracting} onClick={() => void extractFromMapper()}>
				<span className="codicon codicon-database" aria-hidden="true" />매퍼 테이블
			</button>
			<button type="button" className="btn-tool" onClick={() => post({ type: 'chooseTablesFolder', pick: true })}>저장 위치 변경</button>
		</div>
		{status.error && <p className="error" role="alert">{status.error}</p>}
		<UsedTablesDiagram data={data} onChange={change} onUndo={undo} onRedo={redo} canUndo={canUndo} canRedo={canRedo} focusIds={focusIds} />
	</div>;
}
