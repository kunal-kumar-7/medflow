import { cn } from "@/lib/utils";

/** The MedFlow logo mark: a heartbeat line that spells "M". Same file as the favicon. */
export function BrandMark({ className }: { className?: string }) {
  return <img src="/icon.svg" alt="MedFlow" draggable={false} className={cn("w-8 h-8 select-none", className)} />;
}
