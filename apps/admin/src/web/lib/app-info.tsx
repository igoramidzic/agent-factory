import { createContext, useContext, type ReactNode } from "react";
import type { AppInfo } from "../../server/app";
import { useApi } from "@/lib/api";

/** Until the server has said it. */
const USUAL: AppInfo = {
  database: { name: "", host: "" },
  schemas: { index: "codebase_index", reviews: "auto_review", chats: "public" },
  gitlabUrl: "https://gitlab.com",
  onDev: false,
};
const Context = createContext(USUAL);

/** Where the data is, and the address of GitLab. Neither changes while the app runs. */
export function AppInfoProvider({ children }: { children: ReactNode }) {
  const { data = USUAL } = useApi<AppInfo>("/app");
  return <Context.Provider value={data}>{children}</Context.Provider>;
}

export const useApp = () => useContext(Context);
