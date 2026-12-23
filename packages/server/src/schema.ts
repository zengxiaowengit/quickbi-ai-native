// 配置库的全部表。两种数据库共用一份定义：LONG 在 MySQL 里是 MEDIUMTEXT，在 SQLite 里是 TEXT；时间都存成 ISO 字符串，按字典序比较就是按时间比较。
// 内容按空间分开：有 space 列的表都带着它，主键里也有。修订号全平台一个。
// 升级时新旧版本的副本会同时在跑：只加表、加可以为空的列。加 space 这一次例外，见 upgrade.ts。
import type { SqlDb } from './db';

interface Table { note: string; cols: string; index?: Record<string, string> }
const WHO = 'user_id VARCHAR(64) NOT NULL, user_name VARCHAR(64) NOT NULL', SPACE = "space VARCHAR(32) DEFAULT 'main' NOT NULL";
const TABLES: Record<string, Table> = {
  anbi_doc: { note: '每个文档的当前版本，body 为空表示已删除；owner_* 是第一次建它的人', cols: `${SPACE}, kind VARCHAR(16) NOT NULL, id VARCHAR(64) NOT NULL, version INTEGER NOT NULL, body LONG, ${WHO}, actor VARCHAR(16) NOT NULL, at VARCHAR(32) NOT NULL, owner_id VARCHAR(64), owner_name VARCHAR(64), PRIMARY KEY (space, kind, id)` },
  anbi_doc_version: { note: '每个文档的全部历史版本', cols: `${SPACE}, kind VARCHAR(16) NOT NULL, id VARCHAR(64) NOT NULL, version INTEGER NOT NULL, body LONG, ${WHO}, actor VARCHAR(16) NOT NULL, at VARCHAR(32) NOT NULL, text VARCHAR(500) NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY (space, kind, id, version)` },
  anbi_commit: { note: '每次提交一行：全局修订号、谁、哪条命令、涉及的文档', cols: `revision INTEGER NOT NULL PRIMARY KEY, ${SPACE}, at VARCHAR(32) NOT NULL, ${WHO}, actor VARCHAR(16) NOT NULL, command VARCHAR(200) NOT NULL, text VARCHAR(500) NOT NULL, docs LONG NOT NULL` },
  anbi_release: { note: '快照：某一时刻一个空间里所有文档的版本号', cols: `${SPACE}, id INTEGER NOT NULL, name VARCHAR(40) NOT NULL, note VARCHAR(500) NOT NULL, ${WHO}, at VARCHAR(32) NOT NULL, docs LONG NOT NULL, PRIMARY KEY (space, id)` },
  anbi_pref: { note: '个人偏好：收藏按空间记；主题、上次用的空间不分空间，space 为空', cols: `${SPACE}, user_id VARCHAR(64) NOT NULL, body TEXT NOT NULL, at VARCHAR(32) NOT NULL, PRIMARY KEY (space, user_id)` },
  anbi_share: { note: '分享链接：定义和条件，不含数据', cols: `id VARCHAR(32) NOT NULL PRIMARY KEY, ${SPACE}, body LONG NOT NULL, ${WHO}, at VARCHAR(32) NOT NULL, expires_at VARCHAR(32)` },
  anbi_state: { note: '库自身的状态，以及多个副本之间“谁来做这件事”的约定', cols: 'k VARCHAR(64) NOT NULL PRIMARY KEY, v VARCHAR(500) NOT NULL' },
  anbi_login: { note: '正在进行的登录：state 的哈希、绑定的浏览器，用一次就删', cols: 'id VARCHAR(64) NOT NULL PRIMARY KEY, browser VARCHAR(64) NOT NULL, body TEXT NOT NULL, expires_at VARCHAR(32) NOT NULL', index: { expires: 'expires_at' } },
  anbi_session: { note: '登录会话：只存会话号的哈希；token 用会话号加密，只看库解不开', cols: `id VARCHAR(64) NOT NULL PRIMARY KEY, ${WHO}, token LONG, at VARCHAR(32) NOT NULL, expires_at VARCHAR(32) NOT NULL`, index: { expires: 'expires_at' } },
  anbi_ai_session: { note: 'AI 会话（MCP、命令接口、问数）：在哪个空间、当前看板和条件、撤销记录、对话。lock_* 让同一个会话同时只在一个副本上执行', cols: 'id VARCHAR(160) NOT NULL PRIMARY KEY, space VARCHAR(32), user_id VARCHAR(64) NOT NULL, body LONG NOT NULL, seq INTEGER NOT NULL, lock_id VARCHAR(36), lock_until VARCHAR(32), expires_at VARCHAR(32) NOT NULL', index: { expires: 'expires_at' } },
  anbi_access_log: {
    note: '访问记录：打开、导出、查询、分享、权限检查。user_* 是打开的人，run_as 是查数用的 StarRocks 账号，scope_key 对应 anbi_scope',
    cols: `id VARCHAR(32) NOT NULL PRIMARY KEY, at VARCHAR(32) NOT NULL, space VARCHAR(32), kind VARCHAR(16) NOT NULL, ${WHO}, channel VARCHAR(16), board VARCHAR(64), widget VARCHAR(64), dataset VARCHAR(64), purpose VARCHAR(16), account VARCHAR(16), run_as VARCHAR(64), format VARCHAR(16), n_rows INTEGER, ms INTEGER, ok INTEGER NOT NULL, cached INTEGER NOT NULL, error VARCHAR(500), scope VARCHAR(1000), scope_key VARCHAR(16), qid VARCHAR(32), sql_text LONG`,
    index: { at: 'at', board: 'board, at', user: 'user_id, at' }
  },
  anbi_scope: { note: '查数时加过的条件：编号和内容。只加不改，查问题时按访问记录里的编号还原', cols: 'id VARCHAR(16) NOT NULL PRIMARY KEY, body LONG NOT NULL, at VARCHAR(32) NOT NULL' }
};

const typed = (cols: string, dialect: SqlDb['dialect']) => cols.replace(/\bLONG\b/g, dialect === 'mysql' ? 'MEDIUMTEXT' : 'TEXT');
/** 一张表的建表语句。SQLite 的索引另外建，见 indexSql */
export function tableSql(name: string, dialect: SqlDb['dialect']): string {
  const t = TABLES[name], cols = typed(t.cols, dialect).replace(/, (?=\w+ (?:VARCHAR|INTEGER|MEDIUMTEXT|TEXT)|PRIMARY KEY)/g, ',\n  ');
  // 编号区分大小写（MySQL 默认的排序规则不分）
  return dialect === 'mysql'
    ? `CREATE TABLE IF NOT EXISTS ${name} (\n  ${cols}${Object.entries(t.index ?? {}).map(([k, c]) => `,\n  INDEX ${name}_${k} (${c})`).join('')}\n) DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_bin COMMENT = '${t.note}';`
    : `CREATE TABLE IF NOT EXISTS ${name} (\n  ${cols}\n);`;
}
const indexSql = (name: string) => Object.entries(TABLES[name].index ?? {}).map(([k, c]) => `CREATE INDEX IF NOT EXISTS ${name}_${k} ON ${name} (${c});`);
/** 建表语句：启动时自动执行；应用账号没有建表权限时，由 DBA 拿去手工执行 */
export const schemaSql = (dialect: SqlDb['dialect']): string => Object.keys(TABLES).flatMap(name => [tableSql(name, dialect), ...(dialect === 'sqlite' ? indexSql(name) : [])]).join('\n');
