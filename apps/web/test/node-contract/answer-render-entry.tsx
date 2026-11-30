import { renderToStaticMarkup } from "react-dom/server";
import { AnswerText } from "../../src/answer-text.tsx";

/** The markup of the answer `text`. The build test bundles this entry with the production configuration of Vite. */
export const render = (text: string) => renderToStaticMarkup(<AnswerText text={text} className="answer" />);
