# 静航项目入口

静航是由 Electron Chromium 承载的 macOS 浏览器。Codex 经本机 MCP 使用，用户经桌面管理窗口接管。实现与验证在 Nagi。WOS4.5VSY 作为只读参考。

- 定位入口、修改行为或运行验收前，读[架构、功能地图与验证契约](.ai/docs/architecture.md)相关章节。
- 修改模块依赖、槽位与账号写入规则前，读[可执行实施约束](.ai/instructions/implementation.md)。
- 在 [AI_BOARD.md](AI_BOARD.md) 查活动工作，在 [MEMORY.md](MEMORY.md) 查当前有效决定。
- 常规验证使用 `npm run typecheck`、`npm run test:unit`，再走相关真实应用旅程。打包和连通性命令见 [README](README.md)。
