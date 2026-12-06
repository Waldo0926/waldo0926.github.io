---
layout: post
date: 2026-12-06 10:00:00 +0800
project: Data & ML
description: "Numerical stability details from rewriting six pattern recognition algorithms in NumPy and checking each one against scikit-learn."
ref: pattern-recognition-numpy-stability
lang: en
source_repo: pattern-recognition-from-scratch
source_checked: 2026-12-06
title: "Numerical stability notes from rewriting six pattern recognition algorithms in NumPy"
tags: [Python, NumPy, Machine Learning, Numerical Stability]
image: /assets/og/pattern-recognition-numpy-stability.png
---

When I rebuilt my undergraduate pattern recognition coursework into [pattern-recognition-from-scratch](https://github.com/Waldo0926/pattern-recognition-from-scratch), the math formulas were the easy part. Almost every bug that showed up on real datasets came from floating-point underflow, singular matrices, or evaluating clusters the wrong way.

The repo implements six models in NumPy under `prlib/`: Gaussian Naive Bayes, Multiclass Perceptron, K-Means, Fuzzy C-Means, Fisher LDA, and a discrete Hidden Markov Model. Each script compares against `scikit-learn` (or a known generating model for the HMM) using fixed splits and `random_state=42`.

## Log-domain Naive Bayes and variance smoothing

In the original classroom script, Gaussian Naive Bayes multiplied 64 feature densities together on the Digits dataset. Multiplying 64 small numbers underflows to `0.0` in float64, so posteriors turn into `0 / 0 = NaN`.

In `prlib/naive_bayes.py`, everything stays in log space. Every class variance gets a small floor (`var_smoothing=1e-9` multiplied by `max(global_variance.max(), 1.0)`) so zero-variance border pixels do not cause division by zero. `predict_log_proba` normalizes rows with log-sum-exp:

```python
max_joint = np.max(joint, axis=1, keepdims=True)
log_evidence = max_joint + np.log(np.exp(joint - max_joint).sum(axis=1, keepdims=True))
return joint - log_evidence
```

On the stratified 75/25 Digits split, this matches `sklearn.naive_bayes.GaussianNB` to four decimal places: `0.8289` vs `0.8289`.

## Argmax Perceptron vs one-vs-rest

`prlib/perceptron.py` keeps one weight vector per class and updates both classes whenever the highest score is wrong: add `lr * x` to the true class and subtract `lr * x` from the predicted class. On standardized Digits (`learning_rate=0.1`, `max_epochs=60`), it reaches `0.9467` accuracy, compared to `0.9311` for `sklearn.linear_model.Perceptron`, which trains ten independent one-vs-rest binary classifiers.

## Clustering: distance floors and label matching

K-Means (`prlib/kmeans.py`) uses k-means++ initialization and replaces any empty cluster with the sample farthest from its current center. Fuzzy C-Means (`prlib/fuzzy_cmeans.py`) updates memberships from pairwise distance ratios:

```python
distances = np.linalg.norm(X[:, None, :] - centers[None, :, :], axis=2)
distances = np.maximum(distances, 1e-12)
ratios = distances[:, :, None] / distances[:, None, :]
new_membership = 1.0 / np.sum(ratios**exponent, axis=2)
```

Without that `1e-12` clamp, a point landing directly on a cluster center produces `0 / 0` in `ratios`.

Another easy mistake is computing clustering accuracy directly against class IDs. Cluster `0` has no reason to correspond to class `0`. `prlib/metrics.py` implements Adjusted Rand Index from the contingency table and uses SciPy's `linear_sum_assignment` (the Hungarian algorithm) to find the optimal label mapping. On Wine, both K-Means and Fuzzy C-Means reach `0.8975` ARI and `0.9663` matched accuracy, matching `sklearn` K-Means (`0.8975` ARI).

## Regularized Fisher LDA

Direct inversion of the within-class scatter matrix `Sw` breaks whenever features are collinear or a class has few samples. `prlib/lda.py` adds trace-scaled diagonal regularization before solving the eigensystem:

```python
scale = np.trace(sw) / X.shape[1] if np.trace(sw) > 0 else 1.0
sw_regularized = sw + self.reg * scale * np.eye(X.shape[1])
matrix = np.linalg.pinv(sw_regularized) @ sb
```

Projecting standardized Wine onto 2 discriminant axes and classifying by nearest centroid hits `1.0000` on the 25% test split (`0.9556` for `sklearn` LDA). That split only has 45 test samples, so the 100% score is a sanity check on a small benchmark rather than proof that nearest centroid beats `sklearn` in general.

## Scaling the HMM forward-backward pass

Unscaled HMM forward probabilities shrink exponentially with sequence length and underflow well before 100 steps. `prlib/hmm.py` rescales `alpha[t]` at each step by `scales[t] = max(alpha[t].sum(), 1e-300)` and accumulates `np.log(scales).sum()` as the sequence log-likelihood. `backward()` divides by `scales[t + 1]` so `alpha * beta` stays normalized during Baum-Welch, while `decode()` runs Viterbi in log space with a `1e-300` probability floor.

| Algorithm | Dataset / task | From-scratch | Reference |
| --- | --- | ---: | ---: |
| Gaussian Naive Bayes | Digits (64 features) | `0.8289` acc | sklearn `0.8289` |
| Multiclass Perceptron | Digits (standardized) | `0.9467` acc | sklearn `0.9311` |
| K-Means | Wine clustering | `0.8975` ARI / `0.9663` acc | sklearn `0.8975` ARI |
| Fuzzy C-Means | Wine clustering | `0.8975` ARI / `0.9663` acc | same Wine split |
| Fisher LDA + centroid | Wine (2 components) | `1.0000` acc | sklearn `0.9556` |
| Discrete HMM | Synthetic (2 states, 3 symbols) | `0.8333` matched acc | known source HMM |

In Baum-Welch (`pseudocount=1e-6`), training on 12 synthetic sequences of length 100 raised total log-likelihood from `-1483.26` to `-1278.95`.

The full benchmark snapshot and 21 pytest checks are in [pattern-recognition-from-scratch](https://github.com/Waldo0926/pattern-recognition-from-scratch/blob/main/results/benchmarks.md).
