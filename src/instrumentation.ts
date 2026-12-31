// 서버가 켜질 때 한 번 실행된다(next build에서는 하지 않는다).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { fillMissingLinks } = await import("./lib/page-links");
    // 기다리지 않는다. 채우는 동안에도 화면은 열리고, 아직 안 채운 문서의 링크는 본문에서 찾는다.
    fillMissingLinks().catch(error => console.error("[links] 문서의 링크를 적지 못했습니다. 서버를 다시 켜면 이어서 합니다.", error));
  }
}
