// 출근(summon) 때 claude에 넘기는 인자를 만든다. 부작용 없는 순수 함수라 테스트에서 바로 부를 수 있다.
import { jobPrompt } from './jobs.js';

// 시스템 프롬프트 끝에 붙일 직업 지시 + 추가 지시 (t: 지금 서버 언어의 번역 함수)
//   labeled=false: 예전 형식 "직업\n추가 지시" — 이 기능 이전에 시작한 대화를 resume할 때 바이트 동일하게 유지한다
//   labeled=true : "## 직업\n<직업>\n\n## 추가 지시\n<추가 지시>" (추가 지시가 없으면 그 절은 뺀다, 계약 5.4)
export function systemPromptOf(a, t, { labeled = false } = {}) {
  const job = jobPrompt(a.job, t);
  if (!labeled) return [job, a.role].filter(Boolean).join('\n');
  return [
    job && `${t('prompt.label.job')}\n${job}`,
    a.role && `${t('prompt.label.role')}\n${a.role}`,
  ].filter(Boolean).join('\n\n');
}

// 지시 변경 블록 안에 넣는 본문: 항상 이름표 붙은 형식 (dev3 instructions-overlay가 쓴다)
export function promptTextOf(a, t) {
  return systemPromptOf(a, t, { labeled: true });
}

// 이번 출근에 이름표 형식을 쓸지
//   새 대화(기록 없음) → 이름표
//   resume → 그 대화가 이름표 형식으로 기록됐을 때만(압축 뒤 다시 기록되는 형식이 대화 안에서 바뀌지 않게).
//   이 기능 이전의 대화·다른 대화의 기록(unknown)은 예전 형식 그대로
export function labeledFor(a) {
  if (!a.hasHistory) return true;
  const r = a.recordedPrompt;
  return !!r && r.labeled === true && r.sessionId === a.sessionId;
}

// 대화 기록이 있으면 resume, 없으면 정해 둔 새 세션 ID로 시작한다 (sessionId는 호출하는 쪽이 미리 정한다)
export function summonArgs(a, { settings, t }) {
  return [
    '--settings', JSON.stringify(settings),
    '--append-system-prompt', systemPromptOf(a, t, { labeled: labeledFor(a) }),
    '-n', a.name,
    ...(a.hasHistory ? ['--resume', a.sessionId] : ['--session-id', a.sessionId]),
  ];
}
