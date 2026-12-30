"use client";

import type { ComponentProps } from "react";
import { SubmitButton } from "./SubmitButton";

export function ConfirmSubmitButton({ message, ...props }: Omit<ComponentProps<"button">, "onClick"> & { message: string }) {
  return (
    <SubmitButton
      {...props}
      onClick={(e) => {
        if (!confirm(message)) e.preventDefault();
      }}
    />
  );
}
