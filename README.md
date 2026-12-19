# GhostPiP

화면을 가리지 않는 데스크톱 PiP. 게임이나 다른 프로그램 위에 떠 있는 영상 창을 반투명하게 하거나 클릭이 뒤로 통과하게 만들고, 마우스가 다가오면 다른 모서리로 비켜 줍니다.

- **단일 데스크톱 PiP**: 스트리밍 사이트에서는 실시간 채팅이 포함된 Document PiP 창으로, DRM 영상(OTT)에서는 기본 PiP 창으로, 여러 영상을 동시에 띄울 때는 독립 팝업 PiP 창으로 열립니다.
- **GhostPiP Engine (Windows)**: 투명도 조절, 클릭 통과(Ghost Mode), 커서 접근 시 자동 회피, 역 투명화(Peek), 실시간 자막 오버레이, 포커스를 뺏지 않는 글로벌 리모컨을 적용합니다.
- **주요 기능**: 다중 PiP(여러 영상 동시 독립 창), 창 위치·크기 기억(가로·세로 비율 안전 구분), 실시간 자막 오버레이(유튜브·넷플릭스·HTML5 트랙), 포커스를 뺏지 않는 리모컨, 역 투명화(평소 0~5% 숨김 · 키 누를 때만 80% 표시).

지원 사이트(`extension/config/selectors.json`):

- 스트리밍: 유튜브(라이브·일반 영상), 치지직(라이브·다시보기), SOOP, 트위치(라이브·다시보기)
- OTT: 넷플릭스, 디즈니+, 프라임 비디오, 쿠팡플레이, 티빙, 웨이브, 왓챠, 라프텔, 시리즈온, Apple TV+, Max, Hulu, Paramount+, Peacock, 크런치롤

OTT는 대부분 DRM 영상이라 크롬 기본 PiP 창으로 열리며, 이때도 엔진이 투명도·클릭 통과·자동 회피·자막 오버레이를 똑같이 적용합니다. 팝업의 "모든 사이트에서 사용"을 켜고 권한을 허용하면 다른 사이트의 일반 동영상 플레이어에서도 동작합니다. GIF처럼 소리 없이 반복 재생되는 짧은 영상은 대상에서 빠집니다.

## v1.2.0 신규 기능

- **진단 센터**에서 엔진 연결, 프로토콜 호환 여부, 연결된 PiP 창 수, 전역 단축키와 활성 프로필을 확인할 수 있습니다. 다시 연결하거나 창을 다시 찾을 수 있고, 진단 정보를 복사할 때 앱 이름·URL·자막·채팅은 제외됩니다.
- **원클릭 프리셋**으로 게임, FPS, 작업, 방송, 강의에 맞춰 투명도와 클릭 통과, 자동 회피 등의 설정을 한 번에 바꿀 수 있습니다.
- **앱별 자동 프로필**에 실행 파일 이름과 프리셋을 등록하면 엔진이 현재 사용 중인 앱에 맞춰 PiP를 조정합니다. 특정 앱을 쓰는 동안만 PiP를 숨길 수도 있습니다.
- **HUD 보호 영역**을 드래그로 그리거나 미니맵·스킬바 버튼으로 최대 8개까지 지정할 수 있습니다. 엔진은 자동 회피가 ‘코너 이동’일 때 보호 영역을 피해 창을 배치합니다.

## 설치

