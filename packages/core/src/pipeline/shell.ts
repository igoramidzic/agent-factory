/** Quote one argument for a POSIX shell. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function tail(text: string, max: number): string {
  return text.length <= max ? text : `[...]\n${text.slice(-max)}`;
}
