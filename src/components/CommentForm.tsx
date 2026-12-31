"use client";

import { useActionState } from "react";
import { addComment } from "@/actions/comments";
import { SubmitButton } from "./SubmitButton";

export function CommentForm({ spaceKey, slug }: { spaceKey: string; slug: string }) {
  // React가 액션이 끝난 폼을 기본값으로 되돌리므로, 실패하면 쓴 댓글을 기본값으로 준다.
  const [{ error, body }, action] = useActionState(async (_previous: { error?: string; body?: string }, formData: FormData) => {
    const body = String(formData.get("body") ?? "");
    try {
      const failed = await addComment(spaceKey, slug, formData);
      return failed ? { error: failed.error, body } : {};
    } catch {
      return { error: "댓글을 등록하지 못했습니다. 잠시 후 다시 시도하세요.", body };
    }
  }, {});

  return (
    <form action={action} className="comment-form">
      <textarea
        name="body"
        required
        rows={3}
        maxLength={5000}
        placeholder="댓글을 남겨보세요"
        defaultValue={body}
        className="input comment-form__input"
      />
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <div className="comment-form__actions">
        <SubmitButton className="btn btn-primary btn-sm">댓글 작성</SubmitButton>
      </div>
    </form>
  );
}
