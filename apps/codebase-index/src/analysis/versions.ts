/** Versions, as build files of every kind give them. */

import { packageName } from "@af/codebase-index";
import { type Finds, type SourceFile } from "./finds";

export const version = (text: string | undefined) => {
  const plain = text?.trim() ?? "";
  return plain && plain.length <= 40 && !/[\s\0{}$]/.test(plain) ? plain : "";
};

/** The version of the language, so that "who is still on Java 8" has an answer. */
export function runtime(
  finds: Finds,
  file: SourceFile,
  line: number,
  name: string,
  given?: string,
) {
  // Java counted 1.7, 1.8, 9.
  const plain = name === "java" ? given?.replace(/^1[._](?=\d)/, "") : given;
  if (version(plain)) finds.uses(packageName("runtime", name), file, line, version(plain));
}

/** Gathers what the build files of a repository call their versions, for the files that use them. */
export function createValues() {
  const values = new Map<string, Set<string>>();
  // Gradle calls the entry `spring-boot` of a catalog `spring.boot`.
  const keyOf = (name: string) => name.replace(/[-_.]/g, "").toLowerCase();
  const only = (key: string) => {
    const found = values.get(key);
    return found?.size === 1 ? [...found][0] : undefined;
  };
  /** What this one file says. */
  const own = (path: string, name: string) => only(path + "#" + keyOf(name));
  return {
    add(path: string, name: string, value: string) {
      for (const key of [keyOf(name), path + "#" + keyOf(name)])
        values.set(key, (values.get(key) ?? new Set()).add(value));
    },
    own,
    /** What the name stands for in this file, or else in all of them if they agree. */
    of: (path: string, name: string) =>
      values.has(path + "#" + keyOf(name)) ? own(path, name) : only(keyOf(name)),
  };
}
