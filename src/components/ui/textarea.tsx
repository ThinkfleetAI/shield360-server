import * as React from "react"

import { cn } from "@/lib/utils"

export interface TextareaProps
  extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {}

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, ...props }, ref) => {
    return (
      <textarea
        className={cn(
          // SHIELD: Untitled UI textarea design (see components/base/textarea).
          "flex min-h-[80px] w-full rounded-lg px-3.5 py-2.5 text-sm border border-border-primary bg-bg-primary text-text-primary shadow-xs transition-shadow duration-100 ease-linear placeholder:text-text-placeholder focus-visible:outline-hidden focus-visible:border-border-brand focus-visible:ring-1 focus-visible:ring-brand disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-border-error aria-[invalid=true]:focus-visible:ring-error",
          className
        )}
        ref={ref}
        {...props}
      />
    )
  }
)
Textarea.displayName = "Textarea"

export { Textarea }
