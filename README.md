# 北京地铁等时线 · Beijing Metro Isochrone

An interactive visualization of travel times from each Beijing subway stations to other stations.
Vibe Coding by Gemini Neon using React + TypeScript + Tailwind CSS.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.jon.observer/archive/beijingmetrovisualization-dark-resized.gif">
  <source media="(prefers-color-scheme: light)" srcset="https://img.jon.observer/archive/beijingmetrovisualization-resized.gif">
  <img alt="功能预览图" src="https://img.jon.observer/archive/beijingmetrovisualization.gif" width="600">
</picture>

## 核心功能
点选任意一站，实时计算出从该站出发，10分钟、20分钟、30分钟……所能到达的范围。

- **矢量双视图地铁底图**：支持「标准拓扑图」与「真实地理比例」双投影切换，完整渲染 28 条北京轨道交通线路与 425 座站点，支持滚轮缩放、拖拽漫游、智能防重叠标注与高清 PNG 导出。
- **实时等时线与时间轴回放**：采用平滑空间标量场与 Marching Squares 等值线算法，支持 0–120 分钟连续拖动、动画播放/倍速切换与分段可达性统计直方图。
- **实时速度模型校准 & 明暗双主题**：支持切换平峰/高峰/快节奏预设或自定义旅行速度、停站时间与换乘权重，并支持浅色纸面 / 深色夜间双主题。

## 数据来源

路网里程、换乘步行数据与计价规则源自 [Beijing-Subway-Tools](https://github.com/Mick235711/Beijing-Subway-Tools)（MIT 许可证）。运行 `npm run build:data` 可从 `data/beijing/` 重新编译前端数据包。
