// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const REF_PREFIX = 'refs/pipeline/heldback/';

function isSafeIssueId(id) {
  if (typeof id !== 'string') return false;
  if (id.length === 0 || id.length > 64) return false;
  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(id)) return false;
  if (id.endsWith('.lock')) return false;
  return true;
}

function fail(message) {
  const err = new Error(message);
  err.exitCode = 2;
  throw err;
}

function parseArgs(argv) {
  if (!Array.isArray(argv) || argv.length === 0 || argv[0] !== 'store') {
    throw new Error('usage: heldback.js store --repo <target> --issue <id> --from <dir>');
  }
  const opts = { repo: null, issue: null, from: null, replace: false };
  const rest = argv.slice(1);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--repo' || arg === '--issue' || arg === '--from') {
      if (i + 1 >= rest.length) fail(`missing value for ${arg}`);
      const value = rest[++i];
      if (arg === '--repo') opts.repo = value;
      else if (arg === '--issue') opts.issue = value;
      else opts.from = value;
    } else if (arg === '--replace') {
      opts.replace = true;
    } else if (arg.startsWith('--repo=')) {
      opts.repo = arg.slice('--repo='.length);
    } else if (arg.startsWith('--issue=')) {
      opts.issue = arg.slice('--issue='.length);
    } else if (arg.startsWith('--from=')) {
      opts.from = arg.slice('--from='.length);
    } else {
      fail(`unknown option: ${arg}`);
    }
  }
  if (opts.repo === null) fail('missing --repo');
  if (opts.issue === null) fail('missing --issue');
  if (opts.from === null) fail('missing --from');
  return opts;
}

function git(repo, args, opts) {
  const options = Object.assign({ encoding: 'utf8' }, opts || {});
  return spawnSync('git', ['-C', repo, ...args], options);
}

function gitOk(repo, args, opts) {
  const result = git(repo, args, opts);
  if (result.error) throw new Error(result.error.message);
  if (result.status !== 0) {
    const stderr = String(result.stderr || '').trim();
    throw new Error(stderr || `git ${args.join(' ')} failed with status ${result.status}`);
  }
  return result;
}

function collectFiles(dir) {
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch (e) {
    fail(`--from path does not exist: ${dir}`);
  }
  if (!stat.isDirectory()) fail(`--from is not a directory: ${dir}`);
  const files = [];
  function walk(current, rel) {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (e) {
      fail(`cannot read directory: ${current}`);
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, relPath);
      } else if (entry.isFile()) {
        files.push({ rel: relPath, full });
      } else if (entry.isSymbolicLink()) {
        fail(`symbolic link is not allowed: ${relPath}`);
      }
    }
  }
  walk(dir, '');
  if (files.length === 0) fail(`--from contains no regular files: ${dir}`);
  return files;
}

function makeTree(repo, dirNode) {
  const lines = [];
  for (const [name, value] of dirNode.entries()) {
    if (value instanceof Map) {
      const sha = makeTree(repo, value);
      lines.push(`040000 tree ${sha}\t${name}`);
    } else {
      lines.push(`100644 blob ${value}\t${name}`);
    }
  }
  const input = lines.length > 0 ? `${lines.join('\n')}\n` : '';
  const result = gitOk(repo, ['mktree'], { input, encoding: 'utf8' });
  return String(result.stdout || '').trim();
}

function store(opts) {
  const repo = path.resolve(opts.repo);
  const fromDir = path.resolve(opts.from);
  const id = opts.issue;

  if (!isSafeIssueId(id)) fail(`unsafe issue id: ${id}`);

  const files = collectFiles(fromDir);

  const fullPaths = files.map((f) => `tests/heldback/${id}/${f.rel}`);

  const order = files
    .map((f, i) => ({ f, i, key: Buffer.from(fullPaths[i]) }))
    .sort((a, b) => Buffer.compare(a.key, b.key));
  const sortedFiles = order.map((x) => x.f);
  const sortedPaths = order.map((x) => fullPaths[x.i]);

  const root = new Map();
  function ensure(node, parts) {
    let current = node;
    for (const part of parts) {
      if (!current.has(part)) current.set(part, new Map());
      const next = current.get(part);
      if (!(next instanceof Map)) fail(`path conflict while building tree: ${parts.join('/')}`);
      current = next;
    }
    return current;
  }
  for (const f of sortedFiles) {
    const bytes = fs.readFileSync(f.full);
    const blobResult = gitOk(repo, ['hash-object', '-w', '--stdin', '--no-filters'], { input: bytes });
    const blobSha = String(blobResult.stdout || '').trim();
    const parts = ['tests', 'heldback', id, ...f.rel.split('/')];
    const parent = ensure(root, parts.slice(0, -1));
    parent.set(parts[parts.length - 1], blobSha);
  }

  const treeSha = makeTree(repo, root);

  const userName = git(repo, ['config', '--get', 'user.name'], { encoding: 'utf8' });
  const userEmail = git(repo, ['config', '--get', 'user.email'], { encoding: 'utf8' });
  const name = userName.status === 0 ? String(userName.stdout || '').trim() : '';
  const email = userEmail.status === 0 ? String(userEmail.stdout || '').trim() : '';
  const identity = name !== '' && email !== '' ? `${name} <${email}>` : 'pipeline <pipeline@localhost>';

  const match = /^([^<]*?)\s*<([^>]*)>\s*$/.exec(identity);
  const authorName = match ? match[1].trim() : identity;
  const authorEmail = match ? match[2].trim() : 'pipeline@localhost';

  const env = Object.assign({}, process.env);
  for (const key of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
    delete env[key];
  }
  env.GIT_AUTHOR_NAME = authorName;
  env.GIT_AUTHOR_EMAIL = authorEmail;
  env.GIT_COMMITTER_NAME = authorName;
  env.GIT_COMMITTER_EMAIL = authorEmail;

  const message = `Held-back tests for ${id}\n`;
  const commitResult = gitOk(repo, ['commit-tree', treeSha], { input: message, encoding: 'utf8', env });
  const commitSha = String(commitResult.stdout || '').trim();
  if (!/^[0-9a-f]{40}$/i.test(commitSha)) fail(`could not create commit: ${commitSha}`);

  const ref = `${REF_PREFIX}${id}`;
  const pushResult = spawnSync('git', ['-C', repo, 'push', '--quiet', 'origin', `${commitSha}:${ref}`], {
    encoding: 'utf8',
    env: process.env,
    timeout: 120000,
  });
  if (pushResult.error) fail(pushResult.error.message);
  if (pushResult.status !== 0) {
    const stderr = String(pushResult.stderr || '').trim();
    fail(stderr || `git push failed with status ${pushResult.status}`);
  }

  const updateResult = git(repo, ['update-ref', ref, commitSha], { encoding: 'utf8' });
  if (updateResult.error || updateResult.status !== 0) {
    const stderr = String((updateResult.stderr || '')).trim();
    fail(stderr || 'git update-ref failed');
  }

  const output = [
    `stored: ${ref}`,
    `commit: ${commitSha}`,
    `files: ${sortedFiles.length}`,
    ...sortedPaths.map((p) => `  ${p}`),
    'pushed: origin',
  ].join('\n') + '\n';
  process.stdout.write(output);
  return 0;
}

function main(argv) {
  try {
    const opts = parseArgs(Array.isArray(argv) ? argv : []);
    return store(opts);
  } catch (e) {
    const message = e && e.message ? e.message : String(e);
    process.stderr.write(`${message}\n`);
    return 2;
  }
}

module.exports = { main, isSafeIssueId, REF_PREFIX };

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
