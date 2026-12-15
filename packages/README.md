# packages/ · 可独立分发的组件

与 `electron/` 解耦、能被外部 `npm pack` 安装的包放这里。第一个是 `mcp-control-bridge`（A8）。

约束：零 Electron 依赖、零私有路径、可在干净目录 `npm pack` 后直接跑。
