---
layout: post
date: 2026-12-06 08:30:00 +0800
project: Data & ML
description: "Refactoring a FIT1043 student grade prediction notebook into a leakage-safe sklearn Pipeline, auditing 100 GPA/GradeClass mismatches, and why Macro-F1 beat Accuracy."
ref: student-performance-leakage-macro-f1
lang: en
source_repo: student-performance-ml-pipeline
source_checked: 2026-12-06
title: "Fixing data leakage and the Accuracy trap in a student grade prediction pipeline"
tags: [Python, scikit-learn, Machine Learning, Data Leakage]
image: /assets/og/student-performance-leakage-macro-f1.png
---

My FIT1043 coursework notebook predicted five student grade classes (`A`, `B`, `C`, `D`, `F`) from a 2,100-row course-prepared subset of Kaggle's Students Performance dataset. The notebook ran end to end, but looking back it had two classic beginner mistakes: imputing missing values before the train/test split and judging an imbalanced dataset mostly by Accuracy.

When I refactored it into [student-performance-ml-pipeline](https://github.com/Waldo0926/student-performance-ml-pipeline), I split deterministic cleaning from learned preprocessing and moved every model comparison onto Macro-F1 and Balanced Accuracy.

## Auditing labels with `GPA`, then dropping `GPA`

The dataset carried deliberately injected data-quality errors. `clean_training_frame()` in `src/student_performance/data.py` runs deterministic checks before any split:

- Input rows: `2,100`
- Invalid `Absences` rows removed (negative, non-integer, or above 100): `2` (leaving `2,098` rows)
- `GradeClass` vs `GPA` threshold mismatches detected and repaired (`A >= 3.5`, `B >= 3.0`, `C >= 2.5`, `D >= 2.0`, `F < 2.0`): `100`
- Missing `StudyTimeWeekly` values intentionally left as `NaN`: `21`

Using `GPA` to audit and repair `GradeClass` is fine because the label definition comes straight from those thresholds. Leaving `GPA` inside `X`, however, would turn the task into a trivial lookup of the target rule. `select_features_and_target()` drops both `StudentID` and `GPA`, keeping only `Age`, `StudyTimeWeekly`, `Absences`, and `ParentalSupport`.

## Deferring 21 imputations into cross-validation folds

Filling those 21 missing `StudyTimeWeekly` cells with the full-column median before `train_test_split` leaks test-set statistics into training. The fix is small: keep the `NaN` values untouched during cleaning and put `SimpleImputer` inside a `ColumnTransformer` wrapped by a `Pipeline` (`src/student_performance/modeling.py`):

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

Now every fold in 5-fold `StratifiedKFold` learns its own training median and scaler parameters without touching the validation fold or the 30% holdout test set.

## Why Random Forest won Accuracy but lost Macro-F1

On the 630-row stratified test split, the five classes are heavily skewed: `F` alone accounts for `338` students (53.7%), while `D` has `111`, `C` has `102`, `B` has `61`, and `A` has only `18`.

Comparing the three pipelines on the same holdout split (`results/metrics.csv`):

| Model | Accuracy | Macro-F1 | Balanced Accuracy | Class A Recall / F1 |
| --- | ---: | ---: | ---: | ---: |
| Baseline RBF SVM (`StandardScaler`) | `0.714` | `0.565` | `0.605` | `0.667` / `0.453` |
| Random Forest (`n_estimators=400`) | `0.721` | `0.528` | `0.518` | `0.222` / `0.276` |
| Tuned RBF SVM (`RobustScaler`, `C=15`, `gamma=0.2`) | `0.727` | `0.585` | `0.629` | `0.722` / `0.481` |

Looking only at Accuracy makes Random Forest (`0.721`) look better than the baseline RBF SVM (`0.714`). Per-class reports show why that is misleading: Random Forest achieved `0.941` recall on majority class `F` (`0.926` F1), while missing almost four out of five `A` students (`0.222` recall, `0.276` F1).

Switching model selection in `GridSearchCV` to `scoring="f1_macro"` across scalers (`StandardScaler`, `RobustScaler`, `MinMaxScaler`, `QuantileTransformer`), `C`, and `gamma` picked `RobustScaler`, `C=15.0`, and `gamma=0.2` (5-fold CV Macro-F1 `0.597`). On the holdout test set it raised Macro-F1 to `0.585` and Balanced Accuracy to `0.629`, lifting class `A` recall to `0.722` while still improving overall Accuracy to `0.727`.

With only four predictors and strong class imbalance, middle grades (`B` F1 `0.417`, `C` F1 `0.520`) remain noisy. Even so, keeping preprocessing inside the pipeline and scoring with Macro-F1 turns a notebook full of optimistic shortcuts into something reproducible and honest. Code and results are in [student-performance-ml-pipeline](https://github.com/Waldo0926/student-performance-ml-pipeline).
