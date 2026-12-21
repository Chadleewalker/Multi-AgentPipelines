// Frozen acceptance test: runner/comments.js, which finds the comment lines a branch removed
// (DESIGN.md 4.11 and 3.5, change-log row `comments-removed`). Written before implementation,
// from the spec alone. Plain Node and git, Docker-free.
//
// Each case is one small pair of commits in its own bare repository (lib/fixture.js) and one
// literal expected answer, so a failure names the rule it belongs to.
'use strict';
const fs = require('fs');
const path = require('path');
const fx = require('./lib/fixture');

const { check, show, deepEqual, pair, L, call, expectResult, found, NONE } = fx;

check('C1 runner/comments.js loads and exports a function named removedComments',
  typeof fx.removedComments() === 'function', fx.loadError());

{
  // Requiring the module runs nothing: in a child process with an empty PATH (so no git could
  // start) and an empty working folder, it loads, prints nothing and leaves nothing behind.
  const { spawnSync } = require('child_process');
  const where = path.join(fx.tmp, 'load-only');
  fs.mkdirSync(where);
  const env = { PATH: '', Path: '', HOME: where, USERPROFILE: where, SystemRoot: process.env.SystemRoot || '' };
  const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(fx.ROOT, 'runner', 'comments.js'))})`], { cwd: where, env, encoding: 'utf8' });
  check('C1 requiring the module runs nothing: no output, exit 0, nothing written',
    r.status === 0 && r.stdout === '' && r.stderr === '' && fs.readdirSync(where).length === 0,
    `status ${r.status} stdout ${show(r.stdout)} stderr ${show(String(r.stderr).slice(0, 200))} left ${show(fs.readdirSync(where))}`);
}

// ---- C2: what a comment line is, and what removed means ------------------------------------
expectResult('C2 slash style: lines starting //, /* or * are comment lines; a trailing comment after code is not',
  pair({ 'src/a.js': L(
    '// keep me',
    '// remove me',
    'const x = 1; // a trailing comment is code',
    '/* block start gone */',
    ' * star line gone',
    '   // moved and re-indented',
    'code();',
  ) }, { 'src/a.js': L(
    '// moved and re-indented',
    'other();',
    '// keep me',
  ) }),
  found(3, [{ path: 'src/a.js', lines: ['// remove me', '/* block start gone */', '* star line gone'] }]));

expectResult('C2 hash style: lines starting # are comment lines; a first line starting #! is not, a later one is',
  pair({ 'tools/b.sh': L(
    '#!/bin/sh',
    '# gone',
    '#!not the first line, gone',
    'echo hi  # a trailing comment is code',
    '# stays',
  ) }, { 'tools/b.sh': L(
    '#!/bin/bash',
    '# stays',
    'echo bye',
  ) }),
  found(2, [{ path: 'tools/b.sh', lines: ['# gone', '#!not the first line, gone'] }]));

expectResult('C2 each style reads only its own marker: # in a .c file and // in a .py file are not comment lines',
  pair({
    'x.c': L('#include <gone.h>', '// real one gone', 'int a;'),
    'y.py': L('// not a comment here', '# real one gone', 'a = 1'),
    'z.yml': L('key: "#value"', 'other: 1'),
  }, {
    'x.c': L('int b;'),
    'y.py': L('b = 2'),
    'z.yml': L('other: 2'),
  }),
  found(2, [{ path: 'x.c', lines: ['// real one gone'] }, { path: 'y.py', lines: ['# real one gone'] }]));

expectResult('C2 a comment line with no letter and no digit is never reported',
  pair({ 'a.js': L('// ----', '/**', ' */', '//', '// v2 has a digit', 'x();'), 'b.sh': L('echo', '#', '# ===', '# word') },
    { 'a.js': L('y();'), 'b.sh': L('echo 1') }),
  found(2, [{ path: 'a.js', lines: ['// v2 has a digit'] }, { path: 'b.sh', lines: ['# word'] }]));

expectResult('C2 a letter in any script counts as a letter',
  pair({ 'a.js': L('// 説明', 'x();') }, { 'a.js': L('y();') }),
  found(1, [{ path: 'a.js', lines: ['// 説明'] }]));

expectResult('C2 spaces, tabs and a trailing carriage return do not make a line a different line',
  pair({ 'a.js': '//   two   spaces\tand a tab\n\t\t// indented with tabs\r\n// plain\nx();\n' },
    { 'a.js': '\t// two spaces and a tab\r\n// indented with tabs\n   //   plain   \ny();\n' }),
  NONE);

expectResult('C2 a reworded or shortened comment is removed, and is reported as its text: trimmed, inner whitespace single',
  pair({ 'a.js': L('  //  The   long\texplanation of why  ', '// Reworded one', 'x();') },
    { 'a.js': L('// The long', '// Reworded 1', 'x();') }),
  found(2, [{ path: 'a.js', lines: ['// The long explanation of why', '// Reworded one'] }]));

expectResult('C2 a comment line counts as kept when a line with its text stands anywhere in the final file',
  pair({ 'a.js': L('* 2', 'x();') }, { 'a.js': L('y();', '  * 2') }),
  NONE);

expectResult('C2 two identical comment lines: one surviving keeps both; none surviving reports both',
  pair({ 'one.js': L('// twin', 'a();', '// twin'), 'two.js': L('// pair', 'a();', '// pair') },
    { 'one.js': L('// twin', 'b();'), 'two.js': L('b();') }),
  found(2, [{ path: 'two.js', lines: ['// pair', '// pair'] }]));

expectResult('C2 only the space and the tab are whitespace: a no-break space, a form feed and a mid-line carriage return are part of the text',
  pair({ 'a.js': '// no\u00a0break\n\f// after a form feed\n// mid\rline\n// two returns\r\r\nx();\n' },
    { 'a.js': '// no break\n// after a form feed\n// mid line\n// two returns\ny();\n' }),
  found(3, [{ path: 'a.js', lines: ['// no\u00a0break', '// mid\rline', '// two returns\r'] }]));

expectResult('C2 a digit alone is enough, and so is a number character of another script',
  pair({ 'a.js': L('// 42', '// \u0663', '// \u00bd', '// --', 'x();') }, { 'a.js': L('y();') }),
  found(3, [{ path: 'a.js', lines: ['// 42', '// \u0663', '// \u00bd'] }]));

expectResult('C2 the first line rule looks at the line itself: after whitespace, #! is a comment line; a leading byte-order mark is not part of the line',
  pair({ 'a.sh': L('  #!indented first line', 'echo'), 'b.sh': '\ufeff#!/bin/sh\n# gone after a mark\necho\n', 'c.js': '\ufeff// first line after a mark\nx();\n' },
    { 'a.sh': L('echo 1'), 'b.sh': L('echo 1'), 'c.js': L('y();') }),
  found(3, [{ path: 'a.sh', lines: ['#!indented first line'] }, { path: 'b.sh', lines: ['# gone after a mark'] }, { path: 'c.js', lines: ['// first line after a mark'] }]));

expectResult('C2 kept means kept by ANY line of the final file: a later #! comment line that survives only as the first line is kept',
  pair({ 'a.sh': L('echo', '#!/usr/bin/env node') }, { 'a.sh': L('#!/usr/bin/env node', 'echo 1') }),
  NONE);

expectResult('C2 kept means kept in the SAME file: the text standing in another changed file does not count',
  pair({ 'a.js': L('// shared words', 'x();'), 'b.js': L('x();') }, { 'a.js': L('y();'), 'b.js': L('// shared words', 'y();') }),
  found(1, [{ path: 'a.js', lines: ['// shared words'] }]));

expectResult('C2 the rules read lines, not languages: inner block lines without a star are not comment lines, a # line inside a string is',
  pair({ 'a.js': L('/* opens with words', '   plain prose inside the block', '   ends here */', 'x();'), 'b.py': L('s = """', '# inside a string', '"""') },
    { 'a.js': L('y();'), 'b.py': L('s = ""') }),
  found(2, [{ path: 'a.js', lines: ['/* opens with words'] }, { path: 'b.py', lines: ['# inside a string'] }]));

expectResult('C2 a last line with no line feed, an emptied file and bytes that are not UTF-8 are all read',
  pair({ 'a.js': 'x();\n// last line, no line feed', 'b.js': L('// file emptied', 'x();'), 'c.js': Buffer.concat([Buffer.from('// caf'), Buffer.from([0xe9]), Buffer.from('\nx();\n')]) },
    { 'a.js': 'y();', 'b.js': '', 'c.js': L('y();') }),
  found(3, [{ path: 'a.js', lines: ['// last line, no line feed'] }, { path: 'b.js', lines: ['// file emptied'] }, { path: 'c.js', lines: ['// caf\ufffd'] }]));

// ---- C3: which files are examined ----------------------------------------------------------
const SLASH = ['js', 'cjs', 'mjs', 'jsx', 'ts', 'tsx', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'java', 'go', 'rs', 'swift', 'kt'];
const HASH = ['sh', 'bash', 'py', 'rb', 'pl', 'yml', 'yaml', 'toml', 'ps1', 'psm1'];
{
  const fork = {};
  const tip = {};
  const want = [];
  for (const e of SLASH) { fork[`e/f.${e}`] = L(`// gone from ${e}`, 'code'); tip[`e/f.${e}`] = L('code2'); }
  for (const e of HASH) { fork[`e/f.${e}`] = L('code', `# gone from ${e}`); tip[`e/f.${e}`] = L('code2'); }
  fork.Dockerfile = L('FROM a', '# gone from Dockerfile'); tip.Dockerfile = L('FROM b');
  fork['sub/Makefile'] = L('# gone from Makefile', 'all:'); tip['sub/Makefile'] = L('all: x');
  for (const p of Object.keys(fork).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    const e = path.basename(p).includes('.') ? p.split('.').pop() : path.basename(p);
    want.push({ path: p, lines: [`${SLASH.includes(e) ? '//' : '#'} gone from ${e}`] });
  }
  expectResult('C3 every listed ending and both base names are examined, each in its own style',
    pair(fork, tip), found(29, want));
}

