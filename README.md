<div align="center">
  <img src="public/favicon.svg" alt="拾途" width="68" height="68" />
  <h1>拾途 · Soulway</h1>
  <p><strong>把时间留给旅行。</strong></p>
  <p>你的 Windows 桌面 AI 旅行助手。陪你选目的地、查攻略，把想去的地方串成一条顺路的行程。</p>
  <p>
    <a href="https://github.com/Idiotyevsky/travel-planner/releases"><strong>下载 Windows 版</strong></a>
    &nbsp; · &nbsp;
    <a href="docs/media/shitu-soulway-promo.mp4"><strong>观看 45 秒短片</strong></a>
    &nbsp; · &nbsp;
    <a href="#开始使用">开始使用</a>
  </p>
</div>

[![拾途产品短片，点击观看](docs/media/shitu-soulway-cover.jpg)](docs/media/shitu-soulway-promo.mp4)

## 下一站，去哪里？

> 想出去走走。只有三天，想找个地方晒晒太阳，喝喝茶，早上也不用赶着起床。

打开 **心旅室**，从这样一句话聊起。拾途会给你几个不同的去处，说说各自好在哪里、路上要花多久、哪一个更适合这次假期。

有了心仪的城市，就带着刚聊过的想法开始规划。

![心旅室根据对话推荐三个目的地](docs/media/preview-counsel.jpg)

## 在成都，给草堂留半天

翻了十几篇攻略，收藏夹里全是想去的地方。真到了成都，你最期待的，也许只是沿着竹径慢慢走，再坐下来喝碗茶。

拾途会查地图、读攻略和旅行笔记，把附近的去处分成一组。点开一个景点，先看看实景、游玩时长和别人的体验，再把最期待的地方标为「必去」，其余喜欢的标为「想去」，有空再安排。

选好后，先看一版路线初稿。哪天适合去草堂，浣花溪能不能顺路走一走，住在哪一带更方便，都可以在这里和拾途商量。

![成都景点推荐，按片区浏览并查看预计游玩时间](docs/media/chengdu-places.png)

## 一边看时间，一边看路线

早上从通惠门出发，上午逛草堂，午饭后沿浣花溪散步。点一下时间线上的地点，就能在右边的路线图里找到它。切到明天，地图也跟着换。

![拾途每日行程，左侧是时间线，右侧是当天路线](docs/media/preview-plan.jpg)

> “第二天晚饭后想直接回酒店。草堂和午餐照旧，其他两天别动。”

把这句话告诉 **旅行顾问**。它可以只改第二天的晚上，留住你已经满意的安排。改完想换回原来的计划，也可以撤回。

## 出发前，心里有数

| 想知道什么 | 去哪里看 |
| --- | --- |
| 住哪儿，出门更方便？ | **交通与住宿**里，结合每天的路线选片区，比较房型、早餐和取消条件。 |
| 这趟旅行，两个人要花多少？ | **费用**里，房费、车票、餐饮和游玩分开列。查到的报价、预估开销和待查项目一眼能分清。 |
| 还有什么没准备好？ | **行前准备**里，查门票预约、看出行提醒，收拾行李时顺手勾掉装好的东西。 |

### 装进手机，或印在纸上

把每天的路线、行前清单和预算排成一份 **便携折页**。存成离线网页，路上没信号也能翻。喜欢纸张的手感，就用 A4 纸印一份，夹进随身的书里。

![便携折页预览，可选择路线图、行李清单和预算明细](docs/media/preview-booklet.jpg)

## 走过的地方，慢慢点亮

在 **我的足迹** 里点亮去过的城市，记下喜欢的街巷和想再去的地方。以前的旅行也能补上，粘贴一串城市名就好。

下一次聊起旅行，你可以让拾途多推荐没去过的城市，也可以回到熟悉的地方，换条路走走。

![我的足迹，按省份点亮去过的城市](docs/media/preview-footprints.jpg)

## 开始使用

1. **打开拾途。** 在 [Windows 发布页](https://github.com/Idiotyevsky/travel-planner/releases) 选择安装程序或便携版。支持 Windows 10 / 11 x64，运行需要 Microsoft Edge WebView2。
2. **先逛一逛。** 点击「新建旅行 → 查看示例」，无需配置模型即可体验内置行程、路线和便携折页。
3. **规划自己的旅行。** 在「设置 → AI 模型」填写模型服务的 API Key，选择模型并测试连接。可以使用 DeepSeek 或支持工具调用的 OpenAI 兼容服务，用量按服务商规则计费。

<details>
<summary><strong>按你的习惯设置拾途</strong></summary>

- **旅行偏好**　常从哪里出发、喜欢怎样的节奏，可以留在「我的档案」里。新旅行会沿用适合的偏好，出发前可以调整，或选择「本次不用」。
- **行程文风**　在「规划与文风」中选择古朴典雅、现代简约、热情开朗、干练实用或松弛随笔，也可以补充自己的写作偏好。
- **模型分工**　可分别设置主力规划模型和轻量顾问模型，按需要选择调研深度。

![设置中的行程文风选项](docs/media/preview-settings.jpg)

</details>

<details>
<summary><strong>地图、搜索和旅行平台需要单独配置吗？</strong></summary>

这些都是可选连接。按需要在「设置」中开启即可。

- **搜索与地图**　高德 Web 服务用于查地点和路线，地图 JS 服务用于查看实景地图。还可以接入博查或 Tavily 补充网页搜索。
- **平台账号**　按需登录携程、大众点评或小红书，方便拾途查阅房型报价、餐厅信息和旅行笔记。能读到的内容取决于平台当时开放的页面。

机票、房价和预约名额会变化。预订前，请在对应平台确认日期、价格与退改条件。

</details>

<details>
<summary><strong>我的旅行资料存在哪里？</strong></summary>

行程和草稿保存在本机。旅行偏好可以查看和修改，也可以在心旅室开启临时对话。换电脑前，可以导出行程的 JSON 备份。

模型密钥由 Windows 凭据管理器保存。使用 AI 规划和在线查询时，相关需求、地点或资料会发送给所选模型及查询服务。

</details>

<details>
<summary><strong>从源码运行</strong></summary>

桌面端使用 Tauri 2、React 19、TypeScript 和 SQLite。请准备 Node.js 20+、Rust stable、Windows C++ Build Tools 和 WebView2。发布归档校验还需要 Python 3。

在仓库根目录安装依赖并启动桌面端。

~~~powershell
npm ci
npm run desktop:dev
~~~

| 命令 | 用途 |
| --- | --- |
| <code>npm run dev</code> | 浏览器预览，部分桌面能力不可用 |
| <code>npm test</code> | 运行前端自动化测试 |
| <code>npm run release</code> | 构建 Windows 安装包和发布归档 |

[界面组件](src/components/) · [旅行规划](src/core/agent.ts) · [桌面端](src-tauri/src/) · [宣传片制作](promo/)

</details>
