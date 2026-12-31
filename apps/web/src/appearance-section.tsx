import { LookDots } from "./look-dots.tsx";

/** The section 外观 of the settings card: the look of the page in this browser. */
export function AppearanceSection() {
  return (
    <section className="settings-section" aria-labelledby="appearance-heading">
      <h2 id="appearance-heading">外观</h2>
      <div className="settings-row">
        <div>
          <h3 id="colours-heading">颜色</h3>
          <p className="settings-hint">用于这个浏览器里的所有作品。</p>
        </div>
        <LookDots aria-labelledby="colours-heading" />
      </div>
    </section>
  );
}
