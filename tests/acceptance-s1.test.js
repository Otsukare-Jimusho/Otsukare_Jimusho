// 수용 시나리오 S1 기준선 (qa) — 방을 하나도 만들지 않은 사용자는 지금과 바이트 단위로 같아야 한다.
//  (a) summon이 넘기는 --append-system-prompt 문자열·인자 구조
//  (b) emit.js: 서버가 204(빈 응답)를 주면 stdout이 완전히 비어 있고 ack도 보내지 않는다
// 골든값은 방 기능을 넣기 전 코드(feat/map f1fb42b)에서 뽑아 리터럴로 고정했다. **이 값을 고쳐서 테스트를 통과시키지 말 것.**
// 바꿔야 한다면 기획서(v4-final.md 1.3 목표 3 · 5장 S1)를 어기는 변경이므로 PM·qa와 먼저 상의한다.
//
// 1.5 갱신 (qa, 11-19 · v4-work-plan.md 5.4): 새 대화(기록 없이 출근)는 시스템 프롬프트에 `## 직업`/`## 추가 지시` 이름표가 붙는다 — 기획서 1.5에서 의도된 변경.
//  - GOLDEN(이름표 없음)은 그대로 둔다: 기존 대화 resume·unknown·labeled 기록 없는 resume은 지금과 바이트 동일해야 한다.
//  - GOLDEN_LABELED는 계약 5.4 형식("## 직업\n<직업>" + 추가 지시가 있으면 "\n\n## 추가 지시\n<추가 지시>")으로 qa가 리터럴로 고정했다.
//    dev1 코드에서 뽑은 값이 아니다. 형식을 바꾸려면 PM·qa와 먼저 상의한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import * as summonMod from '../server/summon-args.js';
import { t } from '../public/i18n.js';

const EMIT = resolve(import.meta.dirname, '..', 'hooks', 'emit.js');
const ROLE = '답 끝에 🍊를 붙여 주세요.\n둘째 줄 "따옴표" $HOME `tick`';

