// 퀘스트 흐름 수락 테스트 공용 도우미 — 소유: qa2
//  기준: docs/quest/3차 기획서(최종).md 9.1, workspace/pm-quest/qa2-ac-matrix.md(시나리오 id), decisions.md(D-Zn)
//  하니스(server-harness.js)와 가짜 게시판(fake-board.js, qa1) 위에서 WS 명령·게시판 도구·동료 hook을 묶는다.
//
// 서버 연결 전 가정 — 바뀌면 여기만 고친다
//  - WS 응답: { type:'questAck', requestId, ok, error?, questId?, rev? } (contracts 1.4, dev2 계약)
//  - 방송: { type:'quest', quest } / { type:'questRemoved', id } / snapshot.quests (contracts 1.3)
//  - 게시판 턴: 서버가 outbox 묶음을 게시판 PTY에 붙여 넣으면 inflight가 선다(11.4). boardTurn()은 h.waitInput(qa1)으로
//    실제로 붙여 넣은 묶음(\x1b[200~…\x1b[201~, 첫 줄 `[오츠카레 사무소 · 게시판 이벤트 …]`)을 기다려 그 글로 UserPromptSubmit
//    → 도구 호출 → Stop을 흉내 낸다. 새 묶음이 BATCH_WAIT_MS 안에 없으면 묶음 없이 흉내 낸다(서버는 외부 입력 턴으로 본다 →
//    변경 도구는 거부돼야 맞다). 한 턴에 여러 변경을 하려면 boardTurn 하나의 fn 안에서 부른다.
//  - 서버는 SessionStart(쉬는 중)를 받은 뒤에 붙여 넣는다 → room()이 게시판·동료 모두 SessionStart를 먼저 보낸다.
//  - 하위 의뢰 머리말: 동료 큐 항목 text 첫 줄 `[퀘스트 q_… · s_… · n_<8hex> · '<방>' 게시판]`(11.6)
import { startServer, RUN_MS } from './server-harness.js';
import { connectBoard, peer } from './fake-board.js';

// 서버 연결(dev4 P2·P3, 99776db) 뒤 기본으로 켠다. 문제 해결 때만 QA_QUEST_LIVE=0으로 건너뛴다
export const SKIP = process.env.QA_QUEST_LIVE === '0' ? 'QA_QUEST_LIVE=0' : false;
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

