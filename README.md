# yu_tu_zhi · 历代历史地图集线上化

把谭其骧《中国历史地图集》等历史地图扫描做成线上可交互版本。纯 SVG + vanilla JS（不依赖任何地图库），单文件静态 HTML，可直接部署到 GitHub Pages。

每幅图由一份 `meta.json` 驱动；引擎（构建脚本、模板、查看器、trace 工具、测试）通用，**加一幅新图不改代码**。

现有图幅：`sichuan`（四川，明万历十年，含成都详图）、`shandong-1`（山东一，明万历十年，无详图）。

## 目录结构

```
engine/                  # 共享引擎（加图不改）
  build.py               # 读 maps/<id>/meta.json + 数据 → 注入模板 → dist/<id>.html
  page.html / sheet.svg  # 模板（占位符）
  app.js                 # 通用查看器（运行时读内联 meta）
  tools/
    trace_reference.py   # 原图 → geometry.svg（水系/界线/经纬网/政区底色，河道用 Dijkstra 吸附）
    trace_regions.py     # 原图 → regions.json（府州闭合边界）
    wikifetch.py         # 经代理抓维基文库原文（校对史文用）并写入 historySource.anchors
  tests/check.cjs        # 测试（--map=<id>，预期值来自 maps/<id>/spec.json）
maps/<id>/               # 每幅图一份
  meta.json              # 该图全部专属值（标题/范围/cityCenter/大字/史源/trace 调参…）
  reference.png          # 预处理后的原图（尺寸见 meta.trace.referenceSize）
  overlay.svg            # 图签标题、经纬度标注、详图比例尺（手定位 SVG 片段）
  places.txt rivers.txt history.txt region-seeds.txt large-names.txt
  spec.json              # 测试预期值（抽样地名/河道/各类计数下限）
  geometry.svg regions.json   # trace 工具生成
dist/<id>.html           # build 产物
data/                    # 原始扫描（源材料，不入 git）
requirements/trace.txt   # contourpy / numpy / Pillow / scipy
```

## 构建 / 测试 / trace

```bash
# 注意：本机 Python 须用 py 启动器（python/python3 命中的是 Store 空壳）
py engine/build.py --map=shandong-1         # 生成 dist/shandong-1.html
py engine/build.py --all                     # 构建全部 maps/*
node engine/tests/check.cjs --map=shandong-1 # 校验数据一致性与交互行为

# trace（需要预处理好的 reference.png，尺寸须等于 meta.trace.referenceSize）
py engine/tools/trace_reference.py maps/shandong-1/reference.png --map=shandong-1
py engine/tools/trace_regions.py  maps/shandong-1/reference.png --map=shandong-1

# 史源：经本机代理抓维基文库原文（明史 各卷 → dist/_scratch/wiki-*.txt，供校对 history.txt），
# 并把史文链接要用的标题锚点写入 meta.historySource.anchors（见下）
py engine/tools/wikifetch.py --map=shandong-1 --anchors   # --proxy= 换代理地址；--proxy="" 直连
```

`check.cjs` 先校验通用不变量（每个 region 对应一个同名府类地名、region 多边形合法、页面无外链、每条史文 key 对应一个地名且卷次合法、史文条数 ≥ `historyMin`、`historySource.anchors` 的每条都被某条史文用到），再按 `spec.json` 跑交互断言：`probe`（抽样的府 + 史文关键词 + 卷次 + 原文链接锚点 `anchor`）、`regions`（逐个高亮的府）、`queries`（索引搜索词 → 结果数）、`riverRoute`（河道高亮/点击）、`waterProbe`（河流筛选项）；有详图的图再加 `detail`（详图上的县址与河道）。`missing` 可指定一个没有史文的今地名（缺省自动取第一个）。

```json
{ "historyMin": 150,
  "probe": { "place": "济南府", "sheet": "山东主图", "historyText": "济南路", "volume": "41", "anchor": "濟南府" },
  "regions": ["东昌府", "兖州府", "青州府", "莱州府", "登州府"],
  "queries": { "渤海": 2, "威海": 2, "泰安": 2, "潍县": 1, "莱州": 1 },
  "riverRoute": "大清河",
  "waterProbe": { "place": "汶河", "historyText": "汶水" } }
```

