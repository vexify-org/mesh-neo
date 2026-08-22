const jsql = require('jsql-neo');
(async () => {
console.log('exports:', Object.keys(jsql).join(','), 'version deps installed');
const db = new jsql.Database(':memory:');
console.log('has use:', typeof db.use);
await db.createTable('users', { name: { type: 'string' }, age: { type: 'integer' } });
const ids = await db.insert('users', [{ name: 'Alice', age: 30 }]);
console.log('insert ids:', ids);
console.log('find:', JSON.stringify(db.find('users', { name: 'Alice' })));
db.updateById('users', ids[0], { age: 31 });
console.log('after update:', JSON.stringify(db.findById('users', ids[0])));
db.removeById('users', ids[0]);
console.log('count:', await db.count('users'));

db.use({
  name: 'probe',
  install(db, ctx) {
    console.log('ctx keys:', Object.keys(ctx).join(','));
    console.log('ctx.hasTable users:', ctx.hasTable('users'), 'tables:', ctx.tables());
    console.log('ctx.getTableSchema:', JSON.stringify(ctx.getTableSchema && ctx.getTableSchema('users') || null));
  },
  hooks: {
    afterInsert(t, data, ids) { console.log('hook afterInsert', t, JSON.stringify(data), JSON.stringify(ids)); },
    afterUpdate(t, id, data, result) { console.log('hook afterUpdate', t, id, JSON.stringify(data), JSON.stringify(result)); },
    afterDelete(t, id, result) { console.log('hook afterDelete', t, id, JSON.stringify(result)); },
  },
});
await db.insert('users', [{ name: 'Bob', age: 5 }]);
db.updateById('users', 1, { age: 9 });
db.removeById('users', 1);
console.log('OK-DONE');
})().catch(e => { console.error(e); process.exit(1); });