<div align="center">

<img src="media/logo.png" alt="ForWebsquare5" width="160" />

# ForWebsquare5

**WebSquare5 화면을 VS Code에서 편집하세요**

화면 XML을 눈으로 보면서 고치는 무료 오픈소스 확장입니다.

[![Stars](https://img.shields.io/github/stars/castle-bird/ForWebsquare5?label=stars&logo=github&style=flat&labelColor=3b4252&color=1670cf)](https://github.com/castle-bird/ForWebsquare5/stargazers)
[![Installs](https://vsmarketplacebadges.dev/installs-short/castle-bird.for-websquare5.svg?label=installs&labelColor=3b4252&color=1670cf)](https://marketplace.visualstudio.com/items?itemName=castle-bird.for-websquare5)
[![Version](https://vsmarketplacebadges.dev/version-short/castle-bird.for-websquare5.svg?label=version&labelColor=3b4252&color=1670cf)](https://marketplace.visualstudio.com/items?itemName=castle-bird.for-websquare5)
[![License: MIT](https://img.shields.io/github/license/castle-bird/ForWebsquare5?style=flat&labelColor=3b4252&color=1670cf)](LICENSE)

[주요 기능](#주요-기능) · [설치](#설치) · [시작하기](#시작하기) · [문제 해결](#문제-해결) · [전체 기능](docs/FEATURES.md)

<br />

<img src="images/main.png" alt="VS Code에서 ForWebsquare5로 대시보드 화면을 편집하는 모습" />

*화면 출처: WebSquare5 교육자료 · Inswave Systems의 공식 제품이 아닌 비공식 확장입니다.*

</div>

## 주요 기능

### 화면을 보면서 편집

프로젝트 CSS와 기본 스킨을 적용한 화면에서 컴포넌트를 고르고, 옮기고, 속성·이벤트·스타일을 바로 고칩니다. 팔레트에서 컴포넌트와 UDC를 끌어다 놓고, 그리드는 셀 병합과 칸 속성 표로 편집합니다.

### Script

WebSquare API(`$p`·`WebSquare.*`)와 프로젝트 공통 JS를 자동완성하고, 설명과 파라미터를 바로 보여줍니다. 정의·기호 이동, Git 인라인 비교, 코드 테마도 지원합니다.

<img src="images/script.png" alt="Script 탭에서 공통 JS 함수를 자동완성하고 JS API 패널에서 함수 목록을 보는 모습" />

### 연결 파일과 API 테스트

<table>
<tr>
<td width="50%" valign="top">
<img src="images/mybatis.png" alt="MyBatis 매퍼 XML에서 SQL 키워드를 자동완성하는 모습" />
<br /><b>Java · MyBatis</b><br />
화면과 연결된 Controller·Service·Mapper·MyBatis를 탭에서 편집합니다. Mapper와 SQL을 오가고, DB 방언에 맞춰 자동완성합니다.
</td>
<td width="50%" valign="top">
<img src="images/api.png" alt="API 탭에서 Submission 요청의 JSON 본문을 편집하는 모습" />
<br /><b>API 테스트</b><br />
Submission으로 요청을 만들어 보내고 응답을 확인합니다. 공용 API와 쿠키를 함께 쓰고, Chrome에서 복사한 cURL도 가져옵니다.
</td>
</tr>
</table>

### 데이터 흐름과 ERD

Submission마다 어떤 데이터를 보내고 받는지 그림으로 정리합니다. 매퍼 SQL에서 사용 테이블을 뽑아 ERD도 그립니다.

<img src="images/flow.png" alt="요청 dataMap에서 Controller를 거쳐 응답 dataList로 이어지는 데이터 흐름 그림" />

### 이런 것도 됩니다

| 기능 | 설명 |
| --- | --- |
| **화면 정보** | 프로그램 ID·이름·작성자와 개정 이력을 Info 탭에서 편집합니다 |
| **XML 원문** | Source 탭에서 직접 고치고, `F12`로 디자인과 태그 사이를 오갑니다 |
| **id 바꾸기** | 컴포넌트 id를 바꾸면 Script의 참조와 핸들러 이름도 함께 바뀝니다 |
| **브라우저로 보기** | WAS 없이 프로젝트 CSS를 적용한 화면을 브라우저에서 확인합니다 |
| **wpack 변환** | 저장하거나 파일이 외부에서 바뀌면 JS 산출물을 자동으로 갱신합니다 |

저장(`Ctrl+S`)과 실행 취소(`Ctrl+Z`)는 VS Code와 똑같이 동작합니다. 더 자세한 내용은 [전체 기능](docs/FEATURES.md)에서 볼 수 있습니다.

## 필요 환경

처음 사용하기 전에 아래 두 가지를 확인해 주세요.

- **WebSquare5 설치본**: WebSquare5 플러그인이 설치된 Eclipse 또는 WebSquare Studio가 PC에 있어야 합니다. 컴포넌트 정의·wpack 변환기·API 문서·기본 스킨을 이 설치본에서 읽습니다. 사용 권한이 있는 설치본을 사용해 주세요.
- **WebSquare5 프로젝트**: 프로젝트 안에 `websquare/config.xml`이 있어야 디자이너가 열립니다. 이 파일이 있는 폴더를 웹 루트로 보고 CSS·이미지·화면 경로를 찾습니다.

## 설치

1. [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=castle-bird.for-websquare5)에서 설치하거나, VS Code 확장 탭(`Ctrl+Shift+X`)에서 **ForWebsquare5**를 검색해 설치합니다.
2. 직접 설치(또는 Cursor 등 VSIX 설치)는 [Releases](https://github.com/castle-bird/ForWebsquare5/releases)에서 `.vsix` 파일을 받은 뒤, 확장 탭 오른쪽 위 `...` 메뉴에서 **VSIX에서 설치...** 를 선택합니다.

## 시작하기

1. VS Code에서 WebSquare5 프로젝트 폴더를 엽니다.
2. 화면 XML 파일을 엽니다. 확장이 로컬 드라이브(C:·D: 등)에서 WebSquare5 설치본을 자동으로 찾아 적용합니다. 찾은 위치는 이 PC에 기억하므로 다음부터는 바로 열립니다.
3. 자동으로 찾지 못하면 알림이 뜹니다. **폴더 선택**을 눌러 Eclipse 설치 폴더를 직접 골라 주세요.
   - 예: `C:\WEBSQUARE_DEV_PACK_SP5\eclipse_egov4.1`
   - 정확한 위치를 모르면 `D:\`처럼 넓게 골라도 그 아래에서 설치본을 찾습니다.

처음 사용하는 방법은 `Ctrl+Shift+P` → `Welcome: Open Walkthrough` → **ForWebsquare5 시작하기**에서 차례대로 볼 수 있습니다.

![ForWebsquare5 시작하기](images/start_page.png)

### 새 화면 만들기

탐색기에서 폴더를 우클릭하고 **New Websquare5 File...** 메뉴를 선택합니다. 저장 위치를 고르면 빈 화면 XML이 열립니다.

### 사용자 정의 컴포넌트(UDC) 넣기

Design 탭 왼쪽의 팔레트를 열고 **UDC** 묶음에서 컴포넌트를 클릭하거나 캔버스로 끌어다 놓으세요. 팔레트에는 프로젝트 또는 현재 화면에 등록된 UDC가 자동으로 표시됩니다. Studio의 UDC 등록부(`.settings/udc/udc.xml`)에만 있는 UDC는 **프로젝트 UDC** 묶음에 표시되며, 넣으면 `<head>`에 `w2:require`가 자동으로 추가됩니다. ([UDC 인식 규칙과 미리보기](docs/FEATURES.md#화면-디자이너))

## 문제 해결

<details>
<summary><b>Design 탭에 공통 CSS가 적용되지 않을 때</b></summary>

**CSS 주소에 WAS 컨텍스트 경로가 붙어 있는 경우**

화면에서 CSS를 `/myapp/css/stylesheet.css`처럼 컨텍스트 경로(`/myapp`)를 붙여 지정했다면, 확장은 `/myapp`을 폴더 이름으로 보고 파일을 찾지 못합니다. 이때는 설정에 컨텍스트 경로를 알려 주세요.

1. `Ctrl+,`로 설정을 열고 `for-websquare5.contextPaths`를 검색합니다.
2. **Add Item**을 누르고 `/myapp`처럼 입력한 뒤 **OK**를 누릅니다. Eclipse 프로젝트 속성의 Context Root와 같은 값입니다.

```json
"for-websquare5.contextPaths": ["/myapp"]
```

컨텍스트 경로가 여러 개면 항목을 더 추가합니다(`["/myapp", "/admin"]`). 대소문자를 구분하며, 저장하면 열린 화면에 바로 적용됩니다. 기존 `for-websquare5.contextPath`를 지정한 프로젝트는 같은 값을 계속 사용합니다.

**기본 스킨이 적용되지 않는 경우**

`websquare/config.xml`에 지정한 기본 스킨 CSS는 `websquare/_websquare_/skin` → `websquare/skin` 순으로 찾습니다. 프로젝트가 다른 폴더에 두고 있다면 웹 루트(`websquare/config.xml`이 있는 폴더) 기준으로 그 폴더를 지정하세요. 컨텍스트 경로는 붙이지 않으며, 저장하면 열린 화면에 바로 적용됩니다.

```json
"for-websquare5.skinPath": "common/skin"
```

프로젝트에 기본 스킨 CSS가 없으면, 연결된 설치본의 엔진에서 같은 파일을 자동으로 찾아 적용합니다. 설치본을 나중에 지정했다면 화면 탭을 닫았다가 다시 열어 주세요.

</details>

<details>
<summary><b>설치본을 찾지 못하거나 다른 설치본으로 바꾸고 싶을 때</b></summary>

`Ctrl+Shift+P` → **WebSquare5: 환경 설정**을 실행합니다.

- **설치 폴더 자동으로 찾기**: 로컬 드라이브에서 설치본을 다시 찾습니다.
- 각 항목을 골라 설치 폴더나 도구 경로를 직접 지정할 수 있습니다.

설치본이 여러 개(전자정부 프레임워크 버전별 Eclipse 등)면 프로젝트마다 알맞은 것을 골라 적용하고 알림으로 알려 줍니다. 알림의 **다른 설치본 선택**을 누르면 바꿀 수 있습니다.

</details>

## IntelliJ 버전

IntelliJ IDEA를 사용하신다면, 이 확장을 바탕으로 커뮤니티에서 만든 IntelliJ용 플러그인도 있습니다.

- **[WebSquare Studio for IntelliJ](https://github.com/Newjackswing/websquare_plugin_for_intelliJ)** (by [@Newjackswing](https://github.com/Newjackswing))

IntelliJ 플러그인 관련 문의나 이슈는 위 저장소에 남겨 주세요.

## 더 알아보기

- 상세 기능: [기능 설명](docs/FEATURES.md)
- 변경 이력: [CHANGELOG.md](CHANGELOG.md)
- 의견·버그 제보: [Issues](https://github.com/castle-bird/ForWebsquare5/issues)

## 고지·라이선스

WebSquare5는 Inswave Systems의 제품이며, 이 확장은 공식 제품이 아닙니다.
Inswave의 파일·Studio 소스를 포함하지 않고, 사용자의 WebSquare5 설치본과 프로젝트 리소스를 참조합니다. 자체 미리보기는 실제 엔진 화면과 다를 수 있습니다.

[MIT License](LICENSE)
