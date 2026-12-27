import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWikiMcpServer } from "../dist/tools.js";

// Claude Code는 안내문과 처음부터 불러오는 도구 설명을 앞 4,096자까지만 LLM에게 준다. 뒤는 말없이 잘린다.
// https://code.claude.com/docs/en/mcp
const LIMIT = 4096;

async function connect(t) {
  const server = createWikiMcpServer("guidance-pat", "http://wiki.internal");
  const client = new Client({ name: "guidance-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await server.close(); });
  const { tools } = await client.listTools();
  return { instructions: client.getInstructions(), tools, descriptionOf: name => tools.find(tool => tool.name === name).description };
}

test("안내문은 4,096자를 넘지 않는다", async t => {
  const { instructions } = await connect(t);
  assert.ok(instructions.length <= LIMIT, `안내문 ${instructions.length}자`);
});

test("도구 설명은 저마다 4,096자를 넘지 않는다", async t => {
  const { tools } = await connect(t);
  assert.ok(tools.length > 0);
  assert.deepEqual(tools.filter(tool => tool.description.length > LIMIT).map(tool => `${tool.name} ${tool.description.length}자`), []);
});

// 안내문에는 쓰는 법과 작업 순서가 없다. 어느 도구의 설명에 있는지 알려 주지 않으면 LLM이 읽지 않고 쓴다.
test("안내문이 LLM Wiki를 쓰기 전에 읽을 도구 설명을 알려 준다", async t => {
  const { instructions } = await connect(t);
  const line = instructions.split("\n").find(l => l.includes("도구 설명에 있습니다"));
  assert.ok(line, "도구 설명을 가리키는 줄이 없습니다");
  for (const phrase of ["전에", "save_wiki_page", "get_wiki_status", "mark_wiki_sources_reviewed"]) assert.ok(line.includes(phrase), phrase);
  const pending = instructions.split("\n").find(l => l.includes("\"pending\""));
  assert.ok(pending.includes("mark_wiki_sources_reviewed"), pending);
});

// 규칙마다 그 일을 할 때 반드시 쓰는 도구의 설명에 있어야 한다.
const RULES = {
  save_wiki_page: [
    // 무엇을 쓰나
    "원문 하나를 요약한 페이지를 만들지 않습니다", "페이지 하나는 업무 단위 하나를", "회의록 한 건, 사건 한 건은 페이지가 아니라", "처음 온 사람이 읽고 따라갈 수 있는",
    "첫 문단에는 그 페이지가 무엇을 다루는지", "\"지금 기준\" 소제목", "\"wiki/\"로 시작할 수 없습니다", "글자나 숫자", "status나 reviews",
    "확정된 기준과 제안·미결 사항을 구분", "언제까지 무엇이었는지 경과로", "\"충돌:\"로 시작하는 줄에 양쪽", "합치거나 평균", "확인이 필요하다고",
    "먼저 문서로 저장한 뒤(create_page)", "원문을 하나 이상 인용", "추측해 채우지 않습니다", "\"원문에 없음\"",
    // 인용과 링크
    "[[문서 제목]]으로 인용", "[^1]: [[6월 운영 회의록]]", "빠짐없이, 그것만, 읽은 버전과 함께", "citedVersion을 그대로", "두 번 넣으면 400",
    "get_page_history로 버전을 찾아", "이전 버전에서 온", "응답의 link를 그대로", "아직 없는 페이지는 만들 제목으로 [[wiki/제목]]",
    "missing", "notInSources", "notInBody", "invalidSources", "currentVersion은 그사이", "currentVersion이 0이면", "그 역할의 페이지가 이미 있다는", "conflictsWith", "원문 문서가 이미 그 주소를 쓰고",
    // 작업 전에
    "문서 쓰기 도구로 고칠 수 없고", "\"wiki-\"를 뗀 값",
    // 나머지 순서가 있는 곳
    "get_wiki_status", "mark_wiki_sources_reviewed",
  ],
  get_wiki_status: [
    "get_wiki_page(space, role: \"rules\")로 작성 규칙을 읽고 따릅니다", "list_wiki_pages로 어떤 페이지가",
    // 처음 만들기
    "사용자가 요청했을 때만 시작", "title \"작성 규칙\", role \"rules\", sources []", "원문 하나만 인용하는 페이지는 만들지 않고 가까운 페이지에 넣는다",
    "list_pages로 원문 문서 전체를 보고", "원문은 list_pages로 셉니다", "원문 문서가 하나도 없으면", "쓰기 전에 페이지 목록을 정합니다", "원문 100개면 보통 10~25개",
    "페이지를 하나씩 씁니다", "개요는 마지막에 씁니다(role \"overview\")", "어느 페이지부터", "한 번에 100개까지", "특히 singleSourcePages, orphanPages",
    // 갱신
    "위키 갱신해줘", "같은 페이지에 들어갈 원문끼리 묶어", "offset 없이 다시 조회", "표시하지 않고 넘겨 볼 때만",
    // 점검
    "위키 점검해줘", "changedPages는 바뀐 원문을 읽어", "휴지통 원문은 sources에 넣을 수 없습니다", "brokenLinks는 링크를 고치거나", "orphanPages는 개요나 관련 페이지에서", "delete_wiki_page로 지우거나",
    "서로 어긋나는 서술", "\"충돌:\"로 표시된 줄은 원문을 다시 확인", "개요도 함께 고칩니다", "어떤 충돌이 남아 있는지 사용자에게",
    // 보고
    "어떤 페이지를 왜 고치거나 만들었는지",
    "save_wiki_page", "mark_wiki_sources_reviewed",
  ],
  mark_wiki_sources_reviewed: [
    "그 원문을 인용한 페이지 citedBy와 list_wiki_pages의 query", "여러 개에 영향을 주는 것이 정상", "새 페이지를 만들면 개요에 링크", "가장 가까운 페이지에 넣었다가",
    "개요와 다른 페이지에도", "search_pages로 찾으면", "그 목록도 맞춥니다", "반영할 내용이 없어도 표시", "계속 밀린 원문으로", "한 번에 표시할 수 있습니다", "그사이 새 버전",
    "save_wiki_page",
  ],
  save_page_timeline: [
    "create_page, update_page, append_to_page, replace_in_page, revert_page가 성공하면 같은 작업에서", "먼저 get_page(space, slug, version)로",
    "명시된 사항은 decision", "검토 중인 사항은 discussion", "그대로 인용하고 한 줄로 요약", "명시된 회의일만 YYYY-MM-DD", "entries: []",
  ],
  list_timeline_sources: ["과거 기록 정리를 요청", "한국 날짜", "get_page(space, slug, version)", "nextCursor를 cursor로", "nextCursor가 null이면 완료"],
  save_page_html: [
    "HTML로 만들어 달라고", "get_page로 최신 원문과 version", "표·그래프·접기", "스크립트와 외부 리소스 요청을 차단", "읽은 version을 baseVersion", "previewUrl을 사용자에게 HTML Viewer 링크로",
    "이전 HTML을 교체하고 마크다운 원문과 이력은 보존", "409면 get_page로 최신 원문을", "버전 번호만 바꾸어 저장하지 마세요",
  ],
  create_page: ["관련 상위 문서가 있으면 parent", "[[문서 제목]]", "save_page_timeline"],
  update_page: ["get_page로 현재 version을 확인", "expectedVersion", "다시 읽고 병합", "그냥 덮어쓰지 마세요", "append_to_page", "replace_in_page", "[[문서 제목]]", "save_page_timeline"],
  append_to_page: ["전체 재작성 없이 안전하게", "get_page로 현재 version을 확인", "expectedVersion", "다시 읽고 병합", "그냥 덮어쓰지 마세요", "한 줄~한 문단", "그 버전의 원문을 확인", "save_page_timeline"],
  replace_in_page: ["get_page로 현재 version을 확인", "expectedVersion", "다시 읽고 병합", "그냥 덮어쓰지 마세요", "한 줄~한 문단", "정확히 1곳", "더 긴 고유 문맥", "그 버전의 원문을 확인", "save_page_timeline"],
  revert_page: ["get_page로 현재 version을 확인", "expectedVersion", "다시 읽고 병합", "그냥 덮어쓰지 마세요", "새 리비전으로 복원", "이력은", "그 버전의 원문을 확인", "save_page_timeline"],
  get_page_history: ["version/제목/작성자/출처/시각", "get_page(version)"],
  list_pages: ["부모-자식"],
  move_page: ["slug와 링크는 변하지 않습니다"],
  upload_attachment: [
    "로컬 stdio", "path", "curl -F \"file=@<파일경로>\" -H \"Authorization: Bearer <토큰>\" <위키주소>/api/spaces/<스페이스키>/attachments", "응답 JSON의 url", "서버가 대신 내려받음", "4MB 이하", "content_base64",
    "위키 웹 에디터", "![이름](url)", "[이름](url)", "append_to_page",
  ],
  list_spaces: ["실제 역할", "viewer이며 문서 변경·첨부 업로드는 403", "제외되며 직접 조회하면 404"],
  delete_page: ["명시적으로 요청할 때만"],
};

for (const [name, phrases] of Object.entries(RULES)) {
  test(`${name} 설명에 그 일을 할 때 지킬 규칙이 있다`, async t => {
    const { descriptionOf } = await connect(t);
    assert.deepEqual(phrases.filter(phrase => !descriptionOf(name).includes(phrase)), []);
  });
}
