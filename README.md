# local-ai-gateway

把 [Android-AI-gateway](https://github.com/alarmedvine/Android-AI-gateway)（本机 AI 聚合网关）接到 dsh-go 的本地插件。

## 功能

- **输入框上方状态条**：`AI 网关：在线 · 今日 N`（离线时显示 `AI 网关：离线`），每分钟自动刷新，点按打开面板。
- **输入框上方胶囊「刷新网关」**：立即重新探测并刷新数据。
- **原生面板「AI 聚合网关」**（对话详情页「插件」页签 / 全部功能）：
  - 网关在线/离线
  - 今日请求、今日 Token、累计 Token、缓存命中率
  - 网关地址、可用模型数、有余额的供应商
  - 各供应商积分表（Trae / Loomy / WorkBuddy / 小浣熊 …）
  - 刷新按钮
- **DSH 工具**：`aigw_status`、`aigw_list_models`、`aigw_route`、`aigw_probe`，让模型可以查询网关状态、模型列表、路由候选和健康状态。

## 配置

默认读取 `http://127.0.0.1:8790`（网关默认地址，本机免 Key）。如需改成局域网地址或填 Key，可在 DSH 的插件配置里提供：

```yaml
baseUrl: http://192.168.1.10:8790
apiKey: ''
timeoutSecs: 30
```

## 依赖

只需要手机上运行 AI 聚合网关 App 并启动服务即可。插件零 npm 依赖，使用 Node 内置 `fetch`。

## 校验

```sh
node "$DSH_HOME/skills/dsh-go-plugin/kit/bin/check.mjs" "$DSH_HOME/dsh-go/plugins/local-ai-gateway" --load
```

## 安装

```sh
dsh plugin --profile web add "$DSH_HOME/dsh-go/plugins/local-ai-gateway"
```

## 推到 GitHub

本仓库已初始化好 git，并设好 `origin` 占位地址（`https://github.com/USERNAME/dsh-go-ai-gateway.git`）。在 GitHub 上新建空仓库 `dsh-go-ai-gateway` 后，在插件目录执行：

```sh
cd /root/.dsh/dsh-go/plugins/local-ai-gateway
git remote set-url origin https://github.com/<你的用户名>/dsh-go-ai-gateway.git
git push -u origin main
```

如果不方便输密码，用 Personal Access Token 即可（或先在手机端 GitHub 登录后再推）。

## 本地安装（dsh-go）

```sh
dsh plugin --profile web add /root/.dsh/dsh-go/plugins/local-ai-gateway
```

装完在 dsh-go 的「引擎」页重启引擎，输入框上方出现「AI 网关」状态条和「刷新网关」胶囊，面板在 对话详情 →「插件」页签 →「AI 聚合网关」。
