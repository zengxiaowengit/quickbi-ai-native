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
| 改标题、目录、配色、自动刷新 | `update_dashboard` |

`dims`、`measures`、`calc`、`filters`、`tips` 这些数组是整体替换的：要追加，先读出原来的，加上新的再传。`style` 只传要改的几项。

```json update_widget
{ "widget": "trend", "patch": { "lastYear": true, "style": { "note": "按开户日期统计", "legend": null } } }
```

改完用 `check_dashboard` 查一遍，把草稿链接给用户。

## 撤销和恢复

- 刚改错的：`undo`。
- 大改之前：`create_release` 存快照。改坏了用 `restore_release` 整体退回，会连带退回别的看板，要先问用户。
- 单张看板退回以前：`list_versions` 找版本，`get_version` 看差别，`restore_version` 恢复到草稿。
- 误删的看板：`list_deleted` 找到，`restore_version` 恢复。
- 不要这一轮改的：`discard_draft` 把草稿恢复成线上的样子，会丢掉别人没发布的修改，先问用户。

`delete_dashboard`、`delete_folder`、`delete_dataset`、`unpublish_dashboard` 只在用户明确要求时用。

## 发布和给人看

没发布的看板只有空间的成员看得到。用户说可以发布以后：

1. `list_user_roles` 列出用户角色和人数，问用户给哪些角色看。
2. `check_publish` 写上 `roles`。`errors` 要先解决，不然发布不了；`warnings` 逐条告诉用户。
3. 返回里有 `confirm` 时，把那句话原样告诉用户，等他同意。
4. `publish_dashboard` 写 `roles` 和 `note`；第 3 步同意了才写 `confirmed: true`。

- 搭建人只能发布和下线自己建的看板。别人建的，请建它的人或空间超管来。
- 要给某个人看，发布给他所在的用户角色。角色里有哪些人在管理控制台配，不在 ANBI 里改。
- 看的人能看到哪些行，由数据集的看数方式定，见下面。
- 发链接用 `share`，看板、一张图、一次问数的结果都行。链接不带权限，打开的人要自己能看这个看板；没发布的不能分享。链接都有期限，用户说了几天才写 `expires_days`，把到期日告诉他。

## 看数方式

写在数据集上，用到它的看板都跟着变：

| 看数方式 | 看的人看到什么 |
| --- | --- |
| 各看各的 `each`，默认 | 自己权限范围内的 |
| 大家看一样的 `same` | 能打开看板的人都看到全部 |

只有空间超管能改。先用 `check_dataset_view` 看影响，把哪些已发布的看板、多少人会受影响告诉用户，他同意后再用 `set_dataset_view`。改完马上生效，不用重新发布。

“大家看一样的”默认不给看的人看明细和导出。需要时空间超管用 `update_dashboard` 写 `detail: true`。
