import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

// SHIELD: Untitled UI "pill" badge design (see components/base/badges). Variant
// names stay the same: default = brand, secondary = gray, destructive = error,
// outline = Untitled "modern" (white with a border).
const badgeVariants = cva(
  "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-colors focus:outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
  {
    variants: {
      variant: {
        default:
          "border-utility-brand-200 bg-utility-brand-50 text-utility-brand-700",
        secondary:
          "border-utility-neutral-200 bg-utility-neutral-50 text-utility-neutral-700",
        destructive:
          "border-utility-red-200 bg-utility-red-50 text-utility-red-700",
        outline: "border-border-primary bg-bg-primary text-text-secondary shadow-xs",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  )
}

export { Badge, badgeVariants }
