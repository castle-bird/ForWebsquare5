import * as path from 'node:path';
import { findDirs, GENERATED_DIRS, numeric, webPath } from './paths';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.bmp', '.avif']);
const SKIP_DIR = new RegExp(`^(${GENERATED_DIRS}|_wpack(?:babel)?_?)$`, 'i');

/** 웹 루트 아래 이미지 파일의 웹 루트 기준 경로(`/cm/img/a.png`) 목록. 숨김·생성·배포 폴더는 건너뛴다 */
export async function findWebImages(webRoot: string, maxFiles = 2000): Promise<string[]> {
	const images: string[] = [];
	await findDirs(webRoot, (dir, _names, entries) => {
		for (const entry of entries) {
			if (images.length >= maxFiles) { break; }
			if (!entry.isDirectory() && IMAGE_EXTS.has(path.extname(entry.name).toLowerCase())) {
				images.push(webPath(webRoot, path.join(dir, entry.name)));
			}
		}
		return false;
	}, 12, name => name.startsWith('.') || SKIP_DIR.test(name), () => images.length >= maxFiles);
	return images.sort(numeric);
}
