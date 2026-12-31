import { createContext, useContext, type ReactNode } from "react";
import type { AppInfo } from "@af/admin-api";
import { useApi } from "@/lib/api";

/** Until the server has said it. */
const USUAL: AppInfo = {
  database: { name: "", host: "" },
  schemas: {
    index: "codebase_index",
    reviews: "auto_review",
    chats: "public",
    evaluator: "chat_evaluator",
  },
  gitlabUrl: "https://gitlab.com",
  // So that it offers nothing that a deployment does not have.
  deployed: true,
  startsRuns: false,
  evaluator: false,
};
const Context = createContext(USUAL);

/** Where the data is, and the address of GitLab. Neither changes while the app runs. */
export function AppInfoProvider({ children }: { children: ReactNode }) {
  const { data = USUAL } = useApi<AppInfo>("/app");
  return <Context.Provider value={data}>{children}</Context.Provider>;
}

export const useApp = () => useContext(Context);
