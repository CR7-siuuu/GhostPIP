# GhostPiP Privacy Policy / 개인정보 처리방침

**Effective Date / 시행일:** 2026-11-01

---

## 🇺🇸 English

**GhostPiP does not collect personal information or browsing history, send user data to external servers, or sell or share it with third parties.** It has no analytics SDK, telemetry, tracking scripts, or advertising SDK.

### What stays on your device

- **Site detection and playback.** GhostPiP temporarily checks the current tab's URL to identify supported sites and locate the player. It uses the video element and player controls to display the launcher and operate Picture-in-Picture (PiP). It does not keep a browsing history.
- **Subtitles and multiple windows.** GhostPiP reads the player's current subtitle text in memory to display an overlay. For multiple PiP windows, it relays video inside the same browser via WebRTC or temporary JPEG frames. It does not record the video or save a transcript.
- **Optional Windows engine.** The extension and `GhostPiP.Engine.exe` exchange settings, window geometry, control messages and subtitle text locally through Chrome Native Messaging over standard input and output (`stdio`). The engine uses pointer position, mouse actions and configured keys to control the windows. It makes no network connections and does not log keystrokes.
- **Browser storage.** Browser session storage holds temporary PiP and engine status, including tab and window IDs. Local storage retains preferences, window layout and engine installation status. For a one-time review prompt, GhostPiP stores a PiP open count up to five and whether the prompt has been shown. The counter contains no URLs or viewing history.

### Live chat

When you enable chat, the browser loads the platform's official chat page (YouTube, Twitch, CHZZK or SOOP) in the PiP window. The browser connects directly to that platform under its privacy policy. GhostPiP does not collect chat messages or account credentials.

For questions, use the official GitHub issue tracker or Chrome Web Store support page.

---

## 🇰🇷 한국어 (Korean)

**GhostPiP는 개인정보나 방문 기록을 수집하지 않으며, 사용자 데이터를 외부 서버로 전송하거나 제3자에게 판매·공유하지 않습니다.** 분석 SDK, 원격 측정 도구, 추적 스크립트, 광고 SDK를 사용하지 않습니다.

### 기기 안에서 처리하는 정보

- **사이트 판별과 재생 제어**에 필요한 현재 탭의 URL을 일시적으로 확인해 지원 사이트와 플레이어를 식별합니다. 영상 요소와 재생 컨트롤을 참조해 실행 버튼을 표시하고 PiP 창을 제어합니다. 방문 기록은 남기지 않습니다.
- **자막과 다중 PiP**를 위해 플레이어의 현재 자막 텍스트를 메모리에서 읽어 오버레이로 표시합니다. PiP 창을 여러 개 사용할 때는 같은 브라우저 안에서 WebRTC 또는 임시 JPEG 프레임으로 영상을 중계합니다. 영상을 녹화하거나 자막 기록을 저장하지 않습니다.
- **선택 설치형 Windows 엔진**인 `GhostPiP.Engine.exe`와 확장 프로그램은 Chrome Native Messaging의 표준 입출력(`stdio`)으로 설정, 창 위치와 크기, 제어 메시지, 자막 텍스트를 기기 안에서 주고받습니다. 엔진은 포인터 위치와 마우스 동작, 설정한 키의 입력 여부를 확인해 창을 제어합니다. 네트워크에 접속하거나 키 입력을 기록하지 않습니다.
- **브라우저의 세션 저장소**에는 탭·창 ID를 포함한 PiP 및 엔진 상태를 일시적으로 보관합니다. 로컬 저장소에는 사용자 설정, 창 배치, 엔진 설치 상태를 저장합니다. 리뷰를 한 번만 안내하기 위해 PiP 실행 횟수(최대 5회)와 안내 표시 여부도 로컬에 저장합니다. 이 카운터에는 URL이나 시청 기록이 포함되지 않습니다.

### 실시간 채팅

채팅을 켜면 브라우저가 해당 플랫폼(유튜브, 트위치, 치지직, SOOP)의 공식 채팅 페이지를 PiP 창에 불러옵니다. 브라우저가 해당 플랫폼에 직접 연결하며 플랫폼의 개인정보 처리방침이 적용됩니다. GhostPiP는 채팅 내용이나 계정 정보를 수집하지 않습니다.

문의는 공식 GitHub 저장소의 이슈 트래커 또는 크롬 웹 스토어 지원 페이지를 이용해 주세요.