expectResult('C3 other names are not examined: another letter case, another ending, a longer or differently cased base name',
  pair({
    'x.JS': L('// gone', 'a'), 'x.md': L('# gone', 'a'), 'x.txt': L('# gone', '// gone'), 'x.json': L('// gone'),
    'Dockerfile.dev': L('# gone', 'a'), 'makefile': L('# gone', 'a'), 'js': L('// gone', 'a'), 'sub/x.Py': L('# gone'),
    'real.js': L('// the control, gone', 'a'),
  }, {
    'x.JS': L('b'), 'x.md': L('b'), 'x.txt': L('b'), 'x.json': L('{}'),
    'Dockerfile.dev': L('b'), 'makefile': L('b'), 'js': L('b'), 'sub/x.Py': L('b'),
    'real.js': L('b'),
  }),
  found(1, [{ path: 'real.js', lines: ['// the control, gone'] }]));

expectResult('C3 an added file, a deleted file and a renamed file are not examined, with or without an edit',
  pair({
    'deleted.js': L('// gone with its file', 'a'),
    'old-name.js': L('// renamed unchanged', 'a', 'b', 'c'),
    'old-edit.js': L('// renamed and edited', 'a', 'b', 'c', 'd', 'e'),
    'real.js': L('// the control, gone', 'a'),
  }, {
    'added.js': L('// new', 'a'),
    'new-name.js': L('// renamed unchanged', 'a', 'b', 'c'),
    'new-edit.js': L('a', 'b', 'c', 'd', 'e'),
    'real.js': L('b'),
  }),
  found(1, [{ path: 'real.js', lines: ['// the control, gone'] }]));

