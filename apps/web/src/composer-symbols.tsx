/** The small symbols of the composer. Each one uses the text colour of its control. */

const symbol = { viewBox: "0 0 16 16", "aria-hidden": true, focusable: false } as const;

export const SendSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M8 12.5V3.5M4 7.5l4-4 4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
    strokeLinejoin="round" />
</svg>;

export const PauseSymbol = () => <svg {...symbol} width="14" height="14">
  <rect x="4" y="3" width="2.6" height="10" rx="0.8" fill="currentColor" />
  <rect x="9.4" y="3" width="2.6" height="10" rx="0.8" fill="currentColor" />
</svg>;

export const SkillSymbol = () => <svg {...symbol} width="12" height="12">
  <path d="M8 1.5l1.5 5 5 1.5-5 1.5-1.5 5-1.5-5-5-1.5 5-1.5z" fill="currentColor" />
</svg>;

export const RemoveSymbol = () => <svg {...symbol} width="10" height="10">
  <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
</svg>;

export const CheckSymbol = () => <svg {...symbol} width="12" height="12">
  <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"
    strokeLinejoin="round" />
</svg>;
