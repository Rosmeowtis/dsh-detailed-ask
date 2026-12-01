# dsh-detailed-ask

`ask_user_question` 的详细版：同一张问题卡片，为每道题增加

- **把握程度滑块**：0–100%，默认 **100%**，每 5% 一档；
- **备注输入框**：可留空，用于填写前提、顾虑或其它考虑。

Agent 在收到答案的同时，也收到你对这个回答有多确定、以及你额外写下的内容，于是可以确认自己把握不足的假设、准备退路，或把备注里的考虑纳入决策，而不是只读选项标签。

## 结果形状

原版返回：

```json
{ "answers": [{ "id": "cleanup", "selected": ["No, keep them"] }] }
```

本插件在其后追加两项（仅对真正作答的题目）：

```json
{
  "answers": [
    {
      "id": "cleanup",
      "selected": ["No, keep them"],
      "confidence": 55,
      "note": "只有在确认备份完成后才允许删除"
    }
  ]
}
```

- `confidence`：0–100 的整数，100 表示非常确定，缺省即 100。
- `note`：用户填写的备注，留空时不出现。
- 被跳过的题目仍是 `{ "id": "...", "selected": [] }`，不带 `confidence`，与官方语义一致。

## 使用

1. 在 **插件** 页面安装本 bundle（或在 profile 的 `cordis.patch.yml` 中插入 `dsh-detailed-ask`）；
2. 安装即刻生效：当前会话下一步就会用上新的工具定义（插件加载时会给已存在的 Agent 补注册）。
3. Agent 调用 `ask_user_question` 时，输入框位置会出现带滑块与备注的卡片。
4. 多题时卡片像原版一样**一次只显示一题**：右上角是 `‹ 第 i / n 题 ›` 与翻页箭头，底部圆点表示每题进度（实心=已答、半透明=已跳过、空心=未作答、描边=当前题），点圆点可跳转；未答完时点「提交回答」会跳到第一道未答题；没有选项的题目输入框标签是「你的回答」。

### 从 GitHub 安装

本仓库未发布到 npm，按本地目录安装：

```sh
git clone https://github.com/Rosmeowtis/dsh-detailed-ask.git
```

然后在 **插件** 页 → **添加插件** 选择克隆下来的目录（或用 `plugin_manager` 的 `install_bundle`，target 为绝对路径）。安装后无需重启 dsh。

## 实现

- **Host 半侧**（`index.js`）：在 `agent/created` 时把同名 `ask_user_question` 工具注册到该 Agent 自己的作用域层，覆盖 preset 里的原版工具（与 hashline 系列工具相同的覆盖方式）；工具调用 `ctx.userQuestions.ask()`，并把答案里的 `confidence` / `note` 透出到结果中。
- **Client 半侧**（`client/index.js`）：接管 `conversation.composer` 座位，作为 `user-questions/request` 的应答方渲染卡片、提交答案；同时通过 `registerPendingInteraction` 把卡片交给聊天输入区。

这两处是配套的：卡片收集的额外字段由本 bundle 的工具读出来交给模型。

## 限制

- 只实现了**阻塞模式**（官方 preset 的默认 `mode: legacy`）。若 preset 把 `tool-ask-user` 设为 `mode: timed`，卡片会在前台等待窗口结束时失效，之后无法再补答。
- 工具的覆盖发生在 `agent/created`；插件加载（安装/重载）时还会遍历 `ctx.agents.list()` 给**已经存在**的 Agent 补注册，所以当前会话在下一步就能用上新工具，无需重开会话。
- 计划评审（`plan-review` intent）与审批类卡片在本插件里以通用选项列表呈现：仍返回原选项标签，但没有原版计划卡片的外观。
- 草稿只保存在当前浏览器页面内，跨设备/浏览器不共享。
- 关闭插件后，原版问题卡片与工具立即恢复。

## 自测

`node test/host-smoke.mjs` 校验 Host 半侧：工具定义的形状、参数校验，以及 `confidence` / `note` 的透出（含跳过题目与越界把握程度）。

`node test/client-smoke.mjs` 校验 Client 半侧：卡片是否只认领自己的 pending interaction、提交后是否以 `{ answers: [...] }` 结束 Host 等待、取消与中止的拒绝码，以及插件卸载时的委派。

插件的 Host 半侧在加载时会给已存在的 Agent 补注册；如果某个 Agent 的层注册失败（会记一条 warn），它继续用原版工具，这时卡片收集的滑块与备注会被原版工具丢弃。
