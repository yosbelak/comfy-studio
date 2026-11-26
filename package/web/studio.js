import { app } from "../../scripts/app.js";

// Adds "Extensions > Open Comfy Studio" to the ComfyUI menu.
app.registerExtension({
  name: "ComfyStudio.Launcher",
  commands: [
    {
      id: "ComfyStudio.Open",
      label: "Open Comfy Studio",
      icon: "pi pi-palette",
      function: () => window.open(new URL("studio/", document.baseURI).href, "_blank"),
    },
  ],
  menuCommands: [{ path: ["Extensions"], commands: ["ComfyStudio.Open"] }],
});
