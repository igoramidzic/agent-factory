/** Names in one line, for the middle of a sentence. */
export function joinNames(names: readonly string[]) {
  return names.join(", ");
}

/** Letters to show in place of a picture. More than two cannot be read at the size of a row. */
export function initialsOf(name: string) {
  const letters = name
    .split(" ")
    .filter((part) => part)
    .map((part) => part[0]);
  return letters.slice(0, 2).join("").toUpperCase();
}
