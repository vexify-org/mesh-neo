# mesh-neo 插件契约（PLUGINS.md）

mesh-neo 的插件体系**完全沿用 jsql-neo 的插件/模块 API**，由 jsql-neo 引擎（Native / WASM / Pure JS 统一）作为底层承载。插件写到仓库 `mod/` 目录，即可被 mesh 运行时加载、实例化并应用到一个或多个 jsql 数据库实例。

> 本仓库 `mod/sync.js` 是第一个**可运行的例示插件**——实现了完整的 jsql-neo 数据同步逻辑（CDC 表镜像 + 全量快照/增量 + 多节点副本 + WAL 刷盘）。文档以它为例。

## 快速开始

```js
const { JSQL, NativeJSQL, Database, Plugin, ModuleManager } = require('jsql-neo');

// 方式一：手动注册到某个实例
const db = new NativeJSQL();
db.use(myPlugin);

// 方式二：模块系统自动应用（构造时默认开启，opts.modules: false 关闭）
const db2 = new NativeJSQL({ modules: true });
```

## 插件格式

插件可以是**函数**或**对象**。推荐对象，含 `name` 与一个或多个能力字段：

```js
db.use({
  name: 'my-plugin',
  install(db, ctx) {          // ctx = 插件上下文（见下）
    db.myFlag = true;
  },
  hooks: {
    beforeInsert(table, data) { return data; },   // 返回修改后 data 或 false 中止
    afterInsert(table, data, ids) {},
    beforeUpdate(table, id, data) { return true; },
    afterUpdate(table, id, data, result) {},
    beforeDelete(table, id) { return true; },
    afterDelete(table, id, result) {},
    beforeFind(table, query) { return true; },
    afterFind(table, query, result) {}
  },
  onEvent(event, payload) {
    console.log(event, payload);
  }
});
```

## Hooks 参考（统一 18 个）

> N = Native，W = WASM，D = Pure JS Database。`before*` 返回 `false` 中止操作；`beforeInsert`/`beforeUpdate` 可修改数据（返回修改值）。

| Hook | 参数 | 返回值 | 支持引擎 |
|------|------|--------|---------|
| `beforeInsert` | `(table, data[])` | 修改后 data / `false` 中止 | N/W/D |
| `afterInsert` | `(table, data[], ids)` | — | N/W/D |
| `beforeUpdate` | `(table, id, data)` | `true`/`false` | N/W/D |
| `afterUpdate` | `(table, id, data, result)` | — | N/W/D |
| `beforeDelete` | `(table, id)` | `true`/`false` | N/W/D |
| `afterDelete` | `(table, id, result)` | — | N/W/D |
| `beforeFind` | `(table, query)` | `true`/`false` | N/W/D |
| `afterFind` | `(table, query, result)` | — | N/W/D |
| `beforeCreateTable` | `(name, schema)` | `true`/`false` | N/W/D |
| `afterCreateTable` | `(name, schema)` | — | N/W/D |
| `beforeDropTable` | `(name)` | `true`/`false` | N/W/D |
| `afterDropTable` | `(name)` | — | N/W/D |
| `beforeFlush` | `()` | `true`/`false` | N/W |
| `afterFlush` | `()` | — | N/W |
| `beforeCount` | `(table)` | `true`/`false` | N/W/D |
| `afterCount` | `(table, count)` | — | N/W/D |
| `onStart` | `()` | — | N/W/D |
| `onStop` | `()` | — | N/W/D |

## 事件

| 事件 | payload |
|------|---------|
| `insert` | `{ table, count, ids }` |
| `update` | `{ table, id, data }` / `{ table, entries }` |
| `delete` | `{ table, ids }` |
| `createTable` | `{ name, schema }` |
| `dropTable` | `{ name }` |
| `start` / `stop` | `{}` |

> 插件也可通过 `ctx.emit(ev, data)` **主动发出自定义事件**（如 `sync:ready`），并可 `ctx.onEvent(fn)` 订阅所有事件。

## 插件上下文 ctx

`install(db, ctx)` 的第二个参数：

```js
{
  name,               // 插件名
  engine,             // 引擎实例
  plugin,             // 插件自身
  on(hook, fn),       // 运行期注册 hook（推荐：避免模块级全局状态，一个插件可挂多个实例）
  onEvent(fn),        // 订阅事件
  emit(ev, data),     // 发出事件
  tables(),           // 已建表名列表
  hasTable(name),     // 表是否存在
  getTableSchema(name), // 表 schema
  table(name)         // [Pure JS] 表实例
}
```

## 统一引擎 API

四引擎共享同一套方法，插件里可直接调用。

> **注意：jsql-neo 6.x 起数据操作全部异步化** —— `find` / `findById` / `findByIds` / `count` / `insert` / `updateById` / `removeById` / `flush` 均返回 Promise，必须 `await`。只有 `hasTable` / `getTableSchema` / `getTables` 等元数据方法保持同步。
>
> 典型坑：`if (db.findById(t, id))` 在 6.x 下永远为真（Promise 恒 truthy），必须写成 `if (await db.findById(t, id))`。

