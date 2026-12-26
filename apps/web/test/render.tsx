import { createAccountClient, createClient, type AgentFactoryClient } from "@af/client/browser";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import "./dom";
import { TooltipProvider } from "../src/components/ui/tooltip";
import { SessionContext, type Session } from "../src/lib/session";

interface PageOptions {
  path?: string;
  route?: string;
  client?: Partial<AgentFactoryClient>;
  session?: Partial<Session>;
  queryClient?: QueryClient;
}

export function renderPage(
  ui: ReactElement,
  {
    path = "/",
    route = "/",
    client,
    session,
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }),
  }: PageOptions = {},
) {
  const options = {
    baseUrl: "",
    fetch: async (url: RequestInfo | URL): Promise<Response> => {
      throw new Error(`Unexpected request to ${url instanceof Request ? url.url : url}`);
    },
  };
  const value: Session = {
    user: {
      id: "me",
      displayName: "Pat",
      email: "pat@example.com",
      isAdmin: false,
    },
    signOut: null,
    client: {
      ...createClient(options),
      // Chats read the summary first. A test that tells what changed need not say so twice.
      ...(client?.taskChanges && { taskChangesSummary: client.taskChanges }),
      ...client,
    },
    account: createAccountClient(options),
    ...session,
  };
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionContext.Provider value={value}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[route]}>
            <Routes>
              <Route path={path} element={ui} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </SessionContext.Provider>
    </QueryClientProvider>,
  );
}
