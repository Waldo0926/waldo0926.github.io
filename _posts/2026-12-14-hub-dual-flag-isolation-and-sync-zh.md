---
layout: post
date: 2026-12-14 21:30:00 +0800
project: Monash Hub
description: "在不放松只读安全隔离的前提下拆出独立业务展示开关，通过 create_app() 完善只读单测、用迁移对齐与白名单机制跨区同步公开数据，并在内网预览实拍中排查并统一全站 1220px 多栏布局。"
ref: hub-dual-flag-isolation-and-sync
lang: zh-Hans
source_repo: monash-hub
source_checked: 2026-12-14
title: "同一套代码跑双端：只读隔离解耦、白名单同步与全宽排版实践"
tags: [FastAPI, Nuxt, PostgreSQL, Architecture, Deployment]
image: /assets/og/hub-dual-flag-isolation-and-sync-zh.png
---

在上一篇[一套代码跑海外站和国内只读版]({% post_url 2026-11-27-hub-readonly-mirror-zh %})里，我用 `CN_READONLY_MODE` 把账号、社区、评分、AI 提问和图片上传全部关掉，只留下课程与工具查询。

最近为了配合企业备案准备，国内节点需要补全运营主体介绍、工商经营范围、咨询服务与定价展示。如果图省事直接把 `CN_READONLY_MODE` 关掉，社区和账号就会一起放开，彻底破坏安全隔离。更稳妥的做法，是把“安全隔离”和“业务展示”拆成两个互不干扰的开关，并用测试和同步脚本把边界锁死。

正文继续刻意省去真实 IP、SSH 端口、服务器别名和凭证信息。

## 一、双开关解耦：放开展示，不放开交互

工程上“能不能注册发帖上传”与“展不展示咨询套餐与公司信息”本来就是两回事，合在一个开关里迟早打架：

- **安全隔离开关（`CN_READONLY_MODE` / `NUXT_PUBLIC_CN_READONLY_MODE`）**：国内节点恒定为 `true`。后端不挂载交互路由并对禁用前缀统一返回 `403`，前端中间件直接把 `/community`、`/login`、`/profile` 等页拦成 `404`，同时关闭截图 OCR、站内下单支付与客户个人进度查询。
- **业务展示开关（`NUXT_PUBLIC_SHOW_CONSULTING_SERVICES` 与 `NUXT_PUBLIC_SITE_OPERATOR`）**：独立控制首页企业卡片、`/about`、`/exchange`、`/mamo`、命令面板、`sitemap.xml.ts` 与 `robots.txt.ts` 中的咨询业务展示，默认为 `true`。

我把路由放行与站点地图过滤抽成纯函数模块（`frontend/utils/siteModePolicy.ts`），所有守卫只读这一份策略表。这样在 Vitest 里就能零依赖跑完 `cnReadonly` x `showConsulting` 的全部组合测试（`frontend/tests/cn-readonly.test.ts`），确保开展示绝对不会误开社区或账号入口。

## 二、`create_app()` 工厂化测试与前后端同源快照

之前的 `backend/app/main.py` 在模块导入阶段就读取 `get_settings()` 决定挂载哪些路由和中间件，想在同一个 `pytest` 进程里分别测普通模式和只读模式非常别扭。

把应用初始化重构成 `create_app()` 工厂函数（同时保留模块级 `app = create_app()` 供 Uvicorn 启动）后，测试夹具可以直接在单个测试文件（`backend/tests/test_cn_readonly.py`）里动态注入 `CN_READONLY_MODE=true`、清掉配置缓存、重建隔离实例并覆写数据库依赖，一口气验证两件事：

1. 14 个禁用接口（注册、登录、Google 授权、社区读写、课程评分、AI 提问、头像与文件上传、通知、无结果词上报）全部返回 `403`。
2. 11 个公开只读接口全部返回 `200`，且 `/api/v1/search` 响应中彻底剔除 `community` 分组。

同时，后端在 `/api/v1/public/mamo`、`/parents`、`/tools` 之外新增了 `/api/v1/public/consulting` 只读接口（`backend/app/knowledge/public_content.py`）。微信小程序平时先用内置静态快照秒开渲染，联网时再静默拉取这一接口更新套餐价格、五步流程和合规说明，网站和小程序不用各改一套文案，也不必每次调文案都重新提审小程序。

