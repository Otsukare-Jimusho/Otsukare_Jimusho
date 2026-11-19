// 출근(summon) 때 claude에 넘기는 인자를 만든다. 부작용 없는 순수 함수라 테스트에서 바로 부를 수 있다.
import { jobPrompt } from './jobs.js';

// 시스템 프롬프트 끝에 붙일 직업 지시 + 추가 지시 (t: 지금 서버 언어의 번역 함수)
export function systemPromptOf(a, t) {
  return [jobPrompt(a.job, t), a.role].filter(Boolean).join('\n');
}

// 대화 기록이 있으면 resume, 없으면 정해 둔 새 세션 ID로 시작한다 (sessionId는 호출하는 쪽이 미리 정한다)
export function summonArgs(a, { settings, t }) {
  return [
    '--settings', JSON.stringify(settings),
    '--append-system-prompt', systemPromptOf(a, t),
    '-n', a.name,
    ...(a.hasHistory ? ['--resume', a.sessionId] : ['--session-id', a.sessionId]),
  ];
}
