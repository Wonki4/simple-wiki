import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { promises as fs } from "node:fs";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { basename, extname } from "node:path";
import { documentReadNotices, searchNotices, withNotice, withWikiSlugs, wikiPageNotices } from "./notices.js";

// 작성 규칙 페이지가 없는 스페이스에서 위키를 처음 만들 때 LLM이 저장할 기본 규칙
const DEFAULT_WIKI_RULES = "페이지는 업무 단위 하나를 다룬다. 원문 하나만 인용하는 페이지는 만들지 않고 가까운 페이지에 넣는다. 확정된 기준과 제안·미결 사항을 구분해 쓴다. 긴 페이지는 첫 문단 다음에 지금 기준을 짧게 정리한다. 바뀐 기준은 지우지 않고 언제까지 무엇이었는지 남기며, 어느 쪽이 맞는지 알 수 없으면 '충돌:'로 양쪽을 적는다. 원문에 없는 것은 추측하지 않고 '원문에 없음'으로 적는다.";

// ── 서버 사용 지침 (MCP initialize 응답의 instructions로 호스트에 전달된다) ──
// 모델이 도구를 올바른 순서로 조합해 쓰도록 유도한다.
// Claude Code는 앞 4,096자까지만 읽고 뒤를 말없이 자른다(https://code.claude.com/docs/en/mcp). 도구를 불러오기 전에
// 알아야 할 것만 여기에 두고, 쓰는 법과 작업 순서는 아래 도구 설명에 둔다.
export const SERVER_INSTRUCTIONS = `이 서버는 사내 마크다운 위키(simple-wiki)를 읽고 씁니다.

권장 흐름:
1. 무엇이 있는지 모르면 list_spaces로 접근 가능한 스페이스를 확인합니다.
2. 특정 내용을 찾을 땐 search_pages(제목·본문 검색, 스니펫 반환)를 먼저 씁니다. 검색어는 낱말 한두 개로 짧게 씁니다.
3. 문서 원문이 필요하면 get_page(space, slug) — 응답의 version을 기억합니다.
4. 새 문서는 create_page, 같은 제목이 있으면 409 → update_page로 전환합니다.

질문에 답할 때
1. 찾기: search_pages는 조사·어미를 뗀 낱말 한두 개로 짧게 검색합니다. 검색어의 낱말이 모두 들어 있는 페이지만 나옵니다. "배포"로 "배포를"은 찾지만 "배포를"로 "배포"는 못 찾고, 문장으로 검색하면 대개 결과가 없습니다. 스페이스에 LLM Wiki가 있으면 개요(get_wiki_page의 role: "overview")와 list_wiki_pages(query)로 관련 페이지를 찾습니다.
2. 읽기: 위키 페이지로 전체 그림을 잡습니다. 위키 페이지는 원문을 정리한 글이라, 원문이 바뀐 뒤 고쳐지지 않았을 수 있습니다.
3. 확인: 답에 쓰는 수치, 날짜, 기준, 절차는 그 문장이 인용한 원문(각주나 [[문서 제목]] 링크가 가리키는 문서)을 get_page로 읽어 확인합니다. sources에서 changed가 true인 원문은 반드시 읽습니다. 위키 페이지와 원문이 다르면 원문을 따르고, 달랐다는 것을 답에 적습니다.
4. 원문으로 다 확인하지 못했으면, 어느 문서를 원문으로 확인했고 어느 부분이 위키 페이지 기준인지 답에 밝힙니다.
5. 문서끼리 내용이 다르거나 위키 페이지에 "충돌:" 표시가 있으면 한쪽을 고르지 않습니다. 양쪽 내용을 각각 문서 제목, 날짜와 함께 보여 줍니다. 어느 쪽이 나중인지 원문에서 분명하면 그것도 알립니다.
6. 못 찾았을 때: "없다"고 답하기 전에 낱말을 하나로 줄이거나 다른 말(같은 뜻의 말, 영문·한글 표기, 줄임말, 조사를 뗀 말)로 다시 검색하고, list_pages로 문서 제목을 훑습니다. 스페이스에 LLM Wiki가 있으면 개요와 list_wiki_pages에서도 관련 주제를 찾습니다. 그래도 없으면 추측하지 않고, "없습니다"가 아니라 "찾지 못했습니다"라고 답합니다. 어떤 말로 찾아봤는지 밝히고, 어떤 문서가 있으면 답할 수 있는지 말합니다.
7. 답 끝에 근거로 읽은 문서의 제목을 적습니다. 위키에 없는 내용을 자신의 지식으로 채웠으면 위키에 있는 내용과 구분해 적습니다.
8. 기록: report_answer 도구가 있으면 씁니다. 사용자가 답이 틀렸다고 하면 원문을 다시 확인해 답하고, 틀렸다고 한 답을 report_answer(kind: "wrong")로 남깁니다. 다시 한 답도 틀렸다고 하면 그것도 남깁니다. 6번까지 해도 못 찾았으면 report_answer(kind: "not_found")로 남깁니다. 기록했다고 한 줄로 알립니다. 사용자가 맞다고 한 내용은 기록에만 넣고, 문서에는 사용자가 요청할 때만 씁니다.
- 도구 응답에 notice가 있으면 먼저 읽고 따릅니다.
- 여러 페이지를 종합한 답이 다시 쓸 만하면 페이지로 남길지 사용자에게 제안합니다.

"위키"라는 말
- 이 서비스 전체를 위키라고 부릅니다. 사용자가 "위키에 올려 줘", "위키에 정리해 줘", "위키에 써 줘"라고 하면 문서를 만들라는 뜻입니다(create_page). LLM Wiki 페이지를 만들라는 뜻이 아닙니다.
- LLM Wiki를 쓰는 도구(save_wiki_page, delete_wiki_page, mark_wiki_sources_reviewed)는 사용자가 "LLM Wiki"를 만들거나 갱신하라고 했을 때, 그리고 문서를 저장한 응답에 llmWiki 안내가 있을 때만 씁니다. 읽는 도구(list_wiki_pages, get_wiki_page, get_wiki_status)는 질문에 답할 때도 씁니다.

LLM Wiki
LLM Wiki는 스페이스의 원문 문서들을 LLM이 읽고 종합해 쓰는 위키 페이지 모음입니다. 사람은 원문을 하나하나 찾아 읽는 대신 위키 페이지에서 지금 무엇이 어떻게 정해져 있는지 파악합니다.
- 쓰는 법과 작업 순서는 도구 설명에 있습니다. LLM Wiki를 만들거나 갱신하거나 점검하기 전에, 그리고 문서 쓰기 응답의 llmWiki를 처리하기 전에 세 도구의 설명을 모두 읽고 따릅니다: save_wiki_page(무엇을 쓰나, 인용과 링크), get_wiki_status(처음 만들기, 갱신, 점검), mark_wiki_sources_reviewed(원문 반영).
- 작업 전에 get_wiki_page(space, role: "rules")로 작성 규칙을 읽고 따릅니다. list_wiki_pages로 어떤 페이지가 있는지 봅니다.
- 위키가 없는 스페이스는 사용자가 요청했을 때만 시작합니다.
- 위키 페이지는 원문 여러 개를 종합해 쓰는 글입니다. 원문 하나를 요약한 페이지를 만들지 않습니다.
- 문서 쓰기 응답에 llmWiki.status: "pending"이 있으면 이 스페이스에 위키가 있다는 뜻입니다. 같은 작업에서 원문 반영(mark_wiki_sources_reviewed 설명의 순서)을 합니다. 사용자가 원문만 저장하라고 했으면 건너뜁니다. llmWiki가 없으면 위키 작업은 없습니다.
- 반영한 뒤 어떤 페이지를 왜 고치거나 만들었는지 짧게 알립니다.

문서를 쓰고 고칠 때 — 자세한 방법은 각 도구의 설명에 있습니다.
- 안전한 편집(중요): 수정 전에 get_page로 현재 version을 확인하고 expectedVersion으로 넘깁니다. 409(conflict)면 다시 읽고 병합합니다. 절대 그냥 덮어쓰지 마세요. 한 줄~한 문단만 고칠 땐 update_page(전체 교체) 대신 append_to_page나 replace_in_page를 씁니다.
- create_page, update_page, append_to_page, replace_in_page, revert_page가 성공하면 같은 작업에서 save_page_timeline으로 논의와 결정을 기록합니다. 과거 기록 정리를 요청받으면 list_timeline_sources부터 씁니다.
- 이전 버전은 get_page_history로 찾아 get_page(version)로 읽고, revert_page로 복원합니다.
- 새 문서를 만들 때 관련 상위 문서가 있으면 create_page의 parent로 지정합니다. 위치는 move_page로 바꿉니다.
- 사용자가 위키 문서를 HTML로 만들어 달라고 하면 save_page_html로 저장합니다.
- 파일 업로드는 "안 되는" 것이 아닙니다. upload_attachment 설명의 순서대로 가능한 경로를 고릅니다.

규칙:
- list_spaces는 이 토큰으로 접근 가능한 스페이스와 실제 역할을 반환합니다. 읽기 전용 토큰의 역할은 viewer이며 문서 변경·첨부 업로드는 403입니다. 범위 밖 스페이스는 목록과 검색에서 제외되며 직접 조회하면 404입니다.
- 문서 사이 링크는 위키링크 문법 [[문서 제목]]을 씁니다.
- delete_page는 문서를 휴지통으로 옮기므로 사용자가 명시적으로 요청할 때만 사용합니다.`;

