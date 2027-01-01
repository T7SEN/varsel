// The license texts of everything inside Varsel, ready to read.

export interface License {
  /** The packages it's for, with where they come from. */
  packages: { name: string; address: string }[];
  paragraphs: string[];
}

/** A line shorter than this ended there on purpose. */
const FULL_LINE = 50;

/** The files have lines of a fixed length. Here they get as long as there's room. */
export function flow(paragraph: string): string {
  // Some draw a line between their parts.
  const drawn = /^[-=*_#\s]*$/;
  const lines = paragraph
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !drawn.test(line));
  return lines.reduce((text, line, place) => {
    const before = lines[place - 1];
    if (before === undefined) return line;
    return `${text}${before.length > FULL_LINE ? " " : "\n"}${line}`;
  }, "");
}

export function readLicenses(file: string): { intro: string; licenses: License[] } {
  const [intro = "", ...parts] = file.replaceAll("\r\n", "\n").split(/\n-{80}\n/);
  const licenses = parts.map((part) => {
    const [names = "", ...paragraphs] = part.trim().split(/\n\s*\n/);
    return {
      packages: names.split("\n").map((line) => {
        const [name = "", address = ""] = line.split(", https://");
        return { name, address };
      }),
      paragraphs: paragraphs.map(flow).filter(Boolean),
    };
  });
  return { intro: intro.trim().split("\n")[0] ?? "", licenses };
}
