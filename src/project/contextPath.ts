// WAS 컨텍스트 경로 자동 감지: for-websquare5.contextPath를 비워 두면 웹 루트가 든 프로젝트의 배포 설정에서 찾는다
import { readFile, readdir } from 'node:fs/promises';
import * as path from 'node:path';
import { DomUtils, parseDocument } from 'htmlparser2';
import { contextPaths } from '../core/webPath';
import { exists } from './paths';

const read = (file: string) => readFile(file, 'utf8').catch(() => undefined);
const tags = (xml: string, name: string) => DomUtils.findAll(e => e.name === name, parseDocument(xml, { xmlMode: true }).children);
const PROJECT_FILES = ['.project', 'pom.xml', 'build.gradle', 'build.gradle.kts'];
const BOOT_KEYS = new Set(['server.servlet.context-path', 'server.context-path']);

/** 웹 루트(자신 포함)에서 4단계 위까지 올라가며 가장 가까운 Eclipse·Maven·Gradle 프로젝트 폴더 */
async function projectDir(webRoot: string): Promise<string | undefined> {
	let dir = path.resolve(webRoot);
	for (let i = 0; i < 5; i++) {
		if ((await Promise.all(PROJECT_FILES.map(f => exists(path.join(dir, f))))).some(Boolean)) { return dir; }
		if (dir === path.dirname(dir)) { break; }
		dir = path.dirname(dir);
	}
	return undefined;
}

/**
 * Eclipse 작업 공간의 Tomcat 설정(Servers 프로젝트·발행본 conf)에서 이 모듈의 `<Context path>`.
 * 이 모듈이 등록된 서버가 없으면 undefined(있으면 ROOT 배포 `path=""`도 그대로 돌려 WTP 기본값으로 넘어가지 않게)
 */
async function serverContexts(project: string, name: string): Promise<string[] | undefined> {
	for (let dir = path.dirname(project); dir !== path.dirname(dir); dir = path.dirname(dir)) {
		if (!await exists(path.join(dir, '.metadata'))) { continue; }
		const servers = path.join(dir, 'Servers'), published = path.join(dir, '.metadata', '.plugins', 'org.eclipse.wst.server.core');
		const files = [
			...(await readdir(servers).catch(() => [])).map(n => path.join(servers, n, 'server.xml')),
			...(await readdir(published).catch(() => [])).filter(n => /^tmp\d+$/.test(n)).map(n => path.join(published, n, 'conf', 'server.xml')),
		];
		const found = (await Promise.all(files.map(read))).flatMap(xml => xml ? tags(xml, 'Context') : [])
			.filter(({ attribs: a }) => a.source?.endsWith(':' + name) || (a.docBase && path.basename(a.docBase) === name))
			.map(c => c.attribs.path ?? '');
		return found.length ? found : undefined;
	}
	return undefined;
}

/** application*.properties·yml의 Spring Boot 컨텍스트 경로(`${...}` 자리 표시는 건너뜀) */
function bootContexts(name: string, text: string): string[] {
	const out: string[] = [];
	if (/\.properties$/i.test(name)) {
		for (const m of text.matchAll(/^[ \t]*([\w.-]+)[ \t]*[=:][ \t]*(.*?)[ \t]*$/gm)) {
			if (BOOT_KEYS.has(m[1])) { out.push(m[2]); }
		}
	} else {
		// 들여쓰기로 이어 붙인 키(server: → servlet: → context-path:)만 본다. 목록·흐름 문법은 읽지 않는다
		const stack: { indent: number; key: string }[] = [];
		for (const line of text.split(/\r?\n/)) {
			if (line.startsWith('---')) { stack.length = 0; continue; }
			const m = /^( *)([\w.-]+)[ \t]*:(?:[ \t]+(.*?))?[ \t]*$/.exec(line.replace(/[ \t]+#.*$/, ''));
			if (!m) { continue; }
			while (stack.length && stack[stack.length - 1].indent >= m[1].length) { stack.pop(); }
			stack.push({ indent: m[1].length, key: m[2] });
			if (m[3] && BOOT_KEYS.has(stack.map(s => s.key).join('.'))) { out.push(m[3].replace(/^(["'])(.*)\1$/, '$2')); }
		}
	}
	return out.filter(v => !v.includes('${'));
}

/**
 * 웹 루트가 든 프로젝트의 컨텍스트 경로 후보(첫 값이 대표). 못 찾거나 ROOT 배포면 [].
 * Eclipse Tomcat 서버의 모듈 경로 → 없으면 WTP context-root(.settings/org.eclipse.wst.common.component), 그리고 Spring Boot server.servlet.context-path
 */
export async function detectContextPaths(webRoot: string): Promise<string[]> {
	const project = await projectDir(webRoot);
	if (!project) { return []; }
	const name = (await read(path.join(project, '.project')))?.match(/<name>\s*([^<]*?)\s*<\/name>/)?.[1] || path.basename(project);
	const resources = path.join(project, 'src', 'main', 'resources');
	const [server, component, bootFiles] = await Promise.all([
		serverContexts(project, name),
		read(path.join(project, '.settings', 'org.eclipse.wst.common.component')),
		readdir(resources).then(names => names.filter(n => /^application(-[\w.-]+)?\.(properties|ya?ml)$/i.test(n))
			// 기본 application.* 먼저, 프로필별 파일은 뒤에
			.sort((a, b) => Number(a.includes('-')) - Number(b.includes('-')) || a.localeCompare(b)), () => [] as string[]),
	]);
	const wtp = component && tags(component, 'property').find(p => p.attribs.name === 'context-root')?.attribs.value;
	const boot = (await Promise.all(bootFiles.map(async n => bootContexts(n, await read(path.join(resources, n)) ?? '')))).flat();
	return contextPaths([...server ?? (wtp ? [wtp] : []), ...boot]);
}
