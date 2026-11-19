// 수용 시나리오 S1 기준선 (qa) — 방을 하나도 만들지 않은 사용자는 지금과 바이트 단위로 같아야 한다.
//  (a) summon이 넘기는 --append-system-prompt 문자열·인자 구조
//  (b) emit.js: 서버가 204(빈 응답)를 주면 stdout이 완전히 비어 있고 ack도 보내지 않는다
// 골든값은 방 기능을 넣기 전 코드(feat/map f1fb42b)에서 뽑아 리터럴로 고정했다. **이 값을 고쳐서 테스트를 통과시키지 말 것.**
// 바꿔야 한다면 기획서(v4-final.md 1.3 목표 3 · 5장 S1)를 어기는 변경이므로 PM·qa와 먼저 상의한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { summonArgs, systemPromptOf } from '../server/summon-args.js';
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

test('S1(a) summonArgs: 인자 순서·플래그가 변경 전과 같고 방 관련 인자가 끼지 않는다', () => {
  const settings = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node emit.js' }] }] }, statusLine: { type: 'command', command: 'x', padding: 0 } };
  for (const [lang, job, role, want] of GOLDEN) {
    for (const hasHistory of [false, true]) {
      // 방 기능 필드가 있어도(로비·없는 방) 결과는 같아야 한다
      for (const extra of [{}, { roomId: 'lobby' }, { roomId: 'r_missing', injectedRecord: null }]) {
        const a = { name: 'dev1', job, role, sessionId: 'sid-1', hasHistory, ...extra };
        assert.deepEqual(summonArgs(a, { settings, t: tl(lang) }), [
          '--settings', JSON.stringify(settings),
          '--append-system-prompt', want,
          '-n', 'dev1',
          ...(hasHistory ? ['--resume', 'sid-1'] : ['--session-id', 'sid-1']),
        ]);
      }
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

function runEmit(input, env) {
  return new Promise((ok, fail) => {
    const base = { ...process.env };
    for (const k of ['JIMUSHO_AGENT_ID', 'JIMUSHO_PORT', 'JIMUSHO_TOKEN']) delete base[k];
    const p = spawn(process.execPath, [EMIT], { env: { ...base, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    p.stdout.on('data', (c) => out.push(c));
    p.stderr.on('data', (c) => err.push(c));
    const started = Date.now();
    p.on('error', fail);
    p.on('close', (code) => ok({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString(), ms: Date.now() - started }));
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
      assert.equal(r.code, 0, `${name} exit code`);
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
    assert.equal(r.code, 0);
    assert.equal(r.stdout.length, 0);
    assert.ok(r.ms < 4500, `${name} took ${r.ms}ms`);
  }
});

test('S1(b) emit.js: 에이전트 환경 변수가 없으면(사무소 밖 실행) 아무것도 보내지도 쓰지도 않는다', async () => {
  const { server, hits, port } = await fakeServer(204);
  try {
    const r = await runEmit(hookInput('SessionStart'), { JIMUSHO_PORT: String(port) });
    assert.equal(r.code, 0);
    assert.equal(r.stdout.length, 0);
    assert.equal(hits.length, 0);
  } finally { server.close(); }
});
