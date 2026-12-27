import type { Dirent } from 'node:fs';
import { access, readdir } from 'node:fs/promises';
import * as path from 'node:path';
import { toWebPath } from '../core/webPath';

export const exists = (p: string) => access(p).then(() => true, () => false);

/** 생성·배포 폴더: XML 변경 감시와 공통 JS 다시 읽기에서 제외 */
export const GENERATED_DIRS = ['node_modules', '.git', '.metadata', 'target', 'build', 'bin', 'WEB-INF', 'META-INF'].map(name => name.replace('.', '\\.')).join('|');

export const configFile = (webRoot: string) => path.join(webRoot, 'websquare', 'config.xml');

export function cached<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
	let result = cache.get(key);
	if (!result) {
		result = load();
		cache.set(key, result);
		result.catch(() => { if (cache.get(key) === result) { cache.delete(key); } });
	}
	return result;
}

/** 같은 키의 작업은 앞 작업이 끝난 뒤 하나씩(앞 작업이 실패해도 이어서). 남은 작업이 없으면 키를 지운다 */
export function serial<T>(queues: Map<string, Promise<unknown>>, key: string, job: () => Promise<T>): Promise<T> {
	const run = (queues.get(key) ?? Promise.resolve()).then(job);
	const tail = run.then(() => undefined, () => undefined);
	queues.set(key, tail);
	void tail.then(() => queues.get(key) === tail && queues.delete(key));
	return run;
}

export const numeric = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/** 동시 실행 수를 limit(최소 1)으로 제한해 items 순서대로 결과를 모은다 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			results[i] = await fn(items[i]);
		}
	};
	const count = Math.min(Math.max(1, Math.floor(limit)), items.length);
	await Promise.all(Array.from({ length: count }, worker));
	return results;
}

/** skip: 들어가지 않을 하위 폴더(찾는 것이 그 안에 있을 리 없는 큰 폴더를 건너뛰어 빠르게) */
export async function findDirs(
	root: string,
	test: (dir: string, names: string[], entries: readonly Dirent[]) => boolean,
	maxDepth = 8,
	skip?: (name: string, dir: string) => boolean,
	stop?: () => boolean,
): Promise<string[]> {
	const results: string[] = [];
	let level = [root];
	let visited = 0;
	for (let depth = 0; level.length && depth <= maxDepth && visited < 20_000 && !stop?.(); depth++) {
		const batch = level.slice(0, 20_000 - visited);
		visited += batch.length;
		const loaded = await mapLimit(batch, 32, async dir => ({
			dir,
			entries: stop?.() ? [] : await readdir(dir, { withFileTypes: true }).catch(() => []),
		}));
		const next: string[] = [];
		for (const { dir, entries } of loaded) {
			if (stop?.()) { break; }
			if (test(dir, entries.map(e => e.name), entries)) {
				results.push(dir);
			}
			for (const e of entries) {
				if (e.isDirectory() && !skip?.(e.name, dir)) {
					next.push(path.join(dir, e.name));
				}
			}
		}
		level = next;
	}
	return results;
}

export async function findWebRoot(file: string): Promise<string | undefined> {
	for (let dir = path.dirname(path.resolve(file)); ; dir = path.dirname(dir)) {
		if (await exists(configFile(dir))) {
			return dir;
		}
		if (dir === path.dirname(dir)) {
			return undefined;
		}
	}
}

/** file이 dir 안에 있거나 dir 자체인지(Windows는 대소문자 무시) */
export function isInside(file: string, dir: string): boolean {
	const relative = path.relative(dir, file);
	return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export const webPath = (webRoot: string, file: string) => '/' + path.relative(webRoot, file).split(path.sep).join('/');

let contextOf: (webRoot: string) => readonly string[] = () => [];

/** 웹 루트별 컨텍스트 경로(서버 주소 앞 접두사, Eclipse의 Context Root)를 알려 줄 함수. vscode 계층이 설정·자동 감지로 넣는다 */
export function useContextPaths(fn: (webRoot: string) => readonly string[]): void {
	contextOf = fn;
}

/** 웹 루트의 컨텍스트 경로(첫 값이 대표) */
export const contextPathsOf = (webRoot: string): readonly string[] => contextOf(webRoot);

/** 화면 속 주소 → 웹 루트 안의 파일 경로(`toWebPath` + 경계 검사). 웹 루트 밖·다른 서버·잘못된 주소면 던진다 */
export function fromWebPath(webRoot: string, href: string, from: string): string {
	const local = toWebPath(href, from, contextOf(webRoot));
	const file = local === undefined ? undefined : path.resolve(path.join(webRoot, local));
	if (!file || !isInside(file, path.resolve(webRoot))) {
		throw new Error('웹 루트 밖이거나 잘못된 경로는 사용할 수 없습니다.');
	}
	return file;
}