// ── 긴 도구 설명 ──
// 그 일을 할 때 반드시 쓰는 도구에 쓰는 법과 작업 순서를 둔다. 저마다 4,096자까지(tests/guidance.test.mjs).

const SAVE_WIKI_PAGE = `위키 페이지를 새로 만들거나(slug 생략) 고칩니다(slug 지정). editor 권한이 필요합니다. 고칠 때도 본문 전체를 보냅니다. 성공하면 slug, version, link를 반환합니다. 위키 페이지는 문서 쓰기 도구로 고칠 수 없고 이 도구로 고칩니다. search_pages 결과(kind: "wiki")의 slug에서 앞의 "wiki-"를 뗀 값이 위키 도구의 slug입니다.
작업 순서는 다른 도구의 설명에 있습니다. 쓰기 전에 읽으세요: get_wiki_status(처음 만들기, 갱신, 점검), mark_wiki_sources_reviewed(원문 반영).

무엇을 쓰나
- 위키 페이지는 원문 여러 개를 종합해 쓰는 글입니다. 원문 하나를 요약한 페이지를 만들지 않습니다. 문서마다 요약 페이지가 하나씩 생기면 위키가 문서 목록의 복사본이 되어 읽을 이유가 없어집니다.
- 페이지 하나는 업무 단위 하나를 다룹니다: 시스템·서비스, 팀·제품, 반복되는 절차, 기준과 정책, 여러 문서에 걸친 사안, 비교 등. 회의록 한 건, 사건 한 건은 페이지가 아니라 페이지의 근거입니다. 개요 페이지가 전체를 묶습니다.
- 처음 온 사람이 읽고 따라갈 수 있는 설명으로 씁니다: 이것이 무엇인지, 지금의 기준이나 상태, 어떻게 여기까지 왔는지(언제 무엇이 왜 바뀌었는지), 아직 정해지지 않은 것. 원문별 한 줄 요약을 나열하지 말고 여러 원문의 내용을 주제의 흐름에 따라 엮습니다.
- 첫 문단에는 그 페이지가 무엇을 다루는지 한두 문장으로 씁니다. 페이지 목록에서 요약으로 쓰입니다.
- 소제목이 여러 개인 긴 페이지는 첫 문단 바로 다음에 "지금 기준" 소제목을 두고, 지금 적용되는 값과 결정을 열 줄 안팎으로 근거와 함께 적습니다. 그 페이지에 있는 충돌과 미결 사항도 여기에 한 줄씩 적습니다. 경과와 상세는 그 아래에 둡니다. 페이지를 끝까지 읽지 않아도 지금 상태를 알 수 있어야 합니다.
- 제목은 "wiki/"로 시작할 수 없습니다. 새 페이지 제목에는 글자나 숫자가 있어야 하고, 주소가 status나 reviews가 되는 제목은 쓸 수 없습니다.
- 확정된 기준과 제안·미결 사항을 구분합니다. 원문끼리 어긋나면 어느 쪽이 나중인지 밝혀 지금 기준을 쓰고, 예전 기준은 지우지 않고 언제까지 무엇이었는지 경과로 남깁니다(예: "5월까지는 30일이었다").
- 어느 쪽이 맞는지 원문만으로 알 수 없으면 하나를 고르지 않습니다. "충돌:"로 시작하는 줄에 양쪽 내용을 각각 근거와 날짜와 함께 적습니다. 점검할 때 이 표시로 찾습니다.
- 기간, 대상, 계산 방법이 다른 수치는 합치거나 평균 내지 않고 각각 기준과 함께 씁니다.
- 원문의 수치나 기준이 이유 없이 바뀌었으면 지금 원문을 따르고, 경과에 언제 무엇이 바뀌었는지 쓰고 확인이 필요하다고 적습니다.
- 위키 페이지에는 이 스페이스의 원문 문서에 있는 내용만 씁니다. 대화에서 받은 내용이나 다른 곳에서 읽은 내용은 위키 페이지에 바로 쓰지 않고, 먼저 문서로 저장한 뒤(create_page) 그 문서를 인용합니다. 개요와 작성 규칙을 뺀 페이지는 원문을 하나 이상 인용해야 저장됩니다.
- 원문에 없는 내용은 추측해 채우지 않습니다. 독자가 물을 만한데 읽은 원문에 답이 없는 것은 "원문에 없음"이라고 적고, 어떤 문서가 있으면 답할 수 있는지 덧붙입니다. 없다고 단정하지 않고 읽은 원문에는 없다고 씁니다.

인용과 링크
- 원문은 본문에서 [[문서 제목]]으로 인용합니다. 각주에 넣기를 권합니다: 문장 끝에 [^1]을 달고 본문 끝에 "[^1]: [[6월 운영 회의록]]".
- save_wiki_page의 sources에는 본문이 인용한 원문 문서를 빠짐없이, 그것만, 읽은 버전과 함께 넣습니다. 서버는 본문의 원문 링크와 sources가 다르면 저장하지 않습니다. 그래서 모든 서술을 실제 문서의 실제 버전으로 따라갈 수 있습니다. 페이지를 고칠 때도 sources는 고친 본문 전체를 기준으로 다시 보냅니다. 다시 읽지 않은 기존 인용은 get_wiki_page의 sources에 있는 citedVersion을 그대로 씁니다. 같은 문서를 sources에 두 번 넣으면 400입니다.
- 원문의 지금 버전에는 없고 이전 버전에만 있는 내용이 필요하면 get_page_history로 버전을 찾아 get_page(version)로 읽습니다. 이때도 sources에는 지금 버전으로 읽은 버전을 넣고, 본문에 그 내용이 이전 버전에서 온 것임을 밝힙니다.
- 다른 위키 페이지로 가는 링크는 list_wiki_pages·get_wiki_page·save_wiki_page 응답의 link를 그대로 붙여 넣습니다. 보통 [[wiki/제목]]이지만 제목이 바뀐 페이지는 모양이 다르므로 직접 만들지 않습니다. 아직 없는 페이지는 만들 제목으로 [[wiki/제목]]을 써 두어도 저장되고, 나중에 그 제목으로 만들면 이어집니다.
- 저장이 400이면 응답의 missing(없는 문서를 가리키는 링크), notInSources(본문이 인용했는데 sources에 없는 문서. sources에 더합니다), notInBody(sources에 있는데 본문에 없는 문서. sources에서 빼거나 본문에 인용합니다), invalidSources(근거로 쓸 수 없는 항목과 이유)를 보고 본문이나 sources를 고쳐 다시 보냅니다. 409의 currentVersion은 그사이 다른 사람이 고쳤다는 뜻이니 get_wiki_page로 다시 읽어 합칩니다. currentVersion이 0이면 slug 없이(새 페이지로) 보내면서 expectedVersion을 0이 아닌 값으로 보냈다는 뜻이니, 새 페이지면 expectedVersion 0으로, 기존 페이지를 고치려던 것이면 slug를 넣어 다시 보냅니다. 409의 slug는 그 주소나 그 역할의 페이지가 이미 있다는 뜻이니 그 페이지를 읽어 고치고, conflictsWith는 그 제목이 이미 원문 문서를 가리키거나 원문 문서가 이미 그 주소를 쓰고 있다는 뜻이니 다른 제목을 씁니다.`;

