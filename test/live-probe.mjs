// Opt-in. Only initialize and list loaded thread IDs. Never log identifiers.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const cli = fileURLToPath(new URL('../src/cli.mjs',import.meta.url));
for (let i = 0; i < 2; i++) {
  const {stdout} = await promisify(execFile)(process.execPath,[cli,'doctor','--json'],{timeout:15000})
    .catch(e => { if (e.code === 1 && e.stdout) return e; throw e; });
  const report = JSON.parse(stdout);
  assert.equal(report.daemon?.ok,true,'expected a running official daemon');
  console.log(i+1,report.daemon.version,report.state);
  assert.ok(['shared','independent','not-running'].includes(report.state),'inconclusive connection');
}
