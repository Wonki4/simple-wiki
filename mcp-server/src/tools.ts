import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { promises as fs } from "node:fs";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { basename, extname } from "node:path";

// ── 서버 사용 지침 (MCP initialize 응답의 instructions로 호스트에 전달된다) ──
// 모델이 도구를 올바른 순서로 조합해 쓰도록 유도한다.
export const SERVER_INSTRUCTIONS = `이 서버는 사내 마크다운 위키(simple-wiki)를 읽고 씁니다.

권장 흐름:
1. 무엇이 있는지 모르면 list_spaces로 접근 가능한 스페이스를 확인합니다.
2. 특정 내용을 찾을 땐 search_pages(제목·본문 전문검색, 스니펫 반환)를 먼저 씁니다.
3. 문서 원문이 필요하면 get_page(space, slug) — 응답의 version을 기억합니다.
4. 새 문서는 create_page, 같은 제목이 있으면 409 → update_page로 전환합니다.

LLM Wiki
- 주제는 문서 하나가 아니라 여러 문서가 함께 채우는 업무 단위입니다(예: "배포 롤백 기준", "정산 대사"). 문서 제목을 주제 제목으로 쓰지 말고, 회의록 한 건이나 사건 한 건을 주제로 만들지 마세요. 문서 하나가 여러 주제에 항목을 보탤 수 있습니다.
- 주제를 고르기 전에 list_wiki_topics로 스페이스의 기존 주제를 확인합니다. 이 문서의 내용이 속할 주제가 있으면 get_wiki_topic으로 읽고 그 key에 항목을 추가합니다. 새 주제는 맞는 주제가 없을 때만 만듭니다.
- 주제가 이미 있는 스페이스에 새 주제(expectedVersion 0)를 보내면 저장되지 않고 existingTopics(보낸 내용과 가까운 순)와 createToken이 돌아옵니다. 목록에 맞는 주제가 있으면 그 주제에 항목을 추가하고, 없을 때만 새 주제에 createToken을 넣어 다시 보냅니다. llmWiki.status가 topic_review이면 문서는 이미 저장됐으므로 같은 작업에서 source를 그대로 써서 save_page_wiki_topics로 이어갑니다.
- 주제 정리를 요청받으면 list_wiki_topics로 전체를 보고, 문서 하나만 인용하는 좁은 주제들을 함께 묶을 주제를 정합니다. 좁은 주제를 get_wiki_topic으로 읽어 항목과 원문을 확인하고, get_page로 원문 최신 버전을 읽어 save_page_wiki_topics로 묶을 주제에 항목을 다시 저장합니다. 옮긴 것을 확인한 뒤 delete_wiki_topic으로 좁은 주제를 지우고 묶은 주제의 본문을 정리합니다. 삭제는 되돌릴 수 없으므로 사용자가 정리나 삭제를 요청했을 때만 합니다.
- 문서를 위키에 올리거나 고쳐 달라는 요청에는 기본적으로 관련 주제 본문 갱신까지 포함합니다. 별도 요청을 기다리지 마세요. 사용자가 원문만 저장하라고 하면 그 범위를 따릅니다.
- 기존 원문을 수정할 때는 list_wiki_topics(space, sourceSlug)로 이 원문을 인용한 주제를 찾습니다. 새로 관련된 주제는 query로 검색합니다. 기존 주제는 get_wiki_topic으로 본문과 version, 항목 key를 읽고 바꿀 문단을 정합니다.
- create_page, update_page, append_to_page, replace_in_page, revert_page에 wikiTopics를 함께 보내면 저장된 원문 버전으로 해당 주제의 변경 항목만 반영됩니다. 오탈자 수정처럼 지식 변화가 없으면 빈 배열을 보냅니다.
- 각 항목에는 저장될 원문에서 그대로 인용한 evidence를 붙입니다. 단어 하나가 아니라 내용을 뒷받침하는 문장을 인용합니다(공백을 빼고 8자 이상). 확정된 기준은 current, 적용 사례는 example, 제안·미결 사항은 discussion입니다. 같은 기준의 변경·확정은 기존 항목 key를 재사용합니다. 새 주제는 expectedVersion을 0으로 지정합니다.
- 주제가 바뀌면 같은 작업에서 get_wiki_topic으로 새 항목과 근거 버전을 읽고 save_wiki_topic_article로 독자가 읽을 본문을 편집합니다. 기존 글의 흐름을 살리고, 독자가 무엇을 판단하고 어떻게 행동할지 자연스러운 문단으로 설명합니다. 확정된 기준과 제안·미결 사항을 구분하고 각 문단의 refs에 근거 항목 key를 넣습니다. 원문 세부사항은 get_page로 인용된 버전을 확인합니다.
- llmWiki.status가 article_review이면 topicKeys의 각 주제를 get_wiki_topic으로 확인합니다. 이미 현재 버전의 본문(article)이 있으면 그 주제는 완료입니다. article이 null이면 같은 작업에서 본문을 작성해 save_wiki_topic_article로 저장합니다. 이때 staleArticle이 있으면 주제가 바뀌기 전의 글이므로 새로 쓰지 말고 그 글에 changedKeys 항목의 변화를 반영해 고쳐 씁니다.
- llmWiki.status가 pending이면 문서는 이미 저장됐습니다. 같은 작업에서 get_page(space, slug, version)로 응답의 source 원문을 확인하고 source의 pageId와 version을 그대로 save_page_wiki_topics에 넘깁니다. 409이면 최신 문서와 관련 주제를 읽어 병합합니다. pageId가 바뀌면 같은 주소에 새로 생긴 문서이므로 새 문서에서 근거를 다시 확인합니다.

스페이스 변경 이력
- create_page, update_page, append_to_page, replace_in_page, revert_page가 성공하면 같은 작업에서 응답의 slug와 version으로 save_page_timeline을 호출합니다. 부분 수정이나 복원은 먼저 get_page(space, slug, version)로 그 버전의 원문을 확인하세요.
- 실제 채택·번복이 명시된 사항은 decision, 회의에서 제안·검토 중인 사항은 discussion입니다. 원문의 근거 문장을 그대로 인용하고 한 줄로 요약합니다. 명시된 회의일만 YYYY-MM-DD로 보냅니다. 관련 내용이 없는 버전은 entries: []로 처리하세요.
- 과거 기록 정리를 요청받으면 list_timeline_sources의 from/to에 한국 날짜를 지정합니다. 각 버전의 원문은 get_page(version)로 읽습니다. 다음 묶음은 같은 기간에 nextCursor를 cursor로 전달하고 nextCursor가 null이면 완료합니다.

HTML Viewer
- 사용자가 위키 문서를 HTML로 만들어 달라고 하면 get_page로 최신 원문과 version을 읽고, 내용에 맞는 HTML과 CSS를 작성합니다. 표·그래프·접기 등을 넣을 수 있습니다. HTML Viewer는 스크립트와 외부 리소스 요청을 차단합니다.
- save_page_html(space, slug, baseVersion, html)에 읽은 version을 전달하고, 응답의 previewUrl을 사용자에게 HTML Viewer 링크로 안내합니다. 다시 저장하면 이전 HTML을 교체하고 마크다운 원문과 이력은 보존합니다.
- 409면 get_page로 최신 원문을 확인하고 HTML을 다시 작성하세요. 이전 HTML에 버전 번호만 바꾸어 저장하지 마세요.

안전한 편집(중요):
- 수정 전에 get_page로 현재 version을 확인하고, update_page/append_to_page/replace_in_page/revert_page 호출 시 expectedVersion으로 그 값을 넘깁니다.
- 응답이 409(conflict)면 다른 사람이 그사이 수정한 것입니다. get_page로 다시 읽고 병합한 뒤 최신 version으로 재시도합니다. 절대 그냥 덮어쓰지 마세요.
- 한 줄~한 문단만 고칠 땐 update_page(전체 교체) 대신 append_to_page(끝에 추가) 또는 replace_in_page(정확히 1곳 치환)를 씁니다. 토큰을 아끼고 실수로 다른 내용을 지우지 않습니다.
- replace_in_page의 old_string은 문서에서 정확히 1곳에만 매치돼야 합니다. 여러 곳이면 더 긴 고유 문맥을 포함하세요.

이력:
- get_page_history(space, slug)로 리비전 목록(version/작성자/시각/출처)을 봅니다.
- 특정 버전 원문은 get_page(space, slug, version)로 읽습니다.
- revert_page(space, slug, version)는 과거 버전 내용을 새 리비전으로 복원합니다(이력은 보존).

트리:
- 문서는 스페이스 안에서 부모-자식 트리를 이룹니다. list_pages의 들여쓰기가 구조입니다.
- 새 문서를 만들 때 관련 상위 문서가 있으면 create_page의 parent로 그 slug를 지정하세요.
- move_page로 위치를 바꿀 수 있습니다. 이동해도 slug/링크는 변하지 않습니다.

첨부 — 파일 업로드는 "안 되는" 것이 아닙니다. 아래 순서로 가능한 경로를 고르세요:
1. 이 MCP가 파일과 같은 머신에서 돈다면(로컬 stdio 실행) → upload_attachment의 path.
2. 호스트에 셸이 있고 위키 API 토큰이 환경에 있다면 → REST 직접 업로드가 가장 강력합니다(바이너리·20MB 전부 가능):
   curl -F "file=@<파일경로>" -H "Authorization: Bearer <토큰>" <위키주소>/api/spaces/<스페이스키>/attachments
   응답 JSON의 url을 받아 3~5단계 없이 바로 본문 삽입으로 넘어갑니다.
3. 파일이 http(s) URL로 접근 가능하다면 → upload_attachment의 url (서버가 대신 내려받음, 20MB 이하).
4. 호스트에 셸이 있고 파일이 4MB 이하라면 → base64로 인코딩해 upload_attachment의 content_base64.
5. 위 전부 불가(예: 채팅에만 첨부된 바이너리 파일)일 때만 사용자에게 위키 웹 에디터 업로드를 안내하세요.
- 업로드 후 반환된 url을 마크다운으로 본문에 삽입합니다: 이미지는 ![이름](url), 그 외는 [이름](url) (append_to_page/replace_in_page 사용).

규칙:
- list_spaces는 이 토큰으로 접근 가능한 스페이스와 실제 역할을 반환합니다. 읽기 전용 토큰의 역할은 viewer이며 문서 변경·첨부 업로드는 403입니다. 범위 밖 스페이스는 목록과 검색에서 제외되며 직접 조회하면 404입니다.
- 문서 사이 링크는 위키링크 문법 [[문서 제목]]을 씁니다.
- delete_page는 문서를 휴지통으로 옮기므로 사용자가 명시적으로 요청할 때만 사용합니다.`;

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

