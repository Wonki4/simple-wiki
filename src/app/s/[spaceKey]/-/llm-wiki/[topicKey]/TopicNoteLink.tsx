"use client";

export function TopicNoteLink({ number, noteId }: { number: number; noteId: string }) {
  return (
    <a href={`#${noteId}`} aria-label={`근거 ${number} 보기`} onClick={() => {
      const disclosure = document.getElementById(noteId)?.closest("details");
      if (disclosure) disclosure.open = true;
    }}>{number}</a>
  );
}