// 긴 붙여 넣기의 <pasted_content> 감싸기는 fake-board claudePrompt(qa1, D-P5)가 한다: wrap 'auto'(기본)|true|false
// 붙여 넣기(\x1b[200~ … \x1b[201~) 본문들
//  Windows: 가짜 claude(node raw 모드 stdin)는 콘솔 키 입력을 VT로 되돌릴 때 붙여 넣기 표시를 버린다(화살표·Enter는 남는다).
//  실제 claude.exe에는 해당하지 않는 하네스 한계라, 표시가 하나도 없으면 Enter(\r)로 나눈 조각을 붙여 넣기로 본다
//  (서버는 붙여 넣기마다 뒤에 \r을 따로 보내고, 붙여 넣는 글의 줄바꿈은 \n이다 — sanitize-paste)
const PASTE_RE = /\x1b\[200~([\s\S]*?)\x1b\[201~/g;
const win = process.platform === 'win32';
export const pastes = (text) => {
  const found = [...text.matchAll(PASTE_RE)].map((m) => m[1]);
  if (found.length || !win) return found;
  return text.split('\r').map((s) => s.replace(/\x1b\[\?[\d;]*c/g, '')).filter((s) => s.trim() && !/^(\x1b\[[A-D])+$/.test(s));
};
const BOARD_H = new WeakMap(); // board → { h, seen(입력 바이트 수) }
// 3초였는데, 다른 테스트와 겹쳐 PC가 바쁘면 묶음이 3초 넘게 늦어 '묶음 없음'(외부 입력 턴)으로 잘못 보고 변경 도구가
// notBatchTurn으로 거부됐다(11-24 전체 2개 동시 실행에서 21건). 묶음이 오지 않는 게 맞는 턴만 이만큼 더 기다린다
export const BATCH_WAIT_MS = 10000;

// 게시판 턴 (열린 턴 유지 방식)
//  - 열린 턴이 없으면: 새 묶음을 기다려(없으면 외부 입력 흉내) UserPromptSubmit을 보내 턴을 연다
//  - 열린 턴이 있으면: 그 턴 안에서 fn만 부른다(실제 게시판도 한 턴에 여러 도구를 부른다. inflight는 Stop 전까지 유지)
//  - endTurn(board): 도구 1회(7.3-10) + Stop → 서버가 턴을 정산(settleBoardTurn)하고 다음 묶음을 보낼 수 있다
//    사람 행동 뒤 게시판이 그 이벤트를 받아야 하는 곳, 턴 수를 세는 곳에서는 endTurn을 먼저 부른다
//  - 외부 입력 흉내 턴은 열어 두지 않는다(바로 Stop)
export async function boardTurn(board, fn = async () => {}, { waitMs = BATCH_WAIT_MS, wrap = 'auto' } = {}) {
  const st = BOARD_H.get(board) ?? { seen: 0 };
  if (st.open) return fn(board, st.batch);
  let batch = null;
  if (st.h?.waitInput) {
    try {
      const buf = await st.h.waitInput(board.run, (_b, text) => pastes(text).some((p) => p.includes('게시판 이벤트')), { from: st.seen, timeoutMs: waitMs });
      st.seen += buf.length;
      batch = pastes(buf.toString('utf8')).filter((p) => p.includes('게시판 이벤트')).at(-1);
    } catch { batch = null; }
  }
  await board.promptSubmit(batch ?? '[외부 입력 흉내: 서버 묶음 없음]', { wrap });
  if (!batch) {
    try { return await fn(board, null); } finally { await board.questList(); await board.stop(); }
  }
  Object.assign(st, { open: true, batch });
  return fn(board, batch);
}
export async function endTurn(board) {
  const st = BOARD_H.get(board);
  if (!st?.open) return;
  st.open = false;
  st.batch = null;
  await board.questList();
  await board.stop();
}
export const ok = (res) => { if (res.status !== 200 || !res.body?.ok) throw new Error(`tool failed: ${res.status} ${res.text}`); return res.body.result; };
export const rejected = (res) => res.status === 403 || (res.status === 200 && res.body?.ok === false);

// 계획 저장(quest_plan) → 저장 결과. items: [{ key, title, text, assignee, deps }]
// 도구 응답이 방송보다 먼저 온다 → 응답의 rev까지 방송을 기다린 뒤 돌려준다(이어서 quest(h)·cmd가 옛 rev를 읽지 않게)
export async function syncRev(h, questId, rev, timeoutMs = 3000) {
  if (!h || rev == null) return;
  try { await h.wait((m) => m.type === 'quest' && m.quest.id === questId && m.quest.rev >= rev, 0, timeoutMs); } catch { /* 방송이 없으면 그대로 */ }
}
const hOf = (board) => BOARD_H.get(board)?.h;
export async function plan(board, questId, items) {
  const res = await boardTurn(board, async (b) => ok(await b.questPlan({ questId, items, rev: ok(await b.questGet(questId)).quest.rev })));
  await syncRev(hOf(board), questId, res?.rev);
  return res;
}
export async function assign(board, questId, planKey, text = `${planKey} 해 줘`, { agentId } = {}) {
  const res = await boardTurn(board, async (b) => {
    const q = ok(await b.questGet(questId)).quest;
    return b.assign({ questId, planKey, text, bodyRev: q.bodyRev, rev: q.rev, ...(agentId ? { agentId } : {}) });
  });
  if (res?.body?.ok) await syncRev(hOf(board), questId, res.body.result.rev);
  return res;
}

// room() 밖에서 connectBoard한 게시판(재시작 뒤 등)을 묶음 턴 도우미에 등록한다. seen=0이면 그 출근에서 받은 묶음을 처음부터 본다
export async function trackBoard(h, board, { fromStart = true } = {}) {
  BOARD_H.set(board, { h, seen: fromStart ? 0 : (await h.fakeInput(board.run)).length });
  return board;
}
// 방 + 동료 n명 + 게시판 연결
export async function room(h, name, members = [], { offline = [] } = {}) {
  const roomId = await makeRoom(h, name);
  const agents = [];
  for (const nm of members) agents.push(await h.hire({ name: nm, roomId, offline: offline.includes(nm) }));
  for (const a of agents) if (!offline.includes(a.name)) await peer(h, a.id).raw({ hook_event_name: 'SessionStart', source: 'startup' });
  // 새 방 게시판은 always 모드에서 저절로 출근해야 한다(dev5 01c8d1d). 출근하지 않으면 connectBoard가 RUN_MS 뒤 실패한다
  const board = await connectBoard(h, roomId, { timeoutMs: RUN_MS });
  BOARD_H.set(board, { h, seen: h.fakeInput ? (await h.fakeInput(board.run)).length : 0 });
  await board.sessionStart();
  return { roomId, agents, ids: agents.map((a) => a.id), board };
}

// 동료 큐에서 이 sub의 항목
export const queueItem = (h, agentId, subId) => h.agent(agentId)?.queue?.find((it) => it.questRef?.subId === subId) ?? null;

// 서버가 그 동료에게 붙여 넣은 하위 의뢰 글(머리말 `[퀘스트 … · <subId> · …]`로 시작). 없으면 큐 항목 text로 대신한다
export async function subPrompt(h, agentId, subId, { timeoutMs = 10000 } = {}) {
  if (h.waitInput) {
    try {
      const buf = await h.waitInput(agentId, (_b, text) => pastes(text).some((p) => p.includes(subId)), { timeoutMs });
      return pastes(buf.toString('utf8')).filter((p) => p.includes(subId)).at(-1);
    } catch { /* 아래 대체 */ }
  }
  return queueItem(h, agentId, subId)?.text ?? h.agent(agentId)?.currentTask?.text ?? '';
}

// 동료가 하위 의뢰를 받아 처리하는 흉내: 붙여 넣은 글 그대로 UserPromptSubmit → Stop(또는 StopFailure)
//  subText 대신 { subId }를 주면 subPrompt로 실제 붙여 넣은 글을 찾는다
export async function runSub(h, agentId, subText, { fail, subId, wrap = 'auto' } = {}) {
  const p = peer(h, agentId);
  const text = subId ? await subPrompt(h, agentId, subId) : subText;
  await p.prompt(text, { wrap });
  return fail ? p.stopFailure(fail) : p.stop();
}

// 동료를 개인 과업으로 바쁘게 둔다(이어서 넣는 하위 의뢰가 큐에 '미시작'으로 남게). 쉬는 중(SessionStart 뒤)이어야 한다
export async function makeBusy(h, agentId, text = '바쁜 개인 과업') {
  const seen = (await h.fakeInput(agentId)).length;
  h.send({ type: 'order', id: agentId, text, requestId: rid('busy') });
  await h.waitInput(agentId, (_b, t) => t.includes(text), { from: seen });
  await peer(h, agentId).prompt(text);
  return h.agentAfter(agentId, (a) => a.status === 'working' && !!a.currentTask);
}
// 대기열을 실제 경로로 일시정지시킨다: 개인 과업을 StopFailure로 끝낸다(사용자가 직접 멈추는 WS 명령은 없다)
//  pauseQueue는 큐가 비어 있으면 멈추지 않는다 → 실패 전에 개인 의뢰 하나를 더 큐에 넣어 둔다
export async function pauseByFailure(h, agentId) {
  await makeBusy(h, agentId, '실패할 개인 과업');
  h.send({ type: 'order', id: agentId, text: '뒤에 남는 개인 의뢰', requestId: rid('behind') });
  await h.agentAfter(agentId, (a) => (a.queue ?? []).length >= 1);
  await peer(h, agentId).stopFailure('tool_error');
  return h.agentAfter(agentId, (a) => !!a.queuePaused);
}
// 화면이 보는 상태를 방송에서 다시 만든다(app.js와 같은 방식: snapshot 뒤 agent·quest·board·doneTasks·rooms 방송을 차례로 반영)
export function screenState(h) {
  const st = { agents: new Map(), quests: new Map(), boards: new Map(), doneTasks: [], rooms: [] };
  for (const m of h.messages) {
    if (m.type === 'snapshot') {
      st.agents = new Map((m.agents || []).map((a) => [a.id, a])); st.quests = new Map((m.quests || []).map((q) => [q.id, q]));
      st.boards = new Map((m.boards || []).map((b) => [b.roomId, b])); st.doneTasks = m.doneTasks || []; st.rooms = m.rooms || [];
    } else if (m.type === 'agent') st.agents.set(m.agent.id, m.agent);
    else if (m.type === 'agentRemoved') st.agents.delete(m.id);
    else if (m.type === 'quest') st.quests.set(m.quest.id, m.quest);
    else if (m.type === 'questRemoved') st.quests.delete(m.id);
    else if (m.type === 'board') st.boards.set(m.board.roomId, m.board);
    else if (m.type === 'doneTasks') st.doneTasks = m.doneTasks;
    else if (m.type === 'rooms') st.rooms = m.rooms;
  }
  return { agents: [...st.agents.values()], quests: [...st.quests.values()], boards: [...st.boards.values()], doneTasks: st.doneTasks, rooms: st.rooms };
}
export { peer };