const wikiKey = z.string().transform(key => key.normalize("NFC"))
  .pipe(z.string().min(1).max(80).regex(/^[\p{L}\p{N}_-]+$/u));
const topicPatches = z.array(z.object({
  key: wikiKey.describe("같은 주제를 계속 가리키는 1~80자의 고정 키. 문자·숫자와 _ 또는 - 사용. 기존 주제에 보탤 때는 list_wiki_topics에서 본 key를 그대로 사용"),
  title: z.string().trim().min(1).max(160).describe("주제 제목. 여러 문서가 함께 채우는 업무 단위의 이름으로 짓고 문서 제목을 그대로 쓰지 않습니다"),
  expectedVersion: z.number().int().nonnegative().describe("get_wiki_topic의 현재 version. 처음 만드는 주제는 0이며, 스페이스에 다른 주제가 있으면 createToken도 필요"),
  createToken: z.string().min(1).max(64).optional().describe("새 주제를 만들 때만 사용. 서버가 existingTopics와 함께 돌려준 값을 그대로 넣습니다. 목록에 맞는 주제가 없다고 확인한 뒤에만 넣고, 처음 보낼 때는 생략"),
  changes: z.array(z.object({
    key: wikiKey.describe("주제 안의 1~80자 고정 항목 키. 기존 기준을 바꾸거나 제안이 확정되면 해당 키를 재사용"),
    kind: z.enum(["current", "example", "discussion"]).describe("현재 기준, 적용 사례, 논의 중에서 선택"),
    text: z.string().trim().min(1).max(2000).describe("독자가 이 주제에서 읽을 간결한 내용"),
    evidence: z.string().min(1).max(2000)
      .refine(quote => quote.replace(/\s/gu, "").length >= 8, "근거 문장은 공백을 빼고 8자 이상이어야 합니다.")
      .describe("지정한 문서 버전의 마크다운 본문에서 그대로 가져온 근거 문장. 공백을 빼고 8자 이상"),
  })).min(1).max(30),
})).max(12);
const inlineTopics = topicPatches.optional().describe(
  "문서 저장 시 기본으로 관련 주제를 확인합니다. 주제를 고르기 전에 list_wiki_topics로 기존 주제를 확인하세요. 기존 주제는 get_wiki_topic으로 본문을 먼저 읽고 변경 항목만 전달하세요. 지식 변화가 없으면 []. 생략하면 저장 응답의 llmWiki 안내를 따르세요.",
);

