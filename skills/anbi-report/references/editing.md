# 改看板、发布、分享

## 先读再改

- 用户给了链接：`#` 后面、`?` 之前的部分是看板 id。没给就用 `list_dashboards` 按名称找。
- `open_dashboard` 打开，`get_state` 读出组件的完整写法（组件多时用 `widgets` 只读要改的）。用户说“这个图”“选中的”，看返回的 `selected`。
- 别人的看板，确认用户要改的就是它，再动手。

## 改

| 要做的事 | 命令 |
| --- | --- |
| 改一个组件 | `update_widget`，`patch` 只写要改的，去掉某项写 `null` |
| 一起改几个 | `update_widgets`，改法一样写 `widgets` + `patch`，不一样写 `items` |
| 加组件、加页签、加条件 | `add_widget`、`add_tab`、`add_control` |
| 换顺序、换页签、调位置 | `move_widget`、`arrange_widgets`、`auto_layout` |
| 改标题、目录、自动刷新、用谁的账号 | `update_dashboard` |

`dims`、`measures`、`calc`、`filters`、`tips` 这些数组是整体替换的：要追加，先读出原来的，加上新的再传。`style` 只传要改的几项。

```json update_widget
{ "widget": "trend", "patch": { "lastYear": true, "style": { "note": "按开户日期统计", "legend": null } } }
```

改完用 `check_dashboard` 查一遍，把草稿链接给用户。

## 撤销和恢复

- 刚改错的：`undo`。
- 大改之前：`create_release` 打标签。改坏了用 `restore_release` 整体退回，会连带退回别的看板，要先问用户。
- 单张看板退回以前：`list_versions` 找版本，`get_version` 看差别，`restore_version` 恢复到草稿。
- 误删的看板：`list_deleted` 找到，`restore_version` 恢复。
- 不要这一轮改的：`discard_draft` 把草稿恢复成线上的样子，会丢掉别人没发布的修改，先问用户。

`delete_dashboard`、`delete_folder`、`delete_dataset`、`unpublish_dashboard` 只在用户明确要求时用。

## 发布和给人看

- 没发布的看板只有能编辑的人看得到。`publish_dashboard` 之后，看的人打开就是最新内容。
- 谁能打开看板，由平台的菜单权限管，不在 ANBI 里设置。要给某个人看，请管理员把菜单分给他。
- 打开之后看到哪些数，默认按打开人自己的账号；`update_dashboard` 的 `access` 可以改成用公共账号，所有能打开的人看到一样的数，改之前要用户确认。
- 只想发一张图或一次问数的结果：`share`，手机能打开。用户说了有效期才写 `expires_days`。
