/**
 * Text that a model wrote after it had read other people's code. Only its marks for code are
 * followed: links, pictures and all else stay the plain text that they are.
 */
export const Prose = ({ children }: { children: string }) => (
  <>
    {children.split(/`([^`\n]+)`/).map((part, index) =>
      index % 2 ? (
        <code key={index} className="bg-muted px-1 font-mono text-[0.8125rem]">
          {part}
        </code>
      ) : (
        part.replaceAll("**", "")
      ),
    )}
  </>
);
