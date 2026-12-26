// 측정 API와 기록 API에서 알 수 없는 오류가 났을 때의 응답. 오류의 글, meta, 스택, 요청 본문에는 질문과 답의 글이
// 섞일 수 있으므로 로그에는 Prisma 오류 코드(P1234)나 오류의 생성자 이름만 남긴다.
export function evalServerError(error: unknown, label = "eval"): Response {
  console.error(`[${label}] 저장 실패:`, errorCode(error));
  return Response.json({ error: "저장하지 못했습니다." }, { status: 500 });
}

function errorCode(error: unknown): string {
  if (typeof error !== "object" || error === null) return "Error";
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && /^P\d{4}$/.test(code)) return code;
  const name = (error as { constructor?: { name?: unknown } }).constructor?.name;
  return typeof name === "string" && name !== "" ? name : "Error";
}
