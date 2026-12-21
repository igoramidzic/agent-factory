import { PackageIcon } from "lucide-react";
import { useState } from "react";
import type { ChangelogNote } from "@/changelog";
import { EnvironmentAccess } from "@/components/environment-access";
import type { DependencyAccess } from "@/lib/environments";

function Demo() {
  const [access, setAccess] = useState<DependencyAccess>("public");
  return <EnvironmentAccess value={access} onChange={setAccess} disabled={false} />;
}

export const entry: ChangelogNote = {
  sequence: 7,
  kind: "new",
  icon: PackageIcon,
  title: "Download packages before tests",
  summary:
    "New environments allow public package downloads during setup when the runner supports them.",
  points: [
    "Tests run offline after setup. Public registries can see package names and versions.",
    "To enable downloads for an existing environment, choose Public packages under Dependency access, save and start a new chat.",
  ],
  Demo,
  action: { label: "Environments", to: "/?environments=1" },
};
