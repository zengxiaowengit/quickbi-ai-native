// 旧库升级。启动时自动执行，做完一次以后再启动什么也不做：
// 1. 改名前的表叫 lb_*、dcbi_*，原样改名过来。
// 2. 没有空间的库：每张表加上 space，原来的内容都归统一空间（main）。看板上的“只按菜单”换成数据集上的“大家看一样的”。
// 会改表结构，升级前先备份。应用账号没有改表权限时，要由 DBA 执行。
import { resolveSettings, usedSets, type Dashboard, type Dataset } from '@anbi/core';
import type { SqlDb, SqlExec, SqlValue } from './db';
import { tableSql } from './schema';

const names = (db: SqlDb, x: SqlExec, table: string) => x.all<{ name: string }>(db.dialect === 'sqlite'
  ? 'SELECT name FROM pragma_table_info(?)'
  : 'SELECT column_name AS name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ?', [table]).then(rs => rs.map(r => r.name));

async function renameOldTables(db: SqlDb) {
  const exists = async (t: string) => (await names(db, db, t)).length > 0;
  for (const t of ['doc', 'doc_version', 'commit', 'release', 'pref', 'share']) {
    if (await exists(`anbi_${t}`)) continue;
    for (const old of [`dcbi_${t}`, `lb_${t}`]) {
      if (!(await exists(old))) continue;
      // 几个副本同时启动时只有一个能改成功，别的看到新表已经在了就行
      await db.exec(db.dialect === 'sqlite' ? `ALTER TABLE ${old} RENAME TO anbi_${t}` : `RENAME TABLE ${old} TO anbi_${t}`).catch(async e => { if (!(await exists(`anbi_${t}`))) throw e; });
      break;
    }
  }
}

/** 主键里也要有 space 的表 */
const KEYED: Record<string, string> = { anbi_doc_version: 'space, kind, id, version', anbi_release: 'space, id', anbi_pref: 'space, user_id', anbi_doc: 'space, kind, id' };
const VARCHAR = (n: number) => `VARCHAR(${n})`;

