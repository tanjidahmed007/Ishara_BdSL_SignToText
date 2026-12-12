# Ishara — Bangla Sign Language → Text

Real-time sign-to-text for Deaf and hard-of-hearing users. MediaPipe Holistic landmarks feed a CNN + Bi-GRU (or Bi-LSTM) model with attention, trained on **BdSLW60** (60 Bangla sign words, 9,307 trials, 18 signers). Output is shown in **Bangla and English**, with speech.

```
BdSL_SignToText_Kaggle.ipynb   ← run this on Kaggle (everything end to end)
pipeline/
  labels.json                  60 words: id, Bangla, English, category
  common.py                    cleaning, normalisation, features, augmentation (shared logic)
  extract_landmarks.py         step 1: videos → MediaPipe Holistic landmarks (cached, resumable)
  eda.py                       step 2: class balance, signers, lengths, missing frames
  train.py                     step 3: CV, final model, test, per-class metrics, export
  make_synthetic.py            fake data for a quick smoke test only
web/                           the website (static files)
  index.html, js/app.js        UI, 3D hand (three.js), studio, teach mode, dashboard
  js/signtext.js               JavaScript port of common.py + the model (verified against Keras)
  mediapipe/                   MediaPipe Holistic for the browser (Apache-2.0)
  results.json                 dashboard data (replace with your Kaggle run)
  model/model.json             ← put your trained model here (not included yet)
tests/                         parity test (Python vs JavaScript), screenshots, notebook builder
```

## 1. Train (Kaggle, GPU)
1. New notebook → *File → Import notebook* → `BdSL_SignToText_Kaggle.ipynb`.
2. *Add Input* → **BdSLW60** (`hasaniut/bdslw60`). Settings: GPU on, Internet on.
3. *Save & Run All*. Landmark extraction takes a few hours the first time (cached), training ~20–40 min.
4. Download `ishara_model.zip` (model.json, results.json, charts, model.keras).

Locally instead: `pip install -r requirements.txt`, then
```
python pipeline/extract_landmarks.py --data path/to/BdSLW60 --out work/landmarks.pkl
python pipeline/train.py --data work/landmarks.pkl --out work/run
```

## 2. What the training does
| Problem | Fix in this pipeline |
|---|---|
| Hands lost for a few frames | linear interpolation over gaps ≤ 8 frames, edge fill |
| Signers at different distances / positions | centre on mid-shoulder, divide by shoulder width |
| Left-handed signers | detect the dominant hand, mirror so it is always "right" |
| Different sign speeds and lengths | resample every sign to 32 frames |
| Class imbalance | balanced sampler (default) or `--balance weights`; label smoothing 0.1 |
| Small data / overfitting | rotation, scale, shift, time-crop, noise, hand-dropout augmentation; dropout; AdamW + cosine LR; early stopping |
| Leaky validation | StratifiedGroupKFold **grouped by signer**; test signers U4, U8 never seen (same split as the paper) |
| Photos (single frame) | 8% of training samples are still frames, so a photo still gets a sensible guess |

Model: Conv1D(128,k5)+BN → Conv1D(128,k3)+BN → Bi-GRU(96) → Bi-GRU(64) → attention pooling + average pooling → Dense(128) → softmax(60).
Features per frame (368): 49 body-relative points, hand shape relative to each wrist, hand-present flags, and frame-to-frame deltas.

Outputs: `results.json` (EDA, per-fold CV accuracy/F1, training curves, test accuracy, top-5, macro F1, per-class accuracy/precision/recall/F1, confusion matrix), `model.json` (for the website), `model.keras`, PNG charts.

Published baselines on the same split: SVM 67.6 %, attention Bi-LSTM 75.1 % (Rubaiyeat et al., 2024).

## 3. Run the website
```
cd web
python -m http.server 8000        # open http://localhost:8000
```
The live camera needs `localhost` or `https`. Copy your `model.json` to `web/model/model.json` (or use **Load trained model.json** in the studio) and `results.json` to `web/results.json`.
No model yet? Use **Teach**: record 3 samples per word and the page recognises them by nearest-neighbour matching on the same features.

## 4. Checks done
* `tests/parity.js`: Python features vs JavaScript features max diff 1.8e-7, Keras vs JavaScript probabilities max diff 1.8e-7, top-1 agreement 6/6.
* Full pipeline smoke test on synthetic landmarks (`make_synthetic.py`): extraction format → EDA → 5-fold CV → test → export → website.
