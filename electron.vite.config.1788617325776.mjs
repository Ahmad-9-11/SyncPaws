// electron.vite.config.ts
import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
var electron_vite_config_default = defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        "@shared": resolve("src/shared"),
        "@main": resolve("src/main")
      }
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/main/index.ts")
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        "@shared": resolve("src/shared")
      }
    },
    build: {
      rollupOptions: {
        input: {
          "popup-preload": resolve("src/preload/popup-preload.ts"),
          "settings-preload": resolve("src/preload/settings-preload.ts"),
          "mascot-preload": resolve("src/preload/mascot-preload.ts")
        }
      }
    }
  },
  renderer: {
    root: "src/renderer",
    resolve: {
      alias: {
        "@renderer": resolve("src/renderer"),
        "@shared": resolve("src/shared")
      }
    },
    plugins: [react()],
    build: {
      rollupOptions: {
        input: {
          popup: resolve("src/renderer/popup/index.html"),
          settings: resolve("src/renderer/settings/index.html"),
          mascot: resolve("src/renderer/mascot/index.html")
        }
      }
    }
  }
});
export {
  electron_vite_config_default as default
};
