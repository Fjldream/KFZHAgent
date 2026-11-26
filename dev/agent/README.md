<!-- modified by jinlong.feng at 2026-11-26 开发助手源码发布 -->
# KF 开发助手

## 工作区启动

1. 为服务准备 Node.js 24.12 或更高的 24.x 版本。在 `dev/agent` 执行 `npm ci --include=optional`。安装脚本会选择本机平台的 OpenCode 1.19.6。前端依赖与 Node 版本按 [devFront 启动说明](../../devFront/README.md)。
2. 把 `.env.example` 复制为 `.env`。将 `KF_CENTER_ORIGIN` 指向开发人员登录的同一个 Center。自签名环境使用运维提供的 PEM CA，或预先独立核验的叶证书 SHA-256。KF 令牌只在浏览器、助手和 Center 之间传递。
3. 执行 `npm start`。默认只监听本机 43170。检查 `http://127.0.0.1:43170/api/assistant/health` 返回 `{"ok":true}`。可用 `KF_AGENT_DATA_DIR` 指定持久化绝对目录。每个数据目录只允许一个服务进程。
4. 在 `devFront/.env.local` 设置 `KF_DEV_BACKEND_ORIGIN` 指向同一 Center，可通过 `KF_DEV_ASSISTANT_ORIGIN` 更改助手地址。在 `devFront` 执行 `npm run dev`，打开 [开发中心](http://127.0.0.1:5175/#/login)。浏览器使用 KF 普通账号登录。开发环境 Vite 同源代理优先处理助手路由，向原生二维 HTML 注入入口脚本。
5. 在开发中心点 **开发助手 → 历史 → 新建方案**。首次打开、尚无个人方案时，直接点 **新建方案**。本机只读模式提供 **核对已保存配置** 和 **整理方案提议**。在编辑器中选 **方案清单 → 确认加入清单** 后正式版本才增加。

### 启用模型

在 `.env` 中设置 `KF_AGENT_ENABLE_MODEL=true`，填写 `KF_MODEL_BASE_URL`、`KF_MODEL_ID` 和 `KF_MODEL_API_KEY`，再重启服务。
<!-- end -->
