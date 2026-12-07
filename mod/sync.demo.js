'use strict';

/**
 * sync 例示插件 —— 运行演示
 *
 * 演示 mesh-neo 下复用 jsql-neo 插件 API 实现的完整数据同步：
 *   1) 表镜像 / CDC 实时同步：源表变更 → 实时映射到多副本
 *   2) 全量快照 + 增量      ：db.start() 时一次性全量复制，之后只走增量 op
 *   3) 多节点副本复制       ：两个独立 Database 实例作为副本，各自 ack/冲突处理
 *   4) WAL / 刷盘同步       ：变更写 oplog(jsonl)，断点/检查点可回放，按主键幂等
 *
 * 运行：node mod/sync.demo.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const jsql = require('jsql-neo');
const sync = require('./sync');

const WAL = path.join(os.tmpdir(), `jsql-sync-demo-${process.pid}.jsonl`);
try { fs.rmSync(WAL, { force: true }); fs.rmSync(WAL + '.ckpt', { force: true }); } catch (e) {}

(async () => {
  // ---- 三个独立节点：源 + 副本 A + 副本 B ---------------------------------
  const src = new jsql.Database(':memory:');
  const replicaA = new jsql.Database(':memory:');
  const replicaB = new jsql.Database(':memory:');

  await src.createTable('users', {
    name: { type: 'string', primaryKey: true }, // 自然键：多节点间 id 稳定，幂等合并
    age: { type: 'integer' },
  });

  // 启动前先写入一条种子数据（验证"全量快照"能把它带上）
  await src.insert('users', [{ name: 'Alice', age: 30 }]);

  // 配置并装载 sync 插件（沿用 jsql-neo 插件 API）
  sync.opts = {
    srcTable: 'users',
    targets: [
      { db: replicaA, table: 'users', name: 'replica-a' },                       // 镜像副本 A
      { db: replicaB, table: 'users', name: 'replica-b', conflict: 'ignore' },   // 副本 B：冲突忽略
    ],
    flushMode: 'event',     // 变更即入队/触发同步
    wal: true,
    walPath: WAL,
  };
  src.use(sync);

  // 生命周期：onStart 触发全量快照
  src.start();
  await new Promise((r) => setImmediate(r)); // 让快照微任务先跑
  await src.sync.syncNow();                  // 确定性应用

  // jsql-neo 6.x 起 find/count 等数据操作均为异步（返回 Promise）
  const all = async (db) => (await db.find('users', {}))
    .slice()
    .sort((x, y) => (x.name < y.name ? -1 : 1));

  console.log('=== 阶段1 启动全量快照 ===');
  console.log('源  :', JSON.stringify(await all(src)));
  assert.deepStrictEqual(await all(replicaA), await all(src), 'replica-A 快照应一致');
  assert.deepStrictEqual(await all(replicaB), await all(src), 'replica-B 快照应一致');
  console.log('replica-A:', JSON.stringify(await all(replicaA)));
  console.log('replica-B:', JSON.stringify(await all(replicaB)));

  // ---- 阶段2 增量 CDC 实时同步 ---------------------------------------------
  console.log('\n=== 阶段2 增量 CDC（insert/update/delete）===');
  await src.insert('users', [{ name: 'Cherry', age: 18 }]);
  await src.updateById('users', 'Cherry', { age: 19 });   // 注意：update 的 data 是"补丁"
  await src.updateById('users', 'Alice', { age: 31 });
  await src.insert('users', [{ name: 'Dan', age: 7 }]);
  await src.removeById('users', 'Dan');                    // 删除
  await src.sync.syncNow();

  const expect = await all(src);
  assert.deepStrictEqual(await all(replicaA), expect, '增量后 replica-A 应一致');
  assert.deepStrictEqual(await all(replicaB), expect, '增量后 replica-B 应一致（conflict=ignore 且无冲突）');
  console.log('源        :', JSON.stringify(expect));
  console.log('replica-A :', JSON.stringify(await all(replicaA)));
  console.log('replica-B :', JSON.stringify(await all(replicaB)));

  // ---- 阶段3 冲突处理演示（replica-A=source-wins, replica-B=ignore）-------------
  console.log('\n=== 阶段3 冲突策略 ===');
  // 两个副本都"本地删除了"源端的 Cherry（制造副本与源的分歧）
  await replicaA.removeById('users', 'Cherry');
  await replicaB.removeById('users', 'Cherry');

  await src.updateById('users', 'Cherry', { age: 25 });     // 源再次改 Cherry → 下发 update op
  await src.sync.syncNow();

  // replica-A(source-wins)：目标缺行时按源全行回插 → Cherry 恢复为 25
  const aCherry = (await replicaA.find('users', { name: 'Cherry' }))[0];
  assert.ok(aCherry && aCherry.age === 25, 'replica-A(source-wins) 应回插缺失行并覆盖为最新');
  console.log('replica-A Cherry =', JSON.stringify(aCherry), '(source-wins → 回插, age=25)');

  // replica-B(ignore)：目标缺行时记冲突并跳过 → Cherry 仍缺失
  const bCherry = (await replicaB.find('users', { name: 'Cherry' }))[0];
  assert.strictEqual(bCherry, undefined, 'replica-B(ignore) 应跳过对该行的更新（保留分歧）');
  console.log('replica-B Cherry =', bCherry, '(ignore → 跳过, 冲突计数 +1)');

  // ---- 阶段4 WAL / 刷盘同步 --------------------------------------------------
  console.log('\n=== 阶段4 WAL / 检查点 ===');
  await src.stop();                                  // stop 时会落检查点
  const stats = src.sync.stats();
  console.log('sync.stats() =', JSON.stringify(stats, null, 2));
  console.log('WAL 文件存在:', fs.existsSync(WAL), '| 检查点存在:', fs.existsSync(WAL + '.ckpt'));
  assert.ok(fs.existsSync(WAL), 'WAL 应已生成');
  assert.ok(fs.existsSync(WAL + '.ckpt'), '检查点应已生成');
  assert.strictEqual(stats.snapshotted, true, '应完成全量快照');
  assert.ok((stats.conflicts['replica-b'] || 0) >= 1, 'replica-B 应记录至少一次冲突');

  const lines = fs.readFileSync(WAL, 'utf8').split('\n').filter(Boolean).length;
  console.log('WAL 日志行数 =', lines, '（每条变更一条, 幂等可回放）');

  console.log('\n演示通过 ✔  —— 全量快照+增量 / CDC 实时 / 多副本 / WAL刷盘 均一致');
  process.exit(0);
})().catch((e) => { console.error('演示失败 ✘', e); process.exit(1); });