import { Fragment } from "react";
import { NavigationLink as Link } from "@/components/NavigationLink";
import type { getWikiTopic } from "@/lib/llm-wiki";
import { TopicNoteLink } from "./TopicNoteLink";
import styles from "../topics.module.css";

type Topic = NonNullable<Awaited<ReturnType<typeof getWikiTopic>>>;
type Passage = { label?: string; text: string; refs: string[] };
type Section = { heading: string | null; paragraphs: Passage[][] };

const categories = [
  ["current", "현재 기준"],
  ["example", "적용 사례"],
  ["discussion", "논의 중"],
] as const;

function sectionsFromItems(items: Topic["items"]): Section[] {
  return categories.flatMap(([kind, heading]) => {
    const paragraphs: Passage[][] = [];
    for (const item of items.filter(item => item.kind === kind)) {
      const last = paragraphs.at(-1);
      const passage = { text: item.text, refs: [item.key] };
      if (last && last.length < 3) last.push(passage);
      else paragraphs.push([passage]);
    }
    return paragraphs.length ? [{ heading, paragraphs }] : [];
  });
}

export function TopicArticle({ topic, spaceHome }: { topic: Topic; spaceHome: string }) {
  // A changed topic keeps showing its earlier draft, behind the claims that draft has not covered yet.
  const earlier = topic.article ? null : topic.staleArticle;
  const written = topic.article ?? earlier;
  const sections: Section[] = written?.sections.map(section => ({
    heading: section.heading,
    paragraphs: section.paragraphs.map(paragraph => [paragraph]),
  })) ?? sectionsFromItems(topic.items);
  const changes: Passage[] = !earlier ? [] : categories.flatMap(([kind, label]) => topic.items
    .filter(item => item.kind === kind && earlier.changedKeys.includes(item.key))
    .map(item => ({ label, text: item.text, refs: [item.key] })));

  const itemsByKey = new Map(topic.items.map(item => [item.key, item]));
  const keys = new Set([...changes, ...sections.flatMap(section => section.paragraphs.flat())].flatMap(part => part.refs));
  const notes = Array.from(keys, key => itemsByKey.get(key)!);
  const numbers = new Map(notes.map((note, i) => [note.key, i + 1]));

  const paragraph = (parts: Passage[], key: number) => (
    <p key={key}>{parts.map(({ label, text, refs }, i) => (
      <Fragment key={i}>
        {i > 0 && " "}{label && <span className={styles.kind}>{label}</span>}<span>{text}</span>
        <sup className={styles.markers}>{refs.map(ref => (
          <TopicNoteLink key={ref} number={numbers.get(ref)!} noteId={`source-${ref}`} />
        ))}</sup>
      </Fragment>
    ))}</p>
  );
  const body = sections.map(({ heading, paragraphs }, index) => (
    <section key={index} aria-labelledby={heading ? `article-section-${index}` : undefined}
      className={heading ? styles.section : styles.introduction}>
      {heading && <h2 id={`article-section-${index}`}>{heading}</h2>}
      {paragraphs.map(paragraph)}
    </section>
  ));

  return (
    <article className={styles.reader} aria-label={topic.title}>
      {earlier ? (
        <>
          <p className={styles.pending} role="note">근거 항목이 바뀌어 글을 다시 정리하고 있습니다. 바뀐 내용을 먼저 확인하세요.</p>
          {changes.length > 0 && (
            <section className={styles.section} aria-labelledby="article-changes">
              <h2 id="article-changes">바뀐 내용</h2>
              {changes.map((change, index) => paragraph([change], index))}
            </section>
          )}
          <section className={styles.earlier} aria-labelledby="article-earlier">
            <h2 id="article-earlier">이전 글</h2>
            {body}
          </section>
        </>
      ) : body}
      <details className={styles.sources}>
        <summary>근거 원문 <span>{notes.length}건</span></summary>
        <ol>
          {notes.map(({ key, source }) => (
            <li id={`source-${key}`} key={key} tabIndex={-1}>
              <Link href={`${spaceHome}/${encodeURIComponent(source.slug)}/history/${source.version}?pageId=${encodeURIComponent(source.pageId)}`}
                prefetch={false}>{source.title} v{source.version}</Link>
              <blockquote>{source.evidence}</blockquote>
            </li>
          ))}
        </ol>
      </details>
    </article>
  );
}
