# 稻米任务公告栏

面向大理在地社区的最小可用原型：把真实的乡村需求拆成可领取的任务，用乡建Dao 数字身份记录参与过程，用稻米积分购买生态农产，并可把任务成果分享到乡建社区广场。

本项目是从零实现的独立作品，没有复制参考游戏的代码，只遵循官方 `xjdao2025/integration` 的接口约定。

## 功能

- **任务公告栏**：6 条来自喜洲、周城、巍山、洱源等地的真实场景任务，含奖励、截止日、步骤、发布方。
- **任务闭环**：登录后领取 → 填写小结 → 标记完成 → 可选一键发布到乡建社区广场。
- **购买界面**：4 款生态农产 / CSA 商品，服务端定价，跳转 Rice 收银台，回跳后服务端查单与幂等交付。
- **注册**：未配置凭证时自动进入演示模式，可登录、领取 10 稻米、模拟收银台付款。
- **完整接入**：乡建Dao OAuth（授权码 + PKCE S256）、Semi OAuth、稻米积分收款、社区广场文字/文章卡片分享、Faucet 应用钱包发放，均按环境变量切换。

## 本地演示

需要 Node.js 22+，无需安装依赖。

```bash
npm start
# 打开 http://localhost:19600
```

演示模式流程：

1. 点击「登录」，选一个测试账号。
2. 在首页概览点「领取 10」，获得 10 稻米。
3. 到「任务公告栏」领取任务，再点「完成任务」，填写小结并勾选分享。
4. 到「稻米购买」选商品，进入模拟收银台，点「确认付款」后返回查看订单。

模拟服务页面会明确标注「仅用于本地开发演示」，不产生真实积分转账。

## 接入 xjdao.net 测试站

```bash
cp .env.test.example .env
```

填写三项关键信息：

1. **HTTPS 域名**：把域名反代到本服务，保留查询参数。示例用 `https://farm.example.com`。
2. **乡建Dao 登录**：向管理员登记应用，环境填「xjdao.net 测试站」，回调 `https://farm.example.com/auth/xjdao/callback`，scope `identity profile posts:write`。拿到 `XJDAO_CLIENT_ID` 和 `XJDAO_CLIENT_SECRET`。如果管理员未开放发帖权限，把 `XJDAO_SCOPE` 改成 `identity profile`。
3. **积分收款**：用收款账号登录 `https://xjdao.net/developer/payments`，注册积分支付应用，收款积分选 **稻米**，返回地址填 `https://farm.example.com/rice/return`，取得 `RICE_PAYMENT_KEY`。

然后：

```bash
set -a; . ./.env; set +a; npm start
```

测试积分资产 ID 为 `3mzxroabg7i5s`。任何乡建Dao 账号都能在 <https://point-demo.xjdao.net/faucet> 领 10 稻米。价格通过 `RICE_PRICE_DIVISOR=100` 缩小，100 显示为 1 稻米，足以完成付款验收。

## 切换到稻米积分

如果要收真实稻米：

```bash
cp .env.rice.example .env
```

然后：

1. 在 `https://xjdao.net/developer/payments` 注册收款应用时，**收款积分选「稻米」**；收款账号必须有稻米钱包。
2. 从应用卡片复制「查看密钥」的完整值 → `RICE_PAYMENT_KEY`。
3. 从应用卡片复制「积分 ID」→ `RICE_POINT_ID`。**不要沿用测试资产的 `3mzxroabg7i5s`**，否则查单会报资产不匹配。
4. `RICE_POINT_LABEL=稻米`，`FAUCET_CLAIM_URL` 留空，页面会自动隐藏「领取 10」按钮。
5. 回调和返回地址仍填你自己的 HTTPS 域名：`/auth/xjdao/callback`、`/rice/return`。
6. 付款账号需要持有稻米；不能用收款账号自己付款。

启动方式与上面相同。代码会走真实 Rice API：`POST /v1/payment-intents` 建单、跳 `https://xjdao.net/point-checkout/...`、回跳 `GET /v1/payment-intents/{id}` 查单并核验资产、金额、交易号后幂等交付。

> 若使用正式环境（非 `xjdao.net`），把 `XJDAO_*`、`RICE_*` 的 origin 改成实际分配域名，并确认该环境已给收款账号开通稻米资产与钱包。

## 注册入口与 Rice 付款增强

- 页面右上角「注册」按钮直接打开 <https://point-demo.xjdao.net/>，新用户可先注册乡建Dao 账号并领取测试积分。
- 建单前校验服务端定价；仅使用 `POST /v1/payment-intents` 和 `GET /v1/payment-intents/{id}` 两个官方商户接口。
- 校验收银台 origin 与 `/point-checkout/` 路径，避免被跳转到非 Rice 站点。
- 若配置了 `RICE_PAYEE_ACCOUNT_ID`，在建单、查单与交付前都会核对收款钱包 ID；未配置时按官方文档作为可选字段处理。
- Rice 的 `invalid_app_credential`、`idempotency_conflict`、`invalid_order`、`payee_unavailable` 等错误会转成可理解的提示。
- 同一商品存在待付款订单时复用仍有效的支付尝试；订单过期或关闭后会创建新支付尝试，并用 `retryOf` 保留与上一尝试的关联。
- 返回页必须登录且只能查看自己的订单；交付前逐项核对支付订单 ID、外部订单号、资产、金额、状态与交易 ID，并阻止同一交易号重复交付。
- 后台每 20 秒对未交付订单做有界查单，过期后仍做最后一次权威核验，用户不点「返回应用」也能恢复交付。

