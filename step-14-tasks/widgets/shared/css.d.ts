// Lets widget code import its CSS; Vite inlines it into the built HTML.
declare module "*.css";
// Vite's import.meta.glob, used by the local preview (widgets/preview).
interface ImportMeta {
  glob<T>(pattern: string, options: { query: string; import: string }): Record<string, () => Promise<T>>;
}
