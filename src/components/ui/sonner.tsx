"use client"

import { useTheme } from "next-themes"
import { Toaster as Sonner } from "sonner"

type ToasterProps = React.ComponentProps<typeof Sonner>

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:rounded-xl group-[.toaster]:bg-bg-primary_alt group-[.toaster]:text-text-primary group-[.toaster]:border-border-primary group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-text-tertiary",
          actionButton:
            "group-[.toast]:bg-brand-solid group-[.toast]:text-white",
          cancelButton:
            "group-[.toast]:bg-bg-secondary group-[.toast]:text-text-secondary",
          closeButton:
            "group-[.toast]:bg-white group-[.toast]:border-stone-200 group-[.toast]:text-stone-500 dark:group-[.toast]:bg-stone-900 dark:group-[.toast]:border-stone-700 dark:group-[.toast]:text-stone-300 dark:hover:group-[.toast]:text-stone-100",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
