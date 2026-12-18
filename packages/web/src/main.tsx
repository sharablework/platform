/**
 * Two bundles from one page (§7.7, §7.9.8): a shared app (`/w/<ws>/a/<app>`) loads only the App Runtime and the UI
 * kit; everything else (sign-in, the workspace, the Studio, previews) loads the Studio's bundle with Mantine.
 */
const path = window.location.pathname;
const sharedApp = /^\/w\/[^/]+\/a\/[^/]+(\/|$)/.test(path) && !/\/confirm\//.test(path);

if (sharedApp) void import('./app-entry.tsx');
else void import('./studio-entry.tsx');
