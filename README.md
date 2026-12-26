# 北京地铁等时线 · Beijing Metro Isochrone

An interactive visualization of travel times from each Beijing subway stations to other stations.
Vibe Coding by Gemini Neon using React + TypeScript + Tailwind CSS.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.jon.observer/archive/beijingmetrovisualization-dark-resized.gif">
  <source media="(prefers-color-scheme: light)" srcset="https://img.jon.observer/archive/beijingmetrovisualization-resized.gif">
  <img alt="功能预览图" src="https://img.jon.observer/archive/beijingmetrovisualization.gif" width="600">
</picture>

## 核心功能
点选任意一站，实时计算出从该站出发，10分钟、20分钟、30分钟……所能到达的范围，并支持最短路线票价规划与双站交集选址。

- **矢量双视图地铁底图**：支持「标准拓扑图」与「真实地理比例」（按真实米/像素物理校准步行等时圈）双投影切换，完整渲染 28 条北京轨道交通线路与 425 座站点，支持滚轮/双指捏合缩放平移、拼音与首字母检索、智能防重叠标注与带图例的高清 PNG 导出。
- **实时等时线与双站交集对比**：采用 2D Godunov Eikonal + Priority-Flood 标量场与 Marching Squares 等值线算法，支持 0–120 分钟动画播放、单/双起点共同可达（取大值）与平均耗时对比，以及 URL 参数一键分享。
- **A→B 最短路线与官方票价规划**：支持右键或 Shift+点击任意目的站，高亮最短乘车路径、逐步展示换乘步行与候车时间，并按北京地铁官方计价规则（含大路网、机场线与有轨电车分段计费）估算票价。
- **精细化交通模型校准 & 明暗双主题**：准确建模首都机场线单向环路、有向不对称换乘通道与基于真实时刻表的各线平均候车间隔，支持切换平峰/高峰/快节奏预设与浅色/深色双主题。

## 常用命令

- `npm run dev`：启动本地开发服务器
- `npm run build`：构建生产静态产物（可通过 `VITE_BASE_PATH=/` 自定义部署路径）
- `npm run build:data`：从 `data/beijing/` 重新编译前端数据包 `src/data/metroData.json`（含拼音索引、发车间隔与计价规则）
- `npm run build:curves`：从 `data/beijing/maps/official.jpg` 重新提取官方线路矢量中心线（需本机安装 `ffmpeg`）
- `npm run lint` / `npm test`：运行 TypeScript 严格类型检查与 Vitest 单元测试

## 数据来源

路网里程、换乘步行数据、时刻表与计价规则源自 [Beijing-Subway-Tools](https://github.com/Mick235711/Beijing-Subway-Tools)（MIT 许可证）。