expectResult('C3 a file is not examined when either version holds a NUL byte, or when it is a symbolic link',
  pair({
    'nul-before.js': Buffer.from('// gone\n\0\n'), 'nul-after.js': L('// gone', 'a'),
    'link.js': { link: '// target-one' }, 'real.js': L('// the control, gone', 'a'),
  }, {
    'nul-before.js': L('a'), 'nul-after.js': Buffer.from('a\0\n'),
    'link.js': { link: 'target-two' }, 'real.js': L('b'),
  }),
  found(1, [{ path: 'real.js', lines: ['// the control, gone'] }]));

expectResult('C3 a change that removes no comment line answers a count of 0 and no files',
  pair({ 'a.js': L('// stays', 'x();'), 'same.js': L('// untouched') }, { 'a.js': L('// stays', 'y();', '// added'), 'same.js': L('// untouched') }),
  NONE);

expectResult('C3 an executable file is examined; a submodule entry and a path that changes between file and link are not; a name that is only the ending is examined',
  pair({
    'run.sh': { exec: L('#!/bin/sh', '# gone from an executable', 'echo') },
    'vendor.js': { gitlink: '1'.repeat(40) },
    'was-file.js': L('// gone, became a link', 'x'), 'was-link.js': { link: '// was a link' },
    '.yml': L('# gone from a dot-only name', 'a: 1'),
  }, {
    'run.sh': { exec: L('#!/bin/sh', 'echo 1') },
    'vendor.js': { gitlink: '2'.repeat(40) },
    'was-file.js': { link: 'elsewhere' }, 'was-link.js': L('now a file'),
    '.yml': L('a: 2'),
  }),
  found(2, [{ path: '.yml', lines: ['# gone from a dot-only name'] }, { path: 'run.sh', lines: ['# gone from an executable'] }]));

