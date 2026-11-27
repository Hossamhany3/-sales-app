// R9: read-only verification of the deployed sync server permissions.
// Loads the token from a local backup, never prints it, and only performs GETs.
// Usage: node tools/sync-permissions-check.js [backup.json]
const fs = require('fs');
const https = require('https');

const CANONICAL = 'https://sales-manager-sync.hossamhany2842002.workers.dev';
const backupPath = process.argv[2] || 'tools/device-backup-before-r9-r13.json';

function readBackup() {
  const buf = fs.readFileSync(backupPath);
  const text = buf.toString(buf[0] === 0xff && buf[1] === 0xfe ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(text);
}

function get(base, path, token) {
  return new Promise((resolve, reject) => {
    const headers = { accept: 'application/json' };
    if (token) headers.authorization = 'Bearer ' + token;
    https.get(base + path, { headers }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(body); } catch (e) { parsed = body.slice(0, 200); }
        resolve({ status: res.statusCode, body: parsed });
      });
    }).on('error', reject);
  });
}

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
}

(async () => {
  const backup = readBackup();
  const token = typeof backup.syncToken === 'string' ? backup.syncToken : null;
  const configured = typeof backup.syncUrl === 'string' ? backup.syncUrl.replace(/\/+$/, '') : '';
  if (!token) throw new Error('syncToken missing from backup (not printed)');

  const health = await get(CANONICAL, '/api/health', null);
  const state = await get(CANONICAL, '/api/state', token);
  const devices = await get(CANONICAL, '/api/devices', token);
  const snapshots = await get(CANONICAL, '/api/snapshot/list', token);
  const unauth = await get(CANONICAL, '/api/state', null);

  check('canonical endpoint healthy', health.status === 200 && health.body && health.body.ok === true && health.body.db === true,
    JSON.stringify(health.body));
  check('configured URL points to canonical workspace', !configured || configured === CANONICAL,
    configured ? 'matched' : 'not stored in backup');
  check('missing token rejected', unauth.status === 401, 'status=' + unauth.status);
  check('authenticated state readable', state.status === 200 && !!state.body, 'status=' + state.status);
  check('self role is admin', state.status === 200 && String(state.body && state.body.role) === 'admin',
    'role=' + (state.body && state.body.role));
  const deviceList = devices.body && Array.isArray(devices.body.devices) ? devices.body.devices : [];
  check('devices readable', devices.status === 200 && deviceList.length > 0,
    'status=' + devices.status + ' count=' + deviceList.length);
  const roles = deviceList.map(d => String(d.role || '')).sort();
  const selfIsAdmin = deviceList.some(d => d.isSelf === true && String(d.role) === 'admin');
  check('self admin and member paired', selfIsAdmin && roles.indexOf('member') >= 0,
    'roles=' + roles.join(',') + ' selfAdmin=' + selfIsAdmin);
  check('snapshot list readable', snapshots.status === 200, 'status=' + snapshots.status);

  console.log('== R9 sync permissions ==');
  console.log('base: ' + CANONICAL);
  console.log('token: <redacted, length ' + token.length + '>');
  console.log('state summary: ' + JSON.stringify({
    role: state.body && state.body.role,
    devices: state.body && state.body.devices,
    ops: state.body && state.body.ops,
    cursor: state.body && state.body.cursor,
    lastSnapshotAt: state.body && state.body.lastSnapshotAt
  }));
  console.log('device roles: ' + roles.join(','));
  console.log('');
  checks.forEach(c => console.log((c.ok ? 'PASS  ' : 'FAIL  ') + c.name + (c.detail ? '  [' + c.detail + ']' : '')));
  const bad = checks.filter(c => !c.ok).length;
  console.log('\n' + (checks.length - bad) + '/' + checks.length + ' sync permission checks passed');
  process.exitCode = bad ? 1 : 0;
})().catch(e => {
  console.error('R9 check failed: ' + String(e && e.message || e));
  process.exitCode = 1;
});