const GET_WIKI_STATUS = `위키에 반영할 것과 점검할 것을 반환합니다. backlog: 아직 반영 표시하지 않은 원문 문서(slug, title, version, reviewedVersion, 이 원문을 인용한 페이지 citedBy), backlogTotal, nextOffset. changedPages: 인용한 원문이 그 뒤 바뀐 페이지. trashedSourcePages: 근거가 휴지통에 있는 페이지. brokenLinks: 본문의 끊긴 링크(targets는 본문에 적힌 대상). orphanPages: 다른 위키 페이지에서 링크되지 않은 페이지. singleSourcePages: 원문 하나만 인용한 페이지. 위키가 없는 스페이스면 hasWiki가 false이고 나머지는 비어 있습니다. offset·limit은 backlog에만 적용됩니다.

LLM Wiki 작업 순서. 무엇을 쓰고 어떻게 인용하는지는 save_wiki_page 설명에, 원문 반영 순서는 mark_wiki_sources_reviewed 설명에 있습니다. 함께 읽으세요.

작업 전에
- get_wiki_page(space, role: "rules")로 작성 규칙을 읽고 따릅니다. list_wiki_pages로 어떤 페이지가 있는지 봅니다.

위키 처음 만들기 — 위키가 없는 스페이스는 사용자가 요청했을 때만 시작합니다.
1. 작성 규칙 페이지가 없으면 먼저 만듭니다: title "작성 규칙", role "rules", sources []. 사용자가 준 규칙이 없으면 본문은 다음 기본 규칙입니다.
   "${DEFAULT_WIKI_RULES}"
2. list_pages로 원문 문서 전체를 보고 get_page로 차례로 읽으며, 원문마다 무엇에 관한 것인지(어떤 시스템, 업무, 절차, 결정) 짧게 메모합니다. 위키가 생기기 전에는 get_wiki_status가 비어 있으므로 원문은 list_pages로 셉니다. 원문 문서가 하나도 없으면 위키를 만들지 않고, 문서를 먼저 올려야 한다고 사용자에게 알립니다.
3. 쓰기 전에 페이지 목록을 정합니다. 여러 원문이 되풀이해 다루는 업무 단위가 페이지가 됩니다. 페이지마다 원문 여러 개를 근거로 삼고, 원문 하나에만 나오는 내용은 가장 가까운 페이지에 넣습니다. 그래서 페이지 수는 원문 수보다 훨씬 적습니다(예: 원문 100개면 보통 10~25개). 원문 하나가 여러 페이지의 근거가 되는 것은 정상입니다.
4. 페이지를 하나씩 씁니다. 그 업무 단위를 다루는 원문들을 (필요하면 다시) 읽고 종합하며, 관련 페이지끼리 link로 잇습니다.
5. 개요는 마지막에 씁니다(role "overview"). 이 스페이스가 다루는 일을 설명하고, 앞부분에 무엇을 알고 싶을 때 어느 페이지부터 읽으면 되는지 적고, 모든 페이지를 링크합니다.
6. 읽은 원문을 mark_wiki_sources_reviewed로 표시합니다(한 번에 100개까지). 페이지에 넣을 내용이 없던 원문도 표시합니다.
7. get_wiki_status로 빠진 원문과 점검 항목(특히 singleSourcePages, orphanPages)을 확인하고 처리합니다.

위키 갱신("위키 갱신해줘")
- get_wiki_status의 backlog(아직 반영 표시하지 않은 원문)를 차례로 반영합니다(원문 반영 순서대로). 같은 페이지에 들어갈 원문끼리 묶어 처리하면 페이지를 여러 번 고치지 않아도 됩니다. 표시한 원문은 backlog에서 빠지므로 다음 묶음은 offset 없이 다시 조회합니다. nextOffset은 표시하지 않고 넘겨 볼 때만 씁니다.

점검("위키 점검해줘")
- get_wiki_status의 항목을 처리합니다. changedPages는 바뀐 원문을 읽어 반영하고, trashedSourcePages는 휴지통 원문에 기댄 서술을 다른 근거로 바꾸거나 뺍니다(휴지통 원문은 sources에 넣을 수 없습니다). brokenLinks는 링크를 고치거나 그 페이지를 만들고, orphanPages는 개요나 관련 페이지에서 링크합니다. singleSourcePages는 가까운 페이지에 합친 뒤 delete_wiki_page로 지우거나, 같은 주제의 원문을 더 찾아 보강합니다.
- 페이지들을 읽어 서로 어긋나는 서술을 찾고, 원문을 확인해 고칩니다.
- "충돌:"로 표시된 줄은 원문을 다시 확인합니다. 그사이 원문에서 정리됐으면 지금 기준으로 고쳐 쓰고 표시를 지우며, 그 충돌을 적어 둔 개요도 함께 고칩니다. 여전히 알 수 없으면 어떤 충돌이 남아 있는지 사용자에게 알립니다.

사용자에게 보고
- 반영한 뒤 어떤 페이지를 왜 고치거나 만들었는지 짧게 알립니다.`;

const MARK_REVIEWED = `원문 문서들을 그 버전까지 위키에 반영했다고 표시합니다(editor 권한). 반영할 내용이 없던 원문도 읽었으면 표시합니다. 표시한 원문은 get_wiki_status의 backlog에서 빠집니다. 전부 되거나 전부 안 됩니다. 400이면 invalidSources(없는 문서, 없는 버전, 이미 기록된 것보다 낮은 버전, 위키 페이지)를 고치거나 빼고 다시 보내세요.

원문 반영 — 새 원문이나 바뀐 원문을 위키에 넣을 때. 페이지를 쓰는 법은 save_wiki_page 설명에 있습니다.
- 원문을 읽고, 관련 페이지들을 읽고(그 원문을 인용한 페이지 citedBy와 list_wiki_pages의 query로 찾은 페이지), 고칠 페이지를 고치고 필요하면 새 페이지를 만듭니다. 원문 하나가 페이지 여러 개에 영향을 주는 것이 정상입니다. 새 페이지를 만들면 개요에 링크를 넣습니다. 맞는 페이지가 없는데 원문이 하나뿐이면 가장 가까운 페이지에 넣었다가, 같은 주제의 원문이 쌓이면 페이지로 나눕니다.
- 페이지의 지금 기준, 충돌, 미결 사항을 바꿨으면 같은 내용이 개요와 다른 페이지에도 적혀 있는지 확인하고 함께 고칩니다. 바뀌기 전 값이나 그 원문 제목을 search_pages로 찾으면 됩니다. 개요가 충돌이나 미결 사항을 모아 두고 있으면 그 목록도 맞춥니다.
- 끝나면 mark_wiki_sources_reviewed로 원문과 읽은 버전을 표시합니다. 반영할 내용이 없어도 표시합니다. 표시하지 않은 원문은 계속 밀린 원문으로 남습니다. 여러 원문을 한 번에 표시할 수 있습니다. 표시한 뒤에도 backlog에 남은 원문은 표시한 버전보다 새 버전이 있다는 뜻(대개 그사이 새 버전이 생김)이니 다시 읽어 반영합니다.`;

const UPLOAD_ATTACHMENT = `파일을 스페이스 첨부로 업로드합니다(editor 권한, 20MB 이하). 입력은 path·content_base64·url 중 정확히 하나: path는 이 MCP 서버가 실행 중인 머신의 파일 경로(로컬 stdio 실행일 때만 유효), content_base64는 파일 내용 자체(디코드 후 4MB 이하), url은 MCP 서버가 접근 가능한 http(s) 리소스를 서버가 내려받아 올립니다.

첨부 — 파일 업로드는 "안 되는" 것이 아닙니다. 아래 순서로 가능한 경로를 고르세요:
1. 이 MCP가 파일과 같은 머신에서 돈다면(로컬 stdio 실행) → upload_attachment의 path.
2. 호스트에 셸이 있고 위키 API 토큰이 환경에 있다면 → REST 직접 업로드가 가장 강력합니다(바이너리·20MB 전부 가능):
   curl -F "file=@<파일경로>" -H "Authorization: Bearer <토큰>" <위키주소>/api/spaces/<스페이스키>/attachments
   응답 JSON의 url을 받아 3~5단계 없이 바로 본문 삽입으로 넘어갑니다.
3. 파일이 http(s) URL로 접근 가능하다면 → upload_attachment의 url (서버가 대신 내려받음, 20MB 이하).
4. 호스트에 셸이 있고 파일이 4MB 이하라면 → base64로 인코딩해 upload_attachment의 content_base64.
5. 위 전부 불가(예: 채팅에만 첨부된 바이너리 파일)일 때만 사용자에게 위키 웹 에디터 업로드를 안내하세요.
- 업로드 후 반환된 url을 마크다운으로 본문에 삽입합니다: 이미지는 ![이름](url), 그 외는 [이름](url) (append_to_page/replace_in_page 사용).`;

// 문서를 고치는 도구 네 개의 설명에 붙인다.
const SAFE_EDIT = "수정 전에 get_page로 현재 version을 확인하고 expectedVersion으로 그 값을 넘기세요. 409(conflict)면 다른 사람이 그사이 수정한 것입니다. get_page로 다시 읽고 병합한 뒤 최신 version으로 재시도합니다. 절대 그냥 덮어쓰지 마세요.";
// 본문 전체를 보내지 않는 쓰기 도구(append, replace, revert)의 설명에 붙인다. LLM은 저장된 본문을 아직 보지 못했다.
const TIMELINE_AFTER_PARTIAL = "성공하면 같은 작업에서 get_page(space, slug, version)로 그 버전의 원문을 확인하고, 응답의 slug와 version으로 save_page_timeline을 호출하세요.";

