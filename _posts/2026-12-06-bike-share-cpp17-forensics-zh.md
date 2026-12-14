---
layout: post
date: 2026-12-06 09:00:00 +0800
project: Algorithms & C++
description: "用 C++17、2021 年存档截图和 ASan/UBSan 重写大一 MFC 共享单车可视化课程项目时，查出的八个 bug"
ref: bike-share-cpp17-forensics
lang: zh-Hans
source_repo: bike-share-visualizer-cpp
source_checked: 2026-12-06
title: "重写 2021 年的 MFC C++ 课程项目时，查出的八个 bug"
tags: [C++, CMake, Sanitizers, Testing, Refactoring]
image: /assets/og/bike-share-cpp17-forensics-zh.png
---

2021 年面向对象课程里，我用 MFC 写过一个芝加哥 588 站点共享单车可视化桌面程序，能导入 CSV、在底图上标点并演示随机行程。当年程序能编译、有界面、也拿了成绩，实验报告里还留着运行截图。

今年把它从 Win32 对话框拆出来，重写成零第三方依赖的 C++17 库和命令行工具 [bike-share-visualizer-cpp](https://github.com/Waldo0926/bike-share-visualizer-cpp)。拿新测试结果去核对 2021 年的旧截图，一口气翻出了八个以前完全没察觉的问题。

## 2021 年截图里多出来的“故障站点”

翻出旧报告里的统计面板截图（`docs/screenshots/legacy_station_overview.png`），和新加载器跑同一份数据对比：

| 面板统计项 | 2021 MFC 截图 | 现代 C++17 加载器 |
| --- | ---: | ---: |
| 城市站点总数 | 589 | 588 |
| 正常运营总数 | 588 | 588 |
| 无法运营总数 | 1 | 0 |
| 可用单车桩数 | 9,835 | 9,835 |
| 异常单车桩数 | 416 | 416 |

单车桩数一字不差（总桩数 `10,251`，可用 `9,835`，异常 `416`），唯独站点总数多了 1 个、故障站点多了 1 个。原因很直接：老代码从第 1 行开始 `i++ < 589` 硬读，没有跳过 CSV 表头。`_wtoi("Total Docks")` 和 `_wtof("Latitude")` 静默返回 `0`，状态列字符串 `"Status"` 又不是 `"In Service"`，于是表头行被当成第 1 个站点，还成了整份数据里唯一的“无法运营站点”。

## 失效的防重逻辑、死循环风险和掉出地图的站点

顺着旧代码和真实数据的集成测试往下查，又发现几处静默问题：

- **硬编码 `rand() % 589` 与形同虚设的去重**：以前抽到 `num1 == num2` 时会写 `num2 = num2 % 100`。可只要索引小于 100（589 个里占 100 个），`num2 % 100` 还是等于 `num2`，这行代码根本没起作用，只是恰好被后面的 100 像素间距筛选给兜住了。
- **无上限的 UI 重试循环**：`while (flag2 == 0)` 一直在主线程抽随机站点直到满足对角间距条件。如果换一份站点集中的数据，窗口会直接卡死。现在的 `pickRandomTripEndpoints` 加上了 `maxAttempts=2000` 上限，找不到就返回 `std::nullopt`。
- **398 号站点掉出底图却无人知晓**：最东边的 `Rainbow Beach`（经度 `-87.5494`）投影到 `365x785` 底图时落在 `(365, 670)`，刚好超出右边界约 50 米。旧版直接画进 Win32 DC 被静默裁掉；现在 `BitmapImage::drawMarker` 在中心越界时返回 `false`，`testRealMapRendersEveryStation` 也把 `587` 个在图内、`1` 个在图外（`398 Rainbow Beach`）写进了断言。
- **引号内逗号与四处复制的投影常量**：第 9 列是 `"(41.956057, -87.668835)"`，朴素逗号切分会把坐标撕成两半；经纬度转像素的魔数公式也在绘制和距离函数里复制了四份。

## `std::stod("1..2")` 会在第一个非法字符停下来

重写 CSV 数值校验时还遇到一个 C++ 标准库坑：`std::stoi("12.3")` 会静默返回 `12`，`std::stoi("123abc")` 返回 `123`，`std::stod("1..2")` 返回 `1.0`，它们只要开头合法就不会抛异常。

`src/CsvStationLoader.cpp` 改成把 `&pos` 传给 `std::stol` 和 `std::stod`，强制要求整段字符串全部被消费：

```cpp
std::size_t pos = 0;
const double value = std::stod(s, &pos);
if (pos != s.size()) return false;
```

## 在 ASan 和 UBSan 下加固零依赖 BMP 解析器

`BitmapImage::loadFromFile`（`src/BitmapImage.cpp`）自己解析二进制 BMP 文件头，不依赖第三方图像库。我在 CI 里除了 Windows、macOS、Ubuntu 的 Release 构建外，还加了 Linux 的 `-fsanitize=address,undefined` 任务来跑 `tests/bikeviz_tests.cpp` 里的全部 22 个测试。

按“把二进制头当不可信输入”的思路补了几道保护：

- 只接受 `headerSize >= 40`、`compression == 0`、`planes == 1` 以及 8 位调色板或 24 位 RGB。
- 处理负高度（自顶向下存储）前先检查 `rawHeight == std::numeric_limits<std::int32_t>::min()`，避免有符号取反溢出的 UB。
- 分配像素数组前把宽高限制在单边 `20,000`、总像素 `64,000,000` 以内。
- 用 `std::uint64_t` 计算 4 字节对齐的行步长和 `requiredBytes`，索引像素前先确认 1,024 字节调色板和像素数据都在文件长度内。

八个问题的完整排查记录写在 [docs/MODERNISATION.md](https://github.com/Waldo0926/bike-share-visualizer-cpp/blob/main/docs/MODERNISATION.md)。
