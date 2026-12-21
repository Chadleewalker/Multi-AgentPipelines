// Held-back tests for repo-ycr: runner/comments.js under other instances of the rules the
// visible suite shows. Same method: one pair of commits per case in its own bare repository,
// one literal expected answer.
'use strict';
const fs = require('fs');
const path = require('path');
const fx = require('./lib/fixture');

const { check, show, deepEqual, pair, L, call, expectResult, found, NONE } = fx;
const failure = (name, got, reason) => check(name,
  !got.threw && deepEqual(got.value, { ok: false, error: reason }),
  got.threw ? `threw: ${got.threw}` : `got ${show(got.value)} want ${show({ ok: false, error: reason })}`);
const answers = (name, got, want) => check(name, !got.threw && deepEqual(got.value, want),
  got.threw ? `threw: ${got.threw}` : `got ${show(got.value)} want ${show(want)}`);

// ---- 1. a realistic file: several rules at once --------------------------------------------
expectResult('1 a TypeScript file with a licence block, kept, moved, reworded and deleted comments',
  pair({ 'src/deep/mod.d.ts': L(
    '/**',
    ' * Copyright 2026 Example.',
    ' * @param n the count',
    ' */',
    'export function f(n: number) {',
    '  // step 1: validate',
    '  const total = n',
    '    * 2;',
    '  /* inline note */ return total; // trailing',
    '  // step 2: return',
    '}',
    '//',
    '// ==========',
  ) }, { 'src/deep/mod.d.ts': L(
    '/**',
    ' * Copyright 2026 Example.',
    ' */',
    '// step 2: return',
    'export function f(n: number) {',
    '  // step 1: validate the argument',
    '  return n * 2;',
    '}',
  ) }),
  found(4, [{ path: 'src/deep/mod.d.ts', lines: ['* @param n the count', '// step 1: validate', '* 2;', '/* inline note */ return total; // trailing'] }]));

// ---- 2. names -------------------------------------------------------------------------------
{
  const yes = { 'a/b/c/Makefile': '#', 'deep/er/Dockerfile': '#', 'archive.tar.sh': '#', '.bash': '#', 'js.js': '//', 'x.min.mjs': '//', 'k/Main.kt': '//', 'trail .rs': '//', '-rf.go': '//' };
  const no = ['dockerfile', 'Makefile.am', 'GNUmakefile', 'README.MD', 'a.jsx.txt', 'x.yaml.bak', 'x.Ts', 'x.pyc', 'x.shh', 'ts', 'x.js ', 'x.js~'];
  const fork = {};
  const tip = {};
  for (const [n, mk] of Object.entries(yes)) { fork[n] = L(`${mk} gone from ${n}`, 'code'); tip[n] = L('code2'); }
  for (const n of no) { fork[n] = L('// gone slash', '# gone hash', 'code'); tip[n] = L('code2'); }
  const order = Object.keys(yes).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  expectResult('2 names: what ends in a listed ending or is exactly a listed base name, at any depth, and nothing near it',
    pair(fork, tip), found(9, order.map((n) => ({ path: n, lines: [`${yes[n]} gone from ${n}`] }))));
}

// ---- 3. whitespace and what makes a comment line -------------------------------------------
expectResult('3 other space characters are text: ideographic space, em space, vertical tab, zero-width space',
  pair({ 'a.py': '# wide　space\n# em space\n\u000b# after a vertical tab\n​# after a zero-width space\n# plain  one\nx = 1\n' },
    { 'a.py': '# wide space\n# em space\n# after a vertical tab\n# after a zero-width space\n#   plain one\nx = 2\n' }),
  found(2, [{ path: 'a.py', lines: ['# wide　space', '# em space'] }]));

expectResult('3 letters and numbers of several scripts count; symbols, punctuation and emoji alone do not',
  pair({ 'a.rb': L('# Ⅷ', '# ²', '# ५', '# привет', '# مرحبا', '# \u{1f600}', '# _', '# $ % &', '# ——', 'x = 1') },
    { 'a.rb': L('x = 2') }),
  found(5, [{ path: 'a.rb', lines: ['# Ⅷ', '# ²', '# ५', '# привет', '# مرحبا'] }]));

