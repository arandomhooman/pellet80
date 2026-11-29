/// <reference types="vite/client" />
/** Build info for the SETTINGS screen, injected by vite.config.ts (define): package.json version, git short hash
 *  ("nogit" without git), and the deterministic UTC commit/SOURCE_DATE_EPOCH timestamp. */
declare const __BUILD__: { version: string; hash: string; date: string };