// [lang, job, role, 기대 문자열]
const GOLDEN = [
["ko", {"preset":"researcher"}, '', "당신은 이 파티의 리서처입니다. 자료를 조사하고, 출처를 밝혀 핵심을 요약하는 데 집중하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요."],
  ["ko", {"preset":"researcher"}, ROLE, "당신은 이 파티의 리서처입니다. 자료를 조사하고, 출처를 밝혀 핵심을 요약하는 데 집중하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["ko", {"preset":"analyst"}, '', "당신은 이 파티의 애널리스트입니다. 주어진 자료와 데이터를 분석해 인사이트와 근거를 정리하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요."],
  ["ko", {"preset":"analyst"}, ROLE, "당신은 이 파티의 애널리스트입니다. 주어진 자료와 데이터를 분석해 인사이트와 근거를 정리하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["ko", {"preset":"developer"}, '', "당신은 이 파티의 개발자입니다. 요청된 기능을 구현하고, 가능하면 직접 실행·테스트해서 확인하세요."],
  ["ko", {"preset":"developer"}, ROLE, "당신은 이 파티의 개발자입니다. 요청된 기능을 구현하고, 가능하면 직접 실행·테스트해서 확인하세요.\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["ko", {"preset":"writer"}, '', "당신은 이 파티의 라이터입니다. 읽기 쉬운 문서와 보고서를 작성하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요."],
  ["ko", {"preset":"writer"}, ROLE, "당신은 이 파티의 라이터입니다. 읽기 쉬운 문서와 보고서를 작성하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["ko", {"name":"QA","prompt":"테스트를 꼼꼼히"}, '', "테스트를 꼼꼼히"],
  ["ko", {"name":"QA","prompt":"테스트를 꼼꼼히"}, ROLE, "테스트를 꼼꼼히\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["ko", {"name":"번역가","prompt":""}, '', "당신은 이 파티의 번역가입니다. 그 역할에 맞게 요청을 처리하세요."],
  ["ko", {"name":"번역가","prompt":""}, ROLE, "당신은 이 파티의 번역가입니다. 그 역할에 맞게 요청을 처리하세요.\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["en", {"preset":"researcher"}, '', "You are this party's researcher. Focus on investigating sources, citing them, and summarizing the key points. Leave your results as Markdown files in the working folder."],
  ["en", {"preset":"researcher"}, ROLE, "You are this party's researcher. Focus on investigating sources, citing them, and summarizing the key points. Leave your results as Markdown files in the working folder.\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["en", {"preset":"analyst"}, '', "You are this party's analyst. Analyze the given material and data, and lay out the insights and the evidence behind them. Leave your results as Markdown files in the working folder."],
  ["en", {"preset":"analyst"}, ROLE, "You are this party's analyst. Analyze the given material and data, and lay out the insights and the evidence behind them. Leave your results as Markdown files in the working folder.\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["en", {"preset":"developer"}, '', "You are this party's developer. Implement the requested features and, when possible, run and test them yourself to verify."],
  ["en", {"preset":"developer"}, ROLE, "You are this party's developer. Implement the requested features and, when possible, run and test them yourself to verify.\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["en", {"preset":"writer"}, '', "You are this party's writer. Write documents and reports that are easy to read. Leave your results as Markdown files in the working folder."],
  ["en", {"preset":"writer"}, ROLE, "You are this party's writer. Write documents and reports that are easy to read. Leave your results as Markdown files in the working folder.\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["en", {"name":"QA","prompt":"테스트를 꼼꼼히"}, '', "테스트를 꼼꼼히"],
  ["en", {"name":"QA","prompt":"테스트를 꼼꼼히"}, ROLE, "테스트를 꼼꼼히\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["en", {"name":"번역가","prompt":""}, '', "You are this party's 번역가. Handle requests the way that role would."],
  ["en", {"name":"번역가","prompt":""}, ROLE, "You are this party's 번역가. Handle requests the way that role would.\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
];
const GOLDEN_SHA256 = '255b4580c2812b46a16c15e0638bbfe4a9d8bc57a33d47f337560a8c9423ba5e'; // 기대 문자열 24개를 \0으로 이은 값 — 리터럴이 실수로 바뀌는 것을 막는다

const tl = (lang) => (k, p) => t(k, p, lang);
// emit.js 종료 코드가 0이 아닐 때 원인을 바로 보이게: stderr(앞 2천 자)·소요 시간 (qa 11-20, 간헐 exit 1 추적)
const diag = (r) => `stderr=${JSON.stringify(String(r.stderr ?? "").slice(0, 2000))} ms=${r.ms} pid=${r.pid ?? "?"}`;

// 1.5 새 대화용(이름표) 골든 — GOLDEN과 같은 순서·같은 입력. 계약 5.4 형식으로 qa가 고정
const GOLDEN_LABELED = [
  ["ko", {"preset":"researcher"}, '', "## 직업\n당신은 이 파티의 리서처입니다. 자료를 조사하고, 출처를 밝혀 핵심을 요약하는 데 집중하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요."],
  ["ko", {"preset":"researcher"}, ROLE, "## 직업\n당신은 이 파티의 리서처입니다. 자료를 조사하고, 출처를 밝혀 핵심을 요약하는 데 집중하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.\n\n## 추가 지시\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["ko", {"preset":"analyst"}, '', "## 직업\n당신은 이 파티의 애널리스트입니다. 주어진 자료와 데이터를 분석해 인사이트와 근거를 정리하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요."],
  ["ko", {"preset":"analyst"}, ROLE, "## 직업\n당신은 이 파티의 애널리스트입니다. 주어진 자료와 데이터를 분석해 인사이트와 근거를 정리하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.\n\n## 추가 지시\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["ko", {"preset":"developer"}, '', "## 직업\n당신은 이 파티의 개발자입니다. 요청된 기능을 구현하고, 가능하면 직접 실행·테스트해서 확인하세요."],
  ["ko", {"preset":"developer"}, ROLE, "## 직업\n당신은 이 파티의 개발자입니다. 요청된 기능을 구현하고, 가능하면 직접 실행·테스트해서 확인하세요.\n\n## 추가 지시\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["ko", {"preset":"writer"}, '', "## 직업\n당신은 이 파티의 라이터입니다. 읽기 쉬운 문서와 보고서를 작성하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요."],
  ["ko", {"preset":"writer"}, ROLE, "## 직업\n당신은 이 파티의 라이터입니다. 읽기 쉬운 문서와 보고서를 작성하세요. 결과물은 작업 폴더에 마크다운 파일로 남기세요.\n\n## 추가 지시\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["ko", {"name":"QA","prompt":"테스트를 꼼꼼히"}, '', "## 직업\n테스트를 꼼꼼히"],
  ["ko", {"name":"QA","prompt":"테스트를 꼼꼼히"}, ROLE, "## 직업\n테스트를 꼼꼼히\n\n## 추가 지시\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["ko", {"name":"번역가","prompt":""}, '', "## 직업\n당신은 이 파티의 번역가입니다. 그 역할에 맞게 요청을 처리하세요."],
  ["ko", {"name":"번역가","prompt":""}, ROLE, "## 직업\n당신은 이 파티의 번역가입니다. 그 역할에 맞게 요청을 처리하세요.\n\n## 추가 지시\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["en", {"preset":"researcher"}, '', "## Job\nYou are this party's researcher. Focus on investigating sources, citing them, and summarizing the key points. Leave your results as Markdown files in the working folder."],
  ["en", {"preset":"researcher"}, ROLE, "## Job\nYou are this party's researcher. Focus on investigating sources, citing them, and summarizing the key points. Leave your results as Markdown files in the working folder.\n\n## Extra instructions\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["en", {"preset":"analyst"}, '', "## Job\nYou are this party's analyst. Analyze the given material and data, and lay out the insights and the evidence behind them. Leave your results as Markdown files in the working folder."],
  ["en", {"preset":"analyst"}, ROLE, "## Job\nYou are this party's analyst. Analyze the given material and data, and lay out the insights and the evidence behind them. Leave your results as Markdown files in the working folder.\n\n## Extra instructions\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["en", {"preset":"developer"}, '', "## Job\nYou are this party's developer. Implement the requested features and, when possible, run and test them yourself to verify."],
  ["en", {"preset":"developer"}, ROLE, "## Job\nYou are this party's developer. Implement the requested features and, when possible, run and test them yourself to verify.\n\n## Extra instructions\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["en", {"preset":"writer"}, '', "## Job\nYou are this party's writer. Write documents and reports that are easy to read. Leave your results as Markdown files in the working folder."],
  ["en", {"preset":"writer"}, ROLE, "## Job\nYou are this party's writer. Write documents and reports that are easy to read. Leave your results as Markdown files in the working folder.\n\n## Extra instructions\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["en", {"name":"QA","prompt":"테스트를 꼼꼼히"}, '', "## Job\n테스트를 꼼꼼히"],
  ["en", {"name":"QA","prompt":"테스트를 꼼꼼히"}, ROLE, "## Job\n테스트를 꼼꼼히\n\n## Extra instructions\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
  ["en", {"name":"번역가","prompt":""}, '', "## Job\nYou are this party's 번역가. Handle requests the way that role would."],
  ["en", {"name":"번역가","prompt":""}, ROLE, "## Job\nYou are this party's 번역가. Handle requests the way that role would.\n\n## Extra instructions\n답 끝에 🍊를 붙여 주세요.\n둘째 줄 \"따옴표\" $HOME `tick`"],
];
const GOLDEN_LABELED_SHA256 = '243dc95b89f6c35251e1fa8178492e9cd0aff58fc5cd8b1ee8d1833ad169c328';

// 연결 스위치 — dev1(이름표·promptTextOf·labeled 기록) 머지가 feat/map에 들어오면 true. dev1 브랜치에서는 true로 바꿔 돌려 본다
const LABELED = true;
const labeledSkip = LABELED ? false : 'dev1 1.5 이름표 머지 후 활성화';
const { summonArgs, systemPromptOf } = summonMod;

test('S1(a) 골든 리터럴 자체가 변경 전 값 그대로다', () => {
  assert.equal(GOLDEN.length, 24);
  const h = createHash('sha256').update(GOLDEN.map((g) => g[3]).join('\0'), 'utf8').digest('hex');
  assert.equal(h, GOLDEN_SHA256);
});

test('S1(a) systemPromptOf: 직업 4종·사용자 직업·추가 지시 유무 × ko/en이 변경 전과 바이트 동일', () => {
  for (const [lang, job, role, want] of GOLDEN) {
    const got = systemPromptOf({ job, role }, tl(lang));
    assert.equal(Buffer.compare(Buffer.from(got, 'utf8'), Buffer.from(want, 'utf8')), 0, `${lang} ${JSON.stringify(job)} role=${!!role}\n got: ${JSON.stringify(got)}\nwant: ${JSON.stringify(want)}`);
  }
});

const SETTINGS = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node emit.js' }] }] }, statusLine: { type: 'command', command: 'x', padding: 0 } };
const argsOf = (name, prompt, a) => [
  '--settings', JSON.stringify(SETTINGS),
  '--append-system-prompt', prompt,
  '-n', name,
  ...(a.hasHistory ? ['--resume', a.sessionId] : ['--session-id', a.sessionId]),
];

test('S1(a) GOLDEN_LABELED 리터럴 자체가 고정값 그대로이고, GOLDEN과 입력이 짝을 이룬다', () => {
  assert.equal(GOLDEN_LABELED.length, GOLDEN.length);
  const h = createHash('sha256').update(GOLDEN_LABELED.map((g) => g[3]).join('\0'), 'utf8').digest('hex');
  assert.equal(h, GOLDEN_LABELED_SHA256);
  GOLDEN_LABELED.forEach((g, i) => assert.deepEqual(g.slice(0, 3), GOLDEN[i].slice(0, 3), `행 ${i}`));
});

test('S1(a) systemPromptOf: labeled:false·빈 옵션을 넘겨도 변경 전과 바이트 동일', { skip: labeledSkip }, () => {
  for (const [lang, job, role, want] of GOLDEN) {
    assert.equal(systemPromptOf({ job, role }, tl(lang), { labeled: false }), want, `${lang} ${JSON.stringify(job)} role=${!!role}`);
    assert.equal(systemPromptOf({ job, role }, tl(lang), {}), want);
  }
});

test('S1(a) 1.5 systemPromptOf(labeled)·promptTextOf: 이름표 골든과 바이트 동일', { skip: labeledSkip }, () => {
  for (const [lang, job, role, want] of GOLDEN_LABELED) {
    const msg = `${lang} ${JSON.stringify(job)} role=${!!role}`;
    const got = systemPromptOf({ job, role }, tl(lang), { labeled: true });
    assert.equal(Buffer.compare(Buffer.from(got, 'utf8'), Buffer.from(want, 'utf8')), 0, `${msg}\n got: ${JSON.stringify(got)}\nwant: ${JSON.stringify(want)}`);
    assert.equal(summonMod.promptTextOf({ job, role }, tl(lang)), want, `promptTextOf ${msg}`);
  }
});

// 기존 대화(resume): 기록 없음(unknown) · 옛 모양(labeled 필드 없음) · labeled:false · stale 옛 기록 → 이름표 없음, 변경 전과 바이트 동일
const UNLABELED_RECORDS = (job, role) => [
  {},
  { recordedPrompt: null },
  { recordedPrompt: { sessionId: 'sid-1', parts: { job, role }, text: 'x', at: 1 } },
  { recordedPrompt: { sessionId: 'sid-1', parts: { job, role }, text: 'x', at: 1, labeled: false } },
  { recordedPrompt: { sessionId: 'sid-1', parts: { job: { preset: 'writer' }, role: '옛 값' }, text: 'x', at: 1 } },
];

test('S1(a) summonArgs: 기존 대화 resume은 인자 순서·플래그·프롬프트가 변경 전과 바이트 동일하고 방·지시 관련 인자가 끼지 않는다', () => {
  for (const [lang, job, role, want] of GOLDEN) {
    for (const rec of UNLABELED_RECORDS(job, role)) {
      for (const extra of [{}, { roomId: 'lobby' }, { roomId: 'r_missing', injectedRecord: null }, { promptInjectedRecord: null }]) {
        const a = { name: 'dev1', job, role, sessionId: 'sid-1', hasHistory: true, ...rec, ...extra };
        assert.deepEqual(summonArgs(a, { settings: SETTINGS, t: tl(lang) }), argsOf('dev1', want, a), `${lang} ${JSON.stringify(rec)}`);
      }
    }
  }
});

test('S1(a) summonArgs(1.5 이전 기준선): 새 대화도 이름표 없이 변경 전과 같다 — dev1 머지 전까지만', { skip: LABELED ? '1.5에서 의도적으로 바뀜(아래 labeled 테스트로 대체)' : false }, () => {
  for (const [lang, job, role, want] of GOLDEN) {
    const a = { name: 'dev1', job, role, sessionId: 'sid-1', hasHistory: false };
    assert.deepEqual(summonArgs(a, { settings: SETTINGS, t: tl(lang) }), argsOf('dev1', want, a));
  }
});

test('S1(a) 1.5 summonArgs: 새 대화(기록 없이 출근)는 이름표 골든, 나머지 인자는 변경 전과 같다', { skip: labeledSkip }, () => {
  for (const [lang, job, role, want] of GOLDEN_LABELED) {
    // 새 대화는 남아 있는 기록과 상관없이 항상 labeled
    for (const rec of [...UNLABELED_RECORDS(job, role), { recordedPrompt: { sessionId: 'sid-0', parts: { job, role }, text: 'x', at: 1, labeled: true } }]) {
      for (const extra of [{}, { roomId: 'lobby' }, { roomId: 'r_missing', injectedRecord: null }]) {
        const a = { name: 'dev1', job, role, sessionId: 'sid-1', hasHistory: false, ...rec, ...extra };
        assert.deepEqual(summonArgs(a, { settings: SETTINGS, t: tl(lang) }), argsOf('dev1', want, a), `${lang} ${JSON.stringify(rec)}`);
      }
    }
  }
});

test('S1(a) 1.5 summonArgs: 이름표로 시작한 대화의 resume(recordedPrompt.labeled===true)은 계속 이름표, 텍스트는 지금 값', { skip: labeledSkip }, () => {
  for (const [lang, job, role, want] of GOLDEN_LABELED) {
    for (const parts of [{ job, role }, { job: { preset: 'writer' }, role: '옛 값' }]) { // current · stale
      const a = { name: 'dev1', job, role, sessionId: 'sid-1', hasHistory: true,
        recordedPrompt: { sessionId: 'sid-1', parts, text: 'x', at: 1, labeled: true } };
      assert.deepEqual(summonArgs(a, { settings: SETTINGS, t: tl(lang) }), argsOf('dev1', want, a), `${lang} ${JSON.stringify(job)}`);
    }
  }
});

// ───────── (b) emit.js ─────────
// 가짜 대시보드 서버: /hook은 항상 204, 그 밖의 요청(예: /hook-ack)은 기록만 한다
function fakeServer(status = 204) {
  const hits = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      hits.push({ url: req.url, method: req.method, headers: req.headers, body });
      res.writeHead(req.url === '/hook' ? status : 204);
      res.end();
    });
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, hits, port: server.address().port })));
}

async function runEmit(input, env) {
  const base = { ...process.env };
  for (const k of ['JIMUSHO_AGENT_ID', 'JIMUSHO_PORT', 'JIMUSHO_TOKEN']) delete base[k];
  // Windows 일시 오류(EPERM·EBUSY)는 하네스와 같이 짧게 재시도한다 (PM 11-20)
  const p = await spawnRetry(process.execPath, [EMIT], { env: { ...base, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  return new Promise((ok, fail) => {
    const out = [], err = [];
    p.stdout.on('data', (c) => out.push(c));
    p.stderr.on('data', (c) => err.push(c));
    const started = Date.now();
    p.on('error', fail);
    p.on('close', (code) => ok({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString(), ms: Date.now() - started, pid: p.pid }));
    p.stdin.end(input);
  });
}

const EVENTS = ['SessionStart', 'UserPromptSubmit', 'SubagentStart', 'PreToolUse', 'Stop', 'Notification'];
const hookInput = (name) => JSON.stringify({ session_id: 'sid-1', hook_event_name: name, ...(name === 'SessionStart' ? { source: 'startup' } : {}), ...(name === 'UserPromptSubmit' ? { prompt: '안녕' } : {}) });

test('S1(b) emit.js: 서버가 204면 모든 이벤트(주입 3종 포함)에서 stdout이 0바이트, exit 0, ack 없음', async () => {
  const { server, hits, port } = await fakeServer(204);
  try {
    for (const name of EVENTS) {
      hits.length = 0;
      const r = await runEmit(hookInput(name), { JIMUSHO_AGENT_ID: 'a1', JIMUSHO_PORT: String(port), JIMUSHO_TOKEN: 'tok' });
      assert.equal(r.code, 0, `${name} exit code ${diag(r)}`);
      assert.equal(r.stdout.length, 0, `${name} stdout must be empty, got ${JSON.stringify(r.stdout.toString())}`);
      assert.deepEqual(hits.map((h) => h.url), ['/hook'], `${name}: /hook 한 번만, /hook-ack 없음`);
      assert.equal(hits[0].headers['x-agent-id'], 'a1');
      assert.equal(hits[0].headers['x-jimusho-token'], 'tok');
      assert.equal(hits[0].body, hookInput(name), `${name}: hook 입력을 그대로 전달`);
    }
  } finally { server.close(); }
});

test('S1(b) emit.js: 대시보드가 꺼져 있어도 stdout 0바이트, exit 0, 예산(4초) 안에 끝난다', async () => {
  const { server, port } = await fakeServer(204);
  await new Promise((ok) => server.close(ok)); // 포트를 비워 연결 거부 상황을 만든다
  for (const name of ['SessionStart', 'UserPromptSubmit', 'SubagentStart']) {
    const r = await runEmit(hookInput(name), { JIMUSHO_AGENT_ID: 'a1', JIMUSHO_PORT: String(port), JIMUSHO_TOKEN: 'tok' });
    assert.equal(r.code, 0, diag(r));
    assert.equal(r.stdout.length, 0);
    assert.ok(r.ms < 4500, `${name} took ${r.ms}ms`);
  }
});

test('S1(b) emit.js: 에이전트 환경 변수가 없으면(사무소 밖 실행) 아무것도 보내지도 쓰지도 않는다', async () => {
  const { server, hits, port } = await fakeServer(204);
  try {
    const r = await runEmit(hookInput('SessionStart'), { JIMUSHO_PORT: String(port) });
    assert.equal(r.code, 0, diag(r));
    assert.equal(r.stdout.length, 0);
    assert.equal(hits.length, 0);
  } finally { server.close(); }
});

// ───────── (c) 2단계 사무소 규칙 (qa, 11-20 · v4-work-plan.md 6.1) ─────────
// 사무소 규칙을 쓰지 않은 사용자(rooms.json 없음 · officeRules null · 빈 규칙 · 썼다가 지운 뒤 한 번도 주입받지 않은 동료)는
// 실제 서버 + 실제 hooks/emit.js 경로에서 모든 hook의 stdout이 0바이트이고 ack도 없다 — 1단계·1.5와 같다.
// 2단계 머지 전 feat/map(2e42f72)에서 먼저 통과시켜 고정했다. 이 테스트를 고쳐서 통과시키지 말 것.
import { startServer, spawnRetry } from './helpers/server-harness.js';

const LOBBY_ONLY = { 'rooms.json': null };
const ROOM_NO_RULES = { id: 'r_blank', name: '빈 방', rules: '', rulesRev: 0, prevRules: null, order: 1, createdAt: 1, deletedAt: null };
const OFFICE_CASES = [
  ['rooms.json 없음', LOBBY_ONLY],
  ['officeRules null', { 'rooms.json': { officeRules: null, rooms: [{ id: 'lobby', name: null, order: 0 }, ROOM_NO_RULES] } }],
  ['officeRules 빈 규칙(rev 0)', { 'rooms.json': { officeRules: { rules: '', rulesRev: 0, prevRules: null, history: [] }, rooms: [{ id: 'lobby', name: null, order: 0 }, ROOM_NO_RULES], templates: [] } }],
  ['officeRules 썼다가 지움(rev 2, 주입받은 적 없음)', { 'rooms.json': { officeRules: { rules: '', rulesRev: 2, prevRules: '답 끝에 🍌', history: [{ at: 1, kind: 'rules', rev: 1, rules: '답 끝에 🍌' }, { at: 2, kind: 'rules', rev: 2, rules: '' }] }, rooms: [{ id: 'lobby', name: null, order: 0 }, ROOM_NO_RULES] } }],
];
const HOOKS = (sid) => [
  { hook_event_name: 'SessionStart', session_id: sid, source: 'startup' },
  { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '안녕' },
  { hook_event_name: 'SubagentStart', session_id: sid, agent_id: 'sub1', agent_type: 'general-purpose' },
  { hook_event_name: 'SessionStart', session_id: sid, source: 'compact' },
  { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: '다음 일' },
  { hook_event_name: 'Stop', session_id: sid },
];

for (const lang of ['ko', 'en']) {
  for (const [label, data] of OFFICE_CASES) {
    test(`S1(c) 사무소 규칙 없음 [${lang} · ${label}]: 로비·빈 방 동료와 도우미 모두 stdout 0바이트, /hook 204, 칩 대기 없음`, { timeout: 60000 }, async () => {
      const files = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== null));
      const h = await startServer({ lang, data: files });
      try {
        const hasRoom = 'rooms.json' in files;
        const who = [await h.hire({ name: '로비동료' })];
        if (hasRoom) who.push(await h.hire({ name: '빈방동료', roomId: 'r_blank' }));
        for (const a of who) {
          const sid = a.run.argv[a.run.argv.indexOf('--session-id') + 1];
          assert.ok(sid, `${a.name}: 새 대화 --session-id`);
          for (const ev of HOOKS(sid)) {
            const r = await h.runEmit(a.run, ev);
            assert.equal(r.code, 0, `${a.name} ${ev.hook_event_name} ${diag(r)}`);
            assert.equal(r.stdout, '', `${a.name} ${ev.hook_event_name}/${ev.source ?? ''}: stdout must be empty, got ${JSON.stringify(r.stdout)}`);
            const res = await h.postHook(a.id, ev);
            assert.equal(res.status, 204, `${a.name} ${ev.hook_event_name}: /hook 204`);
            assert.equal(res.nonce, null);
            assert.equal(res.text, '');
          }
          const pub = await h.agent(a.id);
          assert.ok(!pub.rulesPending && !pub.promptPending && !pub.officePending, `${a.name}: 칩 ↻ 없음 ${JSON.stringify({ r: pub.rulesPending, p: pub.promptPending, o: pub.officePending })}`);
          assert.ok(pub.officeInjected == null, `${a.name}: officeInjected 없음`);
        }
        // 첫 방을 만들기 전에는 rooms.json이 생기지 않는다(1a S1 1-1)
        if (!hasRoom) assert.equal(await h.readData('rooms.json'), null);
        assert.equal(h.errors, '');
      } finally {
        await h.close();
      }
    });
  }
}

// ───────── (d) 3단계 잠금·묶음 (qa, 11-20 · v4-work-plan.md 7.1 S1) ─────────
// 잠금·묶음을 쓰지 않은 동료는 출근 때 --settings JSON이 지금과 바이트 동일하고(`permissions` 키 없음),
// 모든 hook(PreToolUse 포함)의 stdout이 0바이트, /hook 204다. 다른 방에 잠금이 있어도 로비·잠금 없는 방 동료는 그대로.
// 3단계 머지 전 feat/map(5b98b9d)에서 먼저 통과시켜 고정했다. 이 테스트를 고쳐서 통과시키지 말 것.
// 골든: hookSettings 모양. 명령 경로(node·임시 폴더)는 환경마다 달라 자리표시(__EMIT__·__STATUS__)로 두고,
// 실제 값은 JSON 이스케이프로 끼워 넣어 바이트 비교한다.
const SETTINGS_HOOKS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop', 'StopFailure', 'SubagentStart', 'SubagentStop', 'SessionEnd', 'PermissionRequest', 'PermissionDenied', 'Elicitation', 'ElicitationResult', 'PreCompact', 'PostCompact', 'TaskCreated', 'TaskCompleted', 'CwdChanged', 'PostToolBatch', 'WorktreeRemove', 'UserPromptExpansion', 'MessageDisplay', 'InstructionsLoaded', 'ConfigChange', 'TeammateIdle', 'Setup'];
const SETTINGS_MATCHER = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);
const SETTINGS_GOLDEN = '{"hooks":{' + SETTINGS_HOOKS.map((n) => `"${n}":[{${SETTINGS_MATCHER.has(n) ? '"matcher":"*",' : ''}"hooks":[{"type":"command","command":"__EMIT__","timeout":5}]}]`).join(',') + '},"statusLine":{"type":"command","command":"__STATUS__","padding":0}}';
const SETTINGS_GOLDEN_SHA256 = '1fc90a238b2fe635fde21f02621bbfcaf356776d80ada5f1eedf04ef8eddfef1';
const settingsFor = (emitCmd, statusCmd) => SETTINGS_GOLDEN.replaceAll('"__EMIT__"', JSON.stringify(emitCmd)).replaceAll('"__STATUS__"', JSON.stringify(statusCmd));

test('S1(d) --settings 골든 리터럴 자체가 변경 전 값 그대로다', () => {
  assert.equal(SETTINGS_GOLDEN.length, 2404);
  assert.equal(createHash('sha256').update(SETTINGS_GOLDEN, 'utf8').digest('hex'), SETTINGS_GOLDEN_SHA256);
  assert.ok(!SETTINGS_GOLDEN.includes('permissions'));
});

test('S1(d) summonArgs: locks 없음·빈 배열이면 --settings가 넘긴 settings 그대로(바이트 동일), permissions 키 없음', () => {
  const settingsRaw = settingsFor('node emit.js', 'node statusline.js');
  const settings = JSON.parse(settingsRaw);
  const [, job, role, want] = GOLDEN_LABELED[4];
  for (const opt of [{}, { locks: [] }, { locks: undefined }]) {
    for (const hasHistory of [false, true]) {
      const a = { name: 'dev1', job, role, sessionId: 'sid-1', hasHistory,
        ...(hasHistory ? { recordedPrompt: { sessionId: 'sid-1', parts: { job, role }, text: 'x', at: 1, labeled: true } } : {}) };
      const got = summonArgs(a, { settings, t: tl('ko'), ...opt });
      const tag = `${JSON.stringify(opt)} hasHistory=${hasHistory}`;
      assert.equal(got[0], '--settings', tag);
      assert.equal(Buffer.compare(Buffer.from(got[1], 'utf8'), Buffer.from(settingsRaw, 'utf8')), 0, tag);
      assert.ok(!('permissions' in JSON.parse(got[1])), tag);
      assert.deepEqual(got.slice(2), argsOf('dev1', want, a).slice(2), tag);
    }
  }
});

// 3단계 필드를 빈 값으로 가진 rooms.json(묶음 0개·bundleIds []·locks 빈 값·mapLayout·pos)과, 다른 방에만 잠금·묶음이 있는 rooms.json
const room3 = (id, name, extra = {}) => ({ id, name, rules: '', rulesRev: 0, prevRules: null, order: 1, createdAt: 1, deletedAt: null, ...extra });
const LOCK_CASES = [
  ['rooms.json 없음', {}, [null]],
  ['2단계 모양 방(잠금 필드 없음)', { 'rooms.json': { officeRules: null, rooms: [{ id: 'lobby', name: null, order: 0 }, room3('r_plain', '보통 방')], templates: [] } }, [null, 'r_plain']],
  ['3단계 빈 값(locks 빈·bundleIds []·bundles []·free·pos)', { 'rooms.json': { officeRules: null, mapLayout: 'free', bundles: [],
    rooms: [{ id: 'lobby', name: null, order: 0, pos: { x: 0.1, y: 0.1 } }, room3('r_empty', '빈 잠금 방', { locks: { presets: [], rules: [] }, bundleIds: [], pos: { x: 0.5, y: 0.5 } })], templates: [] } }, [null, 'r_empty']],
  ['다른 방에만 잠금·묶음', { 'rooms.json': { officeRules: null, mapLayout: 'grid',
    bundles: [{ id: 'b_1', name: '공통', rules: '답 끝에 🍋', rev: 1, history: [] }],
    rooms: [{ id: 'lobby', name: null, order: 0 }, room3('r_locked', '잠긴 방', { locks: { presets: ['noEdit', 'noShell'], rules: ['Bash(git push *)'] }, bundleIds: ['b_1'] }), room3('r_free', '열린 방', { order: 2, locks: { presets: [], rules: [] }, bundleIds: [] })], templates: [] } }, [null, 'r_free']],
];
const TOOLS = [
  ['Edit', { file_path: 'a.txt', old_string: 'a', new_string: 'b' }], ['Write', { file_path: 'a.txt', content: 'x' }], ['NotebookEdit', { notebook_path: 'n.ipynb', new_source: 'x' }],
  ['Bash', { command: 'git push origin main' }], ['PowerShell', { command: 'Remove-Item x' }], ['WebFetch', { url: 'https://example.com', prompt: 'x' }],
  ['WebSearch', { query: 'x' }], ['Agent', { description: 'd', prompt: 'p', subagent_type: 'general-purpose' }], ['mcp__x__y', {}], ['Read', { file_path: '.env' }],
];
const TOOL_HOOKS = (sid) => [
  ...TOOLS.flatMap(([tool_name, tool_input]) => [
    { hook_event_name: 'PreToolUse', session_id: sid, tool_name, tool_input, tool_use_id: 'tu_' + tool_name },
    { hook_event_name: 'PreToolUse', session_id: sid, agent_id: 'sub1', agent_type: 'general-purpose', tool_name, tool_input, tool_use_id: 'tu_s_' + tool_name },
    { hook_event_name: 'PostToolUse', session_id: sid, tool_name, tool_input, tool_response: {}, tool_use_id: 'tu_' + tool_name },
  ]),
  { hook_event_name: 'PermissionDenied', session_id: sid, tool_name: 'Edit', tool_input: {}, reason: 'x' },
];

for (const lang of ['ko', 'en']) {
  for (const [label, files, roomIds] of LOCK_CASES) {
    test(`S1(d) 잠금·묶음 없음 [${lang} · ${label}]: 실제 출근 --settings 바이트 동일, 도구·주입 hook stdout 0바이트, /hook 204`, { timeout: 120000 }, async () => {
      const h = await startServer({ lang, data: files });
      try {
        const emitCmd = `"${process.execPath}" "${resolve(h.dir, 'hooks', 'emit.js')}"`;
        const statusCmd = `"${process.execPath}" "${resolve(h.dir, 'hooks', 'statusline.js')}"`;
        const want = Buffer.from(settingsFor(emitCmd, statusCmd), 'utf8');
        for (const [i, roomId] of roomIds.entries()) {
          const a = await h.hire({ name: `동료${i}`, ...(roomId ? { roomId } : {}) });
          // 첫 출근 + 퇴근 뒤 다시 출근, 두 번 다 같은 바이트
          const runs = [a.run];
          await h.dismiss(a.id);
          runs.push(await h.summon(a.id));
          for (const [k, run] of runs.entries()) {
            const tag = `${a.name}(${roomId ?? 'lobby'}) 출근${k}`;
            assert.equal(run.argv[0], '--settings', tag);
            assert.equal(run.argv.filter((x) => x === '--settings').length, 1, tag);
            const raw = run.argv[1];
            assert.equal(Buffer.compare(Buffer.from(raw, 'utf8'), want), 0, `${tag}: --settings 바이트가 다르다\n got: ${raw.slice(0, 300)}`);
            assert.ok(!('permissions' in JSON.parse(raw)), `${tag}: permissions 키 없음`);
            const flags = run.argv.filter((x) => x.startsWith('--'));
            assert.ok(!flags.some((x) => /^--(permission-mode|allowedTools|disallowedTools|allowed-tools|disallowed-tools|dangerously-skip-permissions)$/.test(x)), `${tag}: 권한 플래그가 끼지 않는다 ${JSON.stringify(flags)}`);
          }
          const run = runs[1];
          const sid = run.argv[run.argv.indexOf(run.argv.includes('--resume') ? '--resume' : '--session-id') + 1];
          assert.ok(sid, `${a.name}: 세션 ID`);
          for (const ev of [...HOOKS(sid), ...TOOL_HOOKS(sid)]) {
            const tag = `${a.name} ${ev.hook_event_name}${ev.tool_name ? '(' + ev.tool_name + (ev.agent_id ? '·도우미' : '') + ')' : ''}`;
            const r = await h.runEmit(run, ev);
            assert.equal(r.code, 0, `${tag} ${diag(r)}`);
            assert.equal(r.stdout, '', `${tag}: stdout must be empty, got ${JSON.stringify(r.stdout)}`);
            const res = await h.postHook(a.id, ev);
            assert.equal(res.status, 204, `${tag}: /hook 204`);
            assert.equal(res.nonce, null, tag);
            assert.equal(res.text, '', tag);
          }
          const pub = h.agent(a.id);
          assert.ok(!pub.locksPending, `${a.name}: 🔒 대기 없음`);
          assert.ok(!pub.rulesPending && !pub.promptPending && !pub.officePending, `${a.name}: 칩 ↻ 없음`);
          assert.ok(!(pub.locks?.length), `${a.name}: 지금 방 잠금 없음 ${JSON.stringify(pub.locks)}`);
        }
        if (!('rooms.json' in files)) assert.equal(await h.readData('rooms.json'), null);
        assert.equal(h.errors, '');
      } finally {
        await h.close();
      }
    });
  }
}
