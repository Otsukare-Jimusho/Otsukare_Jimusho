import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown as md } from '../public/markdown.js';

test('마크다운: 제목·문단·강조·코드', () => {
  assert.equal(md('# 제목\n\n본문 **굵게** *기울임* ~~취소~~ `a < b`'),
    '<h1>제목</h1><p>본문 <strong>굵게</strong> <em>기울임</em> <del>취소</del> <code>a &lt; b</code></p>');
  assert.equal(md('첫 줄\n둘째 줄'), '<p>첫 줄<br>둘째 줄</p>', '문단 안 줄바꿈은 유지');
  assert.equal(md('```js\nconst x = 1 < 2;\n**안 바뀜**\n```'), '<pre><code class="lang-js">const x = 1 &lt; 2;\n**안 바뀜**</code></pre>');
  assert.equal(md('`**코드 안**`'), '<p><code>**코드 안**</code></p>');
  assert.equal(md('snake_case_name 그대로'), '<p>snake_case_name 그대로</p>');
  assert.equal(md('---'), '<hr>');
  assert.equal(md('> 인용\n> 둘째'), '<blockquote><p>인용<br>둘째</p></blockquote>');
});

test('마크다운: 목록 (중첩·번호·체크박스)', () => {
  assert.equal(md('- 가\n- 나\n  - 나-1\n- 다'), '<ul><li>가</li><li>나<ul><li>나-1</li></ul></li><li>다</li></ul>');
  assert.equal(md('3. 셋\n4. 넷'), '<ol start="3"><li>셋</li><li>넷</li></ol>');
  assert.equal(md('- [x] 완료\n- [ ] 남음'),
    '<ul><li class="task-item"><input type="checkbox" disabled checked> 완료</li><li class="task-item"><input type="checkbox" disabled> 남음</li></ul>');
  assert.equal(md('- 가\n\n- 나'), '<ul><li>가</li><li>나</li></ul>', '빈 줄로 띄운 항목도 같은 목록');
  assert.equal(md('목록 앞 문단\n- 항목'), '<p>목록 앞 문단</p><ul><li>항목</li></ul>');
});

test('마크다운: 표', () => {
  assert.equal(md('| 파일 | 변경 |\n|:--|--:|\n| `a.js` | 3 |\n| b.js | 1 |'),
    '<div class="md-table"><table><thead><tr><th style="text-align:left">파일</th><th style="text-align:right">변경</th></tr></thead>'
    + '<tbody><tr><td style="text-align:left"><code>a.js</code></td><td style="text-align:right">3</td></tr>'
    + '<tr><td style="text-align:left">b.js</td><td style="text-align:right">1</td></tr></tbody></table></div>');
});

test('마크다운: 링크는 안전한 주소만, HTML은 전부 이스케이프', () => {
  assert.equal(md('[문서](https://example.com/a?b=1&c=2)'), '<p><a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">문서</a></p>');
  assert.equal(md('참고: https://example.com/x.'), '<p>참고: <a href="https://example.com/x" target="_blank" rel="noopener noreferrer">https://example.com/x</a>.</p>');
  assert.equal(md('[나쁜](javascript:alert(1))'), '<p>[나쁜](javascript:alert(1))</p>');
  assert.equal(md('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
  assert.equal(md('<img src=x onerror=alert(1)>'), '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
  assert.equal(md('[x](https://a.com/"onmouseover="alert(1))'), '<p><a href="https://a.com/&quot;onmouseover=&quot;alert(1" target="_blank" rel="noopener noreferrer">x</a>)</p>', '따옴표는 속성 밖으로 못 나간다');
  assert.equal(md('# <b>제목</b>'), '<h1>&lt;b&gt;제목&lt;/b&gt;</h1>');
  assert.equal(md(null), '');
});
