'use strict';

/**
 * mesh-neo — 基于 jsql-neo 的网格化数据框架入口。
 *
 * 同时暴露：
 *   1) 依赖引擎 jsql-neo 的全部 API（Database / JSQL / NativeJSQL / Plugin /
 *      ModuleManager / Plugin 助手等，便于统一从本包引用）；
 *   2) 内置插件 sync（mod/sync.js，jsql-neo 数据同步逻辑）。
 *
 * @example
 * const { Database, sync } = require('mesh-neo');
 * const db = new Database(':memory:');
 * sync.opts = { srcTable: 'users' };
 * db.use(sync);
 */

const jsql = require('jsql-neo');
const sync = require('./mod/sync');

module.exports = Object.assign({}, jsql, {
  /** mesh-neo 版本 */
  version: require('./package.json').version,
  /** 内置示例插件 —— 数据同步（CDC 表镜像 / 快照+增量 / 多节点副本 / WAL） */
  sync,
  /** 便于批量发现的插件集合 */
  plugins: {
    sync,
  },
});