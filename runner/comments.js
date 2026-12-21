// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Finds the comment lines a branch removed (change-log row `comments-removed`,
// DESIGN.md 3.5, 4.11). Reads committed content only, via git, and never throws.
'use strict';
const { spawnSync } = require('child_process');

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_BUFFER = 64 * 1024 * 1024;

const SLASH_SUFFIXES = [
  '.js', '.cjs', '.mjs', '.jsx', '.ts', '.tsx', '.c', '.h',
  '.cc', '.cpp', '.hpp', '.cs', '.java', '.go', '.rs', '.swift', '.kt',
];
const HASH_SUFFIXES = [
  '.sh', '.bash', '.py', '.rb', '.pl', '.yml', '.yaml',
  '.toml', '.ps1', '.psm1',
];

function styleFor(name) {
  for (const s of SLASH_SUFFIXES) {
    if (name.endsWith(s)) return 'slash';
  }
  const slash = name.lastIndexOf('/');
  const base = slash < 0 ? name : name.slice(slash + 1);
  if (base === 'Dockerfile' || base === 'Makefile') return 'hash';
  for (const s of HASH_SUFFIXES) {
    if (name.endsWith(s)) return 'hash';
  }
  return null;
}

function hasLetterOrDigit(s) {
  return /[\p{L}\p{N}]/u.test(s);
}

function splitLines(s) {
  const lines = [];
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\n') {
      let line = s.slice(start, i);
      if (line.length > 0 && line.charCodeAt(line.length - 1) === 0x0D) line = line.slice(0, -1);
      lines.push(line);
      start = i + 1;
    }
  }
  if (start < s.length) {
    let line = s.slice(start);
    if (line.length > 0 && line.charCodeAt(line.length - 1) === 0x0D) line = line.slice(0, -1);
    lines.push(line);
  }
  return lines;
}

function normalizeLine(line) {
  let t = line.replace(/^[ \t]+/, '').replace(/[ \t]+$/, '');
  t = t.replace(/[ \t]+/g, ' ');
  return t;
}

function isCommentLine(rawLine, text, style, isFirst) {
  if (!hasLetterOrDigit(text)) return false;
  if (style === 'slash') {
    return text.startsWith('//') || text.startsWith('/*') || text.startsWith('*');
  }
  if (!text.startsWith('#')) return false;
  if (isFirst && rawLine.startsWith('#!')) return false;
  return true;
}

