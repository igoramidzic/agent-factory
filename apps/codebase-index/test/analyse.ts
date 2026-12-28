import { createAnalysis } from "../src/analysis/repository";

/** What the analysis finds in these files. */
export function analyse(files: Record<string, string>, slug = "acme/shop") {
  const analysis = createAnalysis(slug);
  for (const [path, text] of Object.entries(files)) analysis.add(path, text);
  const { links, files: read, facts } = analysis.finish();
  const order = Object.keys(files);
  /** Such as `provides endpoint /limits/check [POST] at src/A.java:12`, in the order of the files. */
  const found = links
    // Without a place it is only what the repository is called.
    .flatMap(({ places: [place], ...link }) => (place ? [{ ...link, ...place }] : []))
    .sort((a, b) => order.indexOf(a.path) - order.indexOf(b.path) || a.line - b.line)
    .map(({ role, kind, name, detail, path, line }) =>
      [`${role} ${kind} ${name}`, detail && `[${detail}]`, `at ${path}:${line}`]
        .filter(Boolean)
        .join(" "),
    );
  return {
    links,
    found,
    facts,
    words: read.flatMap((file) => file.words),
    files: new Map(read.map((file) => [file.path, file])),
  };
}

/** The same for one file, without where it was found. */
export const findings = (path: string, text: string) =>
  analyse({ [path]: text }).found.map((line) => line.replace(/ at \S+$/, ""));