## 三、迁移版本强对齐、18 张表白名单同步与无外网部署

国内库绝对不允许直接用整库备份恢复，公开数据完全依赖 `deployment/sync-cn-public-data.sh` 推送：

1. **先校验 `alembic_version`**：脚本先分别读取两端数据库的迁移版本，只要不一致立刻中止，杜绝表结构错位时强行倒数。
2. **只读导出加本地审计**：`pg_dump --data-only` 严格限制在 18 张公开白名单表（课程、开课、考核、先修、学位、官网页面、FAQ、译文与抓取记录等），导出后先在本地扫描确认不包含任何 `users`、`community_posts`、`unit_reviews` 或验证码表记录才允许传输。
3. **SHA256 校验与单事务原子恢复**：传到目标主机后先核对校验和，再在一个事务里完成清理与恢复。同步后实测国内库里 7 张核心私密/互动表行数全部为 `0`。

另外两个实操细节也直接决定了线上稳定性：

- **跳板机参数与 `git archive` 部署**：给同步脚本增加可选的 `DST_PROXY_JUMP` 参数方便特定网络环境下中转；上线部署由 GitHub Actions 在主干 CI 通过后，用 `git archive` 把同一提交打包经 SSH 推到目标机运行 `deployment/deploy-cn.sh`，国内服务器本身完全不需要能直连 GitHub。
- **备案期间只留回环端口**：在 ICP 备案通过前，公网 `80` 和 `443` 端口保持关闭（每次发布后通过 `ss -tlnp` 核验仅开放本地回环预览口与 SSH），网页预览与小程序开发者工具联调全部走本地 SSH 端口转发。

## 四、用实机截图抓出窄栏失衡，并统一到 1220px 多栏网格

通过 SSH 隧道用 Playwright 跑了一遍 `1440x900` 全站截图后，马上暴露出一个平时只看单页不容易发现的问题：首页、查课、排课和算分页面都是标准的 `1220px` 全宽布局，和顶部导航、页脚左右对齐；但 `/exchange`（`820px`）、`/about`（`860px`）、`/dates`（`820px`）、`/fees/planner`（`940px`）、`/graduation-checklist`（`860px`）和 `/privacy`（`760px`）却被旧的 `.narrow` 限宽挤在屏幕中间，宽屏下两边空出大片白底，显得单薄且割裂。

于是干脆把所有公开次级页面一次性拉齐到全站统一的 `var(--container)`（`1220px`），并用网格重构信息密度：

- **`/exchange` 升级为展示型服务门户**：顶部改为左介绍锚点导航、右官方攻略面板的双栏结构；核心痛点与四档价格套餐全部换成四栏等高卡片；五步办理流程横向铺开，合规须知与其他一对一服务分别收进两栏和三栏网格。
- **`/about` 用 6 轨道网格消灭“缺一角”孤儿卡片**：业务展示板块一共 5 张卡片，传统 3 栏网格第二行右边会空出一大块。改用 `repeat(6, minmax(0, 1fr))` 后，前 3 张 `span 2`（三等分），后 2 张 `span 3`（二等分），无论打开还是关闭咨询展示都能严丝合缝铺满两行，中屏回退两栏、手机端回退单栏。
- **工具与文档类页面分屏化**：`/dates` 改为双栏月度校历卡片，`/fees/planner` 与 `/graduation-checklist` 改为左操作右结果粘性双栏工作台，`/privacy` 也改成左摘要导航右正文的版式。
- **截图与自动化门禁补充**：Playwright 截长图时如果页面有 `loading="lazy"` 二维码，要先滚到底部触发加载再回顶截图；所有改动均同步跑通 `check-design.mjs`（零硬编码色值、零 `transition: all`）、桌面截图核验与 `390x844` 手机视口溢出检查。

这一轮改完后，海外完整站和国内只读站依然共守一条 `main` 分支和一套测试门禁，但安全边界更清晰、数据流可自动审计，页面外观也真正站到了同一套设计规范上。