{
  // About three megabytes in each version: larger than the default output limit of Node's
  // synchronous child process calls.
  const filler = `${'const filler = 1;'.padEnd(99, ' ')}\n`.repeat(30000);
  expectResult('C3 a file of several megabytes is examined like any other',
    pair({ 'big.js': `${filler}// gone from a large file\n` }, { 'big.js': `${filler}tail();\n` }),
    found(1, [{ path: 'big.js', lines: ['// gone from a large file'] }]));
}

// ---- C4: the shape of the answer -----------------------------------------------------------
{
  const names = ['a.js', 'Z/y.js', 'é.js', 'a/z.js', 'dir with space/a b.js', 'B.js', 'a-b.js'];
  const fork = {};
  const tip = {};
  for (const n of names) { fork[n] = L(`// second in ${n}`, 'x', `// first? no, later in ${n}`); tip[n] = L('y'); }
  const order = ['B.js', 'Z/y.js', 'a-b.js', 'a.js', 'a/z.js', 'dir with space/a b.js', 'é.js'];
  expectResult('C4 files come in the byte order of their UTF-8 paths, paths exactly as stored, lines in fork-point order',
    pair(fork, tip),
    found(14, order.map((n) => ({ path: n, lines: [`// second in ${n}`, `// first? no, later in ${n}`] }))));
}

expectResult('C4 a line longer than 200 characters is recorded as its first 200',
  pair({ 'a.js': L(`// ${'x'.repeat(250)}`, '// short') }, { 'a.js': L('y') }),
  found(2, [{ path: 'a.js', lines: [`// ${'x'.repeat(197)}`, '// short'] }]));

{
  const many = (tag, n) => Array.from({ length: n }, (_, i) => `// ${tag} ${i + 1}`);
  expectResult('C4 at most 50 lines are recorded, in order; a file wholly beyond the fiftieth is left out; count is the full number',
    pair({ 'a.js': L(...many('a', 30)), 'b.js': L(...many('b', 25)), 'c.js': L(...many('c', 5)) },
      { 'a.js': L('x'), 'b.js': L('x'), 'c.js': L('x') }),
    found(60, [{ path: 'a.js', lines: many('a', 30) }, { path: 'b.js', lines: many('b', 20) }]));
}

