/** Matches the file names in a dictation to the files of the chat's repositories. */
export interface SpokenFiles {
  /** Files the speaker may have named, for the model that cleans up the text. */
  near(text: string): string[];
  /** Turns each name that can only be one file into the chat box's own mention of it. */
  link(text: string): string;
}

/** How many names a cleanup request offers, and how many files that share one of them. */
const NAMES = 30;
const SAME_NAME = 4;

export const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/**
 * Roughly how a word sounds, so that a misheard name is still found: "doc" and "dock" are the
 * same, and so are "site" and "side". Too many matches do no harm. The model picks among them.
 */
function sound(word: string): string {
  const consonants = word
    .replace(/ph/g, "f")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/[cgq]/g, "k")
    .replace(/x/g, "ks")
    .replace(/z/g, "s")
    .replace(/d/g, "t")
    .replace(/b/g, "p")
    .replace(/v/g, "f");
  return (consonants[0] ?? "") + consonants.slice(1).replace(/[aeiouyhw]/g, "");
}
const joined = (text: string) => text.replace(/(.)\1+/gu, "$1");

/** How people say the punctuation in a path. */
const SPOKEN_PUNCTUATION = new Set(["dot", "slash", "dash", "hyphen", "underscore", "point"]);

export function spokenFiles(paths: string[]): SpokenFiles {
  const named = new Map<string, string[]>();
  for (const path of paths) {
    const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
    const same = named.get(name);
    if (same) same.push(path);
    else named.set(name, [path]);
  }
  const stems = [...named].map(([name, [path]]) => {
    // "composer-dock.tsx" is said as "composer dock", and "useDraft.ts" as "use draft".
    const written = path!.slice(-name.length).replace(/(?<=.)\.[^.]+$/, "");
    const words = wordsOf(written.replace(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})/gu, " "));
    return { name, stem: joined(words.map(sound).join("")).replace(/(?<=..)s$/, "") };
  });
  return {
    near(text) {
      // Without spaces, "ts config" is "tsconfig". Matches still start and end with a word.
      let said = "";
      const starts = new Set<number>();
      const ends = new Set<number>();
      for (const word of wordsOf(text)) {
        if (SPOKEN_PUNCTUATION.has(word)) continue;
        const before = said.length;
        said = joined(said + sound(word));
        // Two words can share a sound, as in "test task".
        starts.add(before).add(said.length > before ? before - 1 : before);
        ends.add(said.length);
        if (said.endsWith("s")) ends.add(said.length - 1);
      }
      const heard = (stem: string) => {
        for (let at = said.indexOf(stem); at >= 0; at = said.indexOf(stem, at + 1))
          if (starts.has(at) && ends.has(at + stem.length)) return true;
        return false;
      };
      return (
        stems
          .filter(({ stem }) => stem.length > 1 && heard(stem))
          // A long name is hardly ever said by chance.
          .sort((a, b) => b.stem.length - a.stem.length)
          .slice(0, NAMES)
          .flatMap(({ name }) => named.get(name)!.slice(0, SAME_NAME))
      );
    },
    link: (text) =>
      text.replace(
        /(?<![\p{L}\p{N}@"/\\.])(`?)([\p{L}\p{N}._[(][^\s"'`,;:!?<>]*[\p{L}\p{N}])\1(?![\p{L}\p{N}"/])/gu,
        (written, _tick, name: string) => {
          if (!name.includes(".")) return written;
          const path = name.replace(/^\.?\//, "").toLowerCase();
          const same = named.get(path.slice(path.lastIndexOf("/") + 1)) ?? [];
          const files = same.filter((file) => `/${file.toLowerCase()}`.endsWith(`/${path}`));
          return files.length === 1 ? "@" + JSON.stringify(files[0]) : written;
        },
      ),
  };
}
