import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

// SHIELD: Untitled UI button design (see components/base/buttons/button.tsx).
// Variant and size names stay the same: default = Untitled "primary" (brand),
// outline = "secondary", secondary = gray fill, ghost = "tertiary",
// destructive = "primary-destructive", link = "link-color". Heights stay put
// so no screen's layout moves.
const buttonVariants = cva(
  "relative inline-flex items-center justify-center whitespace-nowrap rounded-lg text-sm font-semibold transition duration-100 ease-linear focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
  {
    variants: {
      variant: {
        default:
          "bg-brand-solid text-white shadow-xs-skeuomorphic hover:bg-brand-solid_hover before:pointer-events-none before:absolute before:inset-px before:rounded-[7px] before:border before:border-white/12 before:mask-b-from-0%",
        destructive:
          "bg-error-solid text-white shadow-xs-skeuomorphic hover:bg-error-solid_hover focus-visible:outline-error before:pointer-events-none before:absolute before:inset-px before:rounded-[7px] before:border before:border-white/12 before:mask-b-from-0%",
        outline:
          "border border-border-primary bg-bg-primary text-text-secondary shadow-xs hover:bg-bg-primary_hover hover:text-text-secondary_hover",
        secondary:
          "bg-bg-secondary text-text-secondary hover:bg-bg-secondary_hover hover:text-text-secondary_hover",
        ghost: "text-text-tertiary hover:bg-bg-primary_hover hover:text-text-tertiary_hover",
        link: "text-fg-brand-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-10 px-3.5 py-2.5",
        sm: "h-9 px-3 py-2",
        xs: "h-6 rounded-md px-2 text-xs before:rounded-[5px]",
        lg: "h-11 px-4 py-2.5 text-base",
        icon: "h-10 w-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