expectResult('3 the #! rule: only the very first line, only when it begins the line',
  pair({
    'a.sh': L('#! /usr/bin/env bash', '#! second line', 'echo'),
    'b.py': L('', '#!/usr/bin/python3', 'x = 1'),
    'c.pl': L('\t#!/usr/bin/perl', 'print;'),
    'd.rb': L('#!ruby', '# stays', 'x'),
    'e.js': L('#!/usr/bin/env node', '// gone', 'x();'),
  }, {
    'a.sh': L('echo 1'), 'b.py': L('x = 2'), 'c.pl': L('print 1;'), 'd.rb': L('# stays', 'y'), 'e.js': L('y();'),
  }),
  found(4, [{ path: 'a.sh', lines: ['#! second line'] }, { path: 'b.py', lines: ['#!/usr/bin/python3'] }, { path: 'c.pl', lines: ['#!/usr/bin/perl'] }, { path: 'e.js', lines: ['// gone'] }]));

expectResult('3 a byte-order mark only counts at the very start of the file; elsewhere it is text',
  pair({ 'a.js': 'x();\n﻿// after a mark on line two\n// real\n', 'b.yml': '﻿', 'c.toml': '﻿# only line' },
    { 'a.js': 'y();\n', 'b.yml': 'a: 1\n', 'c.toml': '' }),
  found(2, [{ path: 'a.js', lines: ['// real'] }, { path: 'c.toml', lines: ['# only line'] }]));

expectResult('3 markers of other languages are not markers: a PowerShell block, a Ruby block, an HTML comment',
  pair({ 'a.ps1': L('<# block opens', 'inside', '#> closes with words', '# real'), 'b.rb': L('=begin', 'words', '=end'), 'c.jsx': L('<!-- html -->', '{/* jsx */}', '-- sql', '; lisp') },
    { 'a.ps1': L('x'), 'b.rb': L('x'), 'c.jsx': L('x') }),
  found(2, [{ path: 'a.ps1', lines: ['#> closes with words', '# real'] }]));

// ---- 4. removed, kept, counted --------------------------------------------------------------
expectResult('4 three identical lines: one survivor keeps all three; no survivor reports all three; a code line with the text keeps it',
  pair({ 'one.c': L('// same', 'a;', '// same', 'b;', '// same'), 'two.c': L('// trio', '// trio', 'a;', '// trio'), 'three.go': L('* count', 'x') },
    { 'one.c': L('c;', '   //   same'), 'two.c': L('b;'), 'three.go': L('total = a', '    * count', 'y') }),
  found(3, [{ path: 'two.c', lines: ['// trio', '// trio', '// trio'] }]));

expectResult('4 a file with Windows line endings throughout, changed to line feeds with one comment dropped',
  pair({ 'a.cs': '// one\r\n// two\r\n  // three\r\nclass A {}\r\n' }, { 'a.cs': '// one\n// three\nclass B {}\n' }),
  found(1, [{ path: 'a.cs', lines: ['// two'] }]));

expectResult('4 carriage returns alone do not end a line',
  pair({ 'a.java': '// first\r// second\rclass A {}\n' }, { 'a.java': '// first\n// second\nclass A {}\n' }),
  found(1, [{ path: 'a.java', lines: ['// first\r// second\rclass A {}'] }]));

expectResult('4 bytes that are not UTF-8 read as the replacement character, in the comment and in what it is compared with',
  pair({ 'a.h': Buffer.concat([Buffer.from('// x'), Buffer.from([0xff, 0xfe]), Buffer.from('y\n// kept '), Buffer.from([0xff]), Buffer.from('\nint a;\n')]) },
    { 'a.h': Buffer.concat([Buffer.from('int b;\n// kept '), Buffer.from([0xfe]), Buffer.from('\n')]) }),
  found(1, [{ path: 'a.h', lines: ['// x��y'] }]));