function decodeContent(buf) {
  let s = buf.toString('utf8');
  if (s.length > 0 && s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  return s;
}

function parseTree(runGit, commit) {
  const r = runGit(['ls-tree', '-r', '-z', commit]);
  if (!r || r.status !== 0 || r.error) throw new Error('git-failed');
  const buf = r.stdout;
  const out = (buf && Buffer.isBuffer(buf)) ? buf : Buffer.from(buf || '', 'utf8');
  const map = new Map();
  let start = 0;
  for (let i = 0; i <= out.length; i++) {
    if (i === out.length || out[i] === 0) {
      if (i > start) {
        const rec = out.slice(start, i);
        const tab = rec.indexOf(9);
        if (tab >= 0) {
          const meta = rec.slice(0, tab).toString('ascii');
          const pathBuf = rec.slice(tab + 1);
          const parts = meta.split(' ');
          if (parts.length >= 3) {
            const mode = parts[0];
            const type = parts[1];
            const hash = parts[2];
            const p = pathBuf.toString('utf8');
            map.set(p, { mode, type, hash });
          }
        }
      }
      start = i + 1;
    }
  }
  return map;
}

function resolveCommit(runGit, spec) {
  if (typeof spec !== 'string' || spec.startsWith('-')) return null;
  const r = runGit(['rev-parse', '--verify', `${spec}^{commit}`], { encoding: 'utf8', maxBuffer: 1024 });
  if (!r || r.status !== 0 || r.error) return null;
  const out = String(r.stdout || '').trim();
  if (!/^[0-9a-f]{40}$/i.test(out)) return null;
  return out.toLowerCase();
}

function removedComments(opts) {
  if (!opts || typeof opts !== 'object') return { ok: false, error: 'bad-arguments' };
  const dir = opts.dir;
  const forkPoint = opts.forkPoint;
  if (typeof dir !== 'string' || dir === '' || typeof forkPoint !== 'string' || forkPoint === '') {
    return { ok: false, error: 'bad-arguments' };
  }

  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;

  // When `dir` is a folder inside a working tree, git discovers the repository from it
  // in the usual way. Run the plumbing from the repository's top level so that paths come
  // back the way git stores them (root-relative) instead of relative to `dir`.
  const topRes = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, env, encoding: 'utf8', maxBuffer: 1024 });
  const baseDir = (topRes && topRes.status === 0 && String(topRes.stdout || '').trim())
    ? String(topRes.stdout || '').trim()
    : dir;

  function runGit(args, options) {
    const o = Object.assign({ cwd: baseDir, env, maxBuffer: MAX_BUFFER }, options || {});
    return spawnSync('git', args, o);
  }

  let forkHash;
  let tipHash;
  try {
    forkHash = resolveCommit(runGit, forkPoint);
    tipHash = resolveCommit(runGit, 'HEAD');
  } catch (e) {
    return { ok: false, error: 'git-failed' };
  }
  if (!forkHash || !tipHash) return { ok: false, error: 'unknown-commit' };

  try {
    const forkTree = parseTree(runGit, forkHash);
    const tipTree = parseTree(runGit, tipHash);

    const fileResults = [];
    for (const p of forkTree.keys()) {
      if (!tipTree.has(p)) continue;
      const fe = forkTree.get(p);
      const te = tipTree.get(p);
      if (!fe || !te) continue;
      if (fe.type !== 'blob' || te.type !== 'blob') continue;
      if (fe.mode !== '100644' && fe.mode !== '100755') continue;
      if (te.mode !== '100644' && te.mode !== '100755') continue;
      if (fe.hash === te.hash) continue;
      const style = styleFor(p);
      if (!style) continue;

      function sizeOf(hash) {
        const r = runGit(['cat-file', '-s', hash], { encoding: 'utf8', maxBuffer: 1024 });
        if (!r || r.status !== 0 || r.error) throw new Error('git-failed');
        const n = parseInt(String(r.stdout || '').trim(), 10);
        if (!Number.isFinite(n)) throw new Error('git-failed');
        return n;
      }
      const fsize = sizeOf(fe.hash);
      const tsize = sizeOf(te.hash);
      if (fsize > MAX_FILE_BYTES || tsize > MAX_FILE_BYTES) throw new Error('git-failed');

      function readBlob(hash) {
        const r = runGit(['cat-file', 'blob', hash]);
        if (!r || r.status !== 0 || r.error) throw new Error('git-failed');
        const out = r.stdout;
        return Buffer.isBuffer(out) ? out : Buffer.from(out || '', 'utf8');
      }
      const fbuf = readBlob(fe.hash);
      const tbuf = readBlob(te.hash);
      if (fbuf.includes(0) || tbuf.includes(0)) continue;

      const ftext = decodeContent(fbuf);
      const ttext = decodeContent(tbuf);
      const forkLines = splitLines(ftext);
      const tipLines = splitLines(ttext);
      const tipTextSet = new Set(tipLines.map(normalizeLine));

      const removed = [];
      for (let i = 0; i < forkLines.length; i++) {
        const raw = forkLines[i];
        const text = normalizeLine(raw);
        if (!isCommentLine(raw, text, style, i === 0)) continue;
        if (tipTextSet.has(text)) continue;
        removed.push(text);
      }
      if (removed.length > 0) fileResults.push({ path: p, removedTexts: removed });
    }

    fileResults.sort((a, b) => Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8')));

    const filesOut = [];
    let recorded = 0;
    for (const fr of fileResults) {
      const linesOut = [];
      for (const t of fr.removedTexts) {
        if (recorded >= 50) break;
        linesOut.push(Array.from(t).slice(0, 200).join(''));
        recorded++;
      }
      if (linesOut.length > 0) filesOut.push({ path: fr.path, lines: linesOut });
    }

    const count = fileResults.reduce((s, fr) => s + fr.removedTexts.length, 0);
    return { ok: true, count, files: filesOut };
  } catch (e) {
    return { ok: false, error: 'git-failed' };
  }
}

module.exports = { removedComments };
