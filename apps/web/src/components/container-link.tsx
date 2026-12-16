import { ChevronRightIcon, ContainerIcon } from "lucide-react";
import { Link } from "react-router";
import { cn } from "@/lib/utils";

export function ContainerLink({
  id,
  status,
  local = false,
}: {
  id: string;
  status: string;
  local?: boolean;
}) {
  return (
    <Link
      to={`/containers/${local ? "local/" : ""}${encodeURIComponent(id)}`}
      title={id}
      className="group inline-flex items-center gap-1.5 text-xs font-medium capitalize hover:underline after:absolute after:inset-0"
    >
      <ContainerIcon
        className={cn(
          "hidden size-4 sm:block",
          status === "running" ? "text-positive" : "text-muted-foreground",
        )}
      />
      {status}
      <span className="sr-only">container {id}</span>
      <ChevronRightIcon className="size-3.5 text-muted-foreground group-hover:text-foreground" />
    </Link>
  );
}
