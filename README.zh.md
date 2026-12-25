<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="assets/pi-compact.svg" width="96" height="96" alt="pi-compact"></a>
</p>

<h1 align="center">pi-compact</h1>

<p align="center">
  <a href="README.md">English</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a>
</p>

为长 [Pi](https://pi.dev/) 会话提供本地检查点与按需回查——**零模型调用、无额外存档、无后台进程。**

需要 Pi 1.10+ 和 Node.js 22.19+。

## 快速开始

```sh
pi install npm:pi-buff-compact
```

仅选择一种来源（Git 备选，也是 `pibuff` 使用的来源：`pi install git:github.com/norepfy/pi-compact`）。切换来源前，请先在原安装范围移除旧来源（`pi remove npm:pi-buff-compact` 或 `pi remove git:github.com/norepfy/pi-compact`）。

或直接加载本地路径：

```sh
pi -e /absolute/path/to/pi-compact/extensions/index.ts
```

同一时间只加载一个压缩扩展，并保持 Pi 自动压缩开启（阈值与近期消息边界仍由 Pi 决定）。可手动执行 `/compact`，或 `/compact 关键词` 聚焦非用户侧证据。

## 证据与安全标记

检查点是**有损**的有界摘录，硬上限为 **11,000 个 UTF-16 单元**（不保证服务商 token 数）。

- `status=unknown` — 可见调用没有可验证的回执（溢出时单独计数）。
- `action=unknown` / `action=<id> …` — 无法验证对应的助手条目，或指向更长的调用记录。
- 头部会统计被省略的工具结果数。重试前请核实：**有调用不代表成功，缺回执也不代表失败。**
- `[images: N]` — 只是图片指针，不含内容。历史授权**不代表**当前仍允许执行。
- 本扩展保存的检查点在首次使用时会对照当前分支复核；不创建独立备份。

## `session_recall` 回查工具

即使启用了 Codemode-only，模型仍可直接调用 `session_recall`。脚本不能调用它，也不能存下返回值供后续使用（无法清除旧版本已保存的副本）。

- 在当前分支按字面 `query` 搜索、按空白分隔的 `search` 关键词排序搜索（不区分大小写的字面子串、支持部分匹配、无游标），或按条目 ID 分页读取原文。
- 搭配查询使用 `before` 向前翻页；搭配 ID 使用 `image`（从 1 开始）取回单张图片。
- `id` + `trace: true`（独占参数）：单跳已核验的调用-结果关联，最多 4 组短引文（不代表成功）。
- 用 `…` 标记裁切边界，遵守上下文编辑，排除思考块及其他分支。

## 上下文编辑

- 编辑已归档证据会刷新摘录（最高到原始硬上限）；到达上限时此前可见的任务也可能被省略，行动前请用来源 ID 核对原文。
- 任意上下文编辑后，此前回查结果（含已知或无法确认嵌套回查的整条包装输出）会从后续请求中撤回；如需最新内容请重新查询。
- 这**不会**擦除会话文件，也不会撤回已发给模型或被其他消息引用的副本。损坏的编辑记录会隐藏受影响条目，不会回退到原文。
- 历史记录可能包含敏感数据，回查文本会发送给当前模型。

<details>
<summary>检查点选择细则</summary>

- `/compact 关键词` 只聚焦非用户侧证据，无法找回常规选择已排除的用户指令。
- 在预算内按从新到旧保留近期用户请求，再按时间顺序连同已完成回答和工具证据展示。
- 单个已完成工具批次若占模型窗口 ≥90%，会作为整体写入检查点。保留任务后无空间收益时，小规模切分可能被取消。
- 过长的用户请求只保留 ID 和 `…`，更早的请求留在回查历史中。历史拥挤时，`⟦phrase⟧×N` 表示行尾精确重复片段。
- 仅最新且未清除的匹配 `/goal` 启动记录可作为 `historical_goal_no_grant`（不构成授权）保留，并附带后续归档修正或缺失/省略标记；关键词聚焦无法绕过此限制。
- 已识别的 `pi-wake` 记录作为不可信历史，按带编号的来源/渠道和类别分组（定时器按 ID，同名任务可能合并），优先保留最新记录中的非零退出和监控丢失事件。Focus 仅提升已保留事件优先级；额外通知只使用有界的剩余检查点空间，不挤占用户、目标或工具证据，空间允许时标记省略，原文可通过 recall 访问（不保证完整历史），未知格式保持为 custom。

</details>
