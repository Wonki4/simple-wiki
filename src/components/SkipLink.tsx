"use client";

/** 키보드로 쓸 때 머리글과 스페이스 목록을 건너뛰는 링크. 평소에는 숨고 첫 Tab에서 보인다. */
export function SkipLink() {
  function skip(event: React.MouseEvent) {
    const main = document.querySelector("main");
    if (!main) return;
    // 주소에 #가 남으면 문서 링크를 복사할 때 따라가므로 초점만 옮긴다.
    event.preventDefault();
    main.tabIndex = -1;
    main.focus({ preventScroll: true });
    main.addEventListener("blur", () => main.removeAttribute("tabindex"), { once: true });
    window.scrollTo(0, 0);
  }
  return <a href="#main" className="skip-link" onClick={skip}>본문으로 건너뛰기</a>;
}
