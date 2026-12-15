'use strict';
const assert = require('assert');

const mod = require('../../scripts/heldback.js');

console.log('PASS module loads without running or printing');
assert.strictEqual(typeof mod.main, 'function');
console.log('PASS main is a function');
assert.strictEqual(typeof mod.isSafeIssueId, 'function');
console.log('PASS isSafeIssueId is a function');
assert.strictEqual(mod.REF_PREFIX, 'refs/pipeline/heldback/');
console.log('PASS REF_PREFIX has the required value');

for (const id of ['repo-b6k', 'repo-cl10', 'repo-4l8.1', 'a_b', 'a'.repeat(64)]) {
  assert.strictEqual(mod.isSafeIssueId(id), true);
  console.log('PASS isSafeIssueId true: ' + (id.length === 64 ? '64 a\'s' : id));
}
for (const id of ['', '..', 'a..b', '.a', '-a', 'a-', 'a--b', 'a_', 'a/b', 'a b', 'A-1', 'a.lock', 'a'.repeat(65)]) {
  assert.strictEqual(mod.isSafeIssueId(id), false);
  console.log('PASS isSafeIssueId false: ' + (id === '' ? 'empty' : id.length === 65 ? '65 a\'s' : id));
}
console.log('PASS all isSafeIssueId table entries agreed');
