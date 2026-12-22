// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Which comment lines a branch removed — DESIGN.md §4.11 (the run record) and §3.5
// (evidence, never a gate), change-log row `comments-removed`.
//
// One question, asked of two commits in one repository: of the comment lines standing at the
// fork point, which have no line of the same file's `HEAD` version carrying the same text.
// The answer is evidence a reviewer reads, never a verdict — the rules here read LINES, not
// languages, and the known misreadings are listed at the bottom of this file. An LLM judge
// that could fail a task on them would void the three-attempt cap (hard rule 5); a count and
// a sample of texts on the run record cannot.
//
// Deterministic scaffolding: no LLM, and no decision that is not a comparison (hard rule 7).
// It is synchronous, it never throws, and requiring it runs nothing.
//
// Everything it reads is COMMITTED content, read with `git cat-file` from the object store:
// never the working tree and never the index. That is not an optimisation. The reference
// host's checkout is CRLF while every container sees LF, so a reader that looked at files on
// disk would answer differently on the two machines for the same pair of commits — and a
// staged or unstaged edit, which no commit records, would move the answer as well. Reading
// blobs is also what makes `dir` free to be a bare repository, a working tree, or a folder
// inside one.
'use strict';
const { spawnSync } = require('child_process');

// The two comment styles, selected by the file's NAME and nothing else — no content sniffing,
// so the choice cannot depend on the very lines being judged.
//
// Matched with `endsWith` on the base name, in exact letter case: `x.JS` is not a JavaScript
// file here and `makefile` is not a Makefile, because guessing that they are means guessing
// about somebody else's repository. A base name that is only the ending (`.yml`) ends with it
// and is examined, which is the behaviour a dotfile of that name should have.
const SLASH_ENDINGS = [
  '.js', '.cjs', '.mjs', '.jsx', '.ts', '.tsx', '.c', '.h', '.cc', '.cpp', '.hpp',
  '.cs', '.java', '.go', '.rs', '.swift', '.kt',
];
const HASH_ENDINGS = ['.sh', '.bash', '.py', '.rb', '.pl', '.yml', '.yaml', '.toml', '.ps1', '.psm1'];
const HASH_BASENAMES = ['Dockerfile', 'Makefile'];

// What a line's text may hold before it counts as saying anything: one letter or number
// character in ANY script (Unicode general categories L and N). A divider of dashes, a bare
// `//` and a `*/` closing a block are comment lines by shape and carry no words, and a
// reviewer reading "the branch removed 40 comment lines" would be reading mostly those.
const HAS_LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;

// Whitespace is the space and the tab, and nothing else. A no-break space, a form feed and a
// carriage return inside a line are part of the text: they are characters somebody typed, and
// a reader comparing two texts that differ by one of them would be told they are the same.
const LEADING_OR_TRAILING_WHITESPACE = /^[ \t]+|[ \t]+$/g;
const WHITESPACE_RUN = /[ \t]+/g;

// How much of the answer is recorded. `count` is always the full number of removed lines; the
// texts are a SAMPLE, bounded so one careless branch cannot push a run record to any size.
// A `count` above the number of recorded lines is how a reader knows lines were left out.
const MAX_RECORDED_LINES = 50;
const MAX_LINE_CHARACTERS = 200;

// What a file may weigh and still be read. The bound exists because the content crosses a
// pipe into this process: `spawnSync` reports an overrun as `error.code === 'ENOBUFS'` with
// `status` 0 and a TRUNCATED stdout (repo-djf.60-note-2), which is the plausible-and-wrong
// shape — a half-read file answers with a well-formed list of comments the branch never
// removed. So the buffer is sized above the documented 16 MB limit and any overrun is read as
// a failure, never as content.
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const BLOB_BUFFER_BYTES = MAX_FILE_BYTES + (1024 * 1024);
// Paths only, one line per changed file. Generous enough for any real tree.
const DIFF_BUFFER_BYTES = 64 * 1024 * 1024;

