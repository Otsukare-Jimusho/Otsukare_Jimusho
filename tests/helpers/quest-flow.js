// 퀘스트 흐름 수락 테스트 공용 도우미 — 소유: qa2
//  기준: docs/quest/3차 기획서(최종).md 9.1, workspace/pm-quest/qa2-ac-matrix.md(시나리오 id), decisions.md(D-Zn)
//  하니스(server-harness.js)와 가짜 게시판(fake-board.js, qa1) 위에서 WS 명령·게시판 도구·동료 hook을 묶는다.
//
// 서버 연결 전 가정 — 바뀌면 여기만 고친다
//  - WS 응답: { type:'questAck', requestId, ok, error?, questId?, rev? } (contracts 1.4, dev2 계약)
//  - 방송: { type:'quest', quest } / { type:'questRemoved', id } / snapshot.quests (contracts 1.3)
//  - 게시판 턴: 서버가 outbox 묶음을 게시판 PTY에 쓰면 inflight가 선다(11.4). 가짜 claude는 stdin을 기록하지 않으므로
//    boardTurn()은 UserPromptSubmit(묶음 머리말 모양) → 도구 호출 → Stop 순서로 흉내 낸다.
//  - 하위 의뢰 머리말: 동료 큐 항목 text 첫 줄 `[퀘스트 q_… · s_… · n_<8hex> · '<방>' 게시판]`(11.6)
import { startServer } from './server-harness.js';
import { connectBoard, peer } from './fake-board.js';

// W2 연결(dev4 ②③) 전에는 통합 수락 테스트를 건너뛴다. 연결되면 QA_QUEST_LIVE=1로 돌려 보고, 통과하면 이 줄을 false로 바꾼다
export const SKIP = process.env.QA_QUEST_LIVE === '1' ? false : '서버 연결(W2) 전 — QA_QUEST_LIVE=1로 실행';
export const T = { timeout: 120000 };

export async function questServer(opts = {}) {
  return startServer({ boards: true, ...opts });
}

export async function makeRoom(h, name) {
  const from = h.send({ type: 'createRoom', name });
  const m = await h.wait((x) => x.type === 'rooms' && x.rooms.some((r) => r.name === name && !r.deletedAt), from);
  return m.rooms.find((r) => r.name === name && !r.deletedAt).id;
}

// 최신 공개 퀘스트(방송 → snapshot 순)
export function quest(h, id) {
  for (let i = h.messages.length - 1; i >= 0; i--) {
    const m = h.messages[i];
    if (m.type === 'quest' && m.quest.id === id) return m.quest;
    if (m.type === 'questRemoved' && m.id === id) return null;
    if (m.type === 'snapshot') return m.quests?.find((q) => q.id === id) ?? null;
  }
  return null;
}
export const questsOf = (h, roomId) => {
  const ids = new Set();
  for (const m of h.messages) {
    if (m.type === 'quest' && m.quest.roomId === roomId) ids.add(m.quest.id);
    if (m.type === 'snapshot') for (const q of m.quests ?? []) if (q.roomId === roomId) ids.add(q.id);
  }
  return [...ids].map((id) => quest(h, id)).filter(Boolean);
};
export const questAfter = (h, id, pred, from = 0, timeoutMs) =>
  h.wait((m) => m.type === 'quest' && m.quest.id === id && pred(m.quest), from, timeoutMs).then((m) => m.quest);
export const statusIs = (status, reason) => (q) => q.status === status && (reason === undefined || q.blockedReason === reason);

let seq = 0;
export const rid = (p = 'r') => `${p}-${Date.now().toString(36)}-${++seq}`;

// WS 명령 1건 → questAck. rev를 안 주면 지금 퀘스트 rev를 싣는다(E22)
export async function cmd(h, type, msg = {}) {
  const requestId = msg.requestId ?? rid(type);
  const rev = 'rev' in msg || !msg.questId ? msg.rev : quest(h, msg.questId)?.rev;
  const from = h.send({ type, ...msg, ...(rev !== undefined ? { rev } : {}), requestId });
  const ack = await h.wait((m) => m.type === 'questAck' && m.requestId === requestId, from);
  return { ...ack, from };
}

export async function post(h, { roomId, text = '다음 주 신기능 소개 글 써 줘', title, planFirst = true, participants = [], requestId } = {}) {
  const ack = await cmd(h, 'postQuest', { roomId, text, title, planFirst, participants, requestId: requestId ?? rid('post') });
  return ack;
}

// 게시판 한 턴: 묶음 받음 → fn(board) 도구 호출 → Stop. 7.3-10대로 도구를 최소 1번 부른다
export async function boardTurn(board, fn = async () => {}) {
  await board.promptSubmit('[오츠카레 사무소 · 게시판 이벤트 · 묶음 b_test]');
  const out = await fn(board);
  await board.questList();
  await board.stop();
  return out;
}
export const ok = (res) => { if (res.status !== 200 || !res.body?.ok) throw new Error(`tool failed: ${res.status} ${res.text}`); return res.body.result; };
export const rejected = (res) => res.status === 403 || (res.status === 200 && res.body?.ok === false);

// 계획 저장(quest_plan) → 저장 결과. items: [{ key, title, text, assignee, deps }]
export async function plan(board, questId, items) {
  return boardTurn(board, async (b) => ok(await b.questPlan({ questId, items, rev: (await b.questGet(questId)).body?.result?.rev })));
}
export async function assign(board, questId, planKey, text = `${planKey} 해 줘`) {
  return boardTurn(board, async (b) => {
    const q = ok(await b.questGet(questId));
    return b.assign({ questId, planKey, text, bodyRev: q.bodyRev, rev: q.rev });
  });
}

// 방 + 동료 n명 + 게시판 연결
export async function room(h, name, members = [], { offline = [] } = {}) {
  const roomId = await makeRoom(h, name);
  const agents = [];
  for (const nm of members) agents.push(await h.hire({ name: nm, roomId, offline: offline.includes(nm) }));
  const board = await connectBoard(h, roomId);
  await board.sessionStart();
  return { roomId, agents, ids: agents.map((a) => a.id), board };
}

// 동료 큐에서 이 sub의 항목
export const queueItem = (h, agentId, subId) => h.agent(agentId)?.queue?.find((it) => it.questRef?.subId === subId) ?? null;

// 동료가 큐 맨 앞 하위 의뢰를 받아 처리하는 흉내: 머리말 그대로 UserPromptSubmit → Stop
export async function runSub(h, agentId, subText, { fail } = {}) {
  const p = peer(h, agentId);
  await p.prompt(subText);
  return fail ? p.stopFailure(fail) : p.stop();
}

export { peer };
