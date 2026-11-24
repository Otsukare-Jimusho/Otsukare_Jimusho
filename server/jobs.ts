// 직업과 캐릭터는 서로 독립이다.
//  - 직업(job): 에이전트에게 주는 역할 지시. 기본 직업(프리셋) 또는 사용자가 이름·지시문을 직접 정한 직업
//      { preset: 'researcher' }            기본 직업 — 이름·지시는 public/i18n.js의 class.<id>, prompt.<id> (언어별)
//      { name: '번역가', prompt: '…' }      사용자 직업 — 적은 그대로 쓴다 (지시가 비면 prompt.custom으로 만든다)
//  - 캐릭터(hero): 화면에 그릴 모습. 활성 에셋 팩 manifest의 heroes.<캐릭터 id>
// defaultMonster: 기본 직업의 첫 도구 사용 전 보여줄 몬스터 계약 키 (사용자 직업은 팩의 첫 몬스터)
import { m } from '../public/i18n.js';

export type Job = { preset: string; name?: undefined; prompt?: undefined } | { preset?: undefined; name: string; prompt: string };
// 저장·화면에서 온 직업 값은 모양을 모른다 → 필드를 하나씩 좁혀 읽는다
type JobLike = { preset?: string; name?: string; prompt?: string } | null | undefined;
export type PackLike = { heroes: Record<string, { aliases?: string[] }>; monsters?: Record<string, unknown> };

export const JOB_PRESETS: Record<string, { defaultMonster: string }> = {
  researcher: { defaultMonster: 'investigation' },
  analyst: { defaultMonster: 'investigation' },
  developer: { defaultMonster: 'implementation' },
  writer: { defaultMonster: 'documentation' },
};

export const JOB_NAME_MAX = 20;
export const JOB_PROMPT_MAX = 2000;
const HERO_RE = /^[A-Za-z0-9][\w-]{0,63}$/;

// 화면·저장에서 온 직업 값을 검사해 정규화한다. 잘못되면 null
export function normalizeJob(input: unknown): Job | null {
  if (!input || typeof input !== 'object') return null;
  const v = input as Record<string, unknown>;
  if (typeof v.preset === 'string') return JOB_PRESETS[v.preset] ? { preset: v.preset } : null;
  const name = String(v.name ?? '').trim().slice(0, JOB_NAME_MAX);
  if (!name) return null;
  return { name, prompt: String(v.prompt ?? '').trim().slice(0, JOB_PROMPT_MAX) };
}

// 직업 이름: 기본 직업은 메시지 객체(화면이 번역), 사용자 직업은 적은 글자 그대로
export const jobLabel = (job: JobLike) => (job?.preset ? m(`class.${job.preset}`) : job?.name || '?');

// 에이전트 시스템 프롬프트에 붙일 직업 지시 (t: 지금 서버 언어의 번역 함수)
export function jobPrompt(job: JobLike, t: (key: string, vars?: Record<string, unknown>) => string): string {
  if (job?.preset) return t(`prompt.${job.preset}`);
  return job?.prompt || t('prompt.custom', { name: job?.name || '' });
}

// 사용자 직업(또는 팩에 없는 기본 몬스터)은 팩의 첫 몬스터로 대신한다 — null이면 첫 과업에 몬스터가 안 그려진다
export function jobMonster(job: JobLike, pack: { monsters?: Record<string, unknown> } | null = null): string | null {
  const key = (job?.preset && JOB_PRESETS[job.preset]?.defaultMonster) || null;
  const keys = pack?.monsters ? Object.keys(pack.monsters) : [];
  if (!keys.length) return key;
  return key && pack!.monsters![key] ? key : keys[0];
}

export const isHeroId = (v: unknown): v is string => typeof v === 'string' && HERO_RE.test(v);

/**
 * 팩에서 캐릭터 id를 찾는다. 키가 그대로 있으면 그것, 없으면 aliases(예전 직업 id 등)로 찾는다.
 * @param {{ heroes: Record<string, { aliases?: string[] }> } | null} pack
 * @returns {string | null} 팩에 있는 캐릭터 id, 못 찾으면 null
 */
export function resolveHero(pack: PackLike | null, key: string | null | undefined): string | null {
  if (!pack || !key) return null;
  if (pack.heroes[key]) return key;
  return Object.keys(pack.heroes).find((k) => pack.heroes[k].aliases?.includes(key)) || null;
}

/**
 * 저장된 에이전트를 지금 모양으로 맞춘다. 예전 데이터는 cls 하나가 직업과 캐릭터를 함께 정했다
 * → job = 그 기본 직업, hero = 팩에서 그 직업 id를 별칭으로 가진 캐릭터
 */
// a: agents.json에 저장된 동료 한 명 (디스크의 외부 JSON이면 any로 들어와 any로 나간다 — 나머지 필드는 그대로 넘긴다)
export function migrateAgent<A = any>(a: A, pack: PackLike | null): A & { job: Job; hero: string | null } {
  const { cls, ...rest } = a as Record<string, unknown>;
  const job = normalizeJob(rest.job) || { preset: typeof cls === 'string' && JOB_PRESETS[cls] ? cls : 'developer' };
  const wanted = isHeroId(rest.hero) ? rest.hero : isHeroId(cls) ? cls : null;
  const hero = resolveHero(pack, wanted) || wanted || (pack ? Object.keys(pack.heroes)[0] : null);
  return { ...rest, job, hero } as A & { job: Job; hero: string | null };
}