// The three answers to "the comparison could not be made". Fixed words, deliberately: nothing
// git printed and no path on this host reaches a record a reviewer reads, and a caller cannot
// come to depend on the wording of a git version's error text.
const BAD_ARGUMENTS = 'bad-arguments';
const UNKNOWN_COMMIT = 'unknown-commit';
const GIT_FAILED = 'git-failed';

// A git child's environment, built fresh at call time rather than snapshotted at require time
// (repo-xwx-note-2), with every variable that could name a DIFFERENT repository DELETED.
//
// Deleted, never merely left unset: this process inherits whatever launched it, and the
// pipeline's own containers and verifier worktrees routinely export `GIT_DIR`. An inherited
// one silently aims every command here at another repository, and the answer that comes back
// is complete, well-formed and about the wrong code (repo-1t1-note-2 records the same rule for
// credentials). Config variables are left alone: they cannot move which repository is read.
function gitEnv() {
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
    delete env[name];
  }
  return env;
}

// One git call, run in `dir` so git finds the repository from there in its usual way. Never
// throws: a `dir` that does not exist comes back as `error.code === 'ENOENT'` with a null
// status, which is a result like any other.
function git(dir, args, maxBuffer) {
  try {
    return spawnSync('git', args, { cwd: dir, env: gitEnv(), maxBuffer, windowsHide: true });
  } catch (error) {
    return { error: error || new Error('spawn failed'), status: null };
  }
}

// Did git read `dir` at all, and did it answer with what was asked for? An `error` covers a
// missing folder, a git that could not be started and an output that overran the buffer; a
// non-zero status covers everything git itself refused.
function ran(r) {
  return !!r && !r.error && r.status === 0;
}

// `rev` as a commit id, or null. `^{commit}` is what makes an annotated tag count as the
// commit it points at and a tree id count as nothing, and `--verify` is what makes a value
// resolving to several objects an error rather than a list.
function resolveCommit(dir, rev) {
  const r = git(dir, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], 64 * 1024);
  if (!ran(r)) return null;
  const id = String(r.stdout || '').trim();
  return /^[0-9a-f]{40,64}$/.test(id) ? id : null;
}

// The base name of a git path. Git stores a path with `/` between folders on every host, so
// this must split on `/` and never on the host separator — `path.basename` on Windows would
// also split a backslash, and a backslash is a legal character in a git path (one is in the
// frozen suite).
function baseName(p) {
  const cut = p.lastIndexOf('/');
  return cut < 0 ? p : p.slice(cut + 1);
}

// Which comment style a name selects, or null for a file this module says nothing about.
function styleFor(p) {
  const name = baseName(p);
  if (SLASH_ENDINGS.some((e) => name.endsWith(e))) return 'slash';
  if (HASH_ENDINGS.some((e) => name.endsWith(e))) return 'hash';
  if (HASH_BASENAMES.includes(name)) return 'hash';
  return null;
}

// An ordinary file, executable or not. A symbolic link (120000), a submodule (160000) and the
// absent side of an addition or a deletion (000000) are all excluded by this one comparison,
// which is why nothing downstream needs a special case for any of them.
function isOrdinaryFile(mode) {
  return mode === '100644' || mode === '100755';
}

