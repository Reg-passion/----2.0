# 复刻清单 ①：AI 生成思维导图模块

> 证据全部来自该 APK 的**明文产物**（Manifest、解码后的 layout、`res/values/strings.xml`）。
> 方法体仍在 360 专业版密文里，本文不含任何反编译代码，只含我从结构与文案推导出的功能模型。
> 复核路径：`tools/_out/zizbnea_2.6.3/resources/`（jadx 产物）、`_re/AndroidManifest_decoded.xml`、`_re/mm_strings.txt`

---

## 0. 一句话结论：它是"后端出图"，不是本地算法

最强的一条证据：`mindmap_detail_url_empty` = "导图地址为空，请稍后重试"。

**"导图地址"** 说明生成结果是一个 **URL**，客户端拿到地址后加载展示，而不是在本地把树算出来再画。这和另一条观察互相印证：`activity_mind_map_home.xml` 里**没有任何自定义画布 View**（只有 `CornerTextView`/`ImageView`/`TextView`），而 layout 里出现的原生能力全在别处（`libgraphics-core.so`、`libink.so` 服务于手写批注模块）。

推论：AI 建树 + 布局渲染发生在服务端。所以这个模块**没有"算法"可抄** —— 我们能复刻的是产品形态和交互模型，生成与渲染必须我们自己实现（正好是你项目 `packages/core` 在做的事）。

---

## 1. 模块骨架（明文可见）

**Activity（2 个）**
- `com.user.mindmap.home.MindMapHomeActivity` —— 功能入口页
- `com.user.mindmap.MindMapDetailActivity` —— 展示生成结果（承载 URL）

命名空间 `com.user.mindmap.*` 是模板的业务模块之一，和 `com.qwwz.recite.*`、`com.dopdxd.*` 并列。注意外层马甲包把 1056 个类名混淆成随机串，但**这个模块的类名没被混淆**。

**layout（8 个）**

| 文件 | 角色 |
|---|---|
| `activity_mind_map_home` | 主页：标题 + 开始生成 + 当前导图卡（范围/层级）+ 新建/列表入口 |
| `mindmap_dialog_create` | 生成范围选择弹层（标题「请选择要生成的范围」，RecyclerView + SmartRefreshLayout + 下一步） |
| `mindmap_dialog_list` | 导图列表弹层（RecyclerView + 确定） |
| `mindmap_dialog_more` | 单条记录的操作面板，**只有两项：重命名、删除** |
| `mindmap_item_option` | 范围选项行（图标 + 文本 + 分隔线） |
| `mindmap_item_record` | 记录行（图标 + 标题 + 状态角标 + 元信息两行 + 两个操作图标） |
| `mindmap_dialog_generate_success` | 成功态弹层 |
| `mindmap_dialog_generate_fail` | 失败态弹层 |

---

## 2. 还原的交互流程

```
MindMapHomeActivity
 ├─ 当前导图卡：显示「范围」+「层级」，按钮「开始生成」
 ├─ 「新建导图」→ mindmap_dialog_create
 │      第 1 步  选页范围（列表分页加载：正在加载… / 加载失败，点击重试 / 点击加载更多）
 │      第 2 步  「选择AI生成层级」（N 级）
 │      「下一步」→「开始生成」→ 正在创建…
 │      产物写入 导图列表
 └─ 「导图列表」→ mindmap_dialog_list（mindmap_item_record）
        每行：第X页 · N级 · 时间 + 状态角标 + [查看] [更多]
        「更多」→ 重命名 / 删除（删除有二次确认）
        点「查看」→ MindMapDetailActivity(导图地址 URL)

生成结束 → 成功弹层「立即查看」/ 失败弹层「重新生成」
```

## 3. 状态机（4 态，从文案精确推出）

