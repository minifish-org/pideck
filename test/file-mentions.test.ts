import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { insertAt, mentionAt, messageReferences } from '../src/renderer/file-mentions';
import { fileQuery, fileReference } from '../src/shared/file-location';

test('file reference queries accept editor line ranges, excluding partial input and unsafe numbers', () => {
  for (const input of ['abc.ts:12-19', './abc.ts#L12-L19', 'abc.ts#L12-19']) {
    assert.deepEqual(fileQuery(input), { path: 'abc.ts', line: 12, endLine: 19 });
  }
  for (const path of ['abc:0', 'abc:5-1', 'foo:9999999999', 'src/file#L']) {
    assert.deepEqual(fileQuery(path), { path });
  }
  for (const text of ['u@example.com', 'pkg@1.0', '@/etc', '@../oops', ' @x y', '@a"b', '@' + 'a'.repeat(241)]) {
    assert.equal(mentionAt(text, text.length, text.length), undefined);
  }
  assert.deepEqual(mentionAt('请看\n@ui:4', 8, 8), { start: 3, end: 8, query: 'ui:4' });
  assert.ok(!mentionAt('a @src', 2, 4));
});

test('file tokens preserve whitespace, quoted paths, Unicode and range labels without consuming the rest of the draft', () => {
  for (const path of ['src/index.ts', '文件夹/A B.md', 'foo#"bar.ts', 'src/#L2?%a', '@scope/pkg', 'Makefile', '目录/文件']) {
    const location = { path, line: 3, endLine: 5 };
    const label = fileReference(location);
    assert.deepEqual(fileQuery(label), location);
    assert.deepEqual(messageReferences('看 ' + label + ' 后面'), ['看 ', { label, location }, ' 后面']);
    assert.deepEqual(insertAt('看 @fi 后面', 2, 5, [location]), { text: '看 ' + label + ' 后面', caret: 3 + label.length });
  }
  assert.deepEqual(insertAt('Hi!', 2, 2, [{ path: 'a' }]), { text: 'Hi @a !', caret: 6 });
  assert.deepEqual(insertAt('', 0, 0), { text: '@', caret: 1 });
  assert.deepEqual(insertAt('Keep tail', 5, 5), { text: 'Keep @ tail', caret: 6 });
  assert.deepEqual(insertAt('Keep @ tail', 5, 6, [{ path: 'a' }]), { text: 'Keep @a tail', caret: 8 });
  assert.equal(insertAt('a'.repeat(200000), 1, 1, [{ path: 'a' }]), undefined);
  const unsafe = 'user@example.org @../private @/absolute @.git/HEAD @"C:/outside" @src/file#L6-L1 @file:outside';
  assert.deepEqual(messageReferences(unsafe), [unsafe]);
});

test('batch references are inserted in selection order and respect the draft limit as one edit', () => {
  const locations = [{ path: 'src/my file.ts', line: 1, endLine: 4 }, { path: 'test.ts', line: 7 }];
  const text = 'Compare @"src/my file.ts"#L1-L4 @test.ts#L7 ';
  assert.deepEqual(insertAt('Compare ', 8, 8, locations), { text, caret: text.length });
  assert.equal(insertAt('a'.repeat(199970), 5, 5, locations), undefined);
});
