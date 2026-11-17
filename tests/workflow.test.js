import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, symlink, writeFile, readFile, chmod, rename, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';

const project = resolve(import.meta.dirname, '..');

test('의뢰 접수·재연결·결과 확인·보상·파일 다운로드·재시작 보존', { timeout: 25000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jimusho-workflow-'));
  await Promise.all(['server', 'public', 'hooks', 'packs'].map((p) => cp(join(project, p), join(dir, p), { recursive: true })));
  // Windows는 관리자 권한 없이 디렉터리 심볼릭 링크를 만들 수 없어 junction을 쓴다
  await symlink(join(project, 'node_modules'), join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  const win = process.platform === 'win32';
  const fake = join(dir, win ? 'fake-claude.cmd' : 'fake-claude');
  await writeFile(fake, win ? '@more\r\n' : '#!/bin/sh\nexec cat\n'); if (!win) await chmod(fake, 0o755);
  const port = 15000 + process.pid % 20000;
  const base = `http://127.0.0.1:${port}`;
  let server, ws;
  const start = async () => {
    server = spawn(process.execPath, ['server/index.js'], { cwd: dir, env: { ...process.env, PORT: String(port), CLAUDE_BIN: fake, JIMUSHO_HOOK_TOKEN: 'workflow-test' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let errors = '';
    server.stderr.on('data', (d) => errors += d);
    await Promise.race([
      // 에셋 팩 로그가 먼저 찍히므로 listen 안내(http://...)가 나올 때까지 기다린다
      new Promise((ok) => { let out = ''; server.stdout.on('data', (d) => { out += d; if (out.includes('http://')) ok(); }); }),
      once(server, 'exit').then(([code]) => { throw new Error(`server exited ${code}: ${errors}`); }),
    ]);
  };
  const connect = async () => {
    ws = new WebSocket(base.replace('http:', 'ws:'));
    const messages = [];
    ws.on('message', (raw) => messages.push(JSON.parse(raw)));
    await once(ws, 'open');
    return {
      messages,
      async wait(predicate, from = 0) {
        for (let count = 0; count < 200; count++) {
          const found = messages.slice(from).find(predicate);
          if (found) return found;
          await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error(`Message missing. Last: ${JSON.stringify(messages.slice(-4))}`);
      },
      send(value) { ws.send(JSON.stringify(value)); },
    };
  };
  const hook = async (id, event) => {
    const response = await fetch(`${base}/hook`, { method: 'POST', headers: { 'x-jimusho-token': 'workflow-test', 'x-agent-id': id }, body: JSON.stringify(event) });
    assert.equal(response.status, 204);
  };
  const stop = async () => { ws?.terminate(); if (server?.exitCode === null) { server.kill(); await once(server, 'exit'); } };
  try {
    await start();
    let client = await connect();
    await client.wait((m) => m.type === 'snapshot');
    client.send({ type: 'hire', name: '테스트 동료', cls: 'developer', cwd: join(dir, 'workspace') });
    const { agent } = await client.wait((m) => m.type === 'agent' && m.agent.name === '테스트 동료');
    const id = agent.id;
    // 설정 수정: 이름·직업·역할을 바꾸고 저장하며, 없는 폴더는 거절한다
    let at = client.messages.length;
    client.send({ type: 'updateAgent', id, name: '바뀐 동료', cls: agent.cls === 'developer' ? 'researcher' : 'developer', role: '항상 존댓말', cwd: agent.cwd });
    const updated = (await client.wait((m) => m.type === 'agent' && m.agent.name === '바뀐 동료', at)).agent;
    assert.equal(updated.role, '항상 존댓말');
    assert.equal(updated.cwd, agent.cwd);
    assert.equal(JSON.parse(await readFile(join(dir, 'data/agents.json')))[0].name, '바뀐 동료');
    at = client.messages.length;
    client.send({ type: 'updateAgent', id, name: '바뀐 동료', cls: 'developer', role: '', cwd: join(dir, 'no-such-dir') });
    await client.wait((m) => m.type === 'error' && /작업 폴더/.test(m.message), at);
    client.send({ type: 'updateAgent', id, name: '테스트 동료', cls: agent.cls, role: '', cwd: agent.cwd });
    await client.wait((m) => m.type === 'agent' && m.agent.name === '테스트 동료', at);
    client.send({ type: 'order', id, requestId: 'stable-id', text: '보고서를 만들어 줘' });
    const accepted = await client.wait((m) => m.type === 'orderAccepted');
    assert.ok(accepted.queueId);
    ws.terminate();
    client = await connect();
    const snapshot = await client.wait((m) => m.type === 'snapshot');
    assert.equal(snapshot.agents[0].queue.length, 1);
    client.send({ type: 'order', id, requestId: 'stable-id', text: '보고서를 만들어 줘' });
    assert.equal((await client.wait((m) => m.type === 'orderAccepted')).queueId, accepted.queueId);
    assert.equal(JSON.parse(await readFile(join(dir, 'data/agents.json')))[0].queue.length, 1);
    // 저장 실패 시에는 접수 응답을 보내지 않고 대기열과 접수 ID를 되돌린다.
    const agentsFile = join(dir, 'data/agents.json');
    await rename(agentsFile, agentsFile + '.backup'); await mkdir(agentsFile);
    client.send({ type: 'order', id, requestId: 'failed-save', text: '저장 실패 검증' });
    await client.wait((m) => m.type === 'error' && m.requestId === 'failed-save');
    await rmdir(agentsFile); await rename(agentsFile + '.backup', agentsFile);
    assert.equal(client.messages.some((m) => m.type === 'orderAccepted' && m.requestId === 'failed-save'), false);
    await hook(id, { hook_event_name: 'SessionStart' });
    // 에셋 팩: 활성 manifest·스킨·팩 파일을 제공하고, 팩 밖 경로는 막는다
    assert.equal((await (await fetch(`${base}/pack/manifest.json`)).json()).id, 'quest-guild');
    assert.match(await (await fetch(`${base}/pack/skin.css`)).text(), /--skin-panel:/);
    assert.equal((await fetch(`${base}/packs/quest-guild/ui/logo.png`)).status, 200);
    assert.equal((await fetch(`${base}/packs/%2e%2e/package.json`)).status, 404);
    // 받기만 하는 hook: 상태는 그대로 두고 cue만 보낸다
    const passiveAt = client.messages.length;
    await hook(id, { hook_event_name: 'ConfigChange', source: 'user_settings' });
    const config = await client.wait((m) => m.type === 'cue' && m.event === 'ConfigChange', passiveAt);
    assert.equal(config.variant, 'user_settings');
    assert.equal(client.messages.slice(passiveAt).some((m) => m.type === 'agent'), false);
    for (let i = 0; i < 3; i++) {
      const offset = client.messages.length;
      await hook(id, { hook_event_name: 'UserPromptSubmit', prompt: `보고서 ${i}` });
      await writeFile(join(dir, 'workspace/report.md'), '검증된 파일 내용');
      await hook(id, { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: join(dir, 'workspace/report.md') } });
      const attack = await client.wait((m) => m.type === 'cue' && m.event === 'PreToolUse', offset);
      assert.equal(attack.variant, 'write');
      assert.equal(attack.ctx.monster, 'documentation');
      await hook(id, { hook_event_name: 'PostToolUse' });
      await hook(id, { hook_event_name: 'Stop', last_assistant_message: '보고서를 작성했고 내용을 확인했습니다.' });
      const review = (await client.wait((m) => m.type === 'doneTasks' && m.doneTasks[0]?.result === 'review', offset)).doneTasks[0];
      assert.equal((await client.wait((m) => m.type === 'cue' && m.event === 'Stop', offset)).variant, 'review');
      if (i === 0) {
        // 종료 후 지연된 도구 hook과 브라우저 새로고침을 재현한다.
        await hook(id, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'README.md' } });
        await hook(id, { hook_event_name: 'PostToolUse' });
        ws.terminate(); client = await connect();
        const refreshed = await client.wait((m) => m.type === 'snapshot');
        assert.equal(refreshed.agents[0].status, 'idle');
        assert.equal(refreshed.agents[0].currentTask, null);
        assert.equal(refreshed.agents[0].action, null);
        assert.equal(refreshed.agents[0].monster, null);
      }
      assert.match(review.summary, /보고서/);
      assert.deepEqual(review.files, ['report.md']);
      assert.equal((await fetch(`${base}/artifacts/${review.id}?path=report.md`)).status, 200);
      assert.equal(await (await fetch(`${base}/artifacts/${review.id}?path=report.md`)).text(), '검증된 파일 내용');
      assert.equal((await fetch(`${base}/artifacts/${review.id}?path=../package.json`)).status, 404);
      // 기록된 파일이라도 작업 폴더 바깥을 가리키는 심볼릭 링크는 제공하지 않는다.
      // (Windows는 관리자 권한이나 개발자 모드 없이 파일 심볼릭 링크를 만들 수 없어 이 검증만 건너뛴다)
      const report = join(dir, 'workspace/report.md');
      await rename(report, report + '.backup');
      let linked = true;
      try { await symlink(join(dir, 'package.json'), report); } catch (e) { if (!(win && e.code === 'EPERM')) throw e; linked = false; }
      if (linked) {
        assert.equal((await fetch(`${base}/artifacts/${review.id}?path=report.md`)).status, 403);
        await unlink(report);
      }
      await rename(report + '.backup', report);
      if (i === 0) {
        // 보상 저장 이후 결과 저장에 실패해도, 재시도 시 보상을 중복 지급하지 않는다.
        const tasksFile = join(dir, 'data/tasks.json');
        await rename(tasksFile, tasksFile + '.backup'); await mkdir(tasksFile);
        const failedAt = client.messages.length;
        client.send({ type: 'confirmTask', id, taskId: review.id });
        await client.wait((m) => m.type === 'error' && m.message.includes('완료 기록'), failedAt);
        assert.equal(JSON.parse(await readFile(agentsFile))[0].xp, 5);
        await rmdir(tasksFile); await rename(tasksFile + '.backup', tasksFile);
      }
      const before = client.messages.length;
      client.send({ type: 'confirmTask', id, taskId: review.id });
      await client.wait((m) => m.type === 'doneTasks' && m.doneTasks[0]?.result === 'done', before);
      client.send({ type: 'confirmTask', id, taskId: review.id });
      const data = JSON.parse(await readFile(join(dir, 'data/agents.json')))[0];
      assert.equal(data.xp, (i + 1) * 5);
    }
    await stop(); await start(); client = await connect();
    const restored = await client.wait((m) => m.type === 'snapshot');
    assert.equal(restored.doneTasks.filter((t) => t.result === 'done').length, 3);
    client.send({ type: 'order', id, requestId: 'stable-id', text: '보고서를 만들어 줘' });
    assert.equal((await client.wait((m) => m.type === 'orderAccepted')).queueId, accepted.queueId);
    client.send({ type: 'order', id: 'missing', requestId: 'bad', text: '의뢰' });
    assert.equal((await client.wait((m) => m.type === 'error')).requestId, 'bad');
  } finally { await stop(); }
});