interface ApiResult {
  ok: boolean;
  status: number;
  data: unknown;
}

function toResult(r: ApiResult) {
  const body = typeof r.data === "string" ? r.data : JSON.stringify(r.data, null, 2);
  return {
    content: [{ type: "text" as const, text: r.ok ? body : `요청 실패 (HTTP ${r.status})\n${body}` }],
    isError: !r.ok,
  };
}

// 위키 페이지가 인용한(또는 반영한) 원문 문서와 그 버전
const sourceRef = z.object({
  slug: z.string().min(1).max(300).describe("원문 문서의 slug(get_page·list_pages의 slug). 위키 페이지는 넣을 수 없습니다"),
  version: z.number().int().positive().describe("읽은 원문 버전"),
});
const wikiPath = z.string().min(1).describe("위키 페이지의 slug(list_wiki_pages의 slug)");
const wikiRole = z.enum(["overview", "rules"]);

const PENDING_MESSAGE = "원문을 저장했습니다. 이 스페이스에는 LLM Wiki가 있습니다. 같은 작업에서 citedBy의 페이지와 관련 페이지를 읽어 고치고, 끝나면 mark_wiki_sources_reviewed로 이 원문을 표시하세요. 고치기 전에 mark_wiki_sources_reviewed(원문 반영 순서)와 save_wiki_page(쓰는 법)의 도구 설명을 읽고 따르세요. 사용자가 원문만 저장하라고 했으면 건너뜁니다.";

const ROLE_MISSING: Record<z.infer<typeof wikiRole>, string> = {
  overview: "이 스페이스에는 아직 개요 페이지가 없습니다. 질문에 답하는 중이면 search_pages와 list_pages로 원문 문서를 찾으세요. 위키를 만드는 중이면 위키 페이지들을 쓴 뒤 마지막에 save_wiki_page(role: \"overview\", expectedVersion: 0)로 만들고 모든 페이지를 링크하세요.",
  rules: `이 스페이스에는 아직 작성 규칙 페이지가 없습니다. 아래 기본 규칙을 따르세요. 위키를 처음 만드는 중이면 이 문안으로 작성 규칙 페이지를 먼저 저장합니다: save_wiki_page(title: "작성 규칙", role: "rules", expectedVersion: 0, sources: []).\n\n${DEFAULT_WIKI_RULES}`,
};

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
// content_base64는 모델 컨텍스트를 통과하므로 서버 상한(20MB)보다 훨씬 작게 잡는다.
const MAX_CONTENT_BYTES = 4 * 1024 * 1024;

// url 업로드 SSRF 가드. 서버의 네트워크 위치에서만 닿는 표적(클라우드/k8s 메타데이터,
// 서버 호스트의 loopback 포트)을 막는다. RFC1918 인트라넷은 허용 — 주 사용처가 사내
// 리소스이고 호출자(사내 사용자)도 같은 LAN 접근권을 이미 가진다. dns.lookup 후
// 실제 연결 사이의 rebinding 레이스는 사내 도구 전제로 잔여 위험으로 수용(스펙 기록).
// 로컬 개발·스모크는 MCP_URL_ALLOW_LOOPBACK=1로 루프백만 예외 허용.
function isBlockedAddress(addr: string): boolean {
  const allowLoopback = process.env.MCP_URL_ALLOW_LOOPBACK === "1";
  const ip = addr.startsWith("::ffff:") ? addr.slice(7) : addr; // v4-mapped v6 정규화
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 127) return !allowLoopback;
    if (a === 169 && b === 254) return true; // link-local·클라우드 메타데이터
    if (a === 0) return true; // unspecified
    return false;
  }
  const low = ip.toLowerCase();
  if (low === "::1") return !allowLoopback;
  if (low === "::") return true;
  if (/^fe[89ab]/.test(low)) return true; // fe80::/10 link-local
  if (low.startsWith("fc") || low.startsWith("fd")) return true; // fc00::/7 unique-local
  return false;
}

// 훅: 스킴·주소 검증. 문제가 있으면 사용자에게 보여줄 메시지를, 없으면 null을 반환.
async function assertSafeUrl(u: URL): Promise<string | null> {
  if (u.protocol !== "http:" && u.protocol !== "https:") return "http(s) URL만 지원합니다.";
  const host = u.hostname.replace(/^\[|\]$/g, "");
  let addrs: { address: string }[];
  if (isIP(host)) {
    addrs = [{ address: host }];
  } else {
    try {
      addrs = await lookup(host, { all: true });
    } catch {
      return `호스트를 찾을 수 없습니다: ${host}`;
    }
  }
  for (const { address } of addrs) {
    if (isBlockedAddress(address)) {
      return `차단된 주소입니다 (${host} → ${address}): 루프백·링크로컬·메타데이터 대역은 가져올 수 없습니다.`;
    }
  }
  return null;
}

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".zip": "application/zip",
  ".mp4": "video/mp4",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

function mimeFor(name: string): string {
  return MIME_BY_EXT[extname(name).toLowerCase()] ?? "application/octet-stream";
}

/**
 * 주어진 토큰·주소로 위키 API를 호출하는 MCP 서버를 만든다.
 * stdio(단일 사용자 env 토큰)와 HTTP(요청별 헤더 토큰) 양쪽에서 재사용한다.
 */
