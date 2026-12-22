// Mantine's styles in their own cascade layer, declared before the UI kit's, so the kit's utilities win inside an app
// (the preview) and Mantine's global resets never reach it.
import './layers.css';
import '@mantine/core/styles.layer.css';
import '@mantine/charts/styles.layer.css';
import '@mantine/dates/styles.layer.css';
import '@mantine/notifications/styles.layer.css';
import '@sharablework/ui/styles.css';
import './brand/studio.css';
import { createTheme, MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { loadFont } from '@sharablework/ui/fonts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App.tsx';
import { initAnalytics } from './analytics.ts';
import { captureAttribution } from './attribution.ts';
import { studioTheme } from './brand/mantine.ts';
import iconUrl from './brand/sharable-icon.svg?url';

// Capture `sharable_attr` cookie and fallback UTM params before any router redirect, then boot PostHog (Studio only).
captureAttribution();
initAnalytics();

const theme = createTheme(studioTheme);

// Load Plus Jakarta Sans for Golden Hour display headings in the Studio (never loaded by shared apps).
loadFont('plus-jakarta');

// The brand's icon in the tab, for the Studio and admin pages only: shared apps keep their own.
const icon = document.createElement('link');
icon.rel = 'icon';
icon.type = 'image/svg+xml';
icon.href = iconUrl;
document.head.append(icon);

const queryClient = new QueryClient({
	defaultOptions: {
		queries: { staleTime: 15_000, retry: (n, e) => n < 2 && (e as { status?: number }).status === undefined },
	},
});

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');
createRoot(root).render(
	<StrictMode>
		<MantineProvider theme={theme} defaultColorScheme="auto">
			<Notifications position="bottom-right" />
			<QueryClientProvider client={queryClient}>
				<BrowserRouter>
					<App />
				</BrowserRouter>
			</QueryClientProvider>
		</MantineProvider>
	</StrictMode>,
);
