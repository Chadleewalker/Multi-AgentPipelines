// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Re-runnable checks for runner/comments.js — the comment lines a branch removed (DESIGN.md
// §4.11 and §3.5, change-log row `comments-removed`).
//
// tests/acceptance/repo-ycr/ froze this module's contract and is never run again; this file is
// what keeps it covered. It is deliberately not a copy of that suite: it re-covers the rules a
// reader of the answer depends on, and adds the fixtures a frozen directory structurally could
// not reach.
//
//   S1 the module's shape: the export, built-in modules only, nothing at load time
//   S2 what a comment line is, and what removed means
//   S3 which files are examined
//   S4 the shape of the answer — order, the fiftieth line exactly, the character cut
//   S5 committed content only, and only the repository at `dir`
//   S6 the comparison that cannot be made, and that nothing throws
//   S7 the bounds: a file above the buffer a careless reader would get for free
//
// Three sections carry checks the frozen suite does not have, and each is the kind that goes
// green for the wrong reason:
//
//   * S5 names every environment variable that could aim git at ANOTHER repository, one at a
//     time, and PAIRS each with a control that proves the variable really does redirect a
//     plain git command in this fixture. Without the control, "the answer did not change" is
//     equally true of a variable git ignores, and the check would pass with the deletion
//     removed. The frozen suite reaches two of the six.
//   * S7 reads a file of two megabytes. Node's synchronous child-process calls default to a
//     one-megabyte output limit, and `spawnSync` reports an overrun as `ENOBUFS` with status 0
//     and a TRUNCATED stdout — so a module that forgot its `maxBuffer` does not fail loudly, it
//     answers with a well-formed list of comments the branch never removed.
//   * S4 cuts the recorded sample at exactly the fiftieth line, on a file boundary, which is
//     the one place an off-by-one is invisible to a fixture that cuts mid-file.
//
// Docker-free, network-free and bd-free: every repository is a throwaway BARE one under the OS
// temp directory, built with git plumbing (hash-object, mktree, commit-tree) and never through
// a working tree, so a fixture holds exact bytes — a carriage return, a NUL, a byte that is not
// UTF-8 — and nothing depends on how the machine running this checks files out.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const util = require('util');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const MODULE = path.join(ROOT, 'runner', 'comments.js');
const { removedComments, MAX_RECORDED_LINES, MAX_LINE_CHARACTERS } = require(MODULE);

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unit-comments-')));
const clean = (s) => String(s).split(tmp).join('<tmp>').split(tmp.replace(/\\/g, '/')).join('<tmp>');
const show = (v) => { let s; try { s = JSON.stringify(v); } catch { s = String(v); } return clean(s === undefined ? String(v) : s).slice(0, 400); };
const same = (a, b) => util.isDeepStrictEqual(a, b);

let failed = 0;
function check(name, cond, detail) {
  if (cond) console.log(`ok - ${name}`);
  else { failed = 1; console.log(`FAIL - ${name}${detail === undefined ? '' : ` (${clean(detail).slice(0, 400)})`}`); }
}

// ---- hermetic git: no inherited identity, no user or system config --------------------------
const gitGlobal = path.join(tmp, 'gitconfig');
fs.writeFileSync(gitGlobal, '[init]\n\tdefaultBranch = main\n');
process.env.GIT_CONFIG_GLOBAL = gitGlobal;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_TERMINAL_PROMPT = '0';
// An outer task container exports these; a fixture must not inherit a repository from one.
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete process.env[k];

