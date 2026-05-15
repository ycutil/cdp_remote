# Brave remote access

이 폴더는 Brave 브라우저를 외부에서 안전하게 쓰기 위한 최소 구성입니다.

핵심 원칙은 단순합니다.

- Brave/Chrome DevTools Protocol(CDP) 포트 `9222`를 공인 인터넷에 직접 열지 않습니다.
- 사람처럼 GUI를 조작하려면 Tailscale + macOS 화면 공유를 씁니다.
- Brave 탭만 조작하려면 이 저장소의 Brave-only gateway를 씁니다.
- Playwright/Puppeteer/DevTools 같은 자동화 접근은 `127.0.0.1:9222`에만 열고 SSH 터널로 붙습니다.

## 0. 여러 Brave 프로필과 프록시 분리

각 프로필을 독립 프로세스로 띄워야 프로필별 프록시가 분리됩니다. 같은 Brave 프로세스 안의 일반 프로필 전환만으로는 프로세스 단위 프록시를 안정적으로 분리하기 어렵습니다.

설정 파일을 만듭니다.

```bash
cp .brave-profiles.example .brave-profiles
```

형식:

```text
name|cdp_port|gateway_port|proxy|start_url
```

예:

```text
hordes-alt1|9223|8788|direct|https://hordes.io
hordes-alt2|9224|8789|socks5://127.0.0.1:1080|https://hordes.io
```

프로필 하나 실행:

```bash
./scripts/start-brave-profile-stack.sh hordes-alt1
```

모든 프로필 실행:

```bash
./scripts/start-brave-profiles.sh
```

상태 확인:

```bash
./scripts/status-brave-profile.sh
./scripts/status-brave-profile.sh hordes-alt1
```

종료:

```bash
./scripts/stop-brave-profile-stack.sh hordes-alt1
./scripts/stop-brave-profiles.sh
```

각 프로필은 아래처럼 분리됩니다.

- user data: `.brave-remote/profiles/<name>/user-data`
- Brave CDP: `127.0.0.1:<cdp_port>`
- gateway: `<tailscale-ip>:<gateway_port>`
- token: `.brave-remote/profiles/<name>/gateway-token`

프록시는 `direct`, `http://host:port`, `socks5://host:port` 형식을 권장합니다. `user:password@host:port` 인증 프록시는 Chromium 계열 실행 플래그만으로 안정적이지 않을 수 있습니다. 인증이 필요한 프록시는 IP 인증 방식이나 로컬 프록시 포워더를 앞에 두는 구성이 더 안정적입니다.

## 0.5. 독립 관리 대시보드

대시보드는 Brave-only gateway와 분리해서 `8790`에서 실행할 수 있습니다. 이 서버는 화면 공유를 하지 않고, 프로필/포트 상태 확인과 시작/중지만 담당합니다. 따라서 `8787` 게이트웨이가 꺼져 있어도 대시보드는 계속 접속됩니다.

```bash
./scripts/start-dashboard.sh
```

상태 확인:

```bash
./scripts/status-dashboard.sh
```

종료:

```bash
./scripts/stop-dashboard.sh
```

외부 기기에서는 Tailscale IP와 `8790` 포트로 접속합니다.

```text
http://<tailscale-ip>:8790/dashboard.html?token=<token>
```

## 1. 외부 브라우저에서 Brave 탭만 조작하기

이 방식은 Mac 화면 전체를 공유하지 않습니다. Brave의 선택된 탭 화면만 웹페이지로 보여주고, 마우스/키보드 입력도 그 탭에만 전달합니다.

추가 npm 패키지는 쓰지 않습니다. 이 저장소의 Node 서버와 Brave CDP만 사용합니다.

먼저 Brave를 CDP 모드로 실행합니다.

```bash
./scripts/start-brave-cdp.sh
```

이미 `127.0.0.1:9222`에 Brave가 떠 있다면 이 단계는 건너뛰어도 됩니다.

그 다음 Brave-only gateway를 실행합니다.

```bash
./scripts/start-brave-tab-control.sh
```

스크립트가 아래 형태의 URL을 출력합니다.

```text
http://127.0.0.1:8787/?token=<token>
```

같은 Mac에서 테스트할 때는 이 URL을 열면 됩니다.

여러 프로필을 동시에 운영할 때는 대시보드의 `원격 접속` 링크를 기본으로 씁니다. 기본값은 먼저 게임 canvas를 WebRTC로 스트리밍하고, 실패하면 기존 CDP JPEG 화면으로 자동 전환합니다.

WebRTC host 페이지는 한 개 프로필을 낮은 지연으로 조작할 때만 선택적으로 엽니다. 화면 캡처 방식이라 Mac에서 해당 화면이 보이고 있어야 안정적입니다.

```text
http://localhost:8787/host.html?token=<token>&profile=multi
```

프로필:

```text
multi     540p/24, 2Mbps, 여러 개 운영용
fast      720p/60, 6Mbps, 낮은 지연 우선
balanced 1080p/45, 11Mbps, 화질 보강
game      1080p/60, 13Mbps, 게임용 기본값
sharp     1440p/45, 14Mbps, 화질 우선
```

