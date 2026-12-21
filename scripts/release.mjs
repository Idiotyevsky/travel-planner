import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cargoTarget } from './release-build.mjs';
import { archiveRelease, checkRelease } from './release-archive.mjs';

async function main() {
  const { values } = parseArgs({ options: { check: { type: 'string' }, 'target-dir': { type: 'string' }, output: { type: 'string' } } });
  if (values.check) {
    if (values['target-dir'] || values.output) throw new Error('--check 只需要一个归档目录。');
    console.log(JSON.stringify(await checkRelease(resolve(values.check)), null, 2));
    return;
  }
  const { version } = JSON.parse(await readFile('package.json', 'utf8'));
  const target = join(values['target-dir'] ? resolve(values['target-dir']) : cargoTarget(process.env), 'release');
  const output = resolve(values.output || join('release', 'latest'));
  const usage = `# 拾途 · Soulway 使用说明

双击「拾途.exe」即可直接运行，或使用同目录的 Windows 安装程序安装。适用于 Windows 10/11 x64，运行依赖 Microsoft Edge WebView2。

## 首次配置

1. **AI 模型**：在「设置 → AI 模型」中填写你的 DeepSeek 或任意 OpenAI 兼容 API Key 并选择模型，密钥保存在 Windows 系统凭据管理器中。
2. **搜索与地图（可选）**：在「设置 → 搜索与地图」配置高德 Web 服务 / JS Key 可开启实景地图、真实路线耗时与天气；配置博查（Bocha）或 Tavily 密钥可增强联网检索。
3. **平台账号（可选）**：在「设置 → 平台账号」可按需登录携程、大众点评与小红书，登录态仅保存在本机隔离的 WebView2 目录中，不上传模型也不随行程导出。

## 核心体验

- **心旅室与长期记忆**：没想好去哪时可先在心旅室聊聊，自动记住你的出行偏好并推荐三地提案。
- **我的足迹**：在离线中国地图上点亮走过的省市与景点，主动推荐时自动避开已去过的城市。
- **四视角行程与便携折页**：每日行程、交通与住宿、行前准备、费用四个视角清晰分离，支持五种行程润色文风，一键导出适合离线阅读与 A4 打印的便携行旅折页。

更多开发与架构说明见项目根目录 README.md。
`;
  const result = await archiveRelease({ target, output, version, usage });
  console.log(JSON.stringify({ directory: result.directory, ...result.manifest }, null, 2));
}

await main().catch(error => { console.error(error.message); process.exitCode = 1; });