| 状态 | 文案 | 备注 |
|---|---|---|
| 生成中 | `mindmap_status_generating`「生成中」/ `mindmap_creating`「正在创建…」 | 列表内实时展示 |
| 成功 | `mindmap_status_…`（无独立键）+ 弹层「生成成功」 | 带页区间 |
| 失败 | `mindmap_status_failure`「生成失败」+「重新生成」 | **可按页区间重试** |
| 空/异常 | `mindmap_detail_url_empty`、`mindmap_retry_failed` | 地址未就绪、重试也失败 |

## 4. 数据模型（从格式串反推字段）

`mindmap_record_meta` = `第%1$s页 · %2$d级 · %3$s`
`mindmap_record_count_meta` = `导图范围： %1$d页 %2$d级`
`mindmap_pages_format` = `生成范围：第%1$s页`
`mindmap_level_format` = `%1$d级`
`mindmap_generate_success_range` / `failure_range` = `第%1$d页至第%2$d页…`

→ 一条导图记录至少含：`name`（可重命名，非空 + 内容合规校验 `mindmap_name_sensitive`）、`pageFrom`/`pageTo` 或页集合、`level`（生成深度）、`createdAt`、`status`、`detailUrl`。

## 5. 最有价值的设计洞察：**"页"是一等公民**

生成单位不是"整本书"也不是"某个节点"，而是**页码区间**，并且失败也是**按页区间**返回的。这带来三个后果：

1. 粒度可控 —— 用户能对小范围试生成，成本低、反馈快
2. 部分成功是常态 —— 状态必须挂在区间上，而不是全局布尔
3. 重试是区间级操作 —— 不必整体重来

这恰恰是你现在缺的：你的模型是「节点 + 笔记」，讲义切块出来的粒度是"块"，没有和**原始页码**绑定。把"块 ↔ 页"这层映射建起来，上面这套区间生成/区间重试就能直接落到你的 core 里。

## 6. 我们必须在设计上自作的决定（对方代码看不到）

| 问题 | 说明 |
|---|---|
| 页范围 → 树结构 | 服务端做了什么完全未知：抽取？大纲归纳？我们只能自己定 |
| 层级语义 | 「N 级」是深度上限还是分支宽度上限，文案分不出来 |
| 布局算法 | 导图怎么排版（径向/侧向/正交）无从 UI 推出 |
| 分页拉页 | `SmartRefreshLayout + RecyclerView` 说明教材页是服务端分页 |
| 内容合规 | `文本不合规` 说明有审核环节，本地版可以不做 |

## 7. 落到你项目要动的地方

- `packages/core`：给笔记块加 `page` 溯源字段；新增 `MindMapRecord`（name/pageFrom/pageTo/level/status/createdAt）+ 区间生成状态机
- `packages/ui`：导图列表弹层（对应 `mindmap_item_record`）+ 生成范围选择弹层 + 成功/失败区间弹层；「更多」面板只做重命名/删除两项
- `apps/desktop`：把"开始生成"接进现有编辑模式，生成结果落成你已有的节点+笔记关联，而不是 URL

> 关键差异：他们没有本地生成能力，你有。复刻时**不该照搬"返回 URL"**，而是把页区间喂给你自己的 `core` 生成器。

## 8. 顺带的安全发现（与本功能无关，供你判断）

`res/values/strings.xml` 里的 `yvi_tiedmapl` 存的是一个 **base64 形态的不透明令牌**（键名做了随机化混淆，与马甲包 Activity 命名风格一致）。把疑似凭证塞进资源表而非 native 层，是不该做的做法 —— 值我不在这里展开，只记键名与现象。你自己项目的 `packages/*` 里如果有类似配置，值得顺手排查。

---

## 9. 建议的下一步

先只做**最小闭环**，验证"页区间 → 树"这条链路，不碰列表/重命名/删除：

1. `core`：`MindMapRecord` 类型 + 区间状态机 + 一个可替换的 `generate(range, level)` 接口
2. `core`：先用**规则版生成器**（讲义块的标题层级 → 树），把接口跑通
3. `ui`：范围选择弹层 + 开始生成 + 成功/失败区间提示
4. 之后再决定第 2 步接 LLM 还是继续规则

这样即使后面换成真 AI 生成，前面的壳都不用扔。
