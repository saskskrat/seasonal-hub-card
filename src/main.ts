import { SeasonalHubAppCard } from "./appcard";
import { SeasonalHubCard } from "./card";
import { SeasonalHubCardEditor } from "./editor";

if (!customElements.get("seasonal-hub-card")) customElements.define("seasonal-hub-card", SeasonalHubCard);
if (!customElements.get("seasonal-hub-card-editor")) customElements.define("seasonal-hub-card-editor", SeasonalHubCardEditor);
if (!customElements.get("seasonal-hub-app-card")) customElements.define("seasonal-hub-app-card", SeasonalHubAppCard);

interface CustomCardEntry {
  type: string;
  name: string;
  description: string;
  preview: boolean;
}
const w = window as unknown as { customCards?: CustomCardEntry[] };
w.customCards = w.customCards ?? [];
if (!w.customCards.some((c) => c.type === "seasonal-hub-card")) {
  w.customCards.push({
    type: "seasonal-hub-card",
    name: "Seasonal Hub Card",
    description: "One-tap seasonal lights, music and overlay easter eggs for Home Assistant.",
    preview: false,
  });
}
if (!w.customCards.some((c) => c.type === "seasonal-hub-app-card")) {
  w.customCards.push({
    type: "seasonal-hub-app-card",
    name: "Seasonal Hub (app)",
    description: "Holiday controls for the Seasonal Hub app. Add one launcher card, or one card per holiday that appears only in season.",
    preview: false,
  });
}