function wikiArticleReview(topics: z.infer<typeof topicPatches>) {
  if (topics.length === 0) return { status: "complete" };
  return {
    status: "article_review",
    nextTool: "get_wiki_topic",
    thenTool: "save_wiki_topic_article",
    topicKeys: topics.map(topic => topic.key),
    message: "근거 항목을 저장했습니다. 같은 스페이스에서 topicKeys의 각 주제를 읽으세요. 현재 본문(article)이 있으면 건너뛰세요. null이고 staleArticle이 있으면 그 이전 글을 살려 changedKeys 항목의 변화만 반영하고, 둘 다 null이면 새로 씁니다. 확정된 기준과 제안을 구분해 독자의 판단과 행동을 문단으로 설명하고 문단별 refs와 함께 저장하세요.",
  };
}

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

  function saveTopics(space: string, slug: string, version: number, topics: z.infer<typeof topicPatches>, pageId?: string) {
    return api(`/api/spaces/${encodeURIComponent(space)}/pages/${encodeURIComponent(slug)}/llm-wiki`, {
      method: "PUT", body: JSON.stringify({ version, topics, pageId }),
    });
  }

  async function writeMarkdown(
    space: string, path: string, method: "POST" | "PUT", body: object, topics: z.infer<typeof inlineTopics>,
  ) {
    const result = await api(`/api/spaces/${encodeURIComponent(space)}/pages${path}`, {
      method, body: JSON.stringify(body),
    });
    if (!result.ok) return toResult(result);
    const page = result.data as { slug: string; version: number; pageId?: string };
    const withWiki = (llmWiki: object) => toResult({ ...result, data: { ...page, llmWiki } });
    const pending = {
      status: "pending", nextTool: "save_page_wiki_topics", source: { space, slug: page.slug, version: page.version, pageId: page.pageId },
      message: "원문을 저장했습니다. 같은 작업에서 이 버전을 읽고 list_wiki_topics로 관련 주제를 찾으세요. 기존 주제는 get_wiki_topic으로 본문을 먼저 읽고 변경 항목을 저장한 뒤 응답의 llmWiki 안내를 따르세요. 지식 변화가 없으면 topics: []를 보내세요.",
    };
    if (topics === undefined) return withWiki(pending);
    try {
      const wiki = await saveTopics(space, page.slug, page.version, topics, page.pageId);
      if (wiki.ok) return withWiki({ ...wikiArticleReview(topics), result: wiki.data });
      const review = wiki.data as { createToken?: unknown } | null;
      if (wiki.status === 409 && typeof review?.createToken === "string") {
        const { error: _reason, ...shown } = review as Record<string, unknown>;
        return withWiki({
          status: "topic_review", nextTool: pending.nextTool, source: pending.source, ...shown,
          message: "원문은 저장했지만 주제는 저장하지 않았습니다. 이 스페이스에는 이미 주제가 있습니다. existingTopics(보낸 내용과 가까운 순)에서 이 문서의 내용이 속할 주제를 찾아 get_wiki_topic으로 읽고 그 key와 version으로 항목을 추가하세요. 목록이 잘렸으면(omittedTopics) list_wiki_topics로 더 찾습니다. 맞는 주제가 없을 때만 새 주제(newTopicKeys)에 createToken을 넣어 save_page_wiki_topics로 다시 보내세요.",
        });
      }
      return withWiki({ ...pending, httpStatus: wiki.status, error: wiki.data });
    } catch {
      return withWiki({ ...pending, error: "주제 저장 응답을 받지 못했습니다. 같은 원문 버전으로 주제 저장만 재시도하세요." });
    }
  }

  const server = new McpServer(
    { name: "simple-wiki", version: "1.7.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );

  server.registerTool(
    "list_spaces",
    {
      title: "스페이스 목록",
      description:
        "이 토큰으로 읽을 수 있는 위키 스페이스 목록과 각 스페이스에서의 역할(viewer/editor/admin)을 반환합니다.",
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
        "제목·본문 검색. space를 생략하면 읽을 수 있는 전체 스페이스를 검색합니다. 페이지당 50건이며 page, totalPages, total과 결과를 반환합니다.",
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
      return toResult(await api(`/api/search?${params}`));
    },
  );

  server.registerTool(
    "get_page",
    {
      title: "페이지 읽기",
      description:
        "페이지의 마크다운 원문과 현재 version을 반환합니다. version 인자를 주면 그 리비전의 원문을 반환합니다. slug는 list_pages/search_pages 결과의 slug를 사용하세요.",
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        slug: z.string().describe("페이지 slug"),
        version: z.number().int().positive().optional().describe("특정 리비전 번호(생략 시 최신)"),
      },
    },
    async ({ space, slug, version }) => {
      const qs = version ? `?version=${version}` : "";
      return toResult(
        await api(`/api/spaces/${encodeURIComponent(space)}/pages/${encodeURIComponent(slug)}${qs}`),
      );
    },
  );

  server.registerTool(
    "list_wiki_topics",
    {
      title: "LLM Wiki 주제 찾기",
      description: "스페이스의 주제 제목, key, version을 조회합니다. query는 제목·key·항목 내용에서 찾고 띄어 쓴 단어가 모두 들어 있는 주제만 나오므로 핵심 단어 한두 개로 검색하세요. 관련 주제를 찾아 get_wiki_topic으로 항목을 확인하세요.",
      inputSchema: {
        space: z.string().min(1), query: z.string().max(160).optional().describe("주제 검색어"),
        sourceSlug: z.string().min(1).max(4096).optional().describe("현재 항목에서 이 문서를 근거로 인용한 주제로 제한"),
        offset: z.number().int().min(0).max(2147483647).optional().describe("같은 검색의 직전 응답에서 받은 nextOffset"),
        limit: z.number().int().min(1).max(100).optional().describe("기본 30, 최대 100"),
      },
    },
    async ({ space, query, sourceSlug, offset, limit }) => {
      const params = new URLSearchParams();
      if (query) params.set("q", query);
      if (sourceSlug) params.set("sourceSlug", sourceSlug);
      if (offset !== undefined) params.set("offset", String(offset));
      if (limit !== undefined) params.set("limit", String(limit));
      return toResult(await api(`/api/spaces/${encodeURIComponent(space)}/llm-wiki${params.size ? "?" + params : ""}`));
    },
  );

  server.registerTool(
    "get_wiki_topic",
    {
      title: "LLM Wiki 주제와 근거 읽기",
      description: "주제의 version, 근거 항목, 읽기 본문(article)과 articleVersion을 반환합니다. 주제가 바뀐 뒤 본문을 아직 고치지 않았으면 article은 null이고 staleArticle에 이전 글의 sections, 그 글이 기준으로 삼은 topicVersion, 이후 바뀐 항목 changedKeys가 들어 있습니다. 원문은 get_page로 읽고 본문은 save_wiki_topic_article로 편집합니다.",
      inputSchema: { space: z.string().min(1), key: wikiKey },
    },
    async ({ space, key }) => toResult(await api(`/api/spaces/${encodeURIComponent(space)}/llm-wiki/${encodeURIComponent(key)}`)),
  );

  server.registerTool(
    "delete_wiki_topic",
    {
      title: "LLM Wiki 주제 삭제",
      description: "주제와 그 항목·본문을 지웁니다(editor 권한). 원문 문서는 그대로 남지만 삭제는 되돌릴 수 없습니다. 사용자가 주제 정리나 삭제를 요청했을 때만 쓰고, 남길 항목은 먼저 다른 주제에 저장하세요. get_wiki_topic에서 읽은 version을 expectedVersion으로 보내며 그사이 주제가 바뀌었으면 409입니다.",
      inputSchema: {
        space: z.string().min(1), key: wikiKey,
        expectedVersion: z.number().int().min(1).max(2147483647).describe("get_wiki_topic의 version"),
      },
    },
    async ({ space, key, expectedVersion }) => toResult(await api(
      `/api/spaces/${encodeURIComponent(space)}/llm-wiki/${encodeURIComponent(key)}?expectedVersion=${expectedVersion}`, { method: "DELETE" },
    )),
  );

  server.registerTool(
    "save_wiki_topic_article",
    {
      title: "LLM Wiki 주제 본문 편집",
      description: "기존 주제 주소에 보여줄 글을 저장합니다. get_wiki_topic에서 읽은 두 버전과 모든 현재 항목을 뒷받침하는 문단별 refs를 보냅니다. 첫 절 heading은 null입니다. 409이면 최신 주제를 읽고 다시 편집하세요.",
      inputSchema: {
        space: z.string().min(1), key: wikiKey,
        expectedVersion: z.number().int().min(1).max(2147483647).describe("get_wiki_topic의 version"),
        expectedArticleVersion: z.number().int().min(0).max(2147483646).describe("get_wiki_topic의 articleVersion"),
        sections: z.array(z.object({
          heading: z.string().trim().min(1).max(160).nullable(),
          paragraphs: z.array(z.object({
            text: z.string().trim().min(1).max(4000).describe("출처 번호나 마크다운 표시가 없는 일반 문장"),
            refs: z.array(wikiKey).min(1).max(32).describe("이 문단의 근거가 되는 항목 key들"),
          })).min(1).max(32),
        })).min(1).max(24),
      },
    },
    async ({ space, key, expectedVersion, expectedArticleVersion, sections }) =>
      toResult(await api(`/api/spaces/${encodeURIComponent(space)}/llm-wiki/${encodeURIComponent(key)}/article`, {
        method: "PUT", body: JSON.stringify({ expectedVersion, expectedArticleVersion, sections }),
      })),
  );

  server.registerTool(
    "save_page_wiki_topics",
    {
      title: "원문 버전으로 LLM Wiki 주제 갱신",
      description: "저장된 문서가 영향을 주는 주제·항목만 갱신합니다(editor 권한). 지식 변화가 없으면 빈 목록을 사용하세요. 저장 후 응답의 llmWiki 안내에 따라 관련 주제 본문까지 확인하세요.",
      inputSchema: {
        space: z.string().min(1), slug: z.string().min(1),
        version: z.number().int().positive().describe("근거를 읽은 마크다운 문서 버전"), topics: topicPatches,
        pageId: z.string().min(1).optional().describe("원문 저장 응답 또는 get_page의 pageId. 원문 주소가 재사용되면 갱신을 중단합니다."),
      },
    },
    async ({ space, slug, version, topics, pageId }) => {
      const result = await saveTopics(space, slug, version, topics, pageId);
      if (!result.ok) return toResult(result);
      return toResult({ ...result, data: { ...result.data as object, llmWiki: wikiArticleReview(topics) } });
    },
  );

  server.registerTool(
    "save_page_timeline",
    {
      title: "문서 버전의 논의·결정 기록",
      description: "문서를 저장한 에이전트가 해당 버전에서 확인한 논의와 결정을 스페이스 변경 이력에 기록합니다. 같은 버전을 다시 보내면 그 버전의 항목 전체를 교체합니다. 편집 권한이 필요합니다.",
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
      description: "선택한 기간에 저장된 문서 중 변경 이력의 논의·결정을 아직 정리하지 않은 버전을 오래된 순서로 조회합니다. 원문은 get_page(space, slug, version)로 읽습니다.",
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
      description:
        "현재 마크다운을 바탕으로 작성한 HTML과 CSS를 저장하고 HTML Viewer 링크(previewUrl)를 반환합니다. 해당 스페이스의 편집 권한이 필요합니다. 다시 저장하면 이전 HTML을 교체합니다.",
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
    "create_page",
    {
      title: "페이지 생성",
      description:
        "새 마크다운 페이지를 만들고 wikiTopics의 관련 주제를 갱신합니다(editor 권한 필요). 같은 제목이 있으면 409입니다. 성공하면 응답의 slug·version으로 save_page_timeline을 호출해 논의와 결정을 기록하세요.",
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        title: z.string().describe("페이지 제목"),
        content: z.string().optional().describe("마크다운 본문 (생략 시 빈 문서)"),
        parent: z.string().optional().describe("부모 페이지 slug(생략 시 최상위). 페이지 트리의 위치를 정합니다."),
        wikiTopics: inlineTopics,
      },
    },
    async ({ space, title, content, parent, wikiTopics }) =>
      writeMarkdown(space, "", "POST", { title, content: content ?? "", parent }, wikiTopics),
  );

  server.registerTool(
    "update_page",
    {
      title: "페이지 수정",
      description:
        "기존 페이지 전체 본문을 교체합니다(editor 권한). expectedVersion을 주면 그사이 변경 시 409로 실패합니다. 저장한 version으로 save_page_timeline을 호출하세요.",
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        slug: z.string().describe("수정할 페이지 slug"),
        title: z.string().describe("페이지 제목"),
        content: z.string().optional().describe("교체할 마크다운 본문 전체"),
        expectedVersion: z.number().int().positive().optional().describe("get_page로 읽은 현재 version"),
        wikiTopics: inlineTopics,
      },
    },
    async ({ space, slug, title, content, expectedVersion, wikiTopics }) =>
      writeMarkdown(space, `/${encodeURIComponent(slug)}`, "PUT", { title, content: content ?? "", expectedVersion }, wikiTopics),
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
      description: "페이지 본문 끝에 마크다운을 덧붙입니다(editor 권한). 전체 재작성 없이 안전하게 추가합니다. expectedVersion 권장.",
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        slug: z.string().describe("페이지 slug"),
        content: z.string().describe("덧붙일 마크다운"),
        expectedVersion: z.number().int().positive().optional().describe("get_page로 읽은 현재 version"),
        wikiTopics: inlineTopics,
      },
    },
    async ({ space, slug, content, expectedVersion, wikiTopics }) =>
      writeMarkdown(space, `/${encodeURIComponent(slug)}/append`, "POST", { content, expectedVersion }, wikiTopics),
  );

  server.registerTool(
    "replace_in_page",
    {
      title: "본문 부분 치환",
      description: "old_string을 문서에서 정확히 1곳 찾아 new_string으로 바꿉니다(editor 권한). 여러 곳 매치면 실패하니 고유한 문맥을 포함하세요. expectedVersion 권장.",
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        slug: z.string().describe("페이지 slug"),
        old_string: z.string().describe("바꿀 기존 문자열(정확히 1곳 매치)"),
        new_string: z.string().describe("새 문자열"),
        expectedVersion: z.number().int().positive().optional().describe("get_page로 읽은 현재 version"),
        wikiTopics: inlineTopics,
      },
    },
    async ({ space, slug, old_string, new_string, expectedVersion, wikiTopics }) =>
      writeMarkdown(space, `/${encodeURIComponent(slug)}/replace`, "POST", { old_string, new_string, expectedVersion }, wikiTopics),
  );

  server.registerTool(
    "revert_page",
    {
      title: "이전 버전으로 복원",
      description: "과거 리비전 version의 내용을 새 리비전으로 복원합니다(editor 권한). 이력은 삭제되지 않습니다. expectedVersion 권장.",
      inputSchema: {
        space: z.string().describe("스페이스 키"),
        slug: z.string().describe("페이지 slug"),
        version: z.number().int().positive().describe("복원할 과거 리비전 번호"),
        expectedVersion: z.number().int().positive().optional().describe("현재 version(충돌 방지)"),
        wikiTopics: inlineTopics,
      },
    },
    async ({ space, slug, version, expectedVersion, wikiTopics }) =>
      writeMarkdown(space, `/${encodeURIComponent(slug)}/revert`, "POST", { version, expectedVersion }, wikiTopics),
  );

  server.registerTool(
    "move_page",
    {
      title: "페이지 이동",
      description:
        "페이지를 트리에서 이동합니다(editor 권한). parent에 부모 slug를 주거나, 최상위로 옮기려면 생략합니다. 자기 자신/하위로는 이동할 수 없습니다(422).",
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
      description: "문서를 스페이스 휴지통으로 옮깁니다(editor 권한). 반환된 trashId로 복원할 수 있습니다.",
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
      description:
        "파일을 스페이스 첨부로 업로드합니다(editor 권한, 20MB 이하). 입력은 path·content_base64·url 중 정확히 하나: path는 이 MCP 서버가 실행 중인 머신의 파일 경로(로컬 stdio 실행일 때만 유효), content_base64는 파일 내용 자체(디코드 후 4MB 이하), url은 MCP 서버가 접근 가능한 http(s) 리소스를 서버가 내려받아 올립니다. 반환된 url을 마크다운으로 본문에 삽입하세요. 파일 업로드를 불가능하다고 단정하지 마세요: 로컬 stdio면 path, 호스트에 셸이 있으면 base64 인코딩 후 content_base64(또는 위키 REST에 curl multipart로 직접 업로드), 접근 가능한 주소가 있으면 url로 시도할 수 있습니다.",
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
