import { Page } from "@/components/layout/page";
import { TaskComposer } from "@/components/task-composer";

export function TasksPage() {
  return (
    // Positioned, so the shell's snow stays behind it, and clear of the buttons at the top.
    <Page reveal={false} className="relative min-h-full content-center pt-12 pb-[20svh]">
      <div className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-6">
        <h1 className="text-center text-2xl font-medium sm:text-3xl tracking-tight text-balance">
          What should we work on?
        </h1>
        <TaskComposer />
      </div>
    </Page>
  );
}