```js
await db.start();
await db.createTable('users', { name: { type: 'string' }, age: { type: 'integer' } });
const ids = await db.insert('users', [{ name: 'Alice', age: 30 }]);
await db.flush();
const row = await db.findById('users', ids[0]);
const rows = await db.findByIds('users', ids);
const list = await db.find('users', { age: { $gte: 18 } }, { limit: 10 });
const n = await db.count('users');
await db.updateById('users', ids[0], { age: 31 });
await db.updateByIds('users', [[ids[0], { age: 32 }]]);
await db.removeById('users', ids[0]);
await db.removeByIds('users', ids);
await db.stop();
```

由于操作变为异步，多个触发路径（如事件钩子的微任务与显式 `syncNow()`）可能并发进入同一副本，插件内部需自行为「同一目标的写入队列」加互斥，否则会重复消费队列导致丢 op（`mod/sync.js` 的 `draining` 表即此用途）。

## 模块系统（CLI + 代码）

### CLI

```
jsql mod add --address /path/mod.js     # 注册模块（-a 简写）
jsql mod enable <name>                   # 启用（自动启用依赖）
jsql mod disable <name>                  # 禁用（级联禁用依赖它的模块）
jsql mod remove <name>                   # 移除注册
jsql mod list | ls [--json]              # 列表
```

配置持久化在 `~/.config/jsql/mod.config`（可用环境变量 `JSQL_MOD_CONFIG` 覆盖）。

### 模块文件格式

```js
jsql.mod.nameset('sync');                // 模块名（缺省 = 文件名去后缀）
jsql.mod.priority(1);                    // 安装顺序（小 → 大，默认 0）
jsql.mod.depends('base');                // 依赖：enable 自动启用，disable 级联禁用
jsql.mod.api({ version: '1.0' });        // 暴露 API 给其他模块 (manager.api(name))
jsql.mod.on('afterInsert', (t, d, ids) => {});
jsql.mod.onEvent((ev, p) => {});
jsql.mod.install((db, ctx) => {});       // 或 module.exports = plugin 对象
```

> 说明：使用 `db.use(plugin)` 加载时，模块写成 `module.exports = { name, hooks, onEvent, install, opts }` 的标准插件对象即可（见 `mod/sync.js`）。

### 代码 API

```js
const { ModuleManager } = require('jsql-neo');
const mgr = new ModuleManager();

mgr.add('/path/mod.js');        // 注册
mgr.enable('name');             // 启用（含依赖）
mgr.disable('name');            // 禁用（级联）
mgr.enableAll();  mgr.disableAll();
mgr.applyTo(db);                // 应用所有已启用模块到实例
mgr.get('name');                // 加载插件对象
mgr.api('name');                // 获取模块公开的 api
mgr.list();                     // 列表
```

## 写一个插件（以 `mod/sync.js` 为例）

要点：

1. **导出插件对象**：`module.exports = { name, description, opts, api, install }`；
2. **在 `install(db, ctx)` 中动态注册钩子**（用 `ctx.on(...)` 而非静态 hooks），并准备好配置；
3. **钩子只关心源表变化**：`afterInsert` 拿 `(table, data[], ids)`，`afterUpdate` 拿 `(table, id, data)`，`afterDelete` 拿 `(table, id)`；
4. **用主键（自然键）做跨节点标识**：带主键的 schema 下 `insert` 返回的 `ids` 就是主键值，`findById/updateById/removeById` 都可用主键直接操作，从而**幂等**；这是多节点同步不重不漏的关键；
5. **生命周期钩子做快照/收尾**：`onStart` 全量快照 + 增量基线，`afterFlush`/`onStop` 落检查点。

### 示例配置（mod/sync.js）

```js
const sync = require('./mod/sync');
sync.opts = {
  srcTable: 'users',
  targets: [
    { db: replicaA, table: 'users', name: 'replica-a' },                       // 镜像副本
    { db: replicaB, table: 'users', name: 'replica-b', conflict: 'ignore' },   // 冲突忽略
  ],
  flushMode: 'event',     // 'event' 变更即同步 | 'flush' 随 db.flush | 'manual'
  wal: true,              // 变更写入 append-only oplog
  walPath: '/tmp/jsql-sync.jsonl',
};
src.use(sync);
src.start();                       // onStart 触发全量快照
// ... 写入/更新/删除 ...
await src.sync.syncNow();          // 手动刷一次
console.log(src.sync.stats());     // outbox/ack/conflicts 统计
```

### 运行例示插件

```
npm install jsql-neo
node mod/sync.demo.js
```

## 注意事项

- 模块文件在 vm 沙箱中执行（不污染全局），可 `require` 本地依赖；
- 模块文件路径用 Node require 直接加载（信任模型——模块由管理员通过 CLI 管理）；如要防代码执行，请用 **JSON-only 模块**（只声明 hooks/api）;
- 循环依赖会报错；`disable` 级联防止孤儿模块；
- 插件 `opts` 建议在 `install` 里用 `ctx.plugin.opts || {}` 读取，避免依赖 `this` 指向。