{
  // U+E000 sorts BEFORE U+1F600 by UTF-8 bytes and AFTER it by UTF-16 code units.
  const names = ['\u{1f600}.js', '\ue000.js', 'q"uote.js', 'tab\there.js', 'back\\slash.js'];
  const fork = {};
  const tip = {};
  for (const n of names) { fork[n] = L('// gone', 'x'); tip[n] = L('y'); }
  const order = [...names].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  check('C4 fixture: byte order and code-unit order disagree for these names', order.join() !== [...names].sort().join());
  expectResult('C4 a path with a quote, a tab, a backslash or a character outside the basic plane comes back exactly, in byte order',
    pair(fork, tip), found(5, order.map((n) => ({ path: n, lines: ['// gone'] }))));
}

expectResult('C4 the 200 are characters, not bytes and not code units',
  pair({ 'a.js': L(`// ${'\u{1f600}'.repeat(210)}x`, `// ${'\u8a9e'.repeat(197)}`, 'x();') }, { 'a.js': L('y();') }),
  found(2, [{ path: 'a.js', lines: [`// ${'\u{1f600}'.repeat(197)}`, `// ${'\u8a9e'.repeat(197)}`] }]));

// ---- C5: committed content only, and only the repository at dir ---------------------------
{
  const repo = pair({ 'a.js': L('// gone in the commit', '// gone only in the working tree', '// gone only in the index', 'x();'), 'b.js': L('// untouched', 'x();') },
    { 'a.js': L('// gone only in the working tree', '// gone only in the index', 'y();'), 'b.js': L('// untouched', 'x();') });
  const want = found(1, [{ path: 'a.js', lines: ['// gone in the commit'] }]);
  const clone = path.join(fx.tmp, 'clone-with-edits');
  fx.git(fx.tmp, ['clone', '--quiet', '-c', 'core.autocrlf=true', repo.dir, clone]);
  fs.writeFileSync(path.join(clone, 'a.js'), '// gone only in the working tree\r\nz();\r\n');
  fx.git(clone, ['add', 'a.js']);
  fs.writeFileSync(path.join(clone, 'a.js'), 'z();\r\n');
  fs.mkdirSync(path.join(clone, 'sub'));
  const same = (name, got) => check(name, !got.threw && deepEqual(got.value, want), got.threw ? `threw: ${got.threw}` : `got ${show(got.value)} want ${show(want)}`);
  expectResult('C5 control: the bare repository gives the answer', repo, want);
  same('C5 a staged edit, an unstaged edit and a checkout set to Windows line endings change nothing', call({ dir: clone, forkPoint: repo.fork }));
  same('C5 a folder inside the working tree is that repository', call({ dir: path.join(clone, 'sub'), forkPoint: repo.fork }));
  const other = pair({ 'z.js': L('// other repository', 'x') }, { 'z.js': L('y') });
  process.env.GIT_DIR = other.dir;
  process.env.GIT_WORK_TREE = fx.tmp;
  const inherited = call({ dir: repo.dir, forkPoint: repo.fork });
  delete process.env.GIT_DIR;
  delete process.env.GIT_WORK_TREE;
  same('C5 an inherited GIT_DIR and GIT_WORK_TREE do not redirect it', inherited);
  fx.git(repo.dir, ['update-ref', 'refs/heads/forked-here', repo.fork]);
  fx.git(repo.dir, ['tag', '-a', '-m', 'annotated', 'fork-tag', repo.fork]);
  same('C5 forkPoint may be a branch name', call({ dir: repo.dir, forkPoint: 'forked-here' }));
  same('C5 forkPoint may be an annotated tag', call({ dir: repo.dir, forkPoint: 'fork-tag' }));
  same('C5 forkPoint may be an abbreviated id', call({ dir: repo.dir, forkPoint: repo.fork.slice(0, 12) }));
}

