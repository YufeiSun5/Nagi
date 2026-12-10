# 当前阶段

官方连接器独立维护在 [YufeiSun5/nagi-connectors](https://github.com/YufeiSun5/nagi-connectors.git)。Nagi 默认不附带连接器。ODBC、MySQL 和 PostgreSQL 由用户按版本安装，数据库操作通过本机 MCP 或连接专属身份码认证的 HTTP 接口执行。KH 后续定制。

连接器工具属于 Nagi 内置 MCP。已登录的云端用户通过配对设备的原有 MCP 隧道使用与本机相同的工具、参数和数据连接。局域网直连使用网卡 IP 和连接身份码；MCP 调用独立于局域网监听及身份码。

Nagi 首版采用 Electron、React、TypeScript、Vite、electron-vite 及 electron-builder，锁文件固定实际版本。MCP 使用官方 TypeScript SDK 与 loopback Streamable HTTP。浏览器资料以 Electron Session partition 隔离。

接管移动原 WebContentsView。桌面开关、MCP、browser-harness 共用席位写入控制。WOS 使用单独的代码适配与 1920 × 1080 CSS 视口。WOS4.5VSY 只读。活动事项见 [AI_BOARD.md](AI_BOARD.md)，对应验证方法见[架构契约](.ai/docs/architecture.md)。
