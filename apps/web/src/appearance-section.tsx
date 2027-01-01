import { AppearanceRows } from "./appearance-rows.tsx";

/** The section 外观 of the settings card: the look, the font, and the text size of this browser. */
export function AppearanceSection() {
  return (
    <section className="settings-section" aria-labelledby="appearance-heading">
      <h2 id="appearance-heading">外观</h2>
      <div className="settings-row">
        <div><p className="settings-hint">用于这个浏览器里的所有作品。</p></div>
        <AppearanceRows />
      </div>
    </section>
  );
}