export function createWikiMcpServer(token: string, baseUrl: string, publicUrl = baseUrl): McpServer {
  const base = baseUrl.replace(/\/$/, "");

  async function api(path: string, init?: RequestInit): Promise<ApiResult> {
    const res = await fetch(base + path, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        // FormData는 fetch가 boundary 포함 multipart 헤더를 스스로 설정해야 한다.
        ...(typeof init?.body === "string" ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { ok: res.ok, status: res.status, data };
  }

  // 문서 쓰기 뒤, 응답의 wiki(이 문서를 인용한 위키 페이지. 위키가 없는 스페이스면 null)를
  // LLM이 따를 llmWiki 안내로 바꿔 싣는다. 위키가 없으면 아무것도 붙이지 않는다.
  async function writeMarkdown(space: string, path: string, method: "POST" | "PUT", body: object) {
    const result = await api(`/api/spaces/${encodeURIComponent(space)}/pages${path}`, {
      method, body: JSON.stringify(body),
    });
    if (!result.ok) return toResult(result);
    const { wiki, ...page } = result.data as { slug: string; version: number; wiki?: { citedBy: unknown[] } | null };
    if (!wiki) return toResult({ ...result, data: page });
    const llmWiki = {
      status: "pending", source: { space, slug: page.slug, version: page.version }, citedBy: wiki.citedBy, message: PENDING_MESSAGE,
    };
    return toResult({ ...result, data: { ...page, llmWiki } });
  }

  const wikiPagesPath = (space: string) => `/api/spaces/${encodeURIComponent(space)}/wiki-pages`;

  const server = new McpServer(
    { name: "simple-wiki", version: "2.2.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );

  server.registerTool(
    "list_spaces",
    {
      title: "스페이스 목록",
      description: "이 토큰으로 접근 가능한 위키 스페이스 목록과 각 스페이스에서의 실제 역할(viewer/editor/admin)을 반환합니다. 읽기 전용 토큰의 역할은 viewer이며 문서 변경·첨부 업로드는 403입니다. 범위 밖 스페이스는 목록과 검색에서 제외되며 직접 조회하면 404입니다.",
      inputSchema: {},
    },
    async () => toResult(await api("/api/spaces")),
  );

  server.registerTool(
    "list_pages",
    {
      title: "페이지 목록",
      description:
        "특정 스페이스의 페이지 트리를 반환합니다. 들여쓰기가 부모-자식 관계이며, 각 항목에 slug와 parentSlug가 있습니다.",
      inputSchema: { space: z.string().describe("스페이스 키 (예: eng). list_spaces의 key 값)") },
    },
    async ({ space }) => {
      const r = await api(`/api/spaces/${encodeURIComponent(space)}/pages`);
      if (!r.ok) return toResult(r);
      const data = r.data as {
        space: unknown;
        pages: { slug: string; title: string; parentSlug: string | null }[];
      };
      // 들여쓰기 트리 텍스트 구성 (형제는 API 순서 = 제목순)
      const children = new Map<string | null, typeof data.pages>();
      for (const p of data.pages) {
        const key = p.parentSlug ?? null;
        const arr = children.get(key) ?? [];
        arr.push(p);
        children.set(key, arr);
      }
      const lines: string[] = [];
      const walk = (parent: string | null, depth: number) => {
        for (const p of children.get(parent) ?? []) {
          lines.push(`${"  ".repeat(depth)}- ${p.title} (slug: ${p.slug})`);
          walk(p.slug, depth + 1);
        }
      };
      walk(null, 0);
      return { content: [{ type: "text" as const, text: JSON.stringify(data.space) + "\n" + lines.join("\n") }] };
    },
  );

  server.registerTool(
    "search_pages",
    {
      title: "위키 검색",
      description:
        "제목·본문 검색. 검색어의 낱말이 모두 들어 있는 페이지만 나오므로 조사·어미를 뗀 낱말 한두 개로 짧게 검색하세요(문장으로 검색하면 대개 결과가 없습니다). 낱말 앞뒤에 다른 글자가 붙어 있어도 찾고 대소문자, 악센트, 전각·반각은 가리지 않습니다. 붙어 있는 말은 큰따옴표로 묶습니다. space를 생략하면 읽을 수 있는 전체 스페이스를 검색합니다. 페이지당 50건이며 page, totalPages, total과 결과를 반환합니다. kind가 \"wiki\"인 결과는 LLM Wiki 페이지이며 get_wiki_page(slug: wikiSlug)로 읽습니다. updatedAt은 위키에서 내용을 마지막으로 고친 때입니다. 옛 문서를 나중에 올렸을 수 있으므로, 어느 내용이 나중 것인지는 문서에 적힌 날짜도 함께 봅니다. 응답에 notice가 있으면 먼저 읽고 따르세요.",
      inputSchema: {
        query: z.string().describe("검색어"),
        space: z.string().optional().describe("검색할 스페이스 키"),
        page: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional().describe("1부터 시작하는 결과 페이지"),
      },
    },
    async ({ query, space, page }) => {
      const params = new URLSearchParams({ q: query });
      if (space) params.set("space", space);
      if (page) params.set("page", String(page));
      const r = await api(`/api/search?${params}`);
      return toResult(r.ok ? { ...r, data: withNotice(withWikiSlugs(r.data), searchNotices(query, r.data)) } : r);
    },
  );

  server.registerTool(
    "get_page",
    {
      title: "페이지 읽기",
      description:
        "페이지의 마크다운 원문과 현재 version, kind(document 또는 wiki)를 반환합니다. 답의 근거는 이 도구로 읽은 원문입니다. version 인자를 주면 그 리비전의 원문을 반환합니다. slug는 list_pages/search_pages 결과의 slug를 사용하세요. 응답에 notice가 있으면 먼저 읽고 따르세요.",
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        slug: z.string().describe("페이지 slug"),
        version: z.number().int().positive().optional().describe("특정 리비전 번호(생략 시 최신)"),
      },
    },
    async ({ space, slug, version }) => {
      const qs = version ? `?version=${version}` : "";
      const r = await api(`/api/spaces/${encodeURIComponent(space)}/pages/${encodeURIComponent(slug)}${qs}`);
      return toResult(r.ok ? { ...r, data: withNotice(r.data, documentReadNotices(r.data)) } : r);
    },
  );

  server.registerTool(
    "list_wiki_pages",
    {
      title: "LLM Wiki 페이지 목록",
      description: "스페이스의 LLM Wiki 페이지를 제목순으로 반환합니다. 각 항목: slug(위키 도구에 쓰는 주소), title, role, link(다른 페이지 본문에 그대로 붙여 넣을 위키링크), excerpt(첫 문단), version, sourceCount(인용한 원문 수), changedSourceCount(인용한 뒤 바뀐 원문 수). overview·rules에는 개요·작성 규칙 페이지의 slug가 옵니다(없으면 null). nextOffset이 있으면 더 있습니다.",
      inputSchema: {
        space: z.string().min(1).describe("스페이스 키"),
        query: z.string().max(160).optional().describe("제목·본문에서 찾을 말"),
        offset: z.number().int().min(0).max(999999999).optional().describe("같은 검색의 직전 응답에서 받은 nextOffset"),
        limit: z.number().int().min(1).max(100).optional().describe("기본 30, 최대 100"),
      },
    },
    async ({ space, query, offset, limit }) => {
      const params = new URLSearchParams();
      if (query) params.set("q", query);
      if (offset !== undefined) params.set("offset", String(offset));
      if (limit !== undefined) params.set("limit", String(limit));
      const qs = params.toString();
      return toResult(await api(wikiPagesPath(space) + (qs ? "?" + qs : "")));
    },
  );

  server.registerTool(
    "get_wiki_page",
    {
      title: "LLM Wiki 페이지 읽기",
      description: "위키 페이지의 본문(content), version, role, link, 근거 sources(원문 slug, title, citedVersion=인용한 버전, currentVersion, changed=인용한 뒤 바뀜, trashed=휴지통), 이 페이지로 링크한 페이지 linkedFrom을 반환합니다. slug와 role 중 하나만 지정합니다. role로 찾은 페이지가 아직 없으면 오류 대신 그렇다고 알려 줍니다. 위키 페이지는 원문을 정리한 글입니다. 답에 쓰는 수치·날짜·기준은 sources의 원문을 get_page로 읽어 확인하세요. 응답에 notice가 있으면 먼저 읽고 따르세요.",
      inputSchema: {
        space: z.string().min(1).describe("스페이스 키"),
        slug: wikiPath.optional().describe("위키 페이지의 slug(list_wiki_pages의 slug). search_pages 결과(kind: \"wiki\")의 slug라면 앞의 \"wiki-\"를 뗀 값"),
        role: wikiRole.optional().describe("overview는 개요, rules는 작성 규칙 페이지"),
      },
    },
    async ({ space, slug, role }) => {
      if ((slug === undefined) === (role === undefined)) {
        return { content: [{ type: "text" as const, text: "slug와 role 중 하나만 지정하세요." }], isError: true };
      }
      let path = slug;
      if (role) {
        const list = await api(`${wikiPagesPath(space)}?limit=1`);
        if (!list.ok) return toResult(list);
        const found = (list.data as Record<string, unknown> | null)?.[role];
        if (typeof found !== "string") return { content: [{ type: "text" as const, text: ROLE_MISSING[role] }] };
        path = found;
      }
      const r = await api(`${wikiPagesPath(space)}/${encodeURIComponent(path!)}`);
      return toResult(r.ok ? { ...r, data: withNotice(r.data, wikiPageNotices(r.data)) } : r);
    },
  );

  server.registerTool(
    "save_wiki_page",
    {
      title: "LLM Wiki 페이지 저장",
      description: SAVE_WIKI_PAGE,
      inputSchema: {
        space: z.string().min(1).describe("스페이스 키"),
        title: z.string().min(1).describe("페이지 제목. 다루는 업무 단위의 이름이며 원문 문서 제목을 그대로 쓰지 않습니다. 새 페이지의 주소가 제목에서 정해지고, 고칠 때 제목을 바꿔도 주소는 그대로입니다"),
        content: z.string().describe("마크다운 본문 전체. 첫 문단에 이 페이지가 무엇을 다루는지 한두 문장. 원문은 [[문서 제목]]으로 인용하고, 다른 위키 페이지는 그 페이지의 link를 그대로 씁니다"),
        expectedVersion: z.number().int().min(0).describe("새 페이지는 0, 고칠 때는 get_wiki_page로 읽은 version"),
        sources: z.array(sourceRef).max(100).describe("본문이 인용한 원문 문서 전부와 읽은 버전. 다시 읽지 않은 기존 인용은 get_wiki_page sources의 citedVersion. 개요와 작성 규칙만 인용 없이 []"),
        slug: wikiPath.optional().describe("고칠 페이지의 slug(list_wiki_pages의 slug). 생략하면 새 페이지"),
        role: wikiRole.optional().describe("새 페이지를 개요(overview)나 작성 규칙(rules)으로 만들 때만. 스페이스마다 하나"),
      },
    },
    async ({ space, slug, ...page }) => toResult(await api(
      slug === undefined ? wikiPagesPath(space) : `${wikiPagesPath(space)}/${encodeURIComponent(slug)}`,
      { method: slug === undefined ? "POST" : "PUT", body: JSON.stringify(page) },
    )),
  );

  server.registerTool(
    "delete_wiki_page",
    {
      title: "LLM Wiki 페이지 삭제",
      description: "위키 페이지를 휴지통으로 옮깁니다(editor 권한). 내용을 다른 페이지에 합친 뒤나 사용자가 요청했을 때 씁니다. 원문 문서는 그대로입니다. 이 페이지로 오던 링크는 끊기므로 고치세요.",
      inputSchema: {
        space: z.string().min(1).describe("스페이스 키"),
        slug: wikiPath,
        expectedVersion: z.number().int().min(1).describe("get_wiki_page로 읽은 version. 그사이 바뀌었으면 409"),
      },
    },
    async ({ space, slug, expectedVersion }) => toResult(await api(
      `${wikiPagesPath(space)}/${encodeURIComponent(slug)}?expectedVersion=${expectedVersion}`, { method: "DELETE" },
    )),
  );

  server.registerTool(
    "get_wiki_status",
    {
      title: "LLM Wiki 반영·점검 상태",
      description: GET_WIKI_STATUS,
      inputSchema: {
        space: z.string().min(1).describe("스페이스 키"),
        offset: z.number().int().min(0).max(999999999).optional().describe("직전 응답의 nextOffset. 반영 표시를 한 뒤에는 생략하고 처음부터 다시 조회"),
        limit: z.number().int().min(1).max(100).optional().describe("backlog 개수. 기본 30, 최대 100"),
      },
    },
    async ({ space, offset, limit }) => {
      const params = new URLSearchParams();
      if (offset !== undefined) params.set("offset", String(offset));
      if (limit !== undefined) params.set("limit", String(limit));
      const qs = params.toString();
      return toResult(await api(`${wikiPagesPath(space)}/status${qs ? "?" + qs : ""}`));
    },
  );

  server.registerTool(
    "mark_wiki_sources_reviewed",
    {
      title: "원문을 위키에 반영했다고 표시",
      description: MARK_REVIEWED,
      inputSchema: {
        space: z.string().min(1).describe("스페이스 키"),
        sources: z.array(sourceRef).min(1).max(100).describe("반영한 원문 문서와 읽은 버전. 1~100개"),
      },
    },
    async ({ space, sources }) => toResult(await api(`${wikiPagesPath(space)}/reviews`, {
      method: "PUT", body: JSON.stringify({ sources }),
    })),
  );

  server.registerTool(
    "save_page_timeline",
    {
      title: "문서 버전의 논의·결정 기록",
      description: [
        "문서를 저장한 에이전트가 해당 버전에서 확인한 논의와 결정을 스페이스 변경 이력에 기록합니다. 같은 버전을 다시 보내면 그 버전의 항목 전체를 교체합니다. 편집 권한이 필요합니다.",
        "- create_page, update_page, append_to_page, replace_in_page, revert_page가 성공하면 같은 작업에서 응답의 slug와 version으로 호출합니다. 부분 수정이나 복원은 먼저 get_page(space, slug, version)로 그 버전의 원문을 확인하세요.",
        "- 실제 채택·번복이 명시된 사항은 decision, 회의에서 제안·검토 중인 사항은 discussion입니다. 원문의 근거 문장을 그대로 인용하고 한 줄로 요약합니다. 명시된 회의일만 YYYY-MM-DD로 보냅니다. 관련 내용이 없는 버전은 entries: []로 처리하세요.",
      ].join("\n"),
      inputSchema: {
        space: z.string().min(1).describe("스페이스 키"),
        slug: z.string().min(1).describe("원문 문서 slug"),
        version: z.number().int().positive().describe("근거를 읽은 문서 버전"),
        entries: z.array(z.object({
          kind: z.enum(["discussion", "decision"]).describe("제안·검토는 discussion, 명시적으로 채택하거나 번복한 사항은 decision"),
          summary: z.string().trim().min(1).max(240).describe("무엇을 논의하거나 결정했는지 설명하는 한 줄"),
          evidence: z.string().min(1).max(2000).describe("해당 버전의 마크다운 본문에서 그대로 인용한 문장"),
          date: z.string().date().optional().describe("원문에 명시된 실제 회의·결정일 YYYY-MM-DD. 확인할 수 없으면 생략"),
        })).max(50).describe("해당 버전에 기록할 전체 항목. 해당 사항이 없으면 빈 배열"),
      },
    },
    async ({ space, slug, version, entries }) => toResult(await api(
      `/api/spaces/${encodeURIComponent(space)}/pages/${encodeURIComponent(slug)}/timeline`,
      { method: "PUT", body: JSON.stringify({ version, entries }) },
    )),
  );

  server.registerTool(
    "list_timeline_sources",
    {
      title: "기간 내 미처리 문서 버전",
      description: "선택한 기간에 저장된 문서 중 변경 이력의 논의·결정을 아직 정리하지 않은 버전을 오래된 순서로 조회합니다. 과거 기록 정리를 요청받으면 from/to에 한국 날짜를 지정해 부릅니다. 각 버전의 원문은 get_page(space, slug, version)로 읽고 save_page_timeline으로 기록합니다. 다음 묶음은 같은 기간에 nextCursor를 cursor로 전달하고 nextCursor가 null이면 완료합니다.",
      inputSchema: {
        space: z.string().min(1).describe("스페이스 키"),
        from: z.string().date().describe("시작일 YYYY-MM-DD (한국 날짜, 포함)"),
        to: z.string().date().describe("종료일 YYYY-MM-DD (한국 날짜, 포함)"),
        limit: z.number().int().min(1).max(20).optional().describe("한 번에 읽을 버전 수. 기본 5"),
        cursor: z.string().min(1).optional().describe("같은 기간의 직전 응답에서 받은 nextCursor"),
      },
    },
    async ({ space, from, to, limit, cursor }) => {
      const params = new URLSearchParams({ from, to });
      if (limit !== undefined) params.set("limit", String(limit));
      if (cursor !== undefined) params.set("cursor", cursor);
      return toResult(await api(`/api/spaces/${encodeURIComponent(space)}/timeline/sources?${params}`));
    },
  );

  server.registerTool(
    "save_page_html",
    {
      title: "HTML Viewer에 문서 저장",
      description: [
        "현재 마크다운을 바탕으로 작성한 HTML과 CSS를 저장하고 HTML Viewer 링크(previewUrl)를 반환합니다. 해당 스페이스의 편집 권한이 필요합니다.",
        "- 사용자가 위키 문서를 HTML로 만들어 달라고 하면 get_page로 최신 원문과 version을 읽고, 내용에 맞는 HTML과 CSS를 작성합니다. 표·그래프·접기 등을 넣을 수 있습니다. HTML Viewer는 스크립트와 외부 리소스 요청을 차단합니다.",
        "- 읽은 version을 baseVersion으로 전달하고, 응답의 previewUrl을 사용자에게 HTML Viewer 링크로 안내합니다. 다시 저장하면 이전 HTML을 교체하고 마크다운 원문과 이력은 보존합니다.",
        "- 409면 get_page로 최신 원문을 확인하고 HTML을 다시 작성하세요. 이전 HTML에 버전 번호만 바꾸어 저장하지 마세요.",
      ].join("\n"),
      inputSchema: {
        space: z.string().min(1).describe("스페이스 키"),
        slug: z.string().min(1).describe("get_page에 사용한 문서 slug"),
        baseVersion: z.number().int().positive().describe("get_page로 읽은 최신 마크다운 version"),
        html: z.string()
          .refine((value) => value.trim().length > 0, "HTML이 비어 있습니다.")
          .refine((value) => Buffer.byteLength(value, "utf8") <= 512 * 1024, "HTML은 UTF-8 기준 512 KiB 이하여야 합니다.")
          .describe("에이전트가 직접 작성한 HTML과 인라인 CSS. 최대 512 KiB. 스크립트와 외부 리소스 요청은 차단됩니다."),
      },
    },
    async ({ space, slug, baseVersion, html }) => {
      const encodedSpace = encodeURIComponent(space);
      const encodedSlug = encodeURIComponent(slug);
      const previewPath = `/s/${encodedSpace}/${encodedSlug}/html`;
      const browserBase = new URL(publicUrl);
      if (!["http:", "https:"].includes(browserBase.protocol) || browserBase.username || browserBase.password || browserBase.search || browserBase.hash) {
        throw new Error("HTML Viewer의 위키 주소는 계정 정보, 쿼리, 프래그먼트 없는 HTTP(S) 주소여야 합니다.");
      }
      const result = await api(`/api/spaces/${encodedSpace}/pages/${encodedSlug}/html`, {
        method: "PUT",
        body: JSON.stringify({ html, baseVersion }),
      });
      if (!result.ok) return toResult(result);
      const saved = result.data as { baseVersion?: unknown; previewUrl?: unknown } | null;
      if (saved?.baseVersion !== baseVersion || saved.previewUrl !== previewPath) {
        throw new Error("위키 응답에서 이 문서의 HTML 저장 결과를 확인할 수 없습니다.");
      }
      const previewUrl = browserBase.href.replace(/\/$/, "") + previewPath;
      return toResult({ ...result, data: { baseVersion, previewUrl } });
    },
  );

  server.registerTool(
    "report_answer",
    {
      title: "틀린 답·못 찾은 질문 기록",
      description:
        "이 위키로 답한 것을 사용자가 틀렸다고 했을 때(kind: \"wrong\"), 또는 찾는 법을 다 써 봤는데 답할 문서를 찾지 못했을 때(kind: \"not_found\") 그 질문을 기록합니다. 사람이 기록을 보고 문서를 고치거나 새로 씁니다. 기록해도 되는지 묻지 않고 기록한 뒤, 답에 \"위키에 기록했습니다\"라고 한 줄로 알립니다. 사용자가 기록하지 말라고 했으면 기록하지 않습니다. 틀렸다는 말이 맞는지 따지지 말고 그대로 남깁니다. documents에는 여기에 적는 질문이나 답에 제목이나 내용이 들어간 문서를 빠짐없이 넣습니다. 검색 결과만 보고 쓴 문서도 넣습니다. 열어 봤지만 쓰지 않은 문서는 넣지 않습니다. 이 목록의 문서를 모두 볼 수 있는 사람에게만 기록이 보입니다. not_found의 answer에는 무엇을 못 찾았는지와 찾아본 말을 적고, 질문과 상관없는 문서의 제목과 내용은 적지 않습니다. 위키 문서로 답할 일이 아닌 질문(일반 상식, 잡담)은 기록하지 않습니다. 질문한 사람의 이름, 비밀번호나 주민등록번호 같은 개인정보는 빼고 적습니다. 질문한 사람은 서버가 로그인 정보로 적습니다. 읽기 전용 토큰으로도 쓸 수 있습니다.",
      // 글자 수 한도는 서버가 확인한다(zod의 max는 글자가 아니라 UTF-16 단위로 센다).
      inputSchema: {
        kind: z.enum(["wrong", "not_found"]).describe("wrong(틀림) 또는 not_found(못 찾음)"),
        question: z.string().describe("사용자의 질문. 앞 대화를 몰라도 뜻이 통하게 씁니다. 질문한 사람의 이름은 넣지 않습니다. 2,000자까지"),
        answer: z.string().describe("사용자에게 한 답. wrong이면 틀렸다고 한 그 답, not_found면 무엇을 못 찾았는지와 찾아본 말. 20,000자까지"),
        documents: z.array(z.object({
          space: z.string().describe("스페이스 키"),
          slug: z.string().describe("문서 slug"),
          version: z.number().int().optional().describe("읽은 버전. 검색 결과만 본 문서면 뺍니다"),
          kind: z.enum(["document", "wiki"]).optional().describe("LLM Wiki 도구로 읽은 페이지면 wiki. 기본은 document"),
        })).describe("답에 쓴 문서. question, answer, correction에 제목이나 내용이 들어간 문서를 빠짐없이 넣습니다. 열어 봤지만 쓰지 않은 문서는 넣지 않습니다. 50개까지. 없으면 []"),
        space: z.string().optional().describe("질문과 가장 관련 있는 스페이스의 키. 못 찾았어도 그 일을 맡을 만한 스페이스가 있으면 넣습니다. 짐작할 수 없으면 뺍니다. 빼면 스페이스의 목록에 나오지 않습니다"),
        correction: z.string().optional().describe("사용자가 맞다고 말한 내용. 5,000자까지"),
      },
    },
    async (report) => toResult(await api("/api/answer-reports", { method: "POST", body: JSON.stringify(report) })),
  );

  server.registerTool(
    "create_page",
    {
      title: "페이지 생성",
      description: "새 마크다운 페이지(문서)를 만듭니다(editor 권한 필요). 사용자가 \"위키에 올려 줘\"라고 하면 LLM Wiki 페이지가 아니라 이 도구로 문서를 만듭니다. 같은 제목이 있으면 409입니다. 관련 상위 문서가 있으면 parent로 그 slug를 지정하세요. 문서 사이 링크는 위키링크 문법 [[문서 제목]]을 씁니다. 응답에 llmWiki가 있으면 그 안내를 따르세요. 성공하면 같은 작업에서 응답의 slug·version으로 save_page_timeline을 호출해 논의와 결정을 기록하세요.",
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        title: z.string().describe("페이지 제목"),
        content: z.string().optional().describe("마크다운 본문 (생략 시 빈 문서)"),
        parent: z.string().optional().describe("부모 페이지 slug(생략 시 최상위). 페이지 트리의 위치를 정합니다."),
      },
    },
    async ({ space, title, content, parent }) =>
      writeMarkdown(space, "", "POST", { title, content: content ?? "", parent }),
  );

  server.registerTool(
    "update_page",
    {
      title: "페이지 수정",
      description: `기존 페이지 전체 본문을 교체합니다(editor 권한). 한 줄~한 문단만 고칠 땐 이 도구 대신 append_to_page(끝에 추가)나 replace_in_page(정확히 1곳 치환)를 쓰세요. 토큰을 아끼고 실수로 다른 내용을 지우지 않습니다. 문서 사이 링크는 위키링크 문법 [[문서 제목]]을 씁니다. ${SAFE_EDIT} 성공하면 같은 작업에서 응답의 slug와 version으로 save_page_timeline을 호출하세요.`,
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        slug: z.string().describe("수정할 페이지 slug"),
        title: z.string().describe("페이지 제목"),
        content: z.string().optional().describe("교체할 마크다운 본문 전체"),
        // 본문 전체를 바꾸므로, 읽은 버전이 없으면 그사이 남이 고친 내용을 모르고 지운다. 없는 호출은 위키로 보내지 않는다.
        expectedVersion: z.number({ required_error: "expectedVersion이 없습니다. get_page로 읽은 version을 expectedVersion으로 넘기세요." })
          .int().positive().describe("get_page로 읽은 현재 version. 없으면 저장하지 않습니다"),
      },
    },
    async ({ space, slug, title, content, expectedVersion }) =>
      writeMarkdown(space, `/${encodeURIComponent(slug)}`, "PUT", { title, content: content ?? "", expectedVersion }),
  );

  server.registerTool(
    "get_page_history",
    {
      title: "변경 이력",
      description: "페이지의 리비전 목록(version/제목/작성자/출처/시각)을 최신순으로 반환합니다. 본문은 포함하지 않으니 특정 버전 원문은 get_page(version)로 읽으세요.",
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        slug: z.string().describe("페이지 slug"),
      },
    },
    async ({ space, slug }) =>
      toResult(
        await api(`/api/spaces/${encodeURIComponent(space)}/pages/${encodeURIComponent(slug)}/revisions`),
      ),
  );

  server.registerTool(
    "append_to_page",
    {
      title: "본문 이어붙이기",
      description: `페이지 본문 끝에 마크다운을 덧붙입니다(editor 권한). 전체 재작성 없이 안전하게 추가합니다. 한 줄~한 문단만 고칠 땐 update_page(전체 교체) 대신 씁니다. 토큰을 아끼고 실수로 다른 내용을 지우지 않습니다. ${SAFE_EDIT} ${TIMELINE_AFTER_PARTIAL}`,
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        slug: z.string().describe("페이지 slug"),
        content: z.string().describe("덧붙일 마크다운"),
        expectedVersion: z.number().int().positive().optional().describe("get_page로 읽은 현재 version"),
      },
    },
    async ({ space, slug, content, expectedVersion }) =>
      writeMarkdown(space, `/${encodeURIComponent(slug)}/append`, "POST", { content, expectedVersion }),
  );

  server.registerTool(
    "replace_in_page",
    {
      title: "본문 부분 치환",
      description: `old_string을 문서에서 정확히 1곳 찾아 new_string으로 바꿉니다(editor 권한). 한 줄~한 문단만 고칠 때 update_page(전체 교체) 대신 씁니다. 토큰을 아끼고 실수로 다른 내용을 지우지 않습니다. old_string이 여러 곳에 매치되면 실패하니 더 긴 고유 문맥을 포함하세요. ${SAFE_EDIT} ${TIMELINE_AFTER_PARTIAL}`,
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        slug: z.string().describe("페이지 slug"),
        old_string: z.string().describe("바꿀 기존 문자열(정확히 1곳 매치)"),
        new_string: z.string().describe("새 문자열"),
        expectedVersion: z.number().int().positive().optional().describe("get_page로 읽은 현재 version"),
      },
    },
    async ({ space, slug, old_string, new_string, expectedVersion }) =>
      writeMarkdown(space, `/${encodeURIComponent(slug)}/replace`, "POST", { old_string, new_string, expectedVersion }),
  );

  server.registerTool(
    "revert_page",
    {
      title: "이전 버전으로 복원",
      description: `과거 리비전 version의 내용을 새 리비전으로 복원합니다(editor 권한). 이력은 삭제되지 않습니다. ${SAFE_EDIT} ${TIMELINE_AFTER_PARTIAL}`,
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        slug: z.string().describe("페이지 slug"),
        version: z.number().int().positive().describe("복원할 과거 리비전 번호"),
        expectedVersion: z.number().int().positive().optional().describe("현재 version(충돌 방지)"),
      },
    },
    async ({ space, slug, version, expectedVersion }) =>
      writeMarkdown(space, `/${encodeURIComponent(slug)}/revert`, "POST", { version, expectedVersion }),
  );

  server.registerTool(
    "move_page",
    {
      title: "페이지 이동",
      description: "페이지를 트리에서 이동합니다(editor 권한). parent에 부모 slug를 주거나, 최상위로 옮기려면 생략합니다. 이동해도 slug와 링크는 변하지 않습니다. 자기 자신/하위로는 이동할 수 없습니다(422).",
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        slug: z.string().describe("이동할 페이지 slug"),
        parent: z.string().optional().describe("부모 페이지 slug(생략 시 최상위)"),
      },
    },
    async ({ space, slug, parent }) =>
      toResult(
        await api(
          `/api/spaces/${encodeURIComponent(space)}/pages/${encodeURIComponent(slug)}/move`,
          { method: "POST", body: JSON.stringify({ parent: parent ?? null }) },
        ),
      ),
  );

  server.registerTool(
    "delete_page",
    {
      title: "페이지 삭제",
      description: "문서를 스페이스 휴지통으로 옮깁니다(editor 권한). 사용자가 명시적으로 요청할 때만 사용합니다. 반환된 trashId로 복원할 수 있습니다.",
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        slug: z.string().describe("삭제할 페이지 slug"),
      },
    },
    async ({ space, slug }) =>
      toResult(
        await api(`/api/spaces/${encodeURIComponent(space)}/pages/${encodeURIComponent(slug)}`, {
          method: "DELETE",
        }),
      ),
  );

  server.registerTool(
    "list_trashed_pages",
    {
      title: "문서 휴지통",
      description: "스페이스 휴지통에서 복원할 문서 id, 원래 주소, 삭제자와 시간을 조회합니다(editor 권한).",
      inputSchema: { space: z.string().describe("스페이스 키") },
    },
    async ({ space }) => toResult(await api(`/api/spaces/${encodeURIComponent(space)}/trash`)),
  );

  server.registerTool(
    "restore_trashed_page",
    {
      title: "휴지통 문서 복원",
      description: "삭제된 문서를 이력과 함께 복원합니다(editor 권한). 원래 주소가 사용 중이면 다른 slug로 재시도할 수 있습니다.",
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        id: z.string().describe("휴지통 문서 id"),
        slug: z.string().optional().describe("원래 주소 대신 사용할 주소"),
      },
    },
    async ({ space, id, slug }) => toResult(await api(
      `/api/spaces/${encodeURIComponent(space)}/trash/${encodeURIComponent(id)}/restore${slug ? `?slug=${encodeURIComponent(slug)}` : ""}`,
      { method: "POST" },
    )),
  );

  server.registerTool(
    "upload_attachment",
    {
      title: "첨부파일 업로드",
      description: UPLOAD_ATTACHMENT,
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        path: z.string().optional().describe("MCP 서버 머신의 파일 절대 경로 (로컬 stdio 모드용)"),
        content_base64: z.string().optional().describe("파일 내용의 base64 인코딩 (디코드 후 4MB 이하)"),
        url: z.string().optional().describe("내려받을 http(s) URL — MCP 서버의 네트워크에서 접근 가능해야 함 (20MB·15초 제한)"),
        filename: z
          .string()
          .optional()
          .describe("저장할 파일명. content_base64면 필수, path/url은 생략 시 경로에서 유도"),
      },
    },
    async ({ space, path: filePath, content_base64, url, filename }) => {
      const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
      const given = [filePath, content_base64, url].filter((v) => v !== undefined);
      if (given.length !== 1) {
        return fail("path, content_base64, url 중 정확히 하나만 지정하세요.");
      }

      let bytes: Uint8Array;
      let name: string;
      let mime: string | undefined;

      if (filePath !== undefined) {
        let stat;
        try {
          stat = await fs.stat(filePath);
        } catch {
          return fail(`파일을 찾을 수 없습니다: ${filePath}`);
        }
        if (!stat.isFile()) return fail(`파일이 아닙니다: ${filePath}`);
        if (stat.size > MAX_UPLOAD_BYTES) {
          return fail(`20MB 이하만 업로드할 수 있습니다 (${(stat.size / 1024 / 1024).toFixed(1)}MB)`);
        }
        bytes = new Uint8Array(await fs.readFile(filePath));
        name = filename ?? basename(filePath);
      } else if (content_base64 !== undefined) {
        if (!filename) return fail("content_base64 업로드에는 filename이 필요합니다.");
        // 디코드 전에 문자열 길이로 상한을 걸어 거대 입력의 디코드 자체를 피한다 (base64는 원본의 4/3).
        if (content_base64.length > (MAX_CONTENT_BYTES / 3) * 4 + 4) {
          return fail(`content_base64는 디코드 후 ${MAX_CONTENT_BYTES / 1024 / 1024}MB 이하만 가능합니다.`);
        }
        bytes = new Uint8Array(Buffer.from(content_base64, "base64"));
        if (bytes.length === 0) return fail("content_base64를 디코드한 결과가 비어 있습니다.");
        if (bytes.length > MAX_CONTENT_BYTES) {
          return fail(`content_base64는 디코드 후 ${MAX_CONTENT_BYTES / 1024 / 1024}MB 이하만 가능합니다.`);
        }
        name = filename;
      } else {
        let parsed: URL;
        try {
          parsed = new URL(url as string);
        } catch {
          return fail(`URL이 올바르지 않습니다: ${url}`);
        }
        // 리다이렉트는 수동으로 따라가며 hop마다 스킴·주소를 재검증한다(SSRF 가드 우회 방지).
        let res: Response | undefined;
        for (let hop = 0; ; hop++) {
          const unsafe = await assertSafeUrl(parsed);
          if (unsafe) return fail(unsafe);
          try {
            res = await fetch(parsed, { signal: AbortSignal.timeout(15_000), redirect: "manual" });
          } catch (e) {
            return fail(`URL을 내려받지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
          }
          if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get("location");
            if (!loc) return fail(`URL 응답이 실패했습니다 (HTTP ${res.status}).`);
            if (hop >= 3) return fail("리다이렉트가 너무 많습니다 (최대 3회).");
            try {
              parsed = new URL(loc, parsed);
            } catch {
              return fail(`리다이렉트 대상 URL이 올바르지 않습니다: ${loc}`);
            }
            continue;
          }
          break;
        }
        if (!res.ok) return fail(`URL 응답이 실패했습니다 (HTTP ${res.status}).`);
        const declared = Number(res.headers.get("content-length") ?? 0);
        if (declared > MAX_UPLOAD_BYTES) {
          return fail(`20MB 이하만 업로드할 수 있습니다 (content-length ${(declared / 1024 / 1024).toFixed(1)}MB)`);
        }
        if (!res.body) return fail("URL 응답 본문이 없습니다.");
        // content-length가 없거나 거짓일 수 있으니 스트림을 읽으며 상한을 강제한다.
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > MAX_UPLOAD_BYTES) {
            await reader.cancel();
            return fail("20MB 이하만 업로드할 수 있습니다 (응답이 상한 초과).");
          }
          chunks.push(value);
        }
        bytes = new Uint8Array(size);
        let off = 0;
        for (const c of chunks) {
          bytes.set(c, off);
          off += c.length;
        }
        const urlName = basename(parsed.pathname);
        name = filename ?? (urlName || "attachment");
        const ct = res.headers.get("content-type")?.split(";")[0].trim();
        if (ct) mime = ct;
      }

      mime = mime ?? mimeFor(name);
      const form = new FormData();
      // 복사 생성으로 ArrayBuffer 기반 Uint8Array를 보장한다(BlobPart 타입 요구).
      form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), name);
      const r = await api(`/api/spaces/${encodeURIComponent(space)}/attachments`, {
        method: "POST",
        body: form,
      });
      if (!r.ok) return toResult(r);
      const data = r.data as { id: string; url: string; filename: string };
      const md = mime.startsWith("image/")
        ? `![${data.filename}](${data.url})`
        : `[${data.filename}](${data.url})`;
      return {
        content: [
          {
            type: "text" as const,
            text: `업로드 완료: ${JSON.stringify(data)}\n본문 삽입 예: ${md}`,
          },
        ],
      };
    },
  );

  return server;
}
