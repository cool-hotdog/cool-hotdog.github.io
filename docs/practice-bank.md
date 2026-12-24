# 题目存档

`/practice/` 出的题通过核验后自动入库，存在 Worker 的 Durable Object（SQLite）里，重新部署不会丢。没通过核验的不存；不是本服务出的题也不存。代码在 `server/bank.mjs`。

## 字段

| 字段 | 内容 | 谁填 |
| --- | --- | --- |
| `difficulty` | 1–5 星 | 先由复核模型估，盲测做完后换成实测星级 |
| `difficultySource` | `review` 模型估 / `blind` 盲测实测 / `manual` 人工改过（盲测不覆盖） | 系统 |
| `blindState`、`blind` | 盲测状态（`pending` / `done` / `failed`）和结果：星级、面板平均得分、各考生得分、`keyCheckOk`、原模型估值 | 盲测 |
| `category` | 题目分类（领域），与金科题库平台的 18 个分类一致；都不沾边时是实际学科名，上传前要改 | 复核模型 |
| `tags` | 1–3 个考点 + 领域 | 复核模型 |
| `material` | 所传 PDF 的类型：课件 / 往年题 / 教材 / 其他 | 复核模型 |
| `sourceType`、`sourceLabel` | 平台的题目来源类型（`000` 自主出题、`100` 教科书无答案、`110` 教科书有答案、`010` 公开题库、`001` 教师题库）和来源说明 | 入库时为空，上传题库时填 |
| `level` | 低阶 / 高阶 / 混合 | 出题设置 |
| `topic` `stem` `options` `summary` `pages` `refs` | 题目本身；每个选项带对错和解析 | 出题模型 |

模型给的标签缺失或越界时该字段为空，题目照样入库。

## 难度盲测

Worker 在后台按金科题库主流程的方法实测难度（`server/difficulty.mjs`），旧存档也会补测。同学不用等它。

等题出完才开始：全站没有进行中的出题任务、并安静 1 分钟后才测。一次测 2 道。

出题优先：

- 有人开始出题，正在进行的盲测立即中断（不计尝试次数），安静下来后重做。
- 当天用量过了 `DAILY_TOKENS` 的一半，暂停盲测。
- doubao-seed-2.1-pro 或 deepseek-v4-flash 的钱包余额低于 300 万 token，或查不到余额，暂停盲测。

- 考生：doubao-seed-2.1-lite、deepseek-v4-flash、doubao-seed-2.1-pro，都不开思考，各做 2 次。
- 计分：全对 1 分，只漏选 0.5 分，错选、空选、选 F 得 0 分；三个考生的均分再取平均。
- 星级：均分 ≥0.9 为 1 星，≥0.75 为 2 星，≥0.55 为 3 星，≥0.3 为 4 星，其余 5 星。分界线是临时值，待人工打星校准。
- 答案键复核：deepseek-v4-flash 开思考做 2 次，任一次不通过则 `keyCheckOk` 为 false，需人工核对。不影响星级。
- 失败的题过一阵重试，最多 5 次；网关额度不足时暂停 1 小时，不计次数。
- 用量计入 `DAILY_TOKENS`，每题约 1–1.8 万 token。

## 配置

在 Cloudflare 后台该 Worker 的「设置 → 变量和机密」添加运行时密钥 `BANK_TOKEN`（自己定一串长随机字符）。没配时照常入库，只是读不出来。`/health` 的 `bankSet` 显示是否配好。口令不要写进网页或仓库。

## 调用

```bash
API=https://cool-hotdog-github-io.jamesliang2007.workers.dev/api/bank
AUTH="Authorization: Bearer $BANK_TOKEN"

curl -H "$AUTH" "$API?limit=200"                                   # 按入库顺序，每页最多 200
curl -H "$AUTH" "$API?after=200"                                   # 下一页：after 填上一页返回的 next
curl -H "$AUTH" -G "$API" --data-urlencode "tag=贝叶斯公式" -d difficulty=4
curl -H "$AUTH" "$API?sourced=0"                                   # 还没填来源的
curl -H "$AUTH" "$API?difficultySource=blind"                      # 只要实测过难度的
curl -H "$AUTH" "$API?keyCheck=0"                                  # 盲测时答案键存疑的
curl -H "$AUTH" "$API/<id>"                                        # 单题
curl -H "$AUTH" -X PATCH "$API/<id>" -d '{"sourceType":"010","sourceLabel":"某校 2023 期末"}'
```

筛选参数：`category` `difficulty` `difficultySource` `keyCheck` `level` `material` `tag` `sourceType` `sourced`，可叠加。`PATCH` 可改 `difficulty` `category` `tags` `sourceType` `sourceLabel`。

## 前端可选改动

`verify` 任务可以多传 `refs`（形如 `[{ "file": "lec04.pdf", "page": 7 }]`，最多 6 条），题目就会记下出自哪个文件第几页，文件名也会帮模型判断 `material`。不传也能入库。
