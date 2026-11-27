# GBP 환전 타이밍

영국 유학생이 매달 원화를 파운드로 바꿀 때, **지금이 환전하기 좋은 때인지 100점 만점으로 알려주는** 프로그램입니다.

- GitHub Actions 가 **매시간** GBP/KRW 환율을 수집해 저장소에 계속 쌓습니다 (PC를 꺼 둬도 동작)
- 대시보드 첫 화면에 **현재 점수**와 **환율·추세선·점수 그래프**를 보여줍니다 (GitHub Pages)
- 점수가 **80점 이상**이 되면 Gmail 로 알림 메일을 보냅니다

## 점수는 어떻게 계산되나요?

| 항목 | 배점 | 내용 |
|---|---|---|
| 가격 위치 | 40 | 최근 30일 최고~최저 범위에서 지금 환율이 얼마나 아래쪽인지 |
| 평소 대비 저렴함 | 30 | 최근 20일 평균 대비 Z-score (평균보다 2σ 낮으면 만점) |
| 반등 확인 | 30 | 6시간 이동평균이 ① 2시간 연속 상승 ② 24시간 평균 위로 전환 ③ 48시간 저점 대비 0.05~0.6% 반등. 최근 저점이 30일 범위 아래쪽이 아니면 감점 |

- **80~100** 지금 환전 추천 · **65~79** 분할 환전 고려 · **45~64** 보통 · **0~44** 기다리기
- **알림 규칙**: 80점을 넘으면 메일 1통. 같은 기회에 메일이 반복되지 않도록, 점수가 60점 아래로 내려가거나 새 달이 시작되어야 다음 메일이 나갑니다.

배점과 기준은 `config.json` 에서 바꿀 수 있습니다.

## 처음 한 번만 하는 설정 (약 15분)

### 1. GitHub 저장소 만들고 올리기
1. https://github.com 에 로그인 → 오른쪽 위 **+ → New repository**
2. 이름: `gbp-fx-timer`, **Public** 선택 (무료로 대시보드 웹페이지를 쓰려면 Public 이어야 합니다. 비밀번호와 메일 주소는 아래 Secrets 에 따로 숨겨지므로 공개되지 않습니다)
3. 다른 옵션은 건드리지 말고 **Create repository**
4. 이 폴더에서 PowerShell 을 열고 (`<내아이디>` 를 GitHub 아이디로 바꿔서):
   ```powershell
   git remote add origin https://github.com/<내아이디>/gbp-fx-timer.git
   git push -u origin main
   ```
   처음 push 할 때 브라우저 로그인 창이 뜨면 로그인하면 됩니다.

### 2. Gmail 앱 비밀번호 만들기 (메일을 보낼 계정에서)
1. Google 계정에 **2단계 인증**이 켜져 있어야 합니다
2. https://myaccount.google.com/apppasswords → 이름에 `fx-timer` 입력 → 만들기
3. 나오는 **16자리 비밀번호**를 복사해 둡니다 (일반 Gmail 비밀번호가 아닙니다)

### 3. 저장소에 비밀값 등록
저장소 **Settings → Secrets and variables → Actions → New repository secret** 에서 세 개를 등록:

| 이름 | 값 |
|---|---|
| `GMAIL_USER` | 메일을 보낼 Gmail 주소 |
| `GMAIL_APP_PASSWORD` | 위에서 만든 16자리 앱 비밀번호 |
| `ALERT_TO` | 알림을 받을 주소 (여러 개면 쉼표로 구분) |

### 4. 대시보드 웹페이지 켜기
저장소 **Settings → Pages → Build and deployment → Source** 를 **GitHub Actions** 로 선택

### 5. 첫 실행 + 테스트 메일
저장소 **Actions** 탭 → 왼쪽 **환율 수집 (매시간)** → **Run workflow** → `테스트 메일 1통 보내기` 체크 → 실행.
1~2분 뒤 메일이 오고, 대시보드 주소가 열립니다:

`https://<내아이디>.github.io/gbp-fx-timer/`

이후로는 매시간 자동으로 실행됩니다.

## 이 PC에서 직접 돌려보기
```powershell
python collect.py --no-email   # 수집 + 점수 계산 (메일 없이)
python backtest.py             # 전략 백테스트
```
그다음 `docs/index.html` 을 브라우저로 열면 됩니다.

## 파일 구성
```
collect.py           매시간 실행되는 메인 스크립트
backtest.py          과거 데이터로 매수 전략 비교
config.json          알림 기준점, 배점 등 설정
fx/sources.py        Yahoo Finance · 네이버(하나은행) 수집
fx/scoring.py        점수 엔진
fx/notify.py         메일 알림 + 신호 규칙
data/                수집된 데이터 (rates.csv, hana.csv, alert_state.json)
docs/                대시보드 (index.html, app.js, style.css, data.js)
.github/workflows/   GitHub Actions 매시간 실행 설정
```

## 알아둘 점
- 점수 계산은 Yahoo Finance 의 **중간 시세**를 씁니다. 실제로 환전할 때의 가격은 대시보드의 하나은행 **현찰 살 때 / 송금 보낼 때** 가격을 보세요.
- 네이버(하나은행) 데이터는 비공식 경로로 가져오기 때문에 언젠가 끊길 수 있습니다. 끊겨도 점수와 그래프는 그대로 동작합니다.
- GitHub 의 매시간 실행은 혼잡할 때 수십 분 늦거나 가끔 건너뛸 수 있습니다. 빠진 시간은 다음 실행 때 Yahoo 데이터로 자동으로 채워집니다.
- 점수는 과거 시세 패턴에 근거한 참고 지표입니다. 앞으로의 환율을 보장하지 않습니다.
