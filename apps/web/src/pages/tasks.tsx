import { Page } from "@/components/layout/page";
import { TaskComposer } from "@/components/task-composer";

export function TasksPage() {
  return (
    <Page reveal={false} className="min-h-full content-center pb-[20svh]">
      <div className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-5">
        <h1 className="text-center text-lg font-medium tracking-tight text-balance">
          What should we work on?
        </h1>
        <TaskComposer />
      </div>
    </Page>
  );
}
