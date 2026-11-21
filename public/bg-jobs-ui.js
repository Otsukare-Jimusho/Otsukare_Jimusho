// 턴이 끝난 뒤에도 도는 백그라운드 셸·Monitor 표시 (서버 server/bg-jobs.js가 agent.bgJobs를 채운다).
// 몬스터 자리는 쉬는 중엔 비어 있으므로 캐릭터 이름표 옆 칩으로 보여 주고, 자세한 목록은 의뢰 패널에 둔다.
import { t } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 지금 보여 줄 백그라운드 작업 (퇴근 중이면 없음: 프로세스와 함께 끝났다)
export const bgJobsOf = (a) => (a && a.status !== 'offline' && Array.isArray(a.bgJobs) ? a.bgJobs : []);

// 이름표 옆 칩: { count, text, title }. count가 0이면 숨긴다
export function bgChipOf(a) {
  const jobs = bgJobsOf(a);
  if (!jobs.length) return { count: 0, text: '', title: '' };
  const summary = t('hero.bg', { count: jobs.length });
  return { count: jobs.length, summary, text: `⚙️ ${jobs.length}`, title: [summary, ...jobs.map((j) => `· ${j.label}`)].join('\n') };
}

// 의뢰 패널의 목록과 안내 (없으면 빈 문자열). 경과 시간은 data-since를 app.js의 타이머가 채운다
export function bgJobsSectionHTML(a) {
  const jobs = bgJobsOf(a);
  if (!jobs.length) return '';
  const items = jobs.map((j) => `<li><span class="bg-job-tool">${esc(j.tool)}</span> <span class="bg-job-label" title="${esc(j.label)}">${esc(j.label)}</span> <span class="bg-job-since" data-since="${Number(j.startedAt) || Date.now()}"></span></li>`).join('');
  return `<div class="task bg-jobs"><div class="t-head"><strong>${esc(t('task.bgTitle', { count: jobs.length }))}</strong></div>`
    + `<ul class="bg-job-list">${items}</ul><p class="hint">${esc(t(a.currentTask ? 'task.bgHintWorking' : 'task.bgHint'))}</p></div>`;
}
