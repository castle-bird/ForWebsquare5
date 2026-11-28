import * as path from 'node:path';
import { findDirs, GENERATED_DIRS, numeric, webPath } from './paths';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.bmp', '.avif']);
const SKIP_DIR = new RegExp(`^(${GENERATED_DIRS}|_wpack)$`, 'i');

/** 웹 루트 아래 이미지 파일의 웹 루트 기준 경로(`/cm/img/a.png`) 목록. 숨김·생성·배포 폴더는 건너뛴다 */
export async function findWebImages(webRoot: string, maxFiles = 2000): Promise<string[]> {
	const images: string[] = [];
	await findDirs(webRoot, (dir, names) => {
		for (const name of names) {
			if (images.length < maxFiles && IMAGE_EXTS.has(path.extname(name).toLowerCase())) {
				images.push(webPath(webRoot, path.join(dir, name)));
			}
		}
		return false;
	}, 12, name => name.startsWith('.') || SKIP_DIR.test(name));
	return images.sort(numeric);
}
