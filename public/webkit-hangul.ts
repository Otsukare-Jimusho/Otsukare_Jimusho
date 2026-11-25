// Safari·WKWebView(데스크톱 Chrome·Edge·Firefox 제외)의 한글 IME는 조합 이벤트 없이 keydown 229 + insertText(첫 자모) →
// insertReplacementText(같은 글자를 고침)로 온다. xterm 6.0은 고침을 놓쳐 'ㅇ ㅏ ㄴ'처럼 자모가 따로 간다 (xterm.js PR #5704, 미병합)
export const isWebKitIme = (ua: string) => /AppleWebKit/.test(ua) && !/Chrome\/|Chromium|Edg\/|Firefox\//.test(ua);
// xterm보다 먼저(부모의 capture 단계) 받아서, 고친 글자는 앞 글자를 DEL로 지우고 다시 보낸다 → Claude 입력칸에도 조합 중인 글자가 보인다
export function bridgeWebKitHangul(host: EventTarget, input: (data: string) => void) {
  let ime = false, composing = false, last = '';
  host.addEventListener('keydown', (e) => { ime = (e as KeyboardEvent).keyCode === 229; if (!ime) last = ''; }, true);
  host.addEventListener('compositionstart', () => { composing = true; }, true); // 일본어·중국어 IME는 조합 이벤트를 쓴다 → xterm에 맡긴다
  host.addEventListener('compositionend', () => { composing = false; }, true);
  host.addEventListener('input', (ev) => {
    const e = ev as InputEvent;
    if (composing || e.isComposing) return;
    let out: string;
    // 새 글자의 첫 자모(띄어쓰기 뒤·첫 타)는 Safari가 일반 키(229 아님)로 보내 xterm이 직접 보낸다 → 무엇을 보냈는지만 기억한다
    if (e.inputType === 'insertText' && e.data) { last = e.data; if (!ime) return; out = e.data; }
    else if (e.inputType === 'insertReplacementText' && e.data) { out = '\x7f'.repeat([...last].length) + e.data; last = e.data; }
    else if (e.inputType === 'deleteContentBackward') { last = ''; if (!ime) return; out = '\x7f'; }
    else return;
    e.stopImmediatePropagation();
    input(out);
  }, true);
}
