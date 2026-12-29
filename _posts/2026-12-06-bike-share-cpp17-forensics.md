---
layout: post
date: 2026-12-06 09:00:00 +0800
project: Algorithms & C++
description: "A 2021 screenshot showed one station out of service. When I rewrote the bike-share project, I found that the station was the CSV header."
ref: bike-share-cpp17-forensics
lang: en
source_repo: bike-share-visualizer-cpp
source_checked: 2026-12-06
title: "Eight bugs I found while rewriting a 2021 MFC C++ coursework project"
tags: [C++, CMake, Sanitizers, Testing, Refactoring]
image: /assets/og/bike-share-cpp17-forensics.png
---

Back in 2021 I wrote an MFC desktop program for an undergraduate OOP course that loaded a 588-station Chicago Divvy CSV, drew the stations on a calibrated city map, and animated random trips. It compiled, passed grading, and looked fine in the report screenshots.

When I lifted the core logic out of Win32 into a zero-dependency C++17 library and CLI in [bike-share-visualizer-cpp](https://github.com/Waldo0926/bike-share-visualizer-cpp), comparing the new test output against the archived 2021 screenshots turned up eight bugs that the working GUI had been hiding.

## The extra station in the 2021 screenshot

The old report screenshot (`docs/screenshots/legacy_station_overview.png`) showed:

| Panel metric | 2021 MFC screenshot | Modern C++17 loader |
| --- | ---: | ---: |
| Total stations | 589 | 588 |
| In service | 588 | 588 |
| Not in service | 1 | 0 |
| Docks in service | 9,835 | 9,835 |
| Docks out of service | 416 | 416 |

The dock totals matched to the exact integer (`10,251` total, `9,835` in service, `416` out of service). Only the station count was off by one. The original loop read straight from line 1 with `i++ < 589` and never skipped the CSV header. `_wtoi("Total Docks")` and `_wtof("Latitude")` quietly returned `0`, and `"Status"` did not equal `"In Service"`, so the header row became station #1 and the dataset's sole "out of service" station.

## Dead guards, infinite loops, and a clipped station

Reading through the legacy handlers and running integration tests over the real CSV and `365x785` map exposed more silent failures:

- **Hardcoded `rand() % 589` and a broken collision guard**: when `num1 == num2`, the old code ran `num2 = num2 % 100`. For all 100 indices below 100, `num2 % 100` equals `num2`, so the guard did nothing. It only went unnoticed because a later check rejected pairs closer than 100 pixels on either axis.
- **Unbounded UI retry loop**: `while (flag2 == 0)` kept drawing pairs until it found a diagonal trip. On a clustered dataset that never satisfies the heuristic, it freezes forever. `pickRandomTripEndpoints` now caps retries (`maxAttempts=2000`) and returns `std::nullopt`.
- **Station 398 clipped off the map**: `Rainbow Beach` (longitude `-87.5494`) projects to pixel `(365, 670)` on a 365-pixel-wide map, roughly 50 metres past the right edge. Win32's device context clipped it silently. `BitmapImage::drawMarker` now returns `false` when the marker center falls off-canvas, and `testRealMapRendersEveryStation` pins the exact split (`587` drawn, `1` outside: `398 Rainbow Beach`).
- **Quoted CSV fields and duplicated projection constants**: the ninth column is `"(41.956057, -87.668835)"`, which raw comma splitting tears in half, and the affine transform was copy-pasted four times across drawing and distance code.

## `std::stod("1..2")` stops at the first invalid character

In the first C++17 rewrite, validating numeric CSV columns still ran into a standard-library quirk: `std::stoi("12.3")` returns `12`, `std::stoi("123abc")` returns `123`, and `std::stod("1..2")` returns `1.0` because both stop at the first unconsumed character without throwing.

`src/CsvStationLoader.cpp` now passes `&pos` to `std::stol` and `std::stod` and rejects any field where `pos != s.size()`:

```cpp
std::size_t pos = 0;
const double value = std::stod(s, &pos);
if (pos != s.size()) return false;
```

## Hardening a zero-dependency BMP parser under ASan and UBSan

Because `BitmapImage::loadFromFile` (`src/BitmapImage.cpp`) parses raw binary headers without an image library, I added a Linux CI job running all 22 tests in `tests/bikeviz_tests.cpp` under `-fsanitize=address,undefined` alongside Windows, macOS, and Ubuntu Release builds.

Several guards came directly from treating BMP headers as untrusted input:

- Reject `headerSize < 40`, `compression != 0`, `planes != 1`, and any bit depth other than 8-bit palette or 24-bit RGB.
- Check `rawHeight == std::numeric_limits<std::int32_t>::min()` before negating top-down heights, avoiding signed integer overflow UB.
- Cap dimensions at `20,000` per side and `64,000,000` total pixels before allocating.
- Compute the 4-byte-padded row stride and `requiredBytes` in `std::uint64_t`, and verify both the 1,024-byte 8-bit palette and pixel payload fit inside the loaded buffer before indexing.

The full walkthrough of all eight issues is in [docs/MODERNISATION.md](https://github.com/Waldo0926/bike-share-visualizer-cpp/blob/main/docs/MODERNISATION.md).
