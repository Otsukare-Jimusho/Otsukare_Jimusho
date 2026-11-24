import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, symlink, writeFile, readFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';
import { killStray, inheritedEnv } from './helpers/server-harness.js';

const project = resolve(import.meta.dirname, '..');

test('직업·캐릭터를 따로 골라 고용하고, 정보를 바꾸고, 직업을 저장·삭제하고, 예전 데이터를 옮긴다', { timeout: 20000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jimusho-profile-'));
  // 서버만 끄면 pty 자식(가짜 claude)이 고아로 남는다 → 테스트가 끝난 뒤 따로 정리(테스트 시간 상한에 넣지 않는다, qa 11-20)
  t.after(() => killStray(dir), { timeout: 60000 });
  await Promise.all(['server', 'public', 'hooks', 'packs'].map((p) => cp(join(project, p), join(dir, p), { recursive: true })));
  await symlink(join(project, 'node_modules'), join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  const win = process.platform === 'win32';
  const fake = join(dir, win ? 'fake-claude.cmd' : 'fake-claude');
  await writeFile(fake, win ? '@more\r\n' : '#!/bin/sh\nexec cat\n'); if (!win) await chmod(fake, 0o755);
  // 예전 형식: cls 하나가 직업과 캐릭터를 함께 정했다
  await mkdir(join(dir, 'data'), { recursive: true });
  await mkdir(join(dir, 'workspace'), { recursive: true });
  await writeFile(join(dir, 'data', 'agents.json'), JSON.stringify([{ id: 'old-1', name: '옛 동료', cls: 'analyst', role: '', cwd: join(dir, 'workspace'), sessionId: 's', hasHistory: false, xp: 0, createdAt: 1, queue: [] }]));

  const port = 16000 + process.pid % 20000;
  const server = spawn(process.execPath, ['server/index.js'], { cwd: dir, env: { ...inheritedEnv(), JIMUSHO_BOARDS: '0', PORT: String(port), CLAUDE_BIN: fake, JIMUSHO_HOOK_TOKEN: 'profile-test', JIMUSHO_LANG: 'ko' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  server.stderr.on('data', (d) => errors += d);
  let ws;
  try {
    await Promise.race([
      new Promise((ok) => { let out = ''; server.stdout.on('data', (d) => { out += d; if (out.includes('http://')) ok(); }); }),
      once(server, 'exit').then(([code]) => { throw new Error(`server exited ${code}: ${errors}`); }),
    ]);
    ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const messages = [];
    ws.on('message', (raw) => messages.push(JSON.parse(raw)));
    await once(ws, 'open');
    const wait = async (pred, from = 0) => {
      for (let i = 0; i < 300; i++) {
        const found = messages.slice(from).find(pred);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`Message missing. Last: ${JSON.stringify(messages.slice(-3))}`);
    };
    const send = (v) => { const from = messages.length; ws.send(JSON.stringify(v)); return from; };

    const snap = await wait((m) => m.type === 'snapshot');
    assert.deepEqual(snap.jobPresets, ['researcher', 'analyst', 'developer', 'writer']);
    const old = snap.agents.find((a) => a.id === 'old-1');
    assert.deepEqual(old.job, { preset: 'analyst' });
    assert.equal(old.hero, 'mage');

    // 사용자 직업 + 직업과 상관없는 캐릭터, 직업 목록에 저장
    let from = send({ type: 'hire', name: '번역 담당', job: { name: '번역가', prompt: '자연스럽게 옮겨' }, hero: 'guardian', saveJob: true, cwd: join(dir, 'workspace') });
    const hired = (await wait((m) => m.type === 'agent' && m.agent.name === '번역 담당', from)).agent;
    assert.deepEqual(hired.job, { name: '번역가', prompt: '자연스럽게 옮겨' });
    assert.equal(hired.hero, 'guardian');
    // 고용한 창에는 새 에이전트 id를 따로 알려, 대시보드가 그 에이전트를 바로 선택하게 한다
    assert.equal((await wait((m) => m.type === 'hired', from)).id, hired.id);
    const jobs = (await wait((m) => m.type === 'jobs', from)).jobs;
    assert.deepEqual(jobs.map((j) => j.name), ['번역가']);

    // 잘못된 값은 거절한다
    from = send({ type: 'hire', name: 'X', job: { name: ' ' }, hero: 'mage', cwd: join(dir, 'workspace') });
    assert.equal((await wait((m) => m.type === 'error', from)).message.k, 'err.jobNameRequired');
    from = send({ type: 'hire', name: 'X', job: { preset: 'developer' }, hero: 'dragon', cwd: join(dir, 'workspace') });
    assert.equal((await wait((m) => m.type === 'error', from)).message.k, 'err.unknownHero');

    // 정보 수정: 기본 직업으로 바꾸고 캐릭터도 바꾼다 (별칭으로 줘도 팩의 캐릭터 id로 저장)
    from = send({ type: 'updateAgent', id: hired.id, name: '문서 담당', job: { preset: 'writer' }, hero: 'researcher', role: '짧게' });
    const updated = (await wait((m) => m.type === 'agent' && m.agent.id === hired.id && m.agent.name === '문서 담당', from)).agent;
    assert.deepEqual(updated.job, { preset: 'writer' });
    assert.equal(updated.hero, 'scout');
    assert.equal(updated.role, '짧게');
    const saved = JSON.parse(await readFile(join(dir, 'data', 'agents.json'), 'utf8'));
    assert.ok(saved.every((a) => !('cls' in a) && a.job && a.hero));

    // 저장한 직업 삭제
    from = send({ type: 'deleteJob', jobId: jobs[0].id });
    assert.deepEqual((await wait((m) => m.type === 'jobs', from)).jobs, []);
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'data', 'jobs.json'), 'utf8')), []);
  } finally {
    ws?.terminate();
    if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
  }
});
