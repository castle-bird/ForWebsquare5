import type { CssRuleSource } from '../../core/protocol';
import { styleEntries } from '../../core/style';

interface MatchedCssDecl {
	prop: string;
	value: string;
	overridden: boolean;
}

export interface MatchedCssRule {
	index: number;
	rule: CssRuleSource;
	decls: MatchedCssDecl[];
}

export function matchingCssRules(element: Element, rules: CssRuleSource[]): number[] {
	// shortcut: 중첩 CSS·@container·@scope는 판정하지 않는다, 해당 문법을 쓰는 프로젝트에서 조건 추적을 확장한다.
	return rules.flatMap((rule, index) => {
		try {
			return rule.media.every(query => window.matchMedia(query).matches)
				&& rule.supports.every(condition => CSS.supports(condition))
				&& element.matches(rule.match) ? [index] : [];
		} catch {
			// 브라우저가 지원하지 않는 선택자는 적용되지 않는다.
			return [];
		}
	});
}

type Specificity = [number, number, number];
type Priority = [number, number, number, number, number, number];

function comparePriority(a: Priority, b: Priority): number {
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) { return a[i] - b[i]; }
	}
	return 0;
}

function splitSelectors(selector: string): string[] {
	const out: string[] = [];
	let depth = 0, bracket = 0, quote = '', start = 0;
	for (let i = 0; i < selector.length; i++) {
		const c = selector[i];
		if (quote) {
			if (c === '\\') { i++; }
			else if (c === quote) { quote = ''; }
		} else if (c === '"' || c === "'") {
			quote = c;
		} else if (c === '(') {
			depth++;
		} else if (c === ')') {
			depth = Math.max(0, depth - 1);
		} else if (c === '[') {
			bracket++;
		} else if (c === ']') {
			bracket = Math.max(0, bracket - 1);
		} else if (c === ',' && !depth && !bracket) {
			out.push(selector.slice(start, i).trim());
			start = i + 1;
		}
	}
	out.push(selector.slice(start).trim());
	return out.filter(Boolean);
}

/** 단일 CSS 선택자의 명시도 [id, class/attr/pseudo-class, tag/pseudo-element] 계산 */
function selectorSpecificity(selector: string): Specificity {
	let a = 0, b = 0, c = 0;
	// 속성 선택자 [attr=...] → b++
	let s = selector.replace(/\[(?:[^\]"'\\]|\\.|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')*\]/g, () => { b++; return ' '; });
	// :where(...)는 명시도 0
	s = s.replace(/:where\([^()]*\)/gi, ' ');
	// :not(...), :is(...), :has(...)는 괄호 안 선택자 중 최고 명시도를 합산
	s = s.replace(/:(?:not|is|has)\(([^()]*)\)/gi, (_, inner: string) => {
		let best: Specificity = [0, 0, 0];
		for (const part of splitSelectors(inner)) {
			const sp = selectorSpecificity(part);
			if (sp[0] > best[0] || (sp[0] === best[0] && (sp[1] > best[1] || (sp[1] === best[1] && sp[2] > best[2])))) {
				best = sp;
			}
		}
		a += best[0]; b += best[1]; c += best[2];
		return ' ';
	});
	// 의사 요소 ::before 등 → c++
	s = s.replace(/::[a-zA-Z_-][\w-]*/g, () => { c++; return ' '; });
	// 함수형 의사 클래스 :nth-child(...) 등 → b++
	s = s.replace(/:[a-zA-Z_-][\w-]*\([^()]*\)/g, () => { b++; return ' '; });
	// 일반 의사 클래스 :hover 등 → b++
	s = s.replace(/:[a-zA-Z_-][\w-]*/g, () => { b++; return ' '; });
	// ID 선택자 #id → a++
	s = s.replace(/#(?:\\.|[\w-])+/g, () => { a++; return ' '; });
	// 클래스 선택자 .cls → b++
	s = s.replace(/\.(?:\\.|[\w-])+/g, () => { b++; return ' '; });
	// 태그 선택자(결합자·* 제외) → c++
	s.replace(/(?:^|[\s>+~])([a-zA-Z_-][\w-]*)/g, () => { c++; return ''; });
	return [a, b, c];
}

function bestMatchingSpecificity(element: Element, matchSelector: string): Specificity {
	let best: Specificity = [0, 0, 0];
	for (const part of splitSelectors(matchSelector)) {
		try {
			if (!element.matches(part)) { continue; }
			const sp = selectorSpecificity(part);
			if (sp[0] > best[0] || (sp[0] === best[0] && (sp[1] > best[1] || (sp[1] === best[1] && sp[2] > best[2])))) {
				best = sp;
			}
		} catch {
			// 브라우저가 지원하지 않는 하위 선택자는 건너뛴다.
		}
	}
	return best;
}

const isImportant = (value: string) => /\s*!important\s*$/i.test(value);

/**
 * 요소에 일치하는 CSS 규칙과 각 선언의 덮어쓰기(취소선) 여부를 계산한다.
 * 우선순위가 높은 규칙(명시도·뒤쪽 선언 순)을 위로 정렬해 DevTools와 같은 순서로 보여 준다.
 */
export function matchedCssRules(element: Element, rules: CssRuleSource[], inlineStyle?: string): MatchedCssRule[] {
	const indexes = matchingCssRules(element, rules);
	if (!indexes.length) { return []; }
	const winners = new Map<string, Priority>();
	const record = (prop: string, priority: Priority) => {
		const prev = winners.get(prop);
		if (!prev || comparePriority(priority, prev) >= 0) {
			winners.set(prop, priority);
		}
	};

	// 인라인 style은 외부 규칙보다 항상 우선(같은 !important 단계에서)
	let order = 0;
	for (const [prop, value] of styleEntries(inlineStyle)) {
		record(prop, [isImportant(value) ? 1 : 0, 1, 0, 0, 0, ++order]);
	}

	const entries = indexes.map(index => {
		const rule = rules[index];
		const spec = bestMatchingSpecificity(element, rule.match);
		const decls = (rule.decls ?? []).map(([prop, value]) => {
			const lower = prop.toLowerCase();
			const priority: Priority = [isImportant(value) ? 1 : 0, 0, spec[0], spec[1], spec[2], ++order];
			record(lower, priority);
			return { prop, lower, value, priority };
		});
		return { index, rule, spec, decls };
	});

	return entries
		.map(({ index, rule, spec, decls }) => ({
			index,
			rule,
			spec,
			decls: decls.map(({ prop, lower, value, priority }) => {
				const win = winners.get(lower);
				return { prop, value, overridden: !!win && comparePriority(priority, win) < 0 };
			}),
		}))
		.sort((a, b) => (b.spec[0] - a.spec[0]) || (b.spec[1] - a.spec[1]) || (b.spec[2] - a.spec[2]) || (b.index - a.index))
		.map(({ index, rule, decls }) => ({ index, rule, decls }));
}
