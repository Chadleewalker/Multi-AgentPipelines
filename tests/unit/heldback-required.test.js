'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
let failed = 0;
function check(name, cond) {
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) failed = 1;
}

const { listHeldBackIds, HELDBACK_QUERY_TIMEOUT_MS } = require(path.join(ROOT, 'runner', 'heldback-required.js'));

check('HELDBACK_QUERY_TIMEOUT_MS === 60000', HELDBACK_QUERY_TIMEOUT_MS === 60000);

const r = listHeldBackIds('/no/such/remote/path', 1000);
check('missing remote gives ok false', r.ok === false);
check('missing remote gives non-empty error', typeof r.error === 'string' && r.error.length > 0);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-'));
const bare = path.join(tmp, 'bare.git');
spawnSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'ignore' });
const work = path.join(tmp, 'work');
fs.mkdirSync(work);
spawnSync('git', ['init', '-b', 'main', work], { stdio: 'ignore' });
spawnSync('git', ['-C', work, 'config', 'user.email', 't@example.invalid'], { stdio: 'ignore' });
spawnSync('git', ['-C', work, 'config', 'user.name', 't'], { stdio: 'ignore' });
fs.writeFileSync(path.join(work, 'README.md'), 'hi');
spawnSync('git', ['-C', work, 'add', 'README.md'], { stdio: 'ignore' });
spawnSync('git', ['-C', work, 'commit', '-m', 'init'], { stdio: 'ignore' });
spawnSync('git', ['-C', work, 'push', bare, 'main'], { stdio: 'ignore' });
const r2 = listHeldBackIds(bare, 1000);
check('no refs gives ok true', r2.ok === true);
check('no refs gives empty list', Array.isArray(r2.ids) && r2.ids.length === 0);

const sha = spawnSync('git', ['-C', bare, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
spawnSync('git', ['-C', bare, 'update-ref', 'refs/pipeline/heldback/app-1', sha], { stdio: 'ignore' });
spawnSync('git', ['-C', bare, 'update-ref', 'refs/pipeline/heldback/app-3', sha], { stdio: 'ignore' });
spawnSync('git', ['-C', bare, 'update-ref', 'refs/pipeline/heldback/app-20', sha], { stdio: 'ignore' });
spawnSync('git', ['-C', bare, 'update-ref', 'refs/heads/refs/pipeline/heldback/app-2', sha], { stdio: 'ignore' });

const r3 = listHeldBackIds(bare, 1000);
check('heldback refs ok true', r3.ok === true);
const sorted = (r3.ids || []).slice().sort();
check('heldback ids match', JSON.stringify(sorted) === JSON.stringify(['app-1','app-20','app-3']));

process.exit(failed ? 1 : 0);
