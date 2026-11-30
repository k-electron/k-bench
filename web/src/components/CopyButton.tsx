import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { IconButton } from "./IconButton";

/** How long a copy button shows its tick after copying. */
const TICK_MS = 1500;

/**
 * A button that puts `text` on the clipboard, named by `label` (such as "Copy reply"), and
 * shows a tick for a moment once it has.
 */
export function CopyButton({
  text,
  label,
  className,
}: {
  text: string;
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), TICK_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <IconButton
      label={label}
      className={cn("size-6 select-none [&_svg]:size-3.5", className)}
      onClick={() => {
        navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          // Refused (no permission, or a page that isn't secure): nothing to show.
          () => {},
        );
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </IconButton>
  );
}
