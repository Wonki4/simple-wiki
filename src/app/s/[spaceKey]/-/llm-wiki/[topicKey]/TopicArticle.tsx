import { Fragment } from "react";
import { NavigationLink as Link } from "@/components/NavigationLink";
import type { getWikiTopic } from "@/lib/llm-wiki";
import { TopicNoteLink } from "./TopicNoteLink";
import styles from "../topics.module.css";

type Topic = NonNullable<Awaited<ReturnType<typeof getWikiTopic>>>;
type Passage = { text: string; refs: string[] };

const categories = [
  ["current", "현재 기준"],
  ["example", "적용 사례"],
  ["discussion", "논의 중"],
] as const;

function sectionsFromItems(items: Topic["items"]) {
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
  const sections = topic.article?.sections.map(section => ({
    heading: section.heading,
    paragraphs: section.paragraphs.map(paragraph => [paragraph]),
  })) ?? sectionsFromItems(topic.items);

  const itemsByKey = new Map(topic.items.map(item => [item.key, item]));
  const keys = new Set(sections.flatMap(section => section.paragraphs.flatMap(p => p.flatMap(part => part.refs))));
  const notes = Array.from(keys, key => itemsByKey.get(key)!);
  const numbers = new Map(notes.map((note, i) => [note.key, i + 1]));

  return (
    <article className={styles.reader} aria-label={topic.title}>
      {sections.map(({ heading, paragraphs }, index) => (
        <section key={index} aria-labelledby={heading ? `article-section-${index}` : undefined}
          className={heading ? styles.section : styles.introduction}>
          {heading && <h2 id={`article-section-${index}`}>{heading}</h2>}
          {paragraphs.map((paragraph, p) => (
            <p key={p}>{paragraph.map(({ text, refs }, i) => (
              <Fragment key={i}>
                {i > 0 && " "}<span>{text}</span>
                <sup className={styles.markers}>{refs.map(key => (
                  <TopicNoteLink key={key} number={numbers.get(key)!} noteId={`source-${key}`} />
                ))}</sup>
              </Fragment>
            ))}</p>
          ))}
        </section>
      ))}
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
