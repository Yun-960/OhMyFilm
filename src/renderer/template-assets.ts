/** Origin and prefix of the `template-examples/` directory in the asset bucket. */
export const TEMPLATE_EXAMPLES_URL =
  "https://assets.ohmygame.ai/template-examples";

/** URL of a template example image, by its path under `template-examples/`, such as `pixel/classic/idle.webp`. */
export function templateExampleUrl(path: string): string {
  return `${TEMPLATE_EXAMPLES_URL}/${path}`;
}
