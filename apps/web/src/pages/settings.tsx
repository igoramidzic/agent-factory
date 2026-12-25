import { useTheme } from "next-themes";
import { useMatch } from "react-router";
import { EnvironmentSettings } from "@/components/environment-settings";
import { Page } from "@/components/layout/page";
import { MemorySettings } from "@/components/memory-settings";
import { Plugins } from "@/components/plugins";
import { ThemeSwatch } from "@/components/themes";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSession } from "@/lib/session";
import { THEME_LABELS, THEME_OPTIONS } from "@/lib/theme";

function General() {
  const { user } = useSession();
  const { theme, setTheme } = useTheme();
  return (
    <div className="divide-y">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-5">
        <span>Signed in as</span>
        <div className="min-w-0 text-right wrap-anywhere">
          <p className="font-medium">{user.displayName}</p>
          <p className="text-muted-foreground">{user.email}</p>
        </div>
      </div>
      <div className="flex items-center justify-between gap-3 py-5">
        <label htmlFor="settings-theme">Theme</label>
        <Select value={theme ?? "system"} onValueChange={setTheme}>
          <SelectTrigger id="settings-theme">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {THEME_OPTIONS.map((value) => (
              <SelectItem key={value} value={value}>
                <ThemeSwatch theme={value} />
                {THEME_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

/** One settings page. Its siblings are listed in the sidebar. */
export function SettingsPage() {
  const plugins = useMatch("/settings/plugins");
  const environments = useMatch("/settings/environments");
  const memory = useMatch("/settings/memory");
  const [title, Section] = plugins
    ? (["Plugins", Plugins] as const)
    : environments
      ? (["Environments", EnvironmentSettings] as const)
      : memory
        ? (["Memory", MemorySettings] as const)
        : (["General", General] as const);
  return (
    <Page className="max-w-3xl grid-cols-1 gap-5 text-sm md:py-14">
      <h1 className="border-b pb-3 text-xl font-semibold tracking-tight">{title}</h1>
      <Section />
    </Page>
  );
}
