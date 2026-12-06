---
layout: post
date: 2026-12-06 10:00:00 +0800
project: Data & ML
description: "用 NumPy 从零重写六种模式识别算法并与 scikit-learn 对照时，记录下来的数值稳定性细节"
ref: pattern-recognition-numpy-stability
lang: zh-Hans
source_repo: pattern-recognition-from-scratch
source_checked: 2026-12-06
title: "用 NumPy 从零写六种模式识别算法时踩到的数值坑"
tags: [Python, NumPy, Machine Learning, Numerical Stability]
image: /assets/og/pattern-recognition-numpy-stability-zh.png
---

把本科模式识别课程的实验整理成 [pattern-recognition-from-scratch](https://github.com/Waldo0926/pattern-recognition-from-scratch) 时，照着公式把代码敲出来很快，真正花时间的几乎全是数值问题：概率连乘下溢、散度矩阵接近奇异，以及聚类评估直接拿簇编号去比类别标签。

仓库的 `prlib/` 里用 NumPy 写了 6 种经典算法：Gaussian Naive Bayes、Multiclass Perceptron、K-Means、Fuzzy C-Means、Fisher LDA 和离散隐马尔可夫模型（HMM）。每个实验都在固定划分和 `random_state=42` 下和 `scikit-learn` 或已知生成模型做了对照。

## 对数域朴素贝叶斯与方差平滑

以前课堂版的高斯朴素贝叶斯在 Digits 数据集上直接把 64 维高斯密度连乘起来。64 个小数相乘很快在 float64 里下溢成 `0.0`，算后验概率时直接出现 `0 / 0 = NaN`。

`prlib/naive_bayes.py` 把整条链路移到了对数域。每个类别的方差加上 `var_smoothing=1e-9` 乘以 `max(global_variance.max(), 1.0)` 的平滑项，防止手写数字边缘全零像素导致除零。`predict_log_proba` 用 log-sum-exp 做归一化：

```python
max_joint = np.max(joint, axis=1, keepdims=True)
log_evidence = max_joint + np.log(np.exp(joint - max_joint).sum(axis=1, keepdims=True))
return joint - log_evidence
```

在 75/25 分层划分的 Digits 测试集上，准确率和 `sklearn.naive_bayes.GaussianNB` 完全一致，都是 `0.8289`。

## 多分类感知机的 argmax 更新

`prlib/perceptron.py` 为每个类别维护一条权重向量，预测出错时同时把真实类别的权重向样本拉近、把误判类别的权重推远。在标准化后的 Digits 上（`learning_rate=0.1`、`max_epochs=60`），准确率达到 `0.9467`，高于 `sklearn.linear_model.Perceptron` 的 `0.9311`，后者采用的是十个独立的一对其余二分类器。

## 聚类的距离下限与标签对齐

K-Means（`prlib/kmeans.py`）用了 k-means++ 初始化，遇到空簇时会把距离当前中心最远的样本拉来做新中心。Fuzzy C-Means（`prlib/fuzzy_cmeans.py`）通过距离比值更新隶属度矩阵：

```python
distances = np.linalg.norm(X[:, None, :] - centers[None, :, :], axis=2)
distances = np.maximum(distances, 1e-12)
ratios = distances[:, :, None] / distances[:, None, :]
new_membership = 1.0 / np.sum(ratios**exponent, axis=2)
```

如果少了 `1e-12` 的下限保护，只要某个样本正好落在簇中心上，`ratios` 就会出现除零。

评估聚类时也不能直接比较 `y_true == cluster_labels`，因为簇编号 `0` 不一定对应类别 `0`。`prlib/metrics.py` 按列联表公式实现了 Adjusted Rand Index，并用 SciPy 的 `linear_sum_assignment`（匈牙利算法）做最优标签匹配。在 Wine 数据集上，K-Means 和 Fuzzy C-Means 都得到 `0.8975` ARI 和 `0.9663` 匹配准确率，和 `sklearn` K-Means 的 `0.8975` ARI 一致。

## 正则化 Fisher LDA

特征共线性或样本较少时，类内散度矩阵 `Sw` 直接求逆很容易数值发散。`prlib/lda.py` 在求特征值之前先按迹缩放加对角正则项，再配合伪逆求解：

```python
scale = np.trace(sw) / X.shape[1] if np.trace(sw) > 0 else 1.0
sw_regularized = sw + self.reg * scale * np.eye(X.shape[1])
matrix = np.linalg.pinv(sw_regularized) @ sb
```

把标准化后的 Wine 投影到 2 维判别子空间并按最近质心分类，在这个 25% 测试集上拿到 `1.0000` 准确率，`sklearn` LDA 为 `0.9556`。这个测试集只有 45 条样本，100% 只能说明小基准上实现没跑偏，不能当成一般结论。

## HMM 前向后向缩放

不做缩放的前向概率会随序列长度指数衰减，跑不到 100 步就下溢。`prlib/hmm.py` 在每个时间步用 `scales[t] = max(alpha[t].sum(), 1e-300)` 归一化 `alpha[t]`，最后把 `np.log(scales).sum()` 当作整条序列的对数似然。`backward()` 用同一个 `scales[t + 1]` 缩放，保证 Baum-Welch 里的 `alpha * beta` 稳定；`decode()` 的维特比解码全程在对数域完成，并以 `1e-300` 做概率下限。

| 算法 | 数据集 / 任务 | 自实现结果 | 对照基准 |
| --- | --- | ---: | ---: |
| Gaussian Naive Bayes | Digits（64 维） | `0.8289` 准确率 | sklearn `0.8289` |
| Multiclass Perceptron | Digits（标准化） | `0.9467` 准确率 | sklearn `0.9311` |
| K-Means | Wine 聚类 | `0.8975` ARI / `0.9663` 准确率 | sklearn `0.8975` ARI |
| Fuzzy C-Means | Wine 聚类 | `0.8975` ARI / `0.9663` 准确率 | 同上划分 |
| Fisher LDA + 最近质心 | Wine（2 维投影） | `1.0000` 准确率 | sklearn `0.9556` |
| 离散 HMM | 合成序列（2 状态 3 观测） | `0.8333` 匹配准确率 | 已知生成模型 |

在 12 条长度 100 的合成序列上，带 `pseudocount=1e-6` 的 Baum-Welch 把总对数似然从 `-1483.26` 提升到了 `-1278.95`。

完整的基准快照和 21 个 pytest 测试都在 [pattern-recognition-from-scratch](https://github.com/Waldo0926/pattern-recognition-from-scratch/blob/main/results/benchmarks.md)。