// ---- 5. the cap and the cut -----------------------------------------------------------------
{
  const many = (tag, n) => Array.from({ length: n }, (_, i) => `# ${tag} ${i + 1}`);
  expectResult('5 forty-nine, then one, then one: the third file has no entry and the count is fifty-one',
    pair({ 'a.py': L(...many('a', 49)), 'b.py': L(...many('b', 1)), 'c.py': L(...many('c', 1)) }, { 'a.py': L('x'), 'b.py': L('x'), 'c.py': L('x') }),
    found(51, [{ path: 'a.py', lines: many('a', 49) }, { path: 'b.py', lines: many('b', 1) }]));
  expectResult('5 one file with a hundred and twenty: its first fifty',
    pair({ 'a.sh': L(...many('s', 120)) }, { 'a.sh': L('x') }),
    found(120, [{ path: 'a.sh', lines: many('s', 50) }]));
  expectResult('5 exactly fifty over two files: all of them',
    pair({ 'a.sh': L(...many('p', 20)), 'b.sh': L(...many('q', 30)) }, { 'a.sh': L('x'), 'b.sh': L('x') }),
    found(50, [{ path: 'a.sh', lines: many('p', 20) }, { path: 'b.sh', lines: many('q', 30) }]));
}
{
  const at200 = `// ${'a'.repeat(197)}`;
  const at201 = `// ${'b'.repeat(198)}`;
  const mixed = `// ${'c'.repeat(196)}\u{1f600}\u{1f601}tail`;
  const shared = `// ${'d'.repeat(220)}`;
  expectResult('5 the cut: 200 kept whole, 201 cut, a character outside the basic plane at the boundary kept whole, and matching done on the full text',
    pair({ 'a.swift': L(at200, at201, mixed, `${shared} ends one way`, 'x') }, { 'a.swift': L(`${shared} ends another way`, 'y') }),
    found(4, [{ path: 'a.swift', lines: [at200, `// ${'b'.repeat(197)}`, `// ${'c'.repeat(196)}\u{1f600}`, `// ${'d'.repeat(197)}`] }]));
}

// ---- 6. paths and order ---------------------------------------------------------------------
{
  // U+FF5E sorts before U+10000 by UTF-8 bytes and after it by UTF-16 code units.
  const names = ['a.js', 'a b.js', 'a/b.js', 'A.js', 'ä.js', '~.js', '～.js', '\u{10000}.js', 'new\nline.js', '\u{1f600}/x.js', 'a.js.js'];
  const fork = {};
  const tip = {};
  for (const n of names) { fork[n] = L('// gone', 'x'); tip[n] = L('y'); }
  const order = [...names].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  expectResult('6 eleven paths, one with a line feed in its name, exact and in byte order',
    pair(fork, tip), found(11, order.map((n) => ({ path: n, lines: ['// gone'] }))));
}

// ---- 7. kinds of entry ----------------------------------------------------------------------
expectResult('7 a file made executable and edited is examined; made executable only, or turned into a submodule or a link, is not',
  pair({
    'edit.sh': L('# gone while becoming executable', 'echo'),
    'mode-only.sh': L('# still here', 'echo'),
    'to-module.py': L('# gone into a submodule', 'x'),
    'exec-to-link.rb': { exec: L('# gone into a link', 'x') },
    'link.sh': { link: '# first target' },
    'nul.kt': Buffer.from('// has a NUL \0 inside\nfun a() {}\n'),
  }, {
    'edit.sh': { exec: L('echo 1') },
    'mode-only.sh': { exec: L('# still here', 'echo') },
    'to-module.py': { gitlink: '3'.repeat(40) },
    'exec-to-link.rb': { link: 'elsewhere' },
    'link.sh': { link: '# second target' },
    'nul.kt': L('fun b() {}'),
  }),
  found(1, [{ path: 'edit.sh', lines: ['# gone while becoming executable'] }]));

{
  const filler = `${'int filler = 1;'.padEnd(127, ' ')}\n`.repeat(80000);   // about ten megabytes
  expectResult('7 a ten-megabyte file is examined',
    pair({ 'huge.c': `// gone from the top of a huge file\n${filler}` }, { 'huge.c': `${filler}int tail;\n` }),
    found(1, [{ path: 'huge.c', lines: ['// gone from the top of a huge file'] }]));
}

// ---- 8. which two commits -------------------------------------------------------------------
{
  const repo = pair({ 'a.js': L('// gone', 'x') }, { 'a.js': L('y') });
  const want = found(1, [{ path: 'a.js', lines: ['// gone'] }]);
  const refsBefore = fx.git(repo.dir, ['for-each-ref']);
  answers('8 forkPoint HEAD~1 is the fork point here', call({ dir: repo.dir, forkPoint: 'HEAD~1' }), want);
  answers('8 forkPoint equal to HEAD: nothing removed', call({ dir: repo.dir, forkPoint: 'HEAD' }), NONE);
  answers('8 extra keys in the argument are ignored', call({ dir: repo.dir, forkPoint: repo.fork, tip: 'nonsense', files: 7 }), want);
  answers('8 a second call gives the same answer', call({ dir: repo.dir, forkPoint: repo.fork }), want);
  check('8 the calls left the repository\'s refs as they were', fx.git(repo.dir, ['for-each-ref']) === refsBefore);

  // A fork point that is not an ancestor of HEAD: the two commits are compared as they are.
  const dir = fx.bareRepo();
  const base = fx.git(dir, ['commit-tree', fx.treeOf(dir, { 'a.js': L('// in the base', 'x') }), '-m', 'base']);
  const left = fx.git(dir, ['commit-tree', fx.treeOf(dir, { 'a.js': L('// in the base', '// only on the left', 'x') }), '-p', base, '-m', 'left']);
  const right = fx.git(dir, ['commit-tree', fx.treeOf(dir, { 'a.js': L('// in the base', 'y') }), '-p', base, '-m', 'right']);
  fx.git(dir, ['update-ref', 'HEAD', right]);
  answers('8 a fork point on another line of history is compared directly with HEAD',
    call({ dir, forkPoint: left }), found(1, [{ path: 'a.js', lines: ['// only on the left'] }]));
}

