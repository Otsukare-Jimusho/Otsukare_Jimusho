// 지도 1b: 빈 지도 템플릿 — 로비만 있을 때 안내문 옆에 템플릿 버튼을 두고, 누르면 방들을 한 번에 만든다 (기획서 4.4 1b)
//  - 서버는 바꾸지 않는다. createRoom을 이름마다 보내고, rooms 방송에 실제로 생겼는지 보고 결과를 알려 준다
//  - 템플릿은 이름만 정한다. 규칙은 선택이라 미리 넣지 않는다 (기획서 0장)
//  - 위쪽 순수 함수는 DOM을 쓰지 않아 node 테스트에서 바로 불러 쓴다 (tests/map-templates.test.js)
import { t } from './i18n.js';
import { liveRooms, roomName, nameError } from './map.js';

// 방 목록 모양은 map.js가 정한다
type Rooms = Parameters<typeof liveRooms>[0];
type Esc = (s: unknown) => string;
export type MapTemplate = { id: string; rooms: string[] };
export type TemplateLocks = { presets: string[]; rules: string[] };
export type RoomTemplate = { id: string; builtin: boolean; name: string; rules: string; defaultCwd: string | null; locks?: TemplateLocks | null };
export type TemplateResult = { created: string[]; failed: string[]; skipped: string[] };
export type CreateRoomMsg = { type: 'createRoom'; name: string; rules?: string; defaultCwd?: string; locks?: TemplateLocks };

// rooms: 방 이름 i18n 키 (언어를 바꾸면 그 언어 이름으로 만든다)
export const TEMPLATES: MapTemplate[] = [
  { id: 'devContent', rooms: ['map.template.devTeam', 'map.template.contentTeam'] },
  { id: 'planDevQa', rooms: ['map.template.plan', 'map.template.dev', 'map.template.qa'] },
  { id: 'researchWriting', rooms: ['map.template.research', 'map.template.writing'] },
];

export const templateNames = (tpl: MapTemplate) => tpl.rooms.map((k) => t(k));

// 템플릿 → 만들 이름과 건너뛸 이름. 이미 있는 이름(대소문자 무시)이나 규칙에 어긋나는 이름은 건너뛴다
export function planTemplate(id: string, rooms: Rooms = []) {
  const tpl = TEMPLATES.find((x) => x.id === id);
  if (!tpl) return null;
  const create: string[] = [], skip: { name: string; reason: NonNullable<ReturnType<typeof nameError>> }[] = [];
  const seen = [...liveRooms(rooms)];
  for (const name of templateNames(tpl)) {
    const err = nameError(name, seen);
    if (err) { skip.push({ name, reason: err }); continue; }
    create.push(name);
    seen.push({ id: `pending:${name}`, name } as (typeof seen)[number]); // 템플릿 안에서 겹치는 이름도 한 번만
  }
  return { create, skip };
}

// 만든 결과 안내 문장. created/failed/skipped: 이름 배열
export function resultText({ created = [], failed = [], skipped = [] }: Partial<TemplateResult>) {
  const join = (names: string[]) => names.join(', ');
  const parts: string[] = [];
  if (!created.length && !failed.length) parts.push(t('map.template.allExist'));
  else if (!failed.length) parts.push(t('map.template.done', { names: join(created) }));
  else if (!created.length) parts.push(t('map.template.failed'));
  else parts.push(t('map.template.partial', { names: join(failed) }));
  if (skipped.length && (created.length || failed.length)) parts.push(t('map.template.skipped', { names: join(skipped) }));
  return parts.join(' ');
}

// 안내문 옆에 붙일 템플릿 버튼들 (esc: HTML 이스케이프, disabled: ' disabled' 또는 '')
export function templatesHtml(esc: Esc, disabled = '') {
  const buttons = TEMPLATES.map((tpl) => {
    const label = templateNames(tpl).join(' · ');
    return `<button type="button" class="btn small" data-map-template="${esc(tpl.id)}" aria-label="${esc(t('map.template.aria', { names: label }))}"${disabled}>${esc(label)}</button>`;
  }).join('');
  return `<span class="map-templates"><span class="map-templates-label">${esc(t('map.template.label'))}</span>${buttons}</span>`;
}

// 실행기: send(msg) → boolean, getRooms() → 서버 rooms 목록, notify(text) → 지도 토스트
export function createTemplateRunner({ send, getRooms, notify, timeoutMs = 4000, pollMs = 100, wait = (ms: number) => new Promise((r) => setTimeout(r, ms)) }: {
  send: (msg: CreateRoomMsg) => boolean; getRooms: () => Rooms; notify: (text: string) => void;
  timeoutMs?: number; pollMs?: number; wait?: (ms: number) => Promise<unknown>;
}) {
  let busy = false;
  const exists = (name: string) => liveRooms(getRooms()).some((r) => roomName(r).toLocaleLowerCase() === name.toLocaleLowerCase());
  return {
    get busy() { return busy; },
    async run(id: string): Promise<TemplateResult | null> {
      if (busy) return null;
      const plan = planTemplate(id, getRooms());
      if (!plan) return null;
      busy = true;
      try {
        const skipped = plan.skip.map((s) => s.name);
        const sent: string[] = [];
        for (const name of plan.create) {
          if (!send({ type: 'createRoom', name })) break; // 연결이 끊겼으면 나머지는 보내지 않는다 (send가 연결 안내를 띄운다)
          sent.push(name);
        }
        // 서버가 거부한 방은 rooms 방송에 나타나지 않는다 → 정해진 시간 안에 생긴 것만 성공으로 본다
        for (let left = timeoutMs; left > 0 && !sent.every(exists); left -= pollMs) await wait(pollMs);
        const created = sent.filter(exists);
        const failed = plan.create.filter((n) => !created.includes(n));
        const result = { created, failed, skipped };
        notify(resultText(result));
        return result;
      } finally { busy = false; }
    },
  };
}

