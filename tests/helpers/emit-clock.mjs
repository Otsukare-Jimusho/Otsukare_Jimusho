// 테스트 전용 preload (node --import): emit.js의 "응답 시점에 남은 예산"을 실제 시계와 무관하게 정한다.
//  - emit.js는 START = Date.now()를 맨 처음 부르므로, 첫 Date.now() 값을 시작 시각으로 기억한다
//  - /hook 응답(fetch)이 오는 순간 Date.now()가 "시작 + EMIT_TEST_ELAPSED_AT_RESPONSE ms"가 되도록 시계를 앞으로 옮긴다
//  → 부하로 node 기동·stdin·서버 응답이 늦거나 빨라도, 응답 시점의 left()는 정확히 BUDGET_MS - 그 값이다
//  (제품 코드는 건드리지 않는다. 타이머(setTimeout·AbortSignal.timeout)는 실제 시계 그대로)
const at = Number(process.env.EMIT_TEST_ELAPSED_AT_RESPONSE);
if (Number.isFinite(at)) {
  const realNow = Date.now.bind(Date);
  let start = null;
  let offset = 0;
  Date.now = () => {
    const v = realNow() + offset;
    if (start === null) start = v;
    return v;
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const res = await realFetch(url, opts);
    if (String(url).endsWith('/hook') && start !== null) offset += start + at - Date.now();
    return res;
  };
}