// The changed paths of `fork..head`, each with the blob on either side.
//
// `--no-renames` is explicit rather than inherited: rename detection would report a rename as
// one record with two paths, and this module counts a rename as a deletion and an addition, so
// a repository whose config turned detection on would quietly change the answer. `-z` is what
// makes a path with a quote, a tab or a backslash in it arrive as its own bytes instead of as
// a quoted string that would have to be unescaped back.
function changedFiles(dir, fork, head) {
  const r = git(dir, ['diff-tree', '-r', '-z', '--no-renames', '--no-commit-id', fork, head], DIFF_BUFFER_BYTES);
  if (!ran(r)) return null;
  const tokens = String(r.stdout || '').split('\0');
  const out = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const meta = tokens[i];
    if (!meta.startsWith(':')) continue;
    const fields = meta.slice(1).split(' ');
    // The path is always the token after the metadata, so consuming it here is also what keeps
    // a path that itself begins with ':' from being read as another record.
    const p = tokens[i + 1];
    i += 1;
    if (typeof p !== 'string' || p === '') continue;
    const [srcMode, dstMode, srcSha, dstSha] = fields;
    if (!isOrdinaryFile(srcMode) || !isOrdinaryFile(dstMode)) continue;
    if (!srcSha || !dstSha || srcSha === dstSha) continue;
    if (!styleFor(p)) continue;
    out.push({ path: p, style: styleFor(p), srcSha, dstSha });
  }
  // The byte order of the paths' UTF-8 encoding, which is the order `files` comes back in and
  // therefore the order the recorded sample is taken in. Sorted here rather than trusting
  // git's own tree order, which sorts a folder as if its name ended in '/'.
  out.sort((a, b) => Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8')));
  return out;
}

// One blob's bytes, or null if they could not be read. Returned as a Buffer because the NUL
// test and the UTF-8 decoding both have to happen on the bytes themselves.
function readBlob(dir, sha) {
  const r = git(dir, ['cat-file', 'blob', sha], BLOB_BUFFER_BYTES);
  if (!ran(r) || !Buffer.isBuffer(r.stdout)) return null;
  return r.stdout;
}

