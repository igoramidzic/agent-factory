import { Page } from "@/components/layout/page";
import { Snow } from "@/components/snow";
import { TaskComposer } from "@/components/task-composer";

export function TasksPage() {
  return (
    <>
      <Snow />
      {/* Positioned, so the snow stays behind it. */}
      <Page reveal={false} className="relative min-h-full content-center pb-[20svh]">
        <div className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-5">
          <h1 className="text-center text-lg font-medium tracking-tight text-balance">
            What should we work on?
          </h1>
          <TaskComposer />
        </div>
      </Page>
    </>
  );
}
