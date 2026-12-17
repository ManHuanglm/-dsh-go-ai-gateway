# dsh-go-ai-gateway

把 [Android-AI-gateway](https://github.com/alarmedvine/Android-AI-gateway)（本机 AI 聚合网关）接进
**dsh-go 手机原生界面**的 DSH 插件：供应商额度、网关模型、调用记录，全部在手机上看。

## 自带 OpenAI 兼容账号（不依赖聚合网关 App）

插件自己实现了一个 DSH LLM 适配器，账号由你在 DSH 里直接添加，不经过 AI 聚合网关 App：

- 面板「我的账号」（对话详情 →「插件」页签）：填 名称 / Base URL / API Key / 模型，点「添加账号」
  - 模型名留空时自动请求 `<Base URL>/v1/models` 拉取
  - 添加后立即出现在 DSH 的模型选择器里，provider 名以 `aigw-` 开头（如 `aigw-1a2b3c4d`）
  - 列表里可点「删除」移除账号
- 也可以让模型调用工具：`aigw_accounts_list`、`aigw_account_add`、`aigw_account_remove`
- 账号保存在 `$DSH_HOME/ai-gateway/accounts.json`（**API Key 明文存储**，请勿分享该文件）
- 支持流式 SSE、非流式 JSON、工具调用（tool_calls）、推理内容（reasoning_content）、图片输入（模型声明支持时）

说明：插件不再内置各大厂（Trae / WorkBuddy / Loomy / 小浣熊）的 WebView 登录，那些账号仍需在 AI 聚合网关 App 里登录；
这里新增的是通用 OpenAI 兼容中转站账号，任何兼容 `/v1/chat/completions` 的服务都可用。

## 功能

| 位置 | 内容 |
| --- | --- |
| 输入框上方状态条 | `AI 网关：在线 · 今日 N 次`（离线显示 `AI 网关：离线`），每分钟刷新 |
| 胶囊「刷新网关」 | 立即重新探测并刷新，回报在线与今日请求数 |
| 胶囊「路由预览」 | 输入框里写模型名 → 点它，返回首选供应商、上游模型、候选顺序、选号策略 |
| 面板「网关总览」 | 在线状态、今日请求/Token/成功率、累计请求/Token、可用模型数 |
| 面板「供应商额度」 | 每个供应商的账号数、账号明细、剩余积分；「刷新额度」向各上游重新查询（积分/百分比按单位分别汇总） |
| 面板「网关模型」 | `/v1/models` 暴露的模型：id、显示名、供应商、上下文长度、能力（推理/工具/看图/音频） |
| 面板「调用记录」 | 最近 20 条调用：时间、模型、成功/失败、token、首字与总耗时、失败原因 |

面板在 **对话详情页「插件」页签** 与 **全部功能** 里；点击状态条直接打开「网关总览」。

## DSH 工具（模型可调用）

`aigw_status`、`aigw_probe`、`aigw_list_models`、`aigw_route`、`aigw_credits`、`aigw_usage`、`aigw_records`
——覆盖状态、模型列表、路由预览、额度、用量与调用记录。

## 关于「接入供应商」

网关的账号登录（Trae / WorkBuddy / Antigravity / ChatGPT / Loomy / 小浣熊 / 自定义中转站）发生在
**AI 聚合网关 App 里**，网关只把已登录账号的额度与状态通过本机接口开放出来，没有供外部新增账号的
HTTP 接口。所以插件能读取、能刷新额度，但**新增或删除账号要在手机 App 里操作**；登录完成后这里的
「供应商额度」会自动出现对应账号。

## 配置

默认连 `http://127.0.0.1:8790`（网关默认地址，本机调用免 Key）。要改地址或填 Key，在 profile 的
`cordis.patch.yml` 里给 `dsh-go-ai-gateway` 条目加：

```yaml
config:
  baseUrl: http://192.168.1.10:8790
  apiKey: ''
  timeoutSecs: 30
  recordLimit: 20
```

## 依赖

零 npm 依赖，只用 Node 内置 `fetch`；`schemastery` 存在时用它做配置校验，不存在时用内置的
Standard Schema 回退。

## 校验与测试

```sh
node "$DSH_HOME/skills/dsh-go-plugin/kit/bin/check.mjs" "$DSH_HOME/dsh-go/plugins/dsh-go-ai-gateway" --load
node "$DSH_HOME/dsh-go/plugins/local-ai-gateway/test/smoke.mjs"
```

## 安装与生效

**Git 方式（推荐，无需 npm 发布）**

```sh
dsh plugin --profile web add "git+https://github.com/ManHuanglm/-dsh-go-ai-gateway.git"
```

装完检查 `~/.dsh/profiles/web/package.json` 的 `dsh.profile.bundles` 是否包含 `dsh-go-ai-gateway`；
pnpm 有时只写 `dependencies` 不登记 bundles，缺了就补一行（否则引擎不会加载）：

```sh
node -e 'const fs=require("fs"),p=process.env.HOME+"/.dsh/profiles/web/package.json",j=JSON.parse(fs.readFileSync(p));const b=j.dsh.profile.bundles;if(!b.includes("dsh-go-ai-gateway"))b.push("dsh-go-ai-gateway");fs.writeFileSync(p,JSON.stringify(j,null,2)+"\n")'
```

**本地目录安装（开发用）**

```sh
dsh plugin --profile web add /root/.dsh/dsh-go/plugins/local-ai-gateway
```

更新到最新 Git 提交：

```sh
dsh plugin --profile web add "git+https://github.com/ManHuanglm/-dsh-go-ai-gateway.git"
```

装完在 dsh-go 的「引擎」页**重启引擎**（`lib/` 里的代码改动只有重启才生效）。

## 卸载

```sh
dsh plugin --profile web remove dsh-go-ai-gateway
```

## 免责声明

本插件只是本机 AI 聚合网关的客户端视图，不破解、不绕过任何上游限制；额度来自你自己账号的配额。
网关本身以非官方客户端形态复用登录态，可能不符合上游服务条款，风险由使用者自行承担；本项目不收集、
不上传你的对话或凭据。


## 插件市场

- **npm 包名**：`dsh-go-ai-gateway`（关键词含 `dsh-plugin`、`dsh-go`）
- **发布**：仓库 Actions 里的 `Publish to npm`，需要仓库 Secrets 里的 `NPM_TOKEN`
- **收录**：App → 设置 › 插件 › 插件市场 → 页面底部「提交插件」，填包名 `dsh-go-ai-gateway` 与仓库地址
- npm 发布后，社区目录（dshfind 覆盖全量 npm 包）可以直接搜到；官方 DSH Go 市场要走上面的提交入口
