let s = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { s += d; });
process.stdin.on('end', () => {
  const lit = 'تسوية العقد';
  const i = s.indexOf(lit);
  console.log(JSON.stringify({ found: i >= 0, index: i, codes: Array.from(lit).map(c => c.charCodeAt(0)) }));
});
