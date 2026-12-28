---
layout: post
date: 2026-12-24 01:55:00 +0800
project: Monash Hub
description: "马来西亚校区 2027 年第二学期，退课仍记为 Withdrawn 的最后一天是 10 月 4 日。Monash Hub 却显示 10 月 5 日。"
ref: withdrawal-date-off-by-one
lang: zh-Hans
source_checked: 2026-12-24
title: "Monash Hub 为什么把退课日期算晚了一天？"
tags: [Python, Regex, RAG, Parsing, WeChat Bot]
image: /assets/og/withdrawal-date-off-by-one-zh.png
---

在马来西亚校区，2027 年第二学期的[校历](https://www.monash.edu.my/student-services/student-admin/principal-dates-for-monash-university-malaysia)列了两个日期。10 月 4 日是退课仍记为 Withdrawn 的最后一天。10 月 5 日到 22 日还能退课，但会记为 Withdrawn Fail。[计算 WAM 时](https://www.monash.edu/students/admin/assessments/results/wam)，这门课按 0 分计，加权学分仍在分母里。

Monash Hub 当时把 10 月 5 日显示成了第一个日期。照网站上那天退课，成绩单就会多一个 Withdrawn Fail。

修它的时候又牵出另外三个问题。改动分别在 `monash-hub` 的 #363、#365 和 `wechat-bot` 的 #165、#166、#167。

## 1. 27S1 的日期是对的，所以没看出来

退课日期取自 Monash 官网的 census dates 页，每个教学期一行，每行六列。10 月写的 `parse_census()` 只收到单元格，没收到表头。我在注释里把第五列记成了「Withdrawn Fail 之前的最后一天」，但表头写的是 `Withdrawn Fail starts`，是开始记 Withdrawn Fail 的第一天。

那减一天不就好了？我把 2027 年三个教学期和马来西亚校历放在一起对了一下：

| 教学期 | 官网第五列 | 减一天 | 马来西亚校历 | Hub 原来显示 |
| --- | --- | --- | --- | --- |
| 27S1 | 5 月 11 日 | 5 月 10 日 | **5 月 11 日** | 5 月 11 日 |
| 27S2 | 10 月 5 日 | 10 月 4 日 | **10 月 4 日** | 10 月 5 日 |
| 27 年十月入学 | 12 月 21 日 | 12 月 20 日 | **12 月 20 日** | 12 月 21 日 |

只减一天的话，后两行修好了，27S1 反而会错。澳洲校区 27S1 的最后一天是 5 月 10 日，马来西亚比它晚一天，正好和我读错列得到的日期一样。拿 27S1 去核对，这个 bug 是看不出来的。

所以 #363 改了两处：

- 解析时把表头一起传进来，第五列确实叫 `Withdrawn Fail starts` 才减一天
- 马来西亚校历写明了 Withdrawn 的最后一天时，以校历为准，官网那张表只用来补校历还没公布的年份

澳洲校区的 27S1 也跟着从 5 月 11 日改成了 5 月 10 日，和澳洲校历一致。

## 2. 迎新周用了澳洲的日期

退课日会取错校区，别的日期也可能会。我把 2027 年马来西亚校历里的其他日期和解析结果逐项比了一遍，又找到一处：27S1 迎新周显示的是 2 月 18 日到 26 日，校历写的是 2 月 22 日到 26 日。

2 月 18 日来自官网的学期日期汇总页，那是按澳洲校区写的。马来西亚校历里的日期其实也解析出来了，只是后面有一步去重：同一个月、同一学期的迎新周只留一条，按开始日期排序后留最早的，于是澳洲那条留了下来。

现在马来西亚的迎新周只读校区自己的校历。2028 年的校历还没出，网站上就先不显示 2028 年的迎新周。汇总页上有一个 2 月 17 日，但我没法确认马来西亚是不是同一天。

## 3. `27S2什么时候` 中间没有单词边界

网站修好后，机器人也要能回答「27S2 什么时候退课截止」。#165 让它先从问题里认出年份和学期，再去查对应的日期。第一版的正则用 `s2\b` 收尾，测试全过。

测试过了，是因为我在测试里写的问题带了空格。微信里很少有人这样打字：

```python
>>> re.search(r"s2\b", "27S2 什么时候退课", re.I)
<re.Match object; span=(2, 4), match='S2'>
>>> re.search(r"s2\b", "27S2什么时候退课", re.I) is None
True
```

Python 处理 `str` 时，`\w` 包括中文字。`2` 和「什」都算单词字符，中间就没有 `\b`。JavaScript 的 `\w` 只认 ASCII，同一条正则放到前端是能匹配的，所以在浏览器控制台里试也发现不了。

我改成了 `s2(?![0-9a-z])`，意思是后面不能紧跟字母或数字。加上 `re.ASCII` 也可以。

改完我在两个仓库里搜了一遍 `\b`，结果在 Monash Hub 的 `keywords.py` 里看到自己 9 月 27 日写的一段注释，讲的就是`FIT2102有考试吗`因为 `\b` 认不出课号。当时只改了课号那一条。这次又找到几处：

| 问法 | 原来的结果 |
| --- | --- |
| `clayton怎么租房` | Hub 搜索认不出校区，两个校区的页面混在一起。中间加个空格就正常 |
| `emgs怎么查进度`、`oshc怎么买` | 同上 |
| `nottingham大学怎么申请` | 机器人没认出问的是别的大学，没有拦下来 |
| `最多可以选level 3吗` | 问答匹配时丢掉了 `level 3` |

这几处在 #167 和 #365 里一起改了，测试里加上了不打空格的问法。

## 4. 只导入两条问答，索引里 95% 的向量被换掉

最后一步是把改过的两条问答导入线上。我照着自己写的运维手册跑了这条命令：

```bash
sudo -u wxbot WXBOT_HOME=/opt/wechat-bot venv/bin/python -m wxbot \
  import-qa qa/mamo-topics.json --replace
```

终端很快显示换了 2 条答案，然后一直不结束。7 分钟后去看，进程占着将近 4 个核。机器人的日志里有这么一行：

```text
search: only 6396 of 12796 passages have BAAI/bge-m3 vectors,
the rest were made with BAAI/bge-small-zh-v1.5
```

线上用的向量模型是 `bge-m3`，写在 `.env` 里，而 `.env` 只有 root 能读。用 `sudo -u wxbot` 跑命令读不到它，就用了默认的 `bge-small`。`import-qa` 导完会顺手补向量，条件是「没有向量，或者不是当前模型算的」。对这个进程来说，全库 12,796 段都不是当前模型算的，于是它从头开始重算。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/withdrawal-date-off-by-one/index-overwrite-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/withdrawal-date-off-by-one/index-overwrite-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="线上索引 12,796 段向量在四个时间点的模型构成：导入前全部是 bge-m3；机器人重启时剩 6,396 段；停止导入时剩 700 段，12,096 段变成 bge-small；从备份写回后 12,794 段恢复，另外 2 段是刚改过的问答，单独重算">
    </picture>
  </div>
  <figcaption>线上索引里两种模型的向量各有多少。蓝色是线上在用的 <code>bge-m3</code>，红色是被误写进去的 <code>bge-small</code>。</figcaption>
</figure>

同样的原因 12 月 6 日就出过一次事，写在[换 `bge-m3` 那篇]({% post_url 2026-12-06-bot-speculative-retrieval-reranker-zh %})里。那次是评测命令没加载 `.env`，读错了模型，分数掉了几个点。我加了上面这条警告，又在手册里提醒跑 `ask`、`coverage` 和 `eval` 前要加载 `.env`。但手册里没提 `import-qa`，警告也只在读索引时打印，拦不住写。

这条警告刚好达到了触发条件。它要超过一半的向量对不上才会打印，6,396 离一半只差 2 段。当时刚好有另一次部署重启了机器人，再早一点重启，日志里就什么都没有。

恢复比较省事。导入前我备份过数据库，`chunk` 表每一行都有 `id` 和正文的 `sha1`，两个都对得上就把备份里的向量写回去，12,094 段用了 2.8 秒，写完逐条比对和备份一致。剩下 2 段是刚改过的问答，用 `bge-m3` 单独重算。全部重算一遍要 40 分钟左右。

从开始导入到恢复大约 8 分钟，这段时间里没有 `bge-m3` 向量的段落只能靠关键词找到。已教问答和日期查询不走向量，没受影响。重启之后日志里没有第二条警告，说明到恢复为止没有人触发过检索。重启之前那 4 分钟有没有，日志里看不出来。

#166 做了两件事：

- `import-qa` 先看索引是用哪个模型建的，和当前配置不一样就不动向量，只打印提示
- 新增 `deploy/cli.sh`，用 `systemd-run` 以 `wxbot` 身份跑命令，由 systemd 读 `.env`。手册里的命令都换成了它

`index` 命令没有加这个检查，因为换模型的时候就是靠它重算全库。不加载 `.env` 直接跑，它还是会用默认模型从头算一遍。