[공식 GitHub 릴리스](https://github.com/CR7-siuuu/GhostPIP/releases)에서 설치 방식에 맞는 ZIP과 같은 버전의 `SHA256SUMS.txt`를 받으세요. 직접 빌드하면 `npm run build:zip`이 `dist/`에 ZIP 세 개와 해시 목록을 만듭니다.

- **스토어에서 설치한 확장**에는 `GhostPiP-Engine-win-x64.zip`을 풀고 아래 절차로 파일을 확인한 뒤 `install.bat`을 실행하세요. 기본 설정은 등록된 스토어 확장 ID만 허용합니다.
- **압축을 푼 확장**을 쓰려면 `GhostPiP-Full-Package.zip`을 풀고 `chrome://extensions`에서 개발자 모드를 켠 뒤 `extension` 폴더를 로드하세요. 파일을 확인한 뒤 `engine\install.bat`을 실행하면 `-Dev` 옵션으로 언팩 확장 ID도 등록됩니다. 로드한 확장 폴더는 계속 유지하세요.
- **스토어 업로드용** `GhostPiP-Extension-store.zip`에는 확장만 들어 있으며 `key`와 `_metadata`는 제외됩니다.

엔진은 관리자 권한 없이 `%LOCALAPPDATA%\Programs\GhostPiP`에 설치되며 Chrome, Edge, Whale, Brave에 네이티브 메시징 호스트로 등록됩니다. 제거하려면 설치 폴더의 `uninstall.bat`을 실행하세요.

## 조작

| 동작 | 방법 |
|---|---|
| 이동 / 크기 조절 | 보조 키(기본 `Ctrl+Alt`)를 누른 채 드래그 / 가장자리 드래그 |
| 투명도 | 보조 키 + 휠 |
| 클릭 통과 | `Alt+G` |
| 자동 회피 | `Alt+Shift+D` |
| 음소거 | `Alt+M` |
| 역 투명화 켜기/끄기 | `Alt+P` (켜진 상태에서 지정 홀드 키를 누르는 동안만 표시) |
| 리모컨 (재생/일시정지) | `Alt+Space` (PiP 재생 중) |
| 리모컨 (뒤로/앞으로 이동) | `Alt+←` / `Alt+→` (5초 · 10초 선택 가능, PiP 재생 중) |
| 리모컨 (볼륨 조절) | `Alt+마우스 휠` |

## 보안 경고와 코드 서명

엔진은 다른 창 위에 투명 오버레이를 표시하고 마우스 입력을 전달하는 로컬 도구입니다. 오프라인으로 동작하며 네트워크에 접속하거나 파일을 수집하지 않습니다. PiP가 활성 상태일 때만 마우스 훅과 타이머를 사용하며 확장에서 GhostPiP를 끄면 종료됩니다. 코드 서명이 없는 버전에서는 일부 보안 프로그램이 경고를 표시할 수 있습니다.

1. [공식 GitHub 릴리스](https://github.com/CR7-siuuu/GhostPIP/releases)에서 받은 파일인지 확인하세요. 다운로드한 ZIP과 압축을 푼 `GhostPiP.Engine.exe`의 SHA-256을 같은 릴리스의 `SHA256SUMS.txt`에서 각각의 파일명 옆에 있는 값과 대조하세요. 출처나 해시를 확인할 수 없거나 값이 다르면 설치를 중단하세요.
2. 해시가 일치해도 경고가 계속되면 보안 업체에 분석을 요청하세요. 오탐이 의심되면 [Microsoft Defender 파일 제출](https://www.microsoft.com/en-us/wdsi/filesubmission) 또는 [Avast 오탐 신고](https://www.avast.com/report-false-positive)를 이용할 수 있습니다. 엔진을 설치하지 않고 브라우저 기본 PiP로 계속 시청할 수도 있습니다.
3. 해시가 일치하고 보안 프로그램이 파일을 허용한 경우에만 `install.bat`을 다시 실행하세요.

PowerShell에서 [Get-FileHash](https://learn.microsoft.com/powershell/module/microsoft.powershell.utility/get-filehash)로 확인할 수 있습니다. 첫 명령은 다운로드 폴더에서 실제 ZIP 이름을 사용하고 두 번째 명령은 실행 파일이 있는 폴더에서 실행하세요.

```powershell
Get-FileHash .\GhostPiP-Engine-win-x64.zip -Algorithm SHA256
Get-FileHash .\GhostPiP.Engine.exe -Algorithm SHA256
```

### 배포자용 코드 서명

빌드 전에 `GHOSTPIP_SIGN_THUMBPRINT`(현재 사용자 인증서 저장소의 코드 서명 인증서 지문) 또는 `GHOSTPIP_SIGN_PFX`(필요한 경우 `GHOSTPIP_SIGN_PFX_PASSWORD`도 설정)를 지정하면 `npm run build:zip`에서 `signtool`로 엔진에 서명하고 타임스탬프를 추가한 뒤 서명을 검증합니다. 타임스탬프 서버는 `GHOSTPIP_SIGN_TIMESTAMP_URL`로 변경할 수 있습니다. 배포 시 최종 실행 파일과 ZIP 세 개의 해시가 담긴 `dist/SHA256SUMS.txt`를 같은 릴리스에 첨부하세요.

## Chrome 웹 스토어 게시

- `GhostPiP-Extension-store.zip`을 업로드합니다.
- 스토어가 부여한 확장 ID를 `engine/installer/install.ps1`의 `$StoreExtensionIds`에 추가한 뒤 엔진 패키지를 다시 빌드합니다. 이 ID가 없으면 스토어판 확장이 엔진에 연결할 수 없습니다.
- 개인정보 처리방침은 [PRIVACY.md](PRIVACY.md)를 사용하세요.
- 권한 사유:
  - `nativeMessaging`: 로컬 엔진과 통신
  - `scripting`, 지원 사이트 `host_permissions` 및 선택적 호스트 권한(`optional_host_permissions`): 지원 스트리밍·OTT 사이트와(사용자가 허용한 경우) 일반 사이트 동영상에 런처 표시 및 PiP 실행
  - `declarativeNetRequest`: 확장 페이지 및 지원 방송 사이트 안에서 채팅 팝아웃 페이지를 iframe으로 띄울 때 프레임 차단 헤더만 제한적으로 제거
  - `storage`: 설정 저장

## 개발

```powershell
npm install
powershell -File scripts/build-res.ps1   # engine/GhostPiP.Engine.rc를 바꿨을 때만
npm run build:zip
npm run test:unit
npm run test:locales
node test/e2e/popup.mjs
node test/e2e/generic.mjs
node test/e2e/i18n.mjs
node test/e2e/engine.mjs         # 엔진 빌드 필요
node test/e2e/features_v1_1.mjs  # 기능 통합 E2E
node test/e2e/run.mjs youtube
```