원격 PC는 기존 URL 그대로 접속합니다. 기본 `stream=canvas` 모드는 Brave 탭 안의 가장 큰 canvas를 `captureStream()`으로 잡아 WebRTC로 보내고, 마우스/키보드 입력만 CDP로 Brave 탭에 전달합니다. 게임 canvas 캡처가 막히거나 canvas를 찾지 못하면 기존 CDP JPEG 화면으로 fallback됩니다.

```text
http://<tailscale-ip>:8787/?token=<token>&stream=canvas&quality=66&fps=12&dpr=1
```

canvas WebRTC를 끄고 예전 JPEG 방식만 쓰려면 `stream=jpeg`를 붙입니다.

```text
http://<tailscale-ip>:8787/?token=<token>&stream=jpeg&quality=66&fps=12&dpr=1
```

외부 기기에서 접속하려면 SSH 터널을 씁니다.

```bash
ssh -N -L 8787:127.0.0.1:8787 <mac-user>@<mac-tailscale-ip>
```

그 다음 외부 기기 브라우저에서 아래 주소를 엽니다.

```text
http://127.0.0.1:8787/?token=<token>
```

Tailscale Serve를 쓴다면 Mac에서:

```bash
tailscale serve --bg 8787
```

상태 확인과 종료:

```bash
./scripts/status-brave-tab-control.sh
./scripts/stop-brave-tab-control.sh
```

기본 원격 화면은 컨트롤러 없이 Brave 화면만 꽉 채웁니다. URL/상태 컨트롤이 필요할 때만 주소 뒤에 `&controls=1`을 붙입니다.

원격 화면 맞춤 방식은 URL 파라미터로 바꿀 수 있습니다.

```text
?fit=stretch  # 기본값, 여백/잘림 없이 화면을 꽉 채움
?fit=contain  # 원본 비율 유지, 여백이 생길 수 있음
?fit=cover    # 화면을 꽉 채우되 일부가 잘릴 수 있음
```

이미 `?token=...`이 있는 URL에 옵션을 붙일 때는 `?`가 아니라 `&`를 씁니다.

```text
http://100.126.162.33:8787/?token=<token>&fit=stretch
```

해상도 기준도 URL 파라미터로 바꿀 수 있습니다.

```text
&viewport=canvas  # 기본값, 원격 브라우저의 실제 표시 영역에 맞춤
&viewport=screen  # 원격 PC 모니터 해상도에 맞춤, F11 전체화면 권장
&reload=1         # 첫 뷰포트 동기화 직후 게임 페이지를 한 번 새로고침
```

화질은 `.env`에서 조정합니다.

```bash
BRAVE_FRAME_QUALITY=66
BRAVE_MAX_STREAM_WIDTH=960
BRAVE_MAX_STREAM_HEIGHT=540
BRAVE_MAX_DEVICE_PIXEL_RATIO=1
BRAVE_EVERY_NTH_FRAME=4
BRAVE_MIN_FRAME_INTERVAL_MS=83
BRAVE_SYNC_VIEWPORT_TO_CLIENT=0
BRAVE_CANVAS_WEBRTC=1
BRAVE_CANVAS_STREAM_FPS=30
BRAVE_CANVAS_MAX_BITRATE=4000000
```

canvas WebRTC에서 CPU나 네트워크가 높으면 `BRAVE_CANVAS_STREAM_FPS=24`, `BRAVE_CANVAS_MAX_BITRATE=2500000` 순서로 낮춥니다. fallback JPEG에서 CPU가 높으면 `BRAVE_EVERY_NTH_FRAME=5`, `BRAVE_MIN_FRAME_INTERVAL_MS=125`, `BRAVE_FRAME_QUALITY=60`, `BRAVE_MAX_STREAM_WIDTH=854`, `BRAVE_MAX_STREAM_HEIGHT=480` 순서로 낮춥니다.

여러 프로필을 동시에 운영할 때는 `BRAVE_SYNC_VIEWPORT_TO_CLIENT=0`을 권장합니다. `1`로 켜면 원격 PC의 브라우저 표시 영역 크기에 맞춰 Brave 탭 뷰포트가 바뀌므로 로컬 게임 화면이 흔들릴 수 있습니다.

URL에서도 직접 조정할 수 있습니다.

```text
&quality=60    # JPEG 품질 직접 지정
&dpr=1         # 원격 화면 해상도 배율
&fps=10        # 최소 프레임 간격을 10fps 수준으로 조정
&stream=jpeg   # canvas WebRTC를 끄고 JPEG fallback만 사용
&inputInterval=32  # 마우스 이동 입력 전송 간격(ms)
```

제한 사항:

- Brave의 웹페이지 영역만 제어합니다. 주소창, 확장 프로그램 팝업, macOS 권한 창은 제어하지 않습니다.
- 화면과 입력은 게임용으로 쓸 수 있지만, 전용 클라우드 게이밍 수준의 저지연/오디오는 아닙니다.
- 마우스 락이 필요한 FPS류 게임은 CDP 입력 방식과 잘 안 맞을 수 있습니다.