**史文链接的锚点**：史文卡片的「原文」链接指向 `historySource.urlTemplate`（如 `zh.wikisource.org/zh-hans/明史/卷{volume}#{section}`）。维基文库简体页面的标题 id 保留**繁体**写法（`濟南府`），简体 `#济南府` 落不到标题上，所以 `meta.historySource.anchors` 按 `{卷次: {简体节标题: 页面标题}}` 记录页面实际写法，`app.js` 链接时取用；`wikifetch.py --anchors` 会对照页面自动填写。页面上没有对应标题的节（如《明史》卷四十二的归德府只是河南承宣布政使司下的一段）需手工写到对应的标题，重跑 `--anchors` 会保留这类手工条目。

## 加一幅新图（零代码改动）

1. 预处理原图到选定坐标系（如 2048×1438）→ `maps/<id>/reference.png`。
2. 写 `maps/<id>/meta.json`（复制 `maps/shandong-1/meta.json` 改值；非明代朝代覆写 `types`/`adminTypes`/`historySource`，如西汉用 `汉书` 卷次与郡/国/县类别；`presets` 不含 `detail`、`geometry` 无 `inset` 即为无详图之图）。
3. 写 `maps/<id>/overlay.svg`（图签标题、经纬度标注、详图比例尺）。
4. 据 图 + 对应史志 编写 `places.txt`/`rivers.txt`/`history.txt`/`region-seeds.txt`/`large-names.txt`。史文写完用 `py engine/tools/wikifetch.py --map=<id> --anchors` 抓下维基文库原文（`dist/_scratch/wiki-*.txt`）逐条校对，同时填好史文链接的锚点。
5. `py engine/tools/trace_reference.py maps/<id>/reference.png --map=<id>` + `trace_regions.py`。
6. 写 `maps/<id>/spec.json`（`probe.anchor` 填链接应落到的页面标题），`py engine/build.py --map=<id>` + `node engine/tests/check.cjs --map=<id>`。
7. 目视 QA：可用无头 Chrome 直接截图
   `"C:\Program Files\Google\Chrome\Application\chrome.exe" --headless=new --disable-gpu --hide-scrollbars --virtual-time-budget=3000 --window-size=1400,900 --screenshot=shot.png "file:///D:/note/yu_tu_zhi/dist/<id>.html"`，
   重点看 府界色带、今地名位置、详图/全图切换。

`places.txt` 第 9 字段（可选）`歧义key:语境label` 用于同名消歧（如 `川:龙安府`）；有则史文 key 用 `类别:地名:key`、索引列表显示该 label。今地名照抄图上印的现代名称（如 旅大市、莱阳），需要时把今天的名称写进别名。

### trace 调参（`meta.trace`，逐图标定）

- `reference.boundaryWidth`：府界色带按**等宽色带**输出（像素）。原图把府界印成点状/虚线色带时，直接填充闭运算结果会得到一串疙瘩；设了该值就先把色带连通（`reference.bandDilation` 膨胀、`reference.bandClosing` 闭运算），取骨架线为中线，再按 `boundaryWidth` 重建等宽色带。缺省 0 = 沿用旧的填充方式（四川现有 geometry 即此方式）。
- `regions.bandDilation` / `regions.barrierIterations`：区域分割所用的色带连通强度（点状色带需要先膨胀再闭运算）。
- `regions.waterBarrierMinArea`：沿海图幅把面积不小于该值的水面（海、大湖）当作分割屏障，避免河口漏成一片。缺省 0 = 不用。
- 其余参数（`validMain`/`grid` 截距/`areaMin` 等）含义同四川。

## 已知边界

- **四川的 reference.png 未入库**：`data/17明/07-62四川.jpg` 是原始扫描，与当初 trace 用的预处理图无法由简单缩放复现；`maps/sichuan/geometry.svg`/`regions.json` 是已提交的成品，重新 trace 需用与之一致的原图。因此 trace 工具的改动（等宽色带、水面屏障等）只在山东一上验证过，四川产物保持不变。
- **史文的校对状态**：四川 `history.txt` 沿用最初版本（史文依《明史·地理志》节录）；山东一 `history.txt` 于 2026-12-25 按维基文库《明史》卷四十至卷四十二原文逐条校对过（凡地理志不载的卫所、山名，均注明「据《明史·兵志》」或「未载」）。无论哪幅图，史文都是原文的**现代汉语节录**而非原文本身，`historySource` 链接供读者核对；维基文库须走代理访问（`wikifetch.py` 缺省用 `127.0.0.1:7890`）。
- **trace 颜色阈值**：`meta.trace.colors` 可省略（用代码里的明代默认值）；若某朝代印制风格需要不同的颜色**表达式结构**（非仅改阈值），需一次性改引擎代码。
