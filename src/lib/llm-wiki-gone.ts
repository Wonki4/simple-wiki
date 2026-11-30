// 옛 LLM Wiki 주제 API가 있던 자리. 내용이 없으므로 인증을 확인하지 않고 업그레이드 안내만 돌려준다.
export function llmWikiGone(): Response {
  return Response.json({ error: "LLM Wiki가 바뀌었습니다. 위키 MCP 서버를 2.0.0 이상으로 올리세요." }, { status: 410 });
}
