import { createRoot } from "react-dom/client";
import App from "./App";
import PanelWindow from "./components/PanelWindow";
import { panelWindowKind } from "./window-role";
import { forgetRetired, pruneStaleState, settlePanelDefaults } from "./storage";
import { settleStripeWords } from "./stripe-words";
import { installInputModality } from "./input-modality";
import { applyDocumentLanguage } from "./i18n";
import { startLanguageReport } from "./report-language";
import { installDesktopChrome } from "./desktop-chrome";
import { startListMarksSync } from "./list-marks-sync";
import { startIdleMotion } from "./idle-motion";
import "reactflow/dist/style.css";
import "./styles.css";

// The panel flags a first run used to open, and words or icons on the stripes,
// both settled before App reads them and before the prune below stamps the
// schema key that tells an earlier load apart.
try { settlePanelDefaults(window.localStorage); } catch { /* private mode */ }
settleStripeWords();

// Before anything reads it: App restores the layout and viewport inside useState
// initialisers, so state written by an incompatible version has to be gone by
// the time the component exists.
try { pruneStaleState(window.localStorage); } catch { /* private mode */ }
// Places the Board's panels no longer have, gone before a panel reads one.
try { forgetRetired(window.localStorage); } catch { /* private mode */ }

// <html lang> and <html dir> follow the chosen (or detected) language from the first frame.
applyDocumentLanguage();
// The server keeps the language for the usage reports; best effort, silent.
startLanguageReport();

const root = createRoot(document.getElementById("root")!);
if (window.ccdeckWindow) installDesktopChrome(window.ccdeckWindow);
installInputModality();
// A panel in a window of its own (`/#panel=<kind>`) is that panel alone.
const panel = panelWindowKind();
root.render(panel ? <PanelWindow kind={panel} /> : <App />);
// Endless motion holds still while nobody is looking at this window (idle-motion.ts).
startIdleMotion();
// The pins, hides and seen marks, mirrored with the deck (list-marks-sync.ts).
if (!panel) startListMarksSync();