// A file's bytes as text: UTF-8, with any byte sequence that is not valid UTF-8 read as the
// replacement character (which is what Node's own decoder does), and a byte-order mark at the
// very start of the FILE dropped. The mark is dropped before the split so that the first line
// of a file that carries one still begins with whatever was typed after it — which is the
// difference between reading `#!/bin/sh` as a shebang and reading it as a comment.
function decode(buffer) {
  const text = buffer.toString('utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// The lines of a file. Split at each line feed; a last line with no line feed is a line, and a
// trailing line feed does not add an empty one. One carriage return at the end of a line is
// dropped and only one, so a file written with CRLF reads the same as the same file written
// with LF, and a line that genuinely ends in two returns keeps one of them.
function linesOf(text) {
  const parts = text.split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return parts.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

// A line's text: leading and trailing whitespace removed, every run of whitespace inside it
// one space. This is the form every comparison and every recorded line is made of, which is
// what makes a comment that was merely moved or re-indented read as kept rather than removed.
function textOf(line) {
  return line.replace(LEADING_OR_TRAILING_WHITESPACE, '').replace(WHITESPACE_RUN, ' ');
}

// Is this line a comment line?
//
// `first` is true for the first line of the file, where a line that itself begins with `#!` —
// nothing before it, not even a space — is the interpreter it names rather than a comment.
// Only the first line: a `#!` line further down is a comment line like any other, and so is an
// indented one on the first, because neither is a shebang to any shell that ever ran the file.
function isCommentLine(style, line, first) {
  const text = textOf(line);
  if (!HAS_LETTER_OR_NUMBER.test(text)) return false;
  if (style === 'slash') {
    return text.startsWith('//') || text.startsWith('/*') || text.startsWith('*');
  }
  if (!text.startsWith('#')) return false;
  return !(first && line.startsWith('#!'));
}

// A recorded line: its first characters, counted in Unicode code points rather than in bytes
// or in JavaScript's code units, so a line of emoji is cut where a line of Latin letters would
// be and no cut ever lands in the middle of a character.
function clip(text) {
  const characters = Array.from(text);
  return characters.length <= MAX_LINE_CHARACTERS ? text : characters.slice(0, MAX_LINE_CHARACTERS).join('');
}

// The comment lines of this file's fork-point version that no line of its `HEAD` version
// carries the text of — in the order they stand at the fork point, each counted once for each
// time it stands there.
//
// The `HEAD` side is EVERY line, comment line or not: a comment that survived as the first
// line of the file, or as part of something this module does not read as a comment at all, is
// still standing there for a reviewer to find, and reporting it as removed would be false.
// Only the same file counts — the same words appearing in another file are another file's.
function removedLinesOf(style, forkText, headText) {
  const kept = new Set(linesOf(headText).map(textOf));
  const removed = [];
  const forkLines = linesOf(forkText);
  for (let i = 0; i < forkLines.length; i += 1) {
    const line = forkLines[i];
    if (!isCommentLine(style, line, i === 0)) continue;
    const text = textOf(line);
    if (!kept.has(text)) removed.push(text);
  }
  return removed;
}

// Which comment lines the commit at `HEAD` removed, relative to `forkPoint`.
//
//   { ok: true, count, files }  the comparison was made. `count` is every removed comment
//                               line; `files` holds the sample, one entry per file that has
//                               at least one recorded line.
//   { ok: false, error }        it could not be made, said in one of three fixed words.
//
// There is no partial answer. A changed, ordinary file whose name selects a style and whose
// content cannot be read ends the whole thing as `git-failed`: a count that silently omitted
// one file would be a smaller number of exactly the same shape, and a reviewer has no way to
// tell one from the other.
function removedComments(options) {
  try {
    if (!options || typeof options !== 'object') return { ok: false, error: BAD_ARGUMENTS };
    const { dir, forkPoint } = options;
    if (typeof dir !== 'string' || dir === '') return { ok: false, error: BAD_ARGUMENTS };
    if (typeof forkPoint !== 'string' || forkPoint === '') return { ok: false, error: BAD_ARGUMENTS };
    // A value beginning with a dash is refused here rather than handed to git, which would
    // read it as an option: `--all` resolves perfectly well and would compare against
    // something nobody named.
    if (forkPoint.startsWith('-')) return { ok: false, error: UNKNOWN_COMMIT };

    const fork = resolveCommit(dir, forkPoint);
    const head = resolveCommit(dir, 'HEAD');
    if (!fork || !head) return { ok: false, error: UNKNOWN_COMMIT };

    const candidates = changedFiles(dir, fork, head);
    if (!candidates) return { ok: false, error: GIT_FAILED };

    const files = [];
    let count = 0;
    let recorded = 0;
    for (const file of candidates) {
      const before = readBlob(dir, file.srcSha);
      const after = readBlob(dir, file.dstSha);
      if (before === null || after === null) return { ok: false, error: GIT_FAILED };
      // A NUL byte on either side says this is not text, whatever its name promised.
      if (before.includes(0) || after.includes(0)) continue;

      const removed = removedLinesOf(file.style, decode(before), decode(after));
      count += removed.length;
      const lines = [];
      for (const text of removed) {
        if (recorded >= MAX_RECORDED_LINES) break;
        lines.push(clip(text));
        recorded += 1;
      }
      if (lines.length > 0) files.push({ path: file.path, lines });
    }
    return { ok: true, count, files };
  } catch (error) {
    // Nothing above is expected to throw, and a module whose answer is evidence must not be
    // able to end a run that was otherwise finished. An unexpected failure is the same fact as
    // a git command that would not run: the comparison was not made.
    return { ok: false, error: GIT_FAILED };
  }
}

// Known limits, accepted deliberately — the rules read lines, not languages.
//
// Counted as comments though they are not: a slash-style code line whose text begins with `*`
// (a pointer assignment, a continued multiplication), and a `#` line inside a Python string or
// a shell here-document.
//
// Missed though they are comments: a comment following code on the same line, the inner lines
// of a block comment that do not begin with `*`, and PowerShell's block comments.
//
// Read as removed though nothing was: a comment re-wrapped across different line breaks.
//
// Every one of them is a reason this finding is evidence for a reviewer and never a verdict
// (DESIGN.md §3.5). A parser per language would narrow the list and would still be a parser
// per language's worth of code that can be wrong in quieter ways.
module.exports = {
  removedComments,
  MAX_RECORDED_LINES,
  MAX_LINE_CHARACTERS,
  MAX_FILE_BYTES,
  SLASH_ENDINGS,
  HASH_ENDINGS,
  HASH_BASENAMES,
};
