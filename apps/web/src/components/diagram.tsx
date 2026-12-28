import {
  onLink,
  parseDiagram,
  type Diagram as DiagramData,
  type DiagramStep,
} from "@af/core/api-contract";
import {
  ChevronDownIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  XIcon,
} from "lucide-react";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { DiagramCanvas, KINDS, type Focus } from "@/components/diagram-canvas";
import { OpenSource } from "@/components/source-preview";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { track } from "@/lib/analytics";
import { drawnStep, foldable, foldDiagram, type DrawnDiagram } from "@/lib/diagram-fold";
import type { Source } from "@/lib/sources";
import { cn } from "@/lib/utils";

/** A diagram the agent wrote. One that cannot be read says why and shows its text. */
export default function Diagram({
  title,
  content,
  sources,
  fallback,
}: {
  title: string;
  content: string;
  /** What the files it names open. The others are only named. */
  sources?: ReadonlyMap<string, Source> | undefined;
  fallback?: ReactNode;
}): ReactNode {
  const read = useMemo(() => parseDiagram(content), [content]);
  if ("problems" in read)
    return (
      <div className="flex h-full flex-col">
        <Alert className="m-3 w-auto">
          <AlertDescription>This diagram cannot be drawn. {read.problems[0]}.</AlertDescription>
        </Alert>
        <div className="min-h-0 flex-1">{fallback}</div>
      </div>
    );
  // Another version starts over.
  return <Player key={content} title={title} diagram={read.diagram} sources={sources} />;
}

/** The link a step runs along: the one in its direction, or else the one it answers on. */
type Ends = Pick<DiagramStep, "from" | "to">;
function linkOf({ links }: DrawnDiagram, step: Ends) {
  const ahead = links.findIndex(({ from, to }) => from === step.from && to === step.to);
  return ahead >= 0
    ? { line: ahead, back: false }
    : { line: links.findIndex((link) => onLink(step, link)), back: true };
}
function stepFocus(diagram: DrawnDiagram, steps: readonly Ends[], step: Ends): Focus {
  const { from, to } = step;
  return {
    on: new Set([from, ...(to ? [to] : [])]),
    parts: new Set(steps.flatMap((other) => [other.from, ...(other.to ? [other.to] : [])])),
    lines: new Set(steps.flatMap((other) => (other.to ? [linkOf(diagram, other).line] : []))),
    ...(to && { travel: linkOf(diagram, step) }),
  };
}
function partFocus({ links }: DrawnDiagram, id: string): Focus {
  const own = links.flatMap(({ from, to }, line) =>
    from === id || to === id ? [{ from, to, line }] : [],
  );
  return {
    on: new Set([id]),
    parts: new Set([id, ...own.flatMap(({ from, to }) => [from, to])]),
    lines: new Set(own.map(({ line }) => line)),
  };
}

const NO_STEPS: readonly DiagramStep[] = [];
/** Long enough to follow the movement and read the sentence once. */
const readingMs = ({ say, sends = "" }: DiagramStep) =>
  Math.min(8000, Math.max(2800, 1200 + (say.length + sends.length) * 45));

const used = (action: "play" | "fold" | "unfold" | "open_code") =>
  track("Diagram Used", { action });

/** With more parts than this, a diagram starts with its groups folded, to be opened one by one. */
const MANY = 20;
const NONE: ReadonlySet<string> = new Set();