// ---- C6: a comparison that cannot be made --------------------------------------------------
{
  const good = pair({ 'a.js': L('// gone', 'x') }, { 'a.js': L('y') });
  const tree = fx.git(good.dir, ['rev-parse', `${good.tip}^{tree}`]);
  const empty = path.join(fx.tmp, 'not-a-repository');
  fs.mkdirSync(empty);
  const failure = (name, got, reason) => check(name,
    !got.threw && deepEqual(got.value, { ok: false, error: reason }),
    got.threw ? `threw: ${got.threw}` : `got ${show(got.value)} want ${show({ ok: false, error: reason })}`);
  failure('C6 no argument at all: bad-arguments', call(undefined, true), 'bad-arguments');
  failure('C6 null: bad-arguments', call(null), 'bad-arguments');
  failure('C6 an empty object: bad-arguments', call({}), 'bad-arguments');
  failure('C6 forkPoint missing: bad-arguments', call({ dir: good.dir }), 'bad-arguments');
  failure('C6 forkPoint an empty string: bad-arguments', call({ dir: good.dir, forkPoint: '' }), 'bad-arguments');
  failure('C6 dir a number: bad-arguments', call({ dir: 7, forkPoint: good.fork }), 'bad-arguments');
  failure('C6 dir an empty string: bad-arguments', call({ dir: '', forkPoint: good.fork }), 'bad-arguments');
  failure('C6 forkPoint not a string: bad-arguments', call({ dir: good.dir, forkPoint: 40 }), 'bad-arguments');
  failure('C6 forkPoint starting with a dash: unknown-commit', call({ dir: good.dir, forkPoint: '--all' }), 'unknown-commit');
  {
    const unborn = fx.bareRepo();
    const c = fx.git(unborn, ['commit-tree', fx.treeOf(unborn, { 'a.js': L('// x') }), '-m', 'not on any branch']);
    failure('C6 HEAD names no commit: unknown-commit', call({ dir: unborn, forkPoint: c }), 'unknown-commit');
  }
  failure('C6 forkPoint names no object: unknown-commit', call({ dir: good.dir, forkPoint: '0'.repeat(40) }), 'unknown-commit');
  failure('C6 forkPoint names a tree, not a commit: unknown-commit', call({ dir: good.dir, forkPoint: tree }), 'unknown-commit');
  failure('C6 dir is a folder that is not a repository: unknown-commit', call({ dir: empty, forkPoint: good.fork }), 'unknown-commit');
  failure('C6 dir does not exist: unknown-commit', call({ dir: path.join(fx.tmp, 'no-such-folder'), forkPoint: good.fork }), 'unknown-commit');

  // The content of one changed file cannot be read: the whole answer is git-failed, with
  // nothing partial. The fork-point blob of bad.js is deleted from the object store, which
  // leaves both commits and both trees readable.
  const broken = pair({ 'bad.js': L('// gone', 'x'), 'fine.js': L('// gone too', 'x') }, { 'bad.js': L('y'), 'fine.js': L('y') });
  const blob = fx.git(broken.dir, ['rev-parse', `${broken.fork}:bad.js`]);
  const loose = path.join(broken.dir, 'objects', blob.slice(0, 2), blob.slice(2));
  let removed = false;
  try { fs.chmodSync(loose, 0o644); fs.rmSync(loose); removed = !fs.existsSync(loose); } catch { removed = false; }
  check('C6 fixture: the fork-point content of bad.js is gone from the object store', removed);
  failure('C6 a changed file whose content cannot be read: git-failed, and nothing partial', call({ dir: broken.dir, forkPoint: broken.fork }), 'git-failed');
  expectResult('C6 control: the first repository still answers', good, found(1, [{ path: 'a.js', lines: ['// gone'] }]));
}

// ---- C7: the documents ---------------------------------------------------------------------
const readDoc = (p) => { try { return fs.readFileSync(path.join(fx.ROOT, p), 'utf8'); } catch { return ''; } };
check('C7 README.md names runner/comments.js', readDoc('README.md').includes('runner/comments.js'));
check('C7 docs/STATUS.md names removedComments', readDoc(path.join('docs', 'STATUS.md')).includes('removedComments'));

fx.finish();
