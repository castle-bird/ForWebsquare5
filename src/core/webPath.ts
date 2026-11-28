// 화면 속 주소(웹 경로)와 WAS 컨텍스트 경로 규칙. 디스크 경로 변환·웹 루트 경계 검사는 project/paths.ts의 fromWebPath

/** 화면 XML은 이 엔진 페이지 안에서 그려진다: 화면 속 상대 주소(이미지 src·인라인 style url()·공통 JS)의 기준 */
export const ENGINE_PAGE = '/websquare/websquare.html';

/**
 * 컨텍스트 경로 값을 `/myapp` 꼴로 정리한다(입력 순서 유지·중복 제거). 빈 값·`/`(ROOT)는 버린다.
 * 첫 값이 대표(새 주소에 붙일 기본값)이고, 뗄 때는 긴 것부터 맞춘다(`splitContext`)
 */
export function contextPaths(value: unknown): string[] {
	const paths = (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string')
		.map(v => '/' + v.split(/[\\/]/).filter(Boolean).join('/')).filter(p => p !== '/');
	return [...new Set(paths)];
}

/** `/`로 시작하는 주소를 컨텍스트 경로와 나머지(웹 루트 기준)로 나눈다. 긴 것부터·대소문자 구분이며 `/myappX`는 `/myapp`이 아니다 */
export function splitContext(href: string, contexts: readonly string[]): { context: string; path: string } {
	const context = href.startsWith('/') && !href.startsWith('//')
		? [...contexts].sort((a, b) => b.length - a.length).find(c => href.startsWith(c) && /^(?:[/?#]|$)/.test(href.slice(c.length)))
		: undefined;
	return context ? { context, path: href.slice(context.length).replace(/^(?![/])/, '/') } : { context: '', path: href };
}

/** 웹 루트 기준 경로(`/cm/img/a.png`) 앞에 컨텍스트 경로를 붙인 화면용 주소 */
export const withContext = (webPath: string, context: string) => context && webPath.startsWith('/') ? context + webPath : webPath;

/**
 * 화면 속 주소 → 웹 루트 기준 경로(디코딩, 쿼리·해시 없음). from(웹 루트 기준 페이지 주소)으로 상대 주소를 푼다.
 * `/`로 시작하는 주소만 컨텍스트 경로를 뗀다(상대 주소의 기준은 이미 웹 루트 기준). 다른 서버·스킴(`http:`·`data:`·`//host`)이거나 잘못된 주소면 undefined
 */
export function toWebPath(href: string, from: string, contexts: readonly string[]): string | undefined {
	const base = 'http://root' + (from.startsWith('/') ? '' : '/') + from.split('/').map(encodeURIComponent).join('/');
	let pathname: string;
	try {
		const url = new URL(href, base);
		if (url.origin !== 'http://root') { return undefined; }
		pathname = decodeURIComponent(url.pathname);
	} catch {
		return undefined;
	}
	return href.trimStart().startsWith('/') ? splitContext(pathname, contexts).path : pathname;
}

/** 새 주소에 붙일 컨텍스트 경로: 화면이 이미 쓰는 것(href·src·action·url(), 긴 것부터) → 대표(첫 값). 없으면 '' */
export function screenContext(xml: string | undefined, contexts: readonly string[]): string {
	const used = xml && [...contexts].sort((a, b) => b.length - a.length).find(c => {
		const escaped = c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		return new RegExp(`(?:href|src|action)\\s*=\\s*["']${escaped}/|url\\(\\s*["']?${escaped}/`).test(xml);
	});
	return used || (contexts[0] ?? '');
}