async function addSpaces(db: SqlDb) {
  if (!(await names(db, db, 'anbi_doc')).length) return;
  await db.tx(async x => {
    // 已经升过了；几个副本同时启动时，后拿到锁的也从这里返回
    if ((await names(db, x, 'anbi_doc')).includes('space')) return;
    const has = async (t: string, c: string) => { const cs = await names(db, x, t); return !cs.length || cs.includes(c); };
    const add = async (t: string, c: string, type: string) => { if (!(await has(t, c))) await x.run(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`); };

    // —— 谁建的：历史里第一版的保存人 ——
    await add('anbi_doc', 'owner_id', VARCHAR(64));
    await add('anbi_doc', 'owner_name', VARCHAR(64));
    const first = (c: string) => `(SELECT v.${c} FROM anbi_doc_version v WHERE v.kind = anbi_doc.kind AND v.id = anbi_doc.id AND v.version = 1)`;
    if (!(await has('anbi_doc_version', 'space'))) await x.run(`UPDATE anbi_doc SET owner_id = ${first('user_id')}, owner_name = ${first('user_name')}`);
    await moveAccess(x);
    await x.run('UPDATE anbi_share SET expires_at = ? WHERE expires_at IS NULL', [new Date(Date.now() + 365 * 86_400_000).toISOString()]).catch(() => { /* 还没有分享表 */ });

    // —— 加上空间 ——
    const space = `${VARCHAR(32)} DEFAULT 'main' NOT NULL`;
    await add('anbi_commit', 'space', space);
    await add('anbi_share', 'space', space);
    await add('anbi_ai_session', 'space', VARCHAR(32));
    if (!(await has('anbi_access_log', 'space'))) {
      await add('anbi_access_log', 'space', VARCHAR(32));
      await add('anbi_access_log', 'scope_key', VARCHAR(16));
      await x.run("UPDATE anbi_access_log SET space = 'main', account = CASE WHEN account = 'platform' THEN 'space' ELSE account END");
    }
    for (const [t, key] of Object.entries(KEYED)) {
      const cols = await names(db, x, t);
      if (!cols.length || cols.includes('space')) continue;
      if (db.dialect === 'mysql') { await x.run(`ALTER TABLE ${t} ADD COLUMN space ${space} FIRST, DROP PRIMARY KEY, ADD PRIMARY KEY (${key})`); continue; }
      // SQLite 不能改主键：建一张新的，搬过去
      await x.run(`ALTER TABLE ${t} RENAME TO ${t}_old`);
      await x.run(tableSql(t, 'sqlite'));
      await x.run(`INSERT INTO ${t} (${cols.join(', ')}) SELECT ${cols.join(', ')} FROM ${t}_old`);
      await x.run(`DROP TABLE ${t}_old`);
    }
    // 主题不分空间，从收藏里拆出来
    for (const r of await x.all<{ user_id: string; body: string; at: string }>("SELECT user_id, body, at FROM anbi_pref WHERE space = 'main'").catch(() => [])) {
      const { theme } = JSON.parse(r.body) as { theme?: string };
      if (theme) await x.run("INSERT INTO anbi_pref (space, user_id, body, at) VALUES ('', ?, ?, ?)", [r.user_id, JSON.stringify({ theme }), r.at]);
    }
    await x.run('DROP TABLE IF EXISTS anbi_menu_item');
  });
}

/** 看板上的 access 去掉，历史版本里的也去掉。用公共账号的看板，它的数据集改成“大家看一样的”；别的已发布看板也在用、原来按各人权限看的，不改，免得他们多看到数据。现在不认的系统设置（例如分享永久有效）换回默认值 */
async function moveAccess(x: SqlExec) {
  for (const r of await x.all<{ id: string; body: string }>("SELECT id, body FROM anbi_doc WHERE kind = 'settings' AND body IS NOT NULL")) {
    const saved = Object.entries(JSON.parse(r.body) as object), ok = saved.filter(([k, v]) => JSON.stringify((resolveSettings({ [k]: v }) as unknown as Record<string, unknown>)[k]) === JSON.stringify(v));
    if (ok.length < saved.length) await x.run("UPDATE anbi_doc SET body = ? WHERE kind = 'settings' AND id = ?", [JSON.stringify(Object.fromEntries(ok)), r.id]);
  }
  const same = new Set<string>(), boards = (await x.all<{ kind: string; body: string }>("SELECT kind, body FROM anbi_doc WHERE kind IN ('dashboard', 'published') AND body IS NOT NULL")).map(r => ({ kind: r.kind, ...(JSON.parse(r.body) as Dashboard & { access?: string }) }));
  for (const t of ['anbi_doc', 'anbi_doc_version']) {
    for (const r of await x.all<{ kind: string; id: string; version: number; body: string }>(`SELECT kind, id, version, body FROM ${t} WHERE kind IN ('dashboard', 'published') AND body LIKE '%"access"%'`)) {
      const { access, ...d } = JSON.parse(r.body) as Dashboard & { access?: string };
      if (!access) continue;
      if (t === 'anbi_doc' && access === 'menu') usedSets(d as Dashboard).forEach(k => same.add(k));
      await x.run(`UPDATE ${t} SET body = ? WHERE kind = ? AND id = ? AND version = ?`, [JSON.stringify(d), r.kind, r.id, Number(r.version)]);
    }
  }
  if (same.size) {
    const all = boards.filter(b => b.kind === 'published').length ? boards.filter(b => b.kind === 'published') : boards;
    for (const { access, ...d } of all) if (access !== 'menu') usedSets(d as Dashboard).forEach(k => same.delete(k));
  }
  const set = (t: string, body: string, id: string, version: SqlValue) => x.run(`UPDATE ${t} SET body = ? WHERE kind = 'dataset' AND id = ? AND version = ?`, [body, id, version]);
  for (const id of same) {
    const [r] = await x.all<{ version: number; body: string | null }>("SELECT version, body FROM anbi_doc WHERE kind = 'dataset' AND id = ?", [id]);
    if (!r?.body) continue;
    const body = JSON.stringify({ ...(JSON.parse(r.body) as Dataset), view: 'same', viewBy: '系统升级', viewAt: new Date().toISOString().slice(0, 10) });
    for (const t of ['anbi_doc', 'anbi_doc_version']) await set(t, body, id, Number(r.version));
  }
}

export async function upgrade(db: SqlDb) {
  await renameOldTables(db);
  await addSpaces(db).catch(async e => {
    // MySQL 改表不在事务里：两个副本同时启动时，慢的那个会报“列已经有了”，等快的做完就行
    if (db.dialect !== 'mysql' || (e as { code?: string }).code !== 'ER_DUP_FIELDNAME') throw e;
    for (let i = 0; i < 60; i++) { if ((await names(db, db, 'anbi_doc')).includes('space')) return; await new Promise(r => setTimeout(r, 1000)); }
    throw e;
  });
}
