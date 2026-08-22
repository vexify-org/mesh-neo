const jsql = require('jsql-neo');
(async () => {
  const db = new jsql.Database(':memory:');
  const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(db));
  const own = Object.getOwnPropertyNames(db);
  const all = Array.from(new Set([...own, ...proto])).filter(n => n !== 'constructor');
  console.log('METHODS:', all.join(', '));
  await db.createTable('users', { name: { type: 'string' }, age: { type: 'integer' } });
  const ids = await db.insert('users', [{ name: 'Alice', age: 30 }]);
  for (const m of ['updateByQuery', 'update', 'removeByQuery', 'remove', 'updateWhere', 'removeWhere', 'upsert', 'findOne', 'findById']) {
    console.log(m, '=>', typeof db[m]);
  }
  console.log('rows via find all:', JSON.stringify(db.find('users', {})));
})().catch(e => { console.error(e); process.exit(1); });