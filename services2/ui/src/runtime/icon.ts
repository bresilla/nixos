import { currentAccent } from "./accent";

export interface IconOptions {
  append?: boolean;
  blob?: boolean;
}

let iconURL: string | null = null;
let lastSvg: string | null = null;
let lastOptions: IconOptions = {};
let subscribed = false;

function tintUrl(svg: string, blob: boolean): string {
  const colour = currentAccent();
  const tinted = svg
    .replace(/<style>[\s\S]*?<\/style>/, "")
    .replaceAll("currentColor", colour)
    .replaceAll("#1a1a1a", colour);
  return blob
    ? URL.createObjectURL(new Blob([tinted], { type: "image/svg+xml" }))
    : "data:image/svg+xml," + encodeURIComponent(tinted);
}

export function icon(svg: string, options: IconOptions = {}): string {
  const { append = false, blob = false } = options;
  lastSvg = svg;
  lastOptions = { append: false, blob };

  const url = tintUrl(svg, blob);
  const links: HTMLLinkElement[] = append
    ? [document.createElement("link")]
    : Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'));

  for (const link of links) {
    if (append) {
      link.rel = "icon";
      link.type = "image/svg+xml";
      document.head.append(link);
    }
    link.href = url;
  }

  if (iconURL) URL.revokeObjectURL(iconURL);
  iconURL = blob ? url : null;

  if (!subscribed) {
    subscribed = true;
    document.addEventListener("bresilla:accent", () => {
      if (lastSvg) icon(lastSvg, lastOptions);
    });
  }

  return url;
}
