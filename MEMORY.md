# 当前阶段

Nagi 首版采用 Electron、React、TypeScript、Vite、electron-vite 及 electron-builder，锁文件固定实际版本。MCP 使用官方 TypeScript SDK 与 loopback Streamable HTTP。浏览器资料以 Electron Session partition 隔离。

接管移动原 WebContentsView。桌面开关、MCP、browser-harness 共用席位写入控制。WOS 使用单独的代码适配与 1920 × 1080 CSS 视口。WOS4.5VSY 只读。活动事项见 [AI_BOARD.md](AI_BOARD.md)，对应验证方法见[架构契约](.ai/docs/architecture.md)。
