(async () => {
  const before = (backups || []).map(b => ({ id: b.id, label: b.label }));
  const test = (backups || []).filter(b => b.label === 'فحص أداء');
  for (const b of test) { await window.deleteBackup(b.id); }
  await new Promise(r => setTimeout(r, 300));
  return { before: before, deleted: test.length, after: (backups || []).map(b => ({ id: b.id, label: b.label })),
           backKeyLen: (localStorage.getItem('backups') || '').length };
})()