function Player({
  title,
  diagram,
  sources,
}: {
  title: string;
  diagram: DiagramData;
  sources: ReadonlyMap<string, Source> | undefined;
}) {
  const { flows } = diagram;
  const groups = useMemo(() => new Set(foldable(diagram).map(({ id }) => id)), [diagram]);
  const [folded, setFolded] = useState(
    diagram.parts.length > MANY && groups.size > 1 ? groups : NONE,
  );
  const [opened, setOpened] = useState<string>();
  const drawn = useMemo(() => foldDiagram(diagram, folded), [diagram, folded]);
  const [flow, setFlow] = useState(0);
  /** Without a step, the whole diagram is shown. */
  const [at, setAt] = useState<number>();
  const [playing, setPlaying] = useState(false);
  const [selected, setSelected] = useState<string>();
  const steps = flows[flow]?.steps ?? NO_STEPS;
  const step = at === undefined ? undefined : steps[at];
  const last = steps.length - 1;

  const show = useCallback((next: number | undefined) => {
    setSelected(undefined);
    setOpened(undefined);
    setAt(next);
  }, []);
  const go = (next: number | undefined) => {
    setPlaying(false);
    show(next);
  };
  const forward = () => go(at === undefined ? 0 : Math.min(at + 1, last));
  const back = () => go(at === undefined || at === 0 ? undefined : at - 1);
  const play = () => {
    if (playing) return setPlaying(false);
    used("play");
    setPlaying(true);
    show(at === undefined || at === last ? 0 : at);
  };
  useEffect(() => {
    if (!playing || !step) return;
    const timer = setTimeout(
      () => (at! < last ? show(at! + 1) : setPlaying(false)),
      readingMs(step),
    );
    return () => clearTimeout(timer);
  }, [playing, step, at, last, show]);

  const groupOf = (part: string | undefined) => diagram.parts.find(({ id }) => id === part)?.group;
  const fold = (group: string) => {
    const next = new Set(folded);
    if (!next.delete(group)) next.add(group);
    used(next.has(group) ? "fold" : "unfold");
    setFolded(next);
    setOpened(next.has(group) ? undefined : group);
    // A part that is no longer to be seen has no details to show either.
    if (next.has(group) && groupOf(selected) === group) setSelected(undefined);
  };
  const foldAll = () => {
    const unfold = folded.size === groups.size;
    used(unfold ? "unfold" : "fold");
    setFolded(unfold ? NONE : groups);
    setOpened(undefined);
    if (!unfold && groupOf(selected) !== undefined) setSelected(undefined);
  };
  const select = (id: string | undefined) => {
    setPlaying(false);
    setOpened(undefined);
    setSelected(selected === id ? undefined : id);
    // The details of a part also lead to those in folded groups.
    const group = groupOf(id);
    if (group !== undefined && folded.has(group))
      setFolded(new Set([...folded].filter((other) => other !== group)));
  };
  const focus = useMemo(
    () =>
      selected !== undefined
        ? partFocus(drawn, selected)
        : step
          ? stepFocus(
              drawn,
              steps.map((each) => drawnStep(drawn, each)),
              drawnStep(drawn, step),
            )
          : null,
    [drawn, selected, steps, step],
  );

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    // An open menu has the keys to itself, though it is drawn elsewhere on the page.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (event.key === "Escape" && selected !== undefined) setSelected(undefined);
    else if (!steps.length) return;
    else if (event.key === "ArrowRight" || event.key === "ArrowDown") forward();
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") back();
    else return;
    event.preventDefault();
  };
  return (
    <div
      role="group"
      aria-label={title}
      // Takes the arrow keys after a click anywhere in it.
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="@container/diagram h-full outline-none"
    >
      <div className="flex h-full flex-col @4xl/diagram:flex-row">
        <div className="min-h-0 min-w-0 flex-1">
          <DiagramCanvas
            {...{ title, focus, opened }}
            diagram={drawn}
            onSelect={select}
            onFold={fold}
            all={groups.size ? { folded: folded.size === groups.size, toggle: foldAll } : undefined}
          />
        </div>
        {(selected !== undefined || steps.length > 0) && (
          <div className="flex max-h-[45%] shrink-0 flex-col border-t border-input @4xl/diagram:max-h-none @4xl/diagram:w-80 @4xl/diagram:border-t-0 @4xl/diagram:border-l">
            {selected !== undefined ? (
              <PartDetails diagram={diagram} id={selected} sources={sources} onSelect={select} />
            ) : (
              <>
                <div className="flex h-10 shrink-0 items-center gap-1 border-b border-input pr-2 pl-3">
                  <FlowPicker
                    titles={flows.map((each) => each.title)}
                    flow={flow}
                    onFlow={(index) => {
                      setFlow(index);
                      go(undefined);
                    }}
                  />
                  <span className="ml-auto shrink-0 px-1 text-xs text-muted-foreground tabular-nums">
                    {at === undefined
                      ? `${steps.length} ${steps.length === 1 ? "step" : "steps"}`
                      : `${at + 1} of ${steps.length}`}
                  </span>
                  <Control label="Back" off={at === undefined} onClick={back}>
                    <SkipBackIcon />
                  </Control>
                  <Control label={playing ? "Pause" : "Play"} onClick={play}>
                    {playing ? <PauseIcon /> : <PlayIcon />}
                  </Control>
                  <Control label="Next" off={at === last} onClick={forward}>
                    <SkipForwardIcon />
                  </Control>
                </div>
                <Steps steps={steps} at={at} onStep={go} />
                {/* Said once a person moves to it. Playing would talk without a pause. */}
                <p aria-live="polite" className="sr-only">
                  {step && !playing && `Step ${at! + 1} of ${steps.length}: ${step.say}`}
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const Control = ({
  label,
  off,
  onClick,
  children,
}: {
  label: string;
  /** There is nothing further. A disabled button would keep the arrow keys while it has focus. */
  off?: boolean;
  onClick: () => void;
  children: ReactNode;
}) => (
  <Button
    type="button"
    variant="ghost"
    size="icon-sm"
    aria-label={label}
    title={label}
    aria-disabled={off || undefined}
    onClick={off ? undefined : onClick}
    className="aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
  >
    {children}
  </Button>
);

function FlowPicker({
  titles,
  flow,
  onFlow,
}: {
  titles: readonly string[];
  flow: number;
  onFlow: (index: number) => void;
}) {
  if (titles.length === 1)
    return <h2 className="min-w-0 truncate text-sm font-medium">{titles[0]}</h2>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Flow: ${titles[flow]}`}
          className="-ml-2.5 min-w-0 shrink text-sm"
        >
          <span className="truncate">{titles[flow]}</span>
          <ChevronDownIcon data-icon="inline-end" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80">
        <DropdownMenuRadioGroup
          value={String(flow)}
          onValueChange={(value) => onFlow(Number(value))}
        >
          {titles.map((title, index) => (
            <DropdownMenuRadioItem key={index} value={String(index)}>
              {title}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Steps({
  steps,
  at,
  onStep,
}: {
  steps: readonly DiagramStep[];
  at: number | undefined;
  onStep: (index: number) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    list.current
      ?.querySelector('[aria-current="step"]')
      ?.scrollIntoView({ block: "nearest", behavior: "auto" });
  }, [at]);
  return (
    <ol ref={list} aria-label="Steps" className="min-h-0 flex-1 overflow-y-auto py-1">
      {steps.map(({ say, sends }, index) => {
        const current = index === at;
        return (
          <li key={index}>
            <button
              type="button"
              aria-current={current ? "step" : undefined}
              onClick={() => onStep(index)}
              className={cn(
                "flex w-full cursor-pointer gap-3 px-3 py-1.5 text-left text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
                current && "bg-muted text-foreground",
              )}
            >
              <span aria-hidden="true" className="w-5 shrink-0 text-right tabular-nums">
                {index + 1}
              </span>
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span>{say}</span>
                {sends && (
                  <code className="font-mono text-xs wrap-anywhere opacity-80">{sends}</code>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

const LINK =
  "cursor-pointer text-left underline decoration-muted-foreground/60 underline-offset-4 outline-none hover:decoration-current focus-visible:ring-1 focus-visible:ring-ring";

/** What there is to know of one part: what it does, where its code is and what it works with. */
function PartDetails({
  diagram: { parts, groups, links },
  id,
  sources,
  onSelect,
}: {
  diagram: DiagramData;
  id: string;
  sources: ReadonlyMap<string, Source> | undefined;
  onSelect: (id: string | undefined) => void;
}) {
  const open = useContext(OpenSource);
  const part = parts.find((each) => each.id === id)!;
  const group = groups.find((each) => each.id === part.group);
  const { icon: Icon, label: kind } = KINDS[part.kind];
  const labelOf = (other: string) => parts.find((each) => each.id === other)!.label;
  const list = (title: string, others: { id: string; label?: string | undefined }[]) =>
    others.length > 0 && (
      <section>
        <h3 className="text-xs text-muted-foreground">{title}</h3>
        <ul>
          {others.map((other) => (
            <li key={other.id} className="flex min-w-0 items-baseline gap-2">
              <button
                type="button"
                onClick={() => onSelect(other.id)}
                className={cn(LINK, "min-w-0 truncate py-0.5")}
              >
                {labelOf(other.id)}
              </button>
              {other.label && (
                <span className="truncate text-xs text-muted-foreground">{other.label}</span>
              )}
            </li>
          ))}
        </ul>
      </section>
    );
  return (
    <section aria-label={part.label} className="flex min-h-0 flex-1 flex-col text-sm">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-input pr-2 pl-3">
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        <h2 className="min-w-0 truncate font-medium">{part.label}</h2>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-label="Close details"
          title="Close details"
          onClick={() => onSelect(undefined)}
        >
          <XIcon />
        </Button>
      </div>
      <div className="grid min-h-0 gap-3 overflow-y-auto p-3">
        <p className="text-xs text-muted-foreground">
          {kind}
          {group && ` in ${group.label}`}
        </p>
        {part.note && <p>{part.note}</p>}
        {list(
          "Goes to",
          links.flatMap(({ from, to, label }) => (from === id ? [{ id: to, label }] : [])),
        )}
        {list(
          "Comes from",
          links.flatMap(({ from, to, label }) => (to === id ? [{ id: from, label }] : [])),
        )}
        {part.files && part.files.length > 0 && (
          <section>
            <h3 className="text-xs text-muted-foreground">Files</h3>
            <ul>
              {part.files.map((file, index) => {
                const source = open && sources?.get(file);
                return (
                  <li key={index} className="py-0.5 font-mono text-xs wrap-anywhere">
                    {source ? (
                      <button
                        type="button"
                        title="Open the code"
                        onClick={() => {
                          used("open_code");
                          open(source);
                        }}
                        className={LINK}
                      >
                        {file}
                      </button>
                    ) : (
                      file
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </section>
  );
}