// ---- 9. failures ----------------------------------------------------------------------------
{
  const good = pair({ 'a.js': L('// gone', 'x') }, { 'a.js': L('y') });
  const blobId = fx.git(good.dir, ['rev-parse', `${good.tip}:a.js`]);
  const aFile = path.join(fx.tmp, 'a-file');
  fs.writeFileSync(aFile, 'not a folder');
  for (const [what, arg] of [['a string', 'x'], ['a number', 3], ['an array', []], ['a function', () => 1], ['true', true]]) {
    failure(`9 the argument is ${what}: bad-arguments`, call(arg), 'bad-arguments');
  }
  failure('9 dir null: bad-arguments', call({ dir: null, forkPoint: good.fork }), 'bad-arguments');
  failure('9 forkPoint an object: bad-arguments', call({ dir: good.dir, forkPoint: { id: good.fork } }), 'bad-arguments');
  failure('9 forkPoint a single space: unknown-commit', call({ dir: good.dir, forkPoint: ' ' }), 'unknown-commit');
  failure('9 forkPoint names a blob: unknown-commit', call({ dir: good.dir, forkPoint: blobId }), 'unknown-commit');
  failure('9 forkPoint an unknown branch name: unknown-commit', call({ dir: good.dir, forkPoint: 'no-such-branch' }), 'unknown-commit');
  failure('9 forkPoint -h: unknown-commit', call({ dir: good.dir, forkPoint: '-h' }), 'unknown-commit');
  failure('9 dir is a file: unknown-commit', call({ dir: aFile, forkPoint: good.fork }), 'unknown-commit');

  const drop = (repo, spec) => {
    const id = fx.git(repo.dir, ['rev-parse', spec]);
    const loose = path.join(repo.dir, 'objects', id.slice(0, 2), id.slice(2));
    try { fs.chmodSync(loose, 0o644); fs.rmSync(loose); } catch { /* reported by the check below */ }
    return !fs.existsSync(loose);
  };
  const tipGone = pair({ 'bad.py': L('# gone', 'x'), 'fine.py': L('# gone too', 'x') }, { 'bad.py': L('y'), 'fine.py': L('y') });
  check('9 fixture: the HEAD content of bad.py is gone from the object store', drop(tipGone, `${tipGone.tip}:bad.py`));
  failure('9 the HEAD version of a changed file cannot be read: git-failed', call({ dir: tipGone.dir, forkPoint: tipGone.fork }), 'git-failed');

  const nulOther = pair({ 'bad.js': L('// gone', 'x') }, { 'bad.js': Buffer.from('y\0\n') });
  check('9 fixture: the fork-point content of bad.js is gone', drop(nulOther, `${nulOther.fork}:bad.js`));
  failure('9 one version unreadable and the other holding a NUL byte: still git-failed', call({ dir: nulOther.dir, forkPoint: nulOther.fork }), 'git-failed');

  const unexamined = pair({ 'notes.md': L('# heading', 'x'), 'pic.bin': 'one', 'real.js': L('// gone', 'x') }, { 'notes.md': L('y'), 'pic.bin': 'two', 'real.js': L('y') });
  check('9 fixture: the content of two files that are not examined is gone', drop(unexamined, `${unexamined.fork}:notes.md`) && drop(unexamined, `${unexamined.tip}:pic.bin`));
  answers('9 unreadable content of a file that is not examined does not matter',
    call({ dir: unexamined.dir, forkPoint: unexamined.fork }), found(1, [{ path: 'real.js', lines: ['// gone'] }]));
}

fx.finish();