Brave 안의 게임 화면이 작아졌다면 이전 버전 gateway가 탭에 가상 뷰포트를 걸어둔 상태입니다. gateway를 재시작하고 뷰포트를 초기화합니다.

```bash
./scripts/stop-brave-tab-control.sh
./scripts/reset-brave-viewport.sh
./scripts/start-brave-tab-control.sh
```

게임 페이지 자체가 `1280x720`으로 굳어 있으면 `.env`에서 아래 옵션을 켭니다.

```bash
BRAVE_FORCE_PAGE_FIT=1
```

## 2. 사람이 직접 Mac 화면에서 Brave를 조작하기

Mac 바탕화면을 원격으로 보고 Brave를 직접 조작하려면 이 방식이 제일 안전하고 단순합니다.

1. Mac과 접속할 기기 둘 다 Tailscale에 로그인합니다.
2. Mac에서 `System Settings > General > Sharing > Screen Sharing`을 켭니다.
3. 접속할 기기에서 Mac의 Tailscale IP 또는 호스트명으로 접속합니다.

macOS Finder에서는:

```text
vnc://<mac-tailscale-ip>
```

터미널에서는 Mac의 Tailscale 주소를 확인할 수 있습니다.

```bash
tailscale ip -4
tailscale status
```

이 방식은 Brave만 따로 공개하지 않고 Mac 화면 공유를 tailnet 안에만 노출합니다.

## 3. 자동화/DevTools로 Brave에 붙기

Playwright, Puppeteer, Chrome DevTools, 직접 만든 원격 제어 코드가 Brave에 붙어야 한다면 아래 스크립트를 씁니다.

Brave를 별도 프로필로 실행합니다.

```bash
./scripts/start-brave-cdp.sh
```

상태 확인:

```bash
./scripts/status-brave-cdp.sh
```

종료:

```bash
./scripts/stop-brave-cdp.sh
```

기본값:

- CDP 주소: `127.0.0.1:9222`
- 프로필: `.brave-remote/profile`
- 로그: `.brave-remote/brave.log`

설정을 바꾸고 싶으면 `.env.example`을 `.env`로 복사해서 수정합니다.

```bash
cp .env.example .env
```

## Windows

Windows에서는 대시보드를 직접 실행하고, 대시보드 버튼으로 Brave와 게이트웨이를 시작합니다.

```powershell
git clone https://github.com/ycutil/cdp_remote.git
cd cdp_remote
copy .env.example .env
copy .brave-profiles.example .brave-profiles
node server/dashboard-server.mjs
```

대시보드가 `0.0.0.0` 주소를 출력해도 접속은 아래처럼 합니다.

```text
http://127.0.0.1:8790/dashboard.html?token=<token>
```

대시보드에 `default`, `hordes-alt1`, `hordes-alt2` 세 개가 보이는 것은 정상입니다. `default`는 `.env`의 기본 프로필이고, 나머지 둘은 `.brave-profiles.example`에서 복사된 관리 프로필입니다. 한 개만 쓰려면 `.brave-profiles`에서 `hordes-alt1`, `hordes-alt2` 줄을 지우면 됩니다.

Windows에서 외부 PC가 접속하게 하려면 `.env`에서 게이트웨이를 외부 바인딩으로 바꿉니다.

```env
BRAVE_GATEWAY_HOST=0.0.0.0
BRAVE_DASHBOARD_HOST=0.0.0.0
```

그 다음 Windows 방화벽과 공유기에서 필요한 포트를 엽니다. CDP 포트 `9222`는 외부에 열지 마세요.

## 4. 외부 기기에서 CDP 접속하기

원격 기기에서 아래처럼 SSH 터널을 엽니다.

```bash
ssh -N -L 9222:127.0.0.1:9222 <mac-user>@<mac-tailscale-ip>
```

그 다음 원격 기기에서 다음 주소를 엽니다.

```text
http://127.0.0.1:9222/json/version
```

Playwright 예시:

```js
import { chromium } from "playwright";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const page = await browser.newPage();
await page.goto("https://example.com");
```

Puppeteer 예시:

```js
import puppeteer from "puppeteer-core";

const browser = await puppeteer.connect({
  browserURL: "http://127.0.0.1:9222",
});
const page = await browser.newPage();
await page.goto("https://example.com");
```

## 보안 메모

`--remote-debugging-address=0.0.0.0`로 실행하거나 라우터 포트포워딩으로 `9222`를 공개하지 마세요. CDP는 사실상 브라우저 전체 제어권입니다. 열린 탭, 쿠키, 로그인 세션, 로컬 파일 접근까지 위험해질 수 있습니다.

공개 URL이 꼭 필요하면 Cloudflare Access, Tailscale Funnel 같은 인증 계층을 먼저 설계한 뒤 붙이는 게 맞습니다. 기본 구성은 일부러 로컬 바인딩만 사용합니다.