const IDENT = {
  GIT_AUTHOR_NAME: 'unit', GIT_AUTHOR_EMAIL: 'unit@example.invalid', GIT_AUTHOR_DATE: '2026-02-02T00:00:00Z',
  GIT_COMMITTER_NAME: 'unit', GIT_COMMITTER_EMAIL: 'unit@example.invalid', GIT_COMMITTER_DATE: '2026-02-02T00:00:00Z',
};
function git(dir, args, input) {
  const r = spawnSync('git', args, { cwd: dir, input, env: { ...process.env, ...IDENT }, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`fixture: git ${args.join(' ')} failed: ${String(r.stderr || '').trim()}`);
  return String(r.stdout || '').trim();
}

let seq = 0;
function bareRepo() {
  seq += 1;
  const dir = path.join(tmp, `r${seq}.git`);
  git(tmp, ['init', '--quiet', '--bare', '-b', 'main', dir]);
  return dir;
}
// files: { 'a/b.js': 'text' | Buffer | { link } | { exec } | { gitlink } }. Returns the tree id.
function treeOf(dir, files) {
  const top = new Map();
  for (const [p, v] of Object.entries(files)) {
    const parts = p.split('/');
    let at = top;
    for (const part of parts.slice(0, -1)) {
      if (!at.has(part)) at.set(part, new Map());
      at = at.get(part);
    }
    at.set(parts[parts.length - 1], v);
  }
  const blob = (content) => git(dir, ['hash-object', '-w', '--stdin'], Buffer.isBuffer(content) ? content : Buffer.from(content));
  const write = (m) => {
    const rows = [];
    for (const [name, v] of m) {
      const object = v && typeof v === 'object' && !Buffer.isBuffer(v) ? v : null;
      if (v instanceof Map) rows.push(`040000 tree ${write(v)}\t${name}`);
      else if (object && object.gitlink) rows.push(`160000 commit ${object.gitlink}\t${name}`);
      else if (object && object.exec !== undefined) rows.push(`100755 blob ${blob(object.exec)}\t${name}`);
      else if (object && object.link !== undefined) rows.push(`120000 blob ${blob(object.link)}\t${name}`);
      else rows.push(`100644 blob ${blob(v)}\t${name}`);
    }
    return git(dir, ['mktree', '-z', '--missing'], Buffer.from(rows.map((r) => `${r}\0`).join('')));
  };
  return write(top);
}
// A fork-point commit and a tip on top of it, HEAD at the tip.
function pair(forkFiles, tipFiles) {
  const dir = bareRepo();
  const fork = git(dir, ['commit-tree', treeOf(dir, forkFiles), '-m', 'fork point']);
  const tip = git(dir, ['commit-tree', treeOf(dir, tipFiles), '-p', fork, '-m', 'tip']);
  git(dir, ['update-ref', 'HEAD', tip]);
  return { dir, fork, tip };
}
const L = (...lines) => `${lines.join('\n')}\n`;

const found = (count, files) => ({ ok: true, count, files });
const NONE = found(0, []);
function answer(repo, forkPoint) {
  try { return { value: removedComments({ dir: repo.dir, forkPoint: forkPoint || repo.fork }) }; } catch (e) { return { threw: (e && e.message) || 'threw' }; }
}
function expect(name, repo, want, forkPoint) {
  const got = answer(repo, forkPoint);
  check(name, !got.threw && same(got.value, want), got.threw ? `threw: ${got.threw}` : `got ${show(got.value)} want ${show(want)}`);
}

(() => {
  try {
    // ---- S1 the module's shape ------------------------------------------------------------
    check('S1 runner/comments.js exports a function named removedComments', typeof removedComments === 'function');
    check('S1 the recorded-sample bounds are exported as the documented numbers',
      MAX_RECORDED_LINES === 50 && MAX_LINE_CHARACTERS === 200, show({ MAX_RECORDED_LINES, MAX_LINE_CHARACTERS }));
    {
      // Built-in modules only. A dependency is unavailable in a task container and in the
      // runner alike, and this check is the only kind that can see one: a require of a repo
      // file would load and work here, and fail the day the module is copied anywhere else.
      const source = fs.readFileSync(MODULE, 'utf8');
      const required = [...source.matchAll(/require\(\s*'([^']+)'/g)].map((m) => m[1]);
      check('S1 it requires node built-in modules only',
        required.length > 0 && required.every((m) => !m.startsWith('.') && !m.startsWith('/')), show(required));
    }
    {
      // Requiring it runs nothing: in a child with an EMPTY path (so no git could start) and an
      // empty working folder, it loads, prints nothing and leaves nothing behind. A module that
      // probed git, read a config or cached a repository at load time fails here and nowhere
      // else, because every later check hands it a working fixture.
      const where = path.join(tmp, 'load-only');
      fs.mkdirSync(where);
      const env = { PATH: '', Path: '', HOME: where, USERPROFILE: where, SystemRoot: process.env.SystemRoot || '' };
      const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(MODULE)})`], { cwd: where, env, encoding: 'utf8' });
      check('S1 requiring it prints nothing, exits 0 and writes nothing',
        r.status === 0 && r.stdout === '' && r.stderr === '' && fs.readdirSync(where).length === 0,
        `status ${r.status} stdout ${show(r.stdout)} stderr ${show(String(r.stderr).slice(0, 200))} left ${show(fs.readdirSync(where))}`);
    }

    // ---- S2 what a comment line is, and what removed means ---------------------------------
    expect('S2 slash style: //, /* and * start a comment line; a comment after code does not',
      pair({ 'a.js': L('// removed', '/* also removed */', ' * and this', 'code(); // not a comment line', 'kept();') },
        { 'a.js': L('kept();', 'code(); // not a comment line') }),
      found(3, [{ path: 'a.js', lines: ['// removed', '/* also removed */', '* and this'] }]));

    expect('S2 hash style: # starts a comment line, and a first line beginning #! does not',
      pair({ 'a.sh': L('#!/bin/sh', '# removed', 'echo hi # not a comment line') }, { 'a.sh': L('#!/bin/sh', 'echo hi # not a comment line') }),
      found(1, [{ path: 'a.sh', lines: ['# removed'] }]));

    // The mark is dropped from the FILE, so the first line begins with whatever was typed after
    // it. c.js is the half that discriminates: with the mark left in place its first line no
    // longer begins with `//`, so a comment goes unreported and nothing else moves.
    expect('S2 the first-line rule reads the line itself: indented, or after a byte-order mark',
      pair({ 'a.sh': L('   #!indented, so a comment line', 'echo'), 'b.sh': '﻿#!/bin/sh\n# after a mark\necho\n', 'c.js': '﻿// first line after a mark\nx();\n' },
        { 'a.sh': L('echo 1'), 'b.sh': L('echo 1'), 'c.js': L('y();') }),
      found(3, [{ path: 'a.sh', lines: ['#!indented, so a comment line'] }, { path: 'b.sh', lines: ['# after a mark'] }, { path: 'c.js', lines: ['// first line after a mark'] }]));

    expect('S2 each style reads only its own marker',
      pair({ 'a.c': L('#include <gone.h>', '// gone', 'int a;'), 'b.py': L('// not a comment here', '# gone', 'a = 1') },
        { 'a.c': L('int b;'), 'b.py': L('b = 2') }),
      found(2, [{ path: 'a.c', lines: ['// gone'] }, { path: 'b.py', lines: ['# gone'] }]));

    expect('S2 a line with no letter and no number is never reported, in either style',
      pair({ 'a.js': L('// ---', '/**', ' */', '//', '// word', 'x();'), 'b.sh': L('#', '# ===', '# 1', 'echo') },
        { 'a.js': L('y();'), 'b.sh': L('echo 1') }),
      found(2, [{ path: 'a.js', lines: ['// word'] }, { path: 'b.sh', lines: ['# 1'] }]));

    expect('S2 a letter or a number of any script counts',
      pair({ 'a.js': L('// 説명', '// ٣', '// ½', '// ...', 'x();') }, { 'a.js': L('y();') }),
      found(3, [{ path: 'a.js', lines: ['// 説명', '// ٣', '// ½'] }]));

    expect('S2 moving and re-indenting a comment is not removing it',
      pair({ 'a.js': '\t// moved\n//   inner   runs\nx();\n' }, { 'a.js': 'y();\n   //    moved   \n// inner runs\n' }),
      NONE);

    expect('S2 only the space and the tab are whitespace: other blanks are part of the text',
      pair({ 'a.js': '// no break\n// mid\rline\n// two returns\r\r\n\f// after a form feed\nx();\n' },
        { 'a.js': '// no break\n// mid line\n// two returns\n// after a form feed\ny();\n' }),
      found(3, [{ path: 'a.js', lines: ['// no break', '// mid\rline', '// two returns\r'] }]));

    expect('S2 a reworded or shortened comment is removed, and reported as its text',
      pair({ 'a.js': L('  //  The   long\texplanation  ', '// Reworded one', 'x();') }, { 'a.js': L('// The long', '// Reworded 1', 'x();') }),
      found(2, [{ path: 'a.js', lines: ['// The long explanation', '// Reworded one'] }]));

    // Kept means a line of the same file's HEAD version carries the same text, comment line or
    // not: the shebang that keeps `#!/usr/bin/env node` is the first line of the file, where
    // this module reads a shebang rather than a comment. The second half is the mirror — the
    // text standing in ANOTHER changed file keeps nothing.
    expect('S2 kept by ANY line of the same file, comment line or not, and by no other file',
      pair({ 'a.sh': L('echo', '#!/usr/bin/env node', '# only in the other file'), 'b.sh': L('echo') },
        { 'a.sh': L('#!/usr/bin/env node', 'echo 1'), 'b.sh': L('# only in the other file', 'echo 1') }),
      found(1, [{ path: 'a.sh', lines: ['# only in the other file'] }]));

    expect('S2 fixture: the line that kept it is not itself a comment line',
      pair({ 'c.sh': L('#!/usr/bin/env node', 'echo') }, { 'c.sh': L('echo 1') }), NONE);

    expect('S2 identical comment lines: one survivor keeps both, no survivor reports both',
      pair({ 'one.js': L('// twin', 'a();', '// twin'), 'two.js': L('// pair', 'a();', '// pair') }, { 'one.js': L('// twin', 'b();'), 'two.js': L('b();') }),
      found(2, [{ path: 'two.js', lines: ['// pair', '// pair'] }]));

    expect('S2 lines, not languages: a block line without a star is not read, a # in a string is',
      pair({ 'a.js': L('/* opens with words', '   prose inside the block', '   ends here */', 'x();'), 'b.py': L('s = """', '# inside a string', '"""') },
        { 'a.js': L('y();'), 'b.py': L('s = ""') }),
      found(2, [{ path: 'a.js', lines: ['/* opens with words'] }, { path: 'b.py', lines: ['# inside a string'] }]));

    expect('S2 a last line with no line feed, an emptied file, and bytes that are not UTF-8',
      pair({ 'a.js': 'x();\n// no line feed here', 'b.js': L('// emptied', 'x();'), 'c.js': Buffer.concat([Buffer.from('// caf'), Buffer.from([0xe9]), Buffer.from('\nx();\n')]) },
        { 'a.js': 'y();', 'b.js': '', 'c.js': L('y();') }),
      found(3, [{ path: 'a.js', lines: ['// no line feed here'] }, { path: 'b.js', lines: ['// emptied'] }, { path: 'c.js', lines: ['// caf�'] }]));

    // ---- S3 which files are examined -------------------------------------------------------
    {
      const SLASH = ['js', 'cjs', 'mjs', 'jsx', 'ts', 'tsx', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'java', 'go', 'rs', 'swift', 'kt'];
      const HASH = ['sh', 'bash', 'py', 'rb', 'pl', 'yml', 'yaml', 'toml', 'ps1', 'psm1'];
      const fork = {};
      const tip = {};
      for (const e of SLASH) { fork[`f.${e}`] = L(`// gone from ${e}`, 'code'); tip[`f.${e}`] = L('code2'); }
      for (const e of HASH) { fork[`f.${e}`] = L('code', `# gone from ${e}`); tip[`f.${e}`] = L('code2'); }
      fork.Dockerfile = L('FROM a', '# gone from Dockerfile'); tip.Dockerfile = L('FROM b');
      fork['sub/Makefile'] = L('# gone from Makefile', 'all:'); tip['sub/Makefile'] = L('all: x');
      const want = Object.keys(fork)
        .sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')))
        .map((p) => {
          const name = p.slice(p.lastIndexOf('/') + 1);
          const e = name.includes('.') ? name.split('.').pop() : name;
          return { path: p, lines: [`${SLASH.includes(e) ? '//' : '#'} gone from ${e}`] };
        });
      check('S3 fixture: every listed ending and both base names are in this pair', want.length === 29, show(want.length));
      expect('S3 every listed ending and both base names are examined, each in its own style', pair(fork, tip), found(29, want));
    }

    expect('S3 another letter case, another ending and a longer base name are not examined',
      pair({
        'x.JS': L('// gone', 'a'), 'x.md': L('# gone', 'a'), 'x.txt': L('# gone', '// gone'), 'x.json': L('// gone', 'a'),
        'Dockerfile.dev': L('# gone', 'a'), 'makefile': L('# gone', 'a'), 'MAKEFILE': L('# gone', 'a'), 'js': L('// gone', 'a'),
        'sub/x.Py': L('# gone', 'a'), 'x.sh.bak': L('# gone', 'a'), 'control.js': L('// the control, gone', 'a'),
      }, {
        'x.JS': L('b'), 'x.md': L('b'), 'x.txt': L('b'), 'x.json': L('b'),
        'Dockerfile.dev': L('b'), 'makefile': L('b'), 'MAKEFILE': L('b'), 'js': L('b'),
        'sub/x.Py': L('b'), 'x.sh.bak': L('b'), 'control.js': L('b'),
      }),
      found(1, [{ path: 'control.js', lines: ['// the control, gone'] }]));

    expect('S3 a base name that is only the ending is examined, at the root and in a folder',
      pair({ '.yml': L('# gone from a dot-only name', 'a: 1'), 'sub/.js': L('// gone from a dot-only name', 'a') },
        { '.yml': L('a: 2'), 'sub/.js': L('b') }),
      found(2, [{ path: '.yml', lines: ['# gone from a dot-only name'] }, { path: 'sub/.js', lines: ['// gone from a dot-only name'] }]));

    expect('S3 an added, a deleted and a renamed file are not examined, edited or not',
      pair({
        'deleted.js': L('// gone with its file', 'a'),
        'old-name.js': L('// renamed, same content', 'a', 'b'),
        'old-edit.js': L('// renamed and edited', 'a', 'b', 'c'),
        'control.js': L('// the control, gone', 'a'),
      }, {
        'added.js': L('// new', 'a'),
        'new-name.js': L('// renamed, same content', 'a', 'b'),
        'new-edit.js': L('a', 'b', 'c', 'd'),
        'control.js': L('b'),
      }),
      found(1, [{ path: 'control.js', lines: ['// the control, gone'] }]));

    expect('S3 a NUL byte on either side, a symbolic link and a submodule entry are not examined',
      pair({
        'nul-before.js': Buffer.from('// gone\n\0\n'), 'nul-after.js': L('// gone', 'a'),
        'link.js': { link: '// target one' }, 'vendor.js': { gitlink: '1'.repeat(40) },
        'control.js': L('// the control, gone', 'a'),
      }, {
        'nul-before.js': L('a'), 'nul-after.js': Buffer.from('a\0\n'),
        'link.js': { link: 'target-two' }, 'vendor.js': { gitlink: '2'.repeat(40) },
        'control.js': L('b'),
      }),
      found(1, [{ path: 'control.js', lines: ['// the control, gone'] }]));

    expect('S3 an executable file is examined; a path changing between file and link is not',
      pair({ 'run.sh': { exec: L('#!/bin/sh', '# gone from an executable', 'echo') }, 'was-file.js': L('// gone, became a link', 'x'), 'was-link.js': { link: '// was a link' } },
        { 'run.sh': { exec: L('#!/bin/sh', 'echo 1') }, 'was-file.js': { link: 'elsewhere' }, 'was-link.js': L('now a file') }),
      found(1, [{ path: 'run.sh', lines: ['# gone from an executable'] }]));

    expect('S3 a file whose mode changed but whose content did not has removed nothing',
      (() => {
        const dir = bareRepo();
        const text = L('#!/bin/sh', '# still here', 'echo');
        const fork = git(dir, ['commit-tree', treeOf(dir, { 'run.sh': text, 'other.js': L('// gone', 'a') }), '-m', 'fork point']);
        const tip = git(dir, ['commit-tree', treeOf(dir, { 'run.sh': { exec: text }, 'other.js': L('b') }), '-p', fork, '-m', 'tip']);
        git(dir, ['update-ref', 'HEAD', tip]);
        return { dir, fork, tip };
      })(),
      found(1, [{ path: 'other.js', lines: ['// gone'] }]));

    expect('S3 a change that removes no comment line answers a count of 0 and no files',
      pair({ 'a.js': L('// stays', 'x();'), 'same.js': L('// untouched') }, { 'a.js': L('// stays', 'y();', '// added'), 'same.js': L('// untouched') }),
      NONE);

    // ---- S4 the shape of the answer ---------------------------------------------------------
    {
      // U+E000 sorts BEFORE U+1F600 by UTF-8 bytes and AFTER it by UTF-16 code units, which is
      // the only pair of names that separates the required order from JavaScript's default one.
      const names = ['\u{1f600}.js', '.js', 'a-b.js', 'a/z.js', 'a.js', 'B.js', 'q"uote.js', 'tab\there.js', 'back\\slash.js', 'dir with space/a b.js'];
      const fork = {};
      const tip = {};
      // The marker is the name's POSITION, not the name: a path carrying a tab would have that
      // tab collapsed to a space on its way through a comment line's text, and the expectation
      // would then be testing this fixture's arithmetic rather than the order of the answer.
      names.forEach((n, i) => { fork[n] = L(`// second, file ${i}`, 'x', `// later, file ${i}`); tip[n] = L('y'); });
      const order = [...names].sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
      check('S4 fixture: byte order and code-unit order disagree for these names', order.join() !== [...names].sort().join(), show(order));
      expect('S4 files come in the byte order of their paths, which arrive exactly as stored',
        pair(fork, tip), found(20, order.map((n) => {
          const i = names.indexOf(n);
          return { path: n, lines: [`// second, file ${i}`, `// later, file ${i}`] };
        })));
    }

    {
      // The cut lands exactly on a file boundary: the first file holds all fifty recorded
      // lines, so the second has no entry at all and `count` is the only thing that says it had
      // one. An off-by-one here is invisible to a fixture that cuts mid-file.
      const many = (tag, n) => Array.from({ length: n }, (_, i) => `// ${tag} ${i + 1}`);
      expect('S4 the sample stops at the fiftieth line exactly; a file wholly past it has no entry',
        pair({ 'a.js': L(...many('a', 50)), 'b.js': L(...many('b', 1)) }, { 'a.js': L('x'), 'b.js': L('x') }),
        found(51, [{ path: 'a.js', lines: many('a', 50) }]));
      expect('S4 a file straddling the fiftieth line keeps its first lines and loses the rest',
        pair({ 'a.js': L(...many('a', 49)), 'b.js': L(...many('b', 4)) }, { 'a.js': L('x'), 'b.js': L('x') }),
        found(53, [{ path: 'a.js', lines: many('a', 49) }, { path: 'b.js', lines: many('b', 1) }]));
    }

    expect('S4 a line is cut to its first 200 characters, counted in code points',
      pair({ 'a.js': L(`// ${'x'.repeat(250)}`, `// ${'\u{1f600}'.repeat(210)}tail`, `// ${'語'.repeat(197)}`, '// short', 'x();') }, { 'a.js': L('y();') }),
      found(4, [{ path: 'a.js', lines: [`// ${'x'.repeat(197)}`, `// ${'\u{1f600}'.repeat(197)}`, `// ${'語'.repeat(197)}`, '// short'] }]));

    {
      const got = answer(pair({ 'a.js': L('// gone', 'x') }, { 'a.js': L('y') }));
      const keys = got.value ? Object.keys(got.value).sort() : [];
      check('S4 a made comparison carries exactly ok, count and files', same(keys, ['count', 'files', 'ok']), show(keys));
      const rowKeys = got.value && got.value.files[0] ? Object.keys(got.value.files[0]).sort() : [];
      check('S4 a file entry carries exactly path and lines', same(rowKeys, ['lines', 'path']), show(rowKeys));
    }

    // ---- S5 committed content only, and only the repository at `dir` ------------------------
    {
      const repo = pair({ 'a.js': L('// gone in the commit', '// gone in the working tree', '// gone in the index', 'x();'), 'b.js': L('// untouched', 'x();') },
        { 'a.js': L('// gone in the working tree', '// gone in the index', 'y();'), 'b.js': L('// untouched', 'x();') });
      const want = found(1, [{ path: 'a.js', lines: ['// gone in the commit'] }]);
      expect('S5 control: the bare repository answers', repo, want);

      const clone = path.join(tmp, 'clone-with-edits');
      git(tmp, ['clone', '--quiet', '-c', 'core.autocrlf=true', repo.dir, clone]);
      fs.writeFileSync(path.join(clone, 'a.js'), '// gone in the working tree\r\nz();\r\n');
      git(clone, ['add', 'a.js']);
      fs.writeFileSync(path.join(clone, 'a.js'), 'z();\r\n');
      fs.writeFileSync(path.join(clone, 'untracked.js'), '// gone in the index\n// gone in the commit\n');
      fs.mkdirSync(path.join(clone, 'sub'));
      const asRepo = (name, dir, forkPoint) => {
        let got;
        try { got = { value: removedComments({ dir, forkPoint: forkPoint || repo.fork }) }; } catch (e) { got = { threw: (e && e.message) || 'threw' }; }
        check(name, !got.threw && same(got.value, want), got.threw ? `threw: ${got.threw}` : `got ${show(got.value)} want ${show(want)}`);
      };
      asRepo('S5 a staged edit, an unstaged edit, an untracked file and CRLF checkout change nothing', clone);
      asRepo('S5 a folder inside the working tree is that repository', path.join(clone, 'sub'));
      // The staged content is the ONLY place the removed line still stands, so an implementation
      // that read the index would answer with no removed lines at all.
      check('S5 fixture: the staged version of a.js is the one holding the line reported as removed',
        git(clone, ['show', ':a.js']).includes('// gone in the working tree'));

      git(repo.dir, ['update-ref', 'refs/heads/forked-here', repo.fork]);
      git(repo.dir, ['tag', '-a', '-m', 'annotated', 'fork-tag', repo.fork]);
      git(repo.dir, ['tag', 'light-tag', repo.fork]);
      asRepo('S5 forkPoint may be a branch name', repo.dir, 'forked-here');
      asRepo('S5 forkPoint may be an annotated tag', repo.dir, 'fork-tag');
      asRepo('S5 forkPoint may be a lightweight tag', repo.dir, 'light-tag');
      asRepo('S5 forkPoint may be an abbreviated id', repo.dir, repo.fork.slice(0, 10));
      asRepo('S5 forkPoint may be a relative name', repo.dir, 'HEAD~1');

      // Every variable that could aim git at ANOTHER repository, one at a time. Each is paired
      // with a control proving the variable really does redirect a plain git command here —
      // without that, "the answer did not change" is equally true of a variable git ignores.
      const other = pair({ 'z.js': L('// the other repository', 'x') }, { 'z.js': L('y') });
      const objects = path.join(other.dir, 'objects');
      const redirects = [
        ['GIT_DIR', other.dir],
        ['GIT_WORK_TREE', tmp],
        ['GIT_COMMON_DIR', path.join(other.dir)],
        ['GIT_INDEX_FILE', path.join(other.dir, 'index')],
        ['GIT_OBJECT_DIRECTORY', objects],
        ['GIT_ALTERNATE_OBJECT_DIRECTORIES', objects],
      ];
      for (const [name, value] of redirects) {
        process.env[name] = value;
        let got;
        try { got = { value: removedComments({ dir: repo.dir, forkPoint: repo.fork }) }; } catch (e) { got = { threw: (e && e.message) || 'threw' }; }
        // The control command has to be one the variable can actually move: `rev-parse HEAD`
        // reads a ref and never opens the object store, so it answers correctly even with the
        // objects pointed elsewhere, and a control built on it would pass for no reason.
        const probe = name === 'GIT_OBJECT_DIRECTORY' ? ['cat-file', '-t', repo.fork] : ['rev-parse', 'HEAD'];
        const plain = spawnSync('git', probe, { cwd: repo.dir, env: { ...process.env }, encoding: 'utf8' });
        delete process.env[name];
        check(`S5 an inherited ${name} does not redirect it`,
          !got.threw && same(got.value, want), got.threw ? `threw: ${got.threw}` : `got ${show(got.value)} want ${show(want)}`);
        if (name === 'GIT_DIR' || name === 'GIT_OBJECT_DIRECTORY') {
          // The two that demonstrably move a plain command in this fixture: GIT_DIR answers the
          // other repository's tip, GIT_OBJECT_DIRECTORY cannot find this one's commit at all.
          const moved = name === 'GIT_DIR'
            ? String(plain.stdout || '').trim() === other.tip
            : plain.status !== 0;
          check(`S5 control: ${name} really does redirect a plain git command in this fixture`, moved,
            `status ${plain.status} stdout ${show(String(plain.stdout || '').trim())}`);
        }
      }
      // And all six at once, which is the state a container or a verifier worktree hands down.
      for (const [name, value] of redirects) process.env[name] = value;
      asRepo('S5 all six inherited at once do not redirect it', repo.dir);
      for (const [name] of redirects) delete process.env[name];

      // Ancestry is not consulted: the answer is a comparison of two commits, whichever way
      // round they stand. A fork point that is not an ancestor of HEAD still compares — and
      // b.js, which stands only at HEAD, is an addition and so is not examined.
      const unrelated = git(repo.dir, ['commit-tree', treeOf(repo.dir, { 'a.js': L('// only on the orphan', 'x();') }), '-m', 'orphan']);
      expect('S5 a fork point outside HEAD\'s history is still compared',
        repo, found(1, [{ path: 'a.js', lines: ['// only on the orphan'] }]), unrelated);
      expect('S5 the same commit on both sides has removed nothing', repo, NONE, repo.tip);
    }

    // ---- S6 the comparison that cannot be made ----------------------------------------------
    {
      const good = pair({ 'a.js': L('// gone', 'x') }, { 'a.js': L('y') });
      const refuses = (name, arg, reason, none) => {
        let got;
        try { got = { value: none ? removedComments() : removedComments(arg) }; } catch (e) { got = { threw: (e && e.message) || 'threw' }; }
        check(name, !got.threw && same(got.value, { ok: false, error: reason }),
          got.threw ? `threw: ${got.threw}` : `got ${show(got.value)}`);
      };
      refuses('S6 no argument at all: bad-arguments', undefined, 'bad-arguments', true);
      refuses('S6 null: bad-arguments', null, 'bad-arguments');
      refuses('S6 a string: bad-arguments', 'dir', 'bad-arguments');
      refuses('S6 a number: bad-arguments', 7, 'bad-arguments');
      refuses('S6 true: bad-arguments', true, 'bad-arguments');
      refuses('S6 a function: bad-arguments', () => {}, 'bad-arguments');
      refuses('S6 an empty object: bad-arguments', {}, 'bad-arguments');
      refuses('S6 an array: bad-arguments', [], 'bad-arguments');
      refuses('S6 forkPoint missing: bad-arguments', { dir: good.dir }, 'bad-arguments');
      refuses('S6 dir missing: bad-arguments', { forkPoint: good.fork }, 'bad-arguments');
      refuses('S6 dir an empty string: bad-arguments', { dir: '', forkPoint: good.fork }, 'bad-arguments');
      refuses('S6 forkPoint an empty string: bad-arguments', { dir: good.dir, forkPoint: '' }, 'bad-arguments');
      refuses('S6 dir not a string: bad-arguments', { dir: 7, forkPoint: good.fork }, 'bad-arguments');
      refuses('S6 forkPoint not a string: bad-arguments', { dir: good.dir, forkPoint: ['x'] }, 'bad-arguments');
      // A dash is refused before git sees it. On this git the two checks below would pass
      // either way — `--all^{commit}` is rejected by the argument parser as well — so what they
      // pin is the ANSWER rather than the guard: the word is `unknown-commit` whatever a future
      // git decides a dash-leading revision means.
      refuses('S6 forkPoint beginning with a dash: unknown-commit', { dir: good.dir, forkPoint: '--all' }, 'unknown-commit');
      refuses('S6 forkPoint is -1: unknown-commit', { dir: good.dir, forkPoint: '-1' }, 'unknown-commit');
      refuses('S6 forkPoint names no object: unknown-commit', { dir: good.dir, forkPoint: '0'.repeat(40) }, 'unknown-commit');
      refuses('S6 forkPoint is not a commit id at all: unknown-commit', { dir: good.dir, forkPoint: 'no-such-ref' }, 'unknown-commit');
      refuses('S6 forkPoint names a tree, not a commit: unknown-commit',
        { dir: good.dir, forkPoint: git(good.dir, ['rev-parse', `${good.tip}^{tree}`]) }, 'unknown-commit');
      refuses('S6 forkPoint names a blob, not a commit: unknown-commit',
        { dir: good.dir, forkPoint: git(good.dir, ['rev-parse', `${good.fork}:a.js`]) }, 'unknown-commit');
      {
        const unborn = bareRepo();
        const c = git(unborn, ['commit-tree', treeOf(unborn, { 'a.js': L('// x') }), '-m', 'on no branch']);
        refuses('S6 HEAD names no commit: unknown-commit', { dir: unborn, forkPoint: c }, 'unknown-commit');
      }
      {
        const empty = path.join(tmp, 'not-a-repository');
        fs.mkdirSync(empty);
        refuses('S6 dir holds no repository: unknown-commit', { dir: empty, forkPoint: good.fork }, 'unknown-commit');
        refuses('S6 dir does not exist: unknown-commit', { dir: path.join(tmp, 'no-such-folder'), forkPoint: good.fork }, 'unknown-commit');
        const file = path.join(tmp, 'a-file');
        fs.writeFileSync(file, 'not a folder\n');
        refuses('S6 dir is a file: unknown-commit', { dir: file, forkPoint: good.fork }, 'unknown-commit');
      }
      {
        // The content of one changed file cannot be read. Both commits and both trees stay
        // readable, so the failure is reached deep in the walk, after another file has already
        // been examined — which is where a partial answer would come from.
        const broken = pair({ 'aaa.js': L('// read fine', 'x'), 'zzz.js': L('// unreadable', 'x') }, { 'aaa.js': L('y'), 'zzz.js': L('y') });
        const blob = git(broken.dir, ['rev-parse', `${broken.fork}:zzz.js`]);
        const loose = path.join(broken.dir, 'objects', blob.slice(0, 2), blob.slice(2));
        let removed = false;
        try { fs.chmodSync(loose, 0o644); fs.rmSync(loose); removed = !fs.existsSync(loose); } catch { removed = false; }
        check('S6 fixture: one fork-point blob is gone from the object store', removed);
        refuses('S6 a changed file whose content cannot be read: git-failed, nothing partial',
          { dir: broken.dir, forkPoint: broken.fork }, 'git-failed');
      }
      {
        // An object whose bytes are corrupt rather than missing: git refuses it at read time.
        const bad = pair({ 'a.js': L('// gone', 'x') }, { 'a.js': L('y') });
        const blob = git(bad.dir, ['rev-parse', `${bad.fork}:a.js`]);
        const loose = path.join(bad.dir, 'objects', blob.slice(0, 2), blob.slice(2));
        let spoiled = false;
        try { fs.chmodSync(loose, 0o644); fs.writeFileSync(loose, 'not a git object'); spoiled = true; } catch { spoiled = false; }
        check('S6 fixture: one fork-point blob holds bytes git cannot read', spoiled);
        refuses('S6 a changed file whose content is corrupt: git-failed', { dir: bad.dir, forkPoint: bad.fork }, 'git-failed');
      }
      {
        // Nothing throws, whatever it is handed — including an object whose own property access
        // fails. The answer is one of the three words and never an exception, because a module
        // whose answer is evidence must not be able to end a run that was otherwise finished.
        const hostile = {};
        Object.defineProperty(hostile, 'dir', { get() { throw new Error('hostile getter'); }, enumerable: true });
        let got;
        try { got = { value: removedComments(hostile) }; } catch (e) { got = { threw: (e && e.message) || 'threw' }; }
        check('S6 an argument whose property access throws is answered, not thrown',
          !got.threw && !!got.value && got.value.ok === false
          && ['bad-arguments', 'unknown-commit', 'git-failed'].includes(got.value.error), show(got.threw || got.value));
      }
      expect('S6 control: the first repository still answers', good, found(1, [{ path: 'a.js', lines: ['// gone'] }]));
    }

    // ---- S7 the bounds -----------------------------------------------------------------------
    {
      // Two megabytes each side, which is past the one-megabyte default a `spawnSync` gets for
      // free. An overrun is NOT a hang and NOT an exception: `ENOBUFS` arrives with status 0 and
      // a truncated stdout, so a module that lost its `maxBuffer` answers with a comment list
      // that is well formed, smaller, and about content it never saw.
      const filler = `${'const filler = 1;'.padEnd(99, ' ')}\n`.repeat(20000);
      check('S7 fixture: each version is larger than a default spawnSync buffer', filler.length > 1024 * 1024, show(filler.length));
      expect('S7 a file of two megabytes is examined like any other',
        pair({ 'big.js': `${filler}// gone from a large file\n` }, { 'big.js': `${filler}tail();\n` }),
        found(1, [{ path: 'big.js', lines: ['// gone from a large file'] }]));
      expect('S7 the same pair with the removed line at the FRONT of the large file',
        pair({ 'big.js': `// gone from the front\n${filler}` }, { 'big.js': `tail();\n${filler}` }),
        found(1, [{ path: 'big.js', lines: ['// gone from the front'] }]));
    }
  } catch (e) {
    check('the checker ran without throwing', false, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e));
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ }
  }
  process.exit(failed);
})();
