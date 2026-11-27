// Phase 2 read-only inventory: key counts and stable hashes from a device backup.
// Usage: node tools/phase2-inventory.js tools/device-backup-before-phase2.json
const fs = require('fs');
const crypto = require('crypto');

const file = process.argv[2];
if (!file) throw new Error('usage: node tools/phase2-inventory.js <backup.json>');
const buf = fs.readFileSync(file);
const text = buf.toString(buf[0] === 0xff && buf[1] === 0xfe ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '');
const data = JSON.parse(text);

function parse(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!(trimmed.startsWith('[') || trimmed.startsWith('{'))) return value;
  try { return JSON.parse(trimmed); } catch (e) { return value; }
}
function hash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(parse(value))).digest('hex').slice(0, 16);
}
function count(value) {
  const v = parse(value);
  if (Array.isArray(v)) return v.length;
  if (v && typeof v === 'object') return Object.keys(v).length;
  return v == null || v === '' ? 0 : 1;
}

const groups = {
  legacy: ['accounts', 'transactions', 'products', 'stockMovements', 'installments',
    'arabonSales', 'merchantSales', 'merchantPurchases', 'merchantPayments',
    'merchantPaymentsOut', 'partners', 'openingCapital', 'expenses',
    'settlementEvents', 'settlementLedger', 'stocktakeSessions', 'voidLog'],
  gl: ['chartOfAccounts', 'journalEntries', 'journalLines', 'generalLedger', 'glMeta'],
  sync: ['syncEnabled', 'syncUrl', 'syncDeviceId', 'syncWorkspaceId', 'syncRole',
    'syncCursor', 'syncLastAt', 'syncOutbox', '__lastSnapshotPushAt'],
  backup: ['backups', 'autoBackup_last']
};

console.log('== Phase 2 baseline inventory ==');
console.log('file: ' + file);
console.log('top-level keys: ' + Object.keys(data).length);
for (const [name, keys] of Object.entries(groups)) {
  console.log('\n[' + name + ']');
  keys.forEach(k => {
    const present = Object.prototype.hasOwnProperty.call(data, k);
    console.log('  ' + (present ? 'OK  ' : '--  ') + k.padEnd(24)
      + ' count=' + String(count(data[k])).padStart(6)
      + ' sha=' + (present ? hash(data[k]) : 'missing'));
  });
}