## 与 xjdao2025/integration 的接入对照

| 官方能力 | 本项目实现 | 关键配置 |
| --- | --- | --- |
| xjdao OAuth 登录 | `/auth/xjdao/start` → `/auth/xjdao/callback`，授权码 + PKCE S256，服务端换码并用 UserInfo 的 `sub` 建立会话 | `XJDAO_CLIENT_ID`、`XJDAO_CLIENT_SECRET`、`XJDAO_REDIRECT_URI` |
| Semi OAuth 登录 | `/auth/semi/start` → `/auth/semi/callback`，浏览器同意页与服务端 issuer 分开配置，按 `(issuer, sub)` 识别用户 | `SEMI_CLIENT_ID`、`SEMI_CLIENT_SECRET`、`SEMI_REDIRECT_URI` |
| 社区广场发帖 | `POST /v1/posts`，支持纯文字、HTTPS 文章链接卡片、稳定幂等键，保存 `uri`、`cid`、`post_url` | `XJDAO_SCOPE=identity profile posts:write` |
| 稻米积分收款 | `POST /v1/payment-intents` 建单，校验 checkout origin/path 后跳转；回跳 `GET /v1/payment-intents/{id}` 核验交付 | `RICE_PAYMENT_KEY`、`RICE_POINT_ID`、`MERCHANT_RETURN_URL` |
| Faucet 应用钱包 | `POST /v1/faucet-apps/{appId}/claims`，由服务端用可信 Rice 用户 ID 领取，重复领取沿用原交易 | `FAUCET_APP_ID`、`FAUCET_APP_KEY` |

登录页在只配置一种 OAuth 时直接进入；两种都配置时显示选择页。Semi 会话不能直接用于 Faucet 领取，因为官方要求领取账号必须是可信的 Rice 用户 ID；Semi 用户仍可在 Rice 收银台用自己的 Rice 会话付款。

### Faucet 应用钱包

按 `faucet-app-wallet.md` 用所有者 Rice 会话登记应用并预拨预算，将响应中的 `data.id` 与 `data.credential` 分别填入 `FAUCET_APP_ID`、`FAUCET_APP_KEY`。之后点击首页「领取」会直接调用官方领取接口，并在「我的记录」中只显示一次成功结果。未配置 Faucet 凭证但配置了 `FAUCET_CLAIM_URL` 时，按钮会打开公共领取页。

### 文章卡片分享

完成任务时的弹窗可填可选的 HTTPS 文章链接、标题和简介；提交后与任务小结一起发送至 `POST /v1/posts`。只填小结时仍为纯文字帖。社区发布要求客户端开通 `posts:write`，且令牌有效期 900 秒，过期后重新登录即可。

### 收款校验

建单响应会核对外部订单号、积分资产、规范金额、订单状态和收银台地址；查单交付前再次核对订单 ID、外部订单号、资产、金额、`succeeded` 状态与交易 ID。若配置 `RICE_PAYEE_ACCOUNT_ID`，建单和查单都要求返回一致的收款钱包 ID，缺失即拒绝交付。

## 验收清单

用**另一个**乡建Dao 账号作为付款人（不能与收款账号相同）：

- [ ] 点击登录，同意后回到首页，显示当前 handle。
- [ ] 领取一个任务并提交小结，勾选分享后能在「我的记录」看到帖子链接。
- [ ] 付款人在 Point Demo 领取 10 稻米。
- [ ] 购买「生态稻米试吃包」，进入 Rice 收银台，核对资产稻米、金额 1、收款方。
- [ ] 确认付款并点「返回应用」，页面显示付款成功，订单状态为已付款。
- [ ] 刷新返回页不会重复交付。
- [ ] 退出后用另一个账号登录，看不到前一个账号的任务和订单。

## 部署

推荐带持久卷的 Node 主机或容器：

```bash
docker build -t rice-task-board .
docker run -d --env-file .env -p 127.0.0.1:19600:19600 -v board-data:/app/data rice-task-board
```

外层用 Nginx / Caddy 终止 HTTPS 并反代所有路径到 19600，保留查询字符串。`PUBLIC_ORIGIN` 必须是浏览器实际访问的 HTTPS origin。

## 安全与已知限制

- 写接口校验 `Origin`；会话 cookie 在 HTTPS 下使用 `__Host-` 前缀、`Secure; HttpOnly; SameSite=Lax`。
- OAuth 使用一次性 `state` 和 PKCE S256；授权码只在服务端换取令牌。
- 支付按 Rice OpenAPI 校验订单 ID、外部订单号、资产、金额、`succeeded` 与 `transaction_id`；交易号只交付一次，并有 20 秒后台对账。
- 当前 `data/store.json` 是原子写入的演示存储。正式开放前请换成数据库，给交易号和订单交付加唯一约束，并把会话迁入 Redis/数据库。
- 任务奖励目前只记录进度，不自动发放链上积分；Faucet 应用钱包已可发放「领取积分」，任务奖励自动结算需另行配置发放规则。
- 实物商品的收货地址、发货与售后流程尚未实现，演示中只记录订单状态。

## 目录

```text
server.mjs          路由、会话、订单、回跳核验与后台对账
lib/config.mjs      环境变量与 URL 校验
lib/oauth.mjs       乡建Dao / Semi OAuth、登录、社区广场文字与文章卡片发帖
lib/rice.mjs        建单、查单、核验、模拟收银台
lib/store.mjs       JSON 原子存储
lib/tasks.mjs       任务与商品定义
public/index.html   单页界面
public/styles.css   样式
public/app.js       交互逻辑
test/e2e.mjs        端到端测试
```
