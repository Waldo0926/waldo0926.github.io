---
layout: post
date: 2026-12-06 08:30:00 +0800
project: Data & ML
description: "把 FIT1043 的学生成绩预测 Notebook 重构为无泄漏 sklearn Pipeline：审计 100 条 GPA/GradeClass 冲突、推迟 21 处缺失值填充，以及为什么 Macro-F1 比 Accuracy 更靠谱"
ref: student-performance-leakage-macro-f1
lang: zh-Hans
source_repo: student-performance-ml-pipeline
source_checked: 2026-12-06
title: "重构学生成绩分类实验：把缺失值填充放进交叉验证，再看 Macro-F1"
tags: [Python, scikit-learn, Machine Learning, Data Leakage]
image: /assets/og/student-performance-leakage-macro-f1-zh.png
---

以前 FIT1043 课程的 Notebook 用一份 2,100 行的数据（来自 Kaggle Students Performance 数据集的课程裁剪版）做五分类成绩预测（`A`、`B`、`C`、`D`、`F`）。当时的 Notebook 能跑出结果，但回头看有两个典型问题：在划分训练/测试集之前就做了全局中位数填充，而且在严重不平衡的类别上只盯着 Accuracy 看。

重构成 [student-performance-ml-pipeline](https://github.com/Waldo0926/student-performance-ml-pipeline) 时，我把确定性清洗和依赖统计量的预处理彻底分开，并把模型选择指标换成了 Macro-F1 和 Balanced Accuracy。

## 用 `GPA` 审计标签，再把 `GPA` 剔除出特征

课程数据集里刻意埋了脏数据。`src/student_performance/data.py` 中的 `clean_training_frame()` 在切分数据前只做确定性审计：

- 输入样本：`2,100` 行
- 删除非法 `Absences`（负数、非整数或超过 100）：`2` 行，剩余 `2,098` 行
- 按既定阈值（`A >= 3.5`、`B >= 3.0`、`C >= 2.5`、`D >= 2.0`、`F < 2.0`）发现并修复 `GradeClass` 与 `GPA` 冲突：`100` 行
- 保留 `StudyTimeWeekly` 缺失值（`NaN`）不提前填补：`21` 处

用 `GPA` 核对并修复 `GradeClass` 没问题，因为等级本身就是按这套阈值定义的。但如果把 `GPA` 留在特征矩阵 `X` 里，分类器就只是在背标签映射规则，属于直接的目标泄漏。`select_features_and_target()` 会显式剔除 `StudentID` 和 `GPA`，只保留 `Age`、`StudyTimeWeekly`、`Absences` 和 `ParentalSupport`。

## 把 21 处缺失值填充推迟到交叉验证折内

如果在 `train_test_split` 之前用整列中位数填掉那 21 个 `NaN`，测试集的分布信息就会漏进训练集。改法很直接：清洗阶段原样保留 `NaN`，把 `SimpleImputer` 放进 `ColumnTransformer` 和 `Pipeline` 里（`src/student_performance/modeling.py`）：

```python
numeric_pipe = Pipeline(
    steps=[
        ("imputer", SimpleImputer(strategy="median")),
        ("scaler", scaler),
    ]
)
categorical_pipe = Pipeline(
    steps=[
        ("imputer", SimpleImputer(strategy="most_frequent")),
        ("onehot", OneHotEncoder(handle_unknown="ignore")),
    ]
)
```

这样在 5 折 `StratifiedKFold` 交叉验证里，每一折都只用当前训练折的中位数和缩放器参数，不会碰到验证折和 30% 留出测试集。

## 为什么 Random Forest 赢了 Accuracy，却输了 Macro-F1

在 630 行的分层测试集里，类别分布极不均衡：光 `F` 类就有 `338` 人（占 53.7%），`D` 有 `111` 人、`C` 有 `102` 人、`B` 有 `61` 人，而 `A` 只有 `18` 人。

同一份测试集上的三组结果（`results/metrics.csv`）：

| 模型 | Accuracy | Macro-F1 | Balanced Accuracy | A 类 Recall / F1 |
| --- | ---: | ---: | ---: | ---: |
| Baseline RBF SVM（`StandardScaler`） | `0.714` | `0.565` | `0.605` | `0.667` / `0.453` |
| Random Forest（`n_estimators=400`） | `0.721` | `0.528` | `0.518` | `0.222` / `0.276` |
| Tuned RBF SVM（`RobustScaler`, `C=15`, `gamma=0.2`） | `0.727` | `0.585` | `0.629` | `0.722` / `0.481` |

只看 Accuracy，Random Forest（`0.721`）比基线 SVM（`0.714`）高。拆开分类报告就能看出问题：Random Forest 在大类 `F` 上拿了 `0.941` 的召回率（F1 `0.926`），却漏掉了将近五分之四的 `A` 类学生（召回率只有 `0.222`，F1 `0.276`）。

把 `GridSearchCV` 的评估指标改成 `scoring="f1_macro"`，对四种缩放器（`StandardScaler`、`RobustScaler`、`MinMaxScaler`、`QuantileTransformer`）以及 `C`、`gamma` 做网格搜索后，最优组合落在 `RobustScaler`、`C=15.0`、`gamma=0.2`（5 折 CV Macro-F1 为 `0.597`）。在留出测试集上，Macro-F1 提升到 `0.585`，Balanced Accuracy 到 `0.629`，`A` 类召回率拉到 `0.722`，整体 Accuracy 也同步涨到了 `0.727`。

只用 4 个特征预测五档成绩，中间档位（`B` 类 F1 `0.417`、`C` 类 F1 `0.520`）依然有明显噪声，但把预处理关进 Pipeline 并按 Macro-F1 选型，至少能保证结果可复现，评估指标也不会把少数类掩盖掉。代码和评估表在 [student-performance-ml-pipeline](https://github.com/Waldo0926/student-performance-ml-pipeline)。
