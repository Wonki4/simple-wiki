import { expect, it } from "vitest";
import { ownAttachmentIds } from "@/lib/attachment-usage";
import { linkFields } from "@/lib/document-links";

const used = (content: string, origin = "https://wiki.example") => ownAttachmentIds(linkFields(content).attachmentRefs, origin);

it("본문에서 실제로 렌더링되는 이미지·링크·참조형 링크만 수집하고 같은 파일을 한 번만 센다", () => {
  const content = [
    "[![화면][캡처]](/api/attachments/pdf#page=2)", "![다시](/api/attachments/png)", "[문서][설명]",
    "", "[캡처]: /api/attachments/png", "[설명]: /api/attachments/txt?view=1",
    "[미사용]: /api/attachments/unused",
    "", "`[예시](/api/attachments/inline)`", "```md", "![예시](/api/attachments/fenced)", "```",
    "", '<img src="/api/attachments/raw">', "단순 텍스트 /api/attachments/plain",
  ].join("\n");
  expect(used(content)).toEqual(new Set(["pdf", "png", "txt"]));
});

it("이 위키의 절대·상대 주소를 해석하고 다른 호스트와 첨부 경로 밖의 주소는 무시한다", () => {
  const content = [
    "<https://wiki.example/api/attachments/absolute>",
    "[상대](../../api/attachments/relative)",
    "[인코딩](/api/attachments/%61lpha/)",
    "[외부](https://other.example/api/attachments/foreign)",
    "[외부](//other.example/api/attachments/also-foreign)",
    "[다른 주소](/api/attachments/one/subpath)",
    "[쿼리](/else?q=/api/attachments/unused)", "[깨진 주소](/api/attachments/%ZZ)",
  ].join("\n");
  expect(used(content)).toEqual(new Set(["absolute", "relative", "alpha"]));
});

it("위키의 주소가 바뀌면 상대 주소로 적은 파일만 이 위키의 것으로 남는다", () => {
  const content = "![그림](/api/attachments/png) [받기](https://wiki.example/api/attachments/pdf) [받기](/api/attachments/png)";
  expect(linkFields(content).attachmentRefs).toEqual(["https://wiki.example/pdf", "/png"]);
  expect(used(content)).toEqual(new Set(["pdf", "png"]));
  expect(used(content, "https://new.example")).toEqual(new Set(["png"]));
});

it("DB에 넣을 수 없는 글자가 든 주소는 적지 않는다", () => {
  expect(linkFields("[a](/api/attachments/%00) [b](/api/attachments/a%00b)").attachmentRefs).toEqual([]);
});
