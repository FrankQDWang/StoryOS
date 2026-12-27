/** The page of `openSecondTab`: it runs in its frame. */
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { PROJECT } from "./scenario.ts";

const { fetchImpl } = window as Window & { fetchImpl?: typeof fetch };
document.body.innerHTML = '<main id="app"></main>';
const loaded = await loadStoryOSWebState({ documentImpl: document, locationImpl: { origin: parent.location.origin, pathname: `/projects/${PROJECT}` },
  fetchImpl: fetchImpl!, indexedDBImpl: indexedDB, cryptoImpl: crypto });
mountStage1View(loaded.root, loaded);