// 지도 본문(body)의 템플릿 버튼 클릭을 실행기에 연결한다
export function attachTemplates({ body, send, getRooms, notify }: { body: HTMLElement } & Pick<Parameters<typeof createTemplateRunner>[0], 'send' | 'getRooms' | 'notify'>) {
  const runner = createTemplateRunner({ send, getRooms, notify });
  body.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-map-template]');
    if (btn && !btn.disabled) runner.run(btn.dataset.mapTemplate!);
  });
  return runner;
}

// ───────── 방 템플릿 (2단계): 방 하나를 규칙째 만든다 (v4-work-plan 6.1) ─────────
//  - 1b 빈 지도 템플릿(이름만 여러 개)과 별개다. 방 만들기 창의 "빈 방 / 템플릿에서"에서 고른다
//  - 내장 3개는 i18n 문구(이름·규칙 예시), 사용자 템플릿은 서버 snapshot.roomTemplates / {type:'roomTemplates'}
//  - 템플릿은 이름·규칙·기본 폴더만 담는다. 만들기는 createRoom {name, rules?, defaultCwd?}
// name·rules: i18n 키 (언어를 바꾸면 그 언어 문구로 만든다)
export const BUILTIN_ROOM_TEMPLATES = [
  { id: 'blog', name: 'map.roomTpl.blog.name', rules: 'map.roomTpl.blog.rules' },
  { id: 'codeReview', name: 'map.roomTpl.codeReview.name', rules: 'map.roomTpl.codeReview.rules' },
  { id: 'research', name: 'map.roomTpl.research.name', rules: 'map.roomTpl.research.rules' },
];
export const BUILTIN_PREFIX = 'builtin:';

export const builtinRoomTemplates = (): RoomTemplate[] => BUILTIN_ROOM_TEMPLATES.map((x) => ({
  id: BUILTIN_PREFIX + x.id, builtin: true, name: t(x.name), rules: t(x.rules), defaultCwd: null,
}));

// 사용자 템플릿 정리: 이름이 없는 항목은 버리고, 빠진 필드는 빈 값으로
export function userRoomTemplates(list: unknown): RoomTemplate[] {
  return (Array.isArray(list) ? list : []).filter((x: any) => x && typeof x.id === 'string' && String(x.name ?? '').trim())
    .map((x: any) => ({ id: x.id, builtin: false, name: String(x.name).trim(), rules: String(x.rules ?? ''), defaultCwd: typeof x.defaultCwd === 'string' && x.defaultCwd ? x.defaultCwd : null, locks: templateLocks(x.locks) }));
}

// 템플릿 잠금 (3단계, PM 결정: 사용자 템플릿에 locks도 저장, 묶음은 제외) → null | { presets, rules }
//  문자열만 남기고 앞뒤 공백·중복을 뺀다. 최종 검사는 서버 validateLocks
export function templateLocks(locks: unknown): TemplateLocks | null {
  const list = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean))];
  const l = locks as { presets?: unknown; rules?: unknown } | null | undefined;
  const presets = list(l?.presets), rules = list(l?.rules);
  return presets.length || rules.length ? { presets, rules } : null;
}
// 미리보기 줄의 잠금 이름들: 프리셋은 방 설정과 같은 짧은 이름(room.lockPreset.*, dev6), 직접 쓴 규칙은 그대로
export const lockNames = (locks: TemplateLocks | null | undefined) => (locks ? [...locks.presets.map((k) => t(`room.lockPreset.${k}`)), ...locks.rules] : []);

// 방 만들기 창에 보일 목록: 내장 먼저, 그다음 사용자 저장
export const roomTemplateList = (userList: unknown) => [...builtinRoomTemplates(), ...userRoomTemplates(userList)];

// 템플릿 이름을 방 이름으로 쓸 때, 이미 있으면 " 2", " 3"…을 붙인다 (20자 넘으면 앞을 줄인다)
export function suggestRoomName(base: unknown, rooms: Parameters<typeof nameError>[1] = []) {
  const clean = String(base ?? '').replace(/[\r\n#\u2028\u2029]/g, ' ').trim();
  const fit = (s: string, suffix: string) => {
    const chars = typeof Intl !== 'undefined' && Intl.Segmenter ? [...new Intl.Segmenter().segment(s)].map((x) => x.segment) : [...s];
    return chars.slice(0, Math.max(1, 20 - [...suffix].length)).join('').trim() + suffix;
  };
  if (!clean) return '';
  for (let n = 1; n < 100; n++) {
    const name = fit(clean, n === 1 ? '' : ` ${n}`);
    if (!nameError(name, rooms)) return name;
  }
  return fit(clean, '');
}

// createRoom 메시지. 빈 규칙·빈 폴더는 보내지 않는다 (빈 방과 같은 모양)
export function createRoomMsg(name: unknown, tpl: { rules?: unknown; defaultCwd?: string | null; locks?: unknown } | null = null) {
  const msg: CreateRoomMsg = { type: 'createRoom', name: String(name ?? '').trim() };
  const rules = String(tpl?.rules ?? '').replace(/\r\n?/g, '\n').trim();
  if (rules) msg.rules = rules;
  if (tpl?.defaultCwd) msg.defaultCwd = tpl.defaultCwd;
  const locks = templateLocks(tpl?.locks);
  if (locks) msg.locks = locks;
  return msg;
}
