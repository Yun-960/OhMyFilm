# 参与开发 OhMyFilm

安装 Git、Bun 1.4.5 或更新版本，以及带 npm 的 Node.js 22.19 或更新版本。在项目目录运行：

```bash
bun install --frozen-lockfile
bun run dev
# 桌面开发模式
bun run dev:desktop
```

浏览器开发地址为 `http://127.0.0.1:43120`。首次启动会准备签名媒体插件。普通界面开发及测试可使用本地模拟数据。进行真实生成时，在设置中添加相应模型和凭据。

提交前运行类型检查、代码检查和涉及的回归测试：

```bash
bun run typecheck
bun run lint
bun run test -- test/film.test.ts test/film-workspace.test.tsx
```

在 PR 中说明改动、原因和验证结果。复现步骤、截图和日志请移除密钥及令牌。改动持久化数据时，验证已有项目能够读取。更多细节见[开发指南](../CONTRIBUTING.md)、[模块索引](README.md)和[桌面打包](desktop-releases.md)。
