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
pi install git:github.com/norepfy/pi-compact
```

以上是 `pibuff` 使用的 Git 来源。npm 版（`pi install npm:pi-buff-compact`）请使用 0.2.11 或更新版本。全局和项目请用同一来源。切换来源前，请先在原安装范围移除旧来源（`pi remove npm:pi-buff-compact` 或 `pi remove git:github.com/norepfy/pi-compact`）。

或直接加载本地路径：

```sh
pi -e /absolute/path/to/pi-compact/extensions/index.ts
```

同一时间只加载一个压缩扩展，并保持 Pi 自动压缩开启（阈值与近期消息边界仍由 Pi 决定）。手动压缩只需执行 `/compact`，无需参数。

## 证据与安全标记

检查点是**有损**的有界摘录，硬上限为 **11,000 个 UTF-16 单元**（不保证服务商 token 数）。

- `status=unknown` — 可见调用没有可验证的回执（溢出时单独计数）。
- `action=unknown` / `action=<id> …` — 无法验证对应的助手条目，或指向更长的调用记录。
- 空间紧张时优先保留当前请求点名目标的回执（优先于无关的更新非错误结果），再保留不同格式的结果，不靠特定状态词排序。头部会统计被省略的工具结果数。重试前请核实：**有调用不代表成功，缺回执也不代表失败。**
- `[images: N]` — 只是图片指针。用户请求中的图片会注明未展示，行动前请核对原图。附图本身不会隐藏先前的任务。历史授权**不代表**当前仍允许执行。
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
- 这**不会**擦除会话文件，也不会撤回已发给模型或被其他消息引用的副本。替换内容损坏时，交接摘要会标出缺口并保留无关证据，不会回退到原文或先前版本。
- 历史记录可能包含敏感数据，回查文本会发送给当前模型。

<details>
<summary>检查点选择细则</summary>

- 在预算内按从新到旧保留近期用户请求，再按时间顺序连同已完成回答和工具证据展示。
- 剩余空间可补入已保留请求之间的完整短工具结果。放不下全部时，切点后新录入的真实用户请求可改变补入哪些结果。本地复核不额外调用模型，也不改写已存检查点，但可能增加输入 token、降低前缀缓存复用率。
- 单个已完成工具批次若占模型窗口 ≥90%，会作为整体写入检查点。保留任务后无空间收益时，小规模切分可能被取消。
- 过长的用户请求只保留 ID 和 `…`，更早的请求留在回查历史中。历史拥挤时，`⟦phrase⟧×N` 表示行尾精确重复片段。
- 仅保留最新且未清除的目标，标记为 `historical_goal_no_grant`，不构成授权。若后续修正放不下，检查点会省略该目标或标明缺口。
- 转发的任务及改口与直接输入按同一时间线保留，放不下时标出缺口。同行评审、任务退出等事件只使用有上限的剩余空间，失败、中断、结果未知和答复优先于普通进展。省略的细节可用 recall 回查。

</details>

<details>
<summary>其他扩展可选用的历史标记</summary>

把以下 JSON 对象写入自定义消息的 `details.history`。重载后即使未加载原扩展也可读取，不要求订阅事件，不授予权限。

- `{kind:"request"}`：外部用户输入。`{kind:"control"}`：不进入检查点，但可回查。
- `{kind:"objective", id}`：先用同一 `customType` 在自定义记录的 `data.history` 中写入同一标记，每次使用新的非空 ID。只取最新配对，不带 ID 的标记表示清除。
- `{kind:"events", items:[{key,state,start,end,time?}]}`：按顺序指向消息字符串中的非空、互不重叠的 UTF-16 区间 `[start,end)`。分组键以来源区分（1–256 个单元），状态为 `progress`、`instruction`（转发的指令，按顺序保留，不去重）、`request`（仅事件）、`result`、`failure`、`interrupted` 或 `unknown`。事件每组保留最新记录（双方都有毫秒时间戳时按时间，否则按投递顺序）；独立结果使用不同键。批次标记无效或正文被编辑时按普通自定义消息处理。不会从标记中提取正文。

</details>
