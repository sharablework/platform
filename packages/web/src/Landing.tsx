/**
 * The landing page (§10.9 web start): what Sharable is, in one line, and a prompt to start from. While it is empty,
 * the prompt types out kinds of app Sharable builds well, so the page stays clean but still gives ideas. Typing an idea and
 * pressing Enter keeps it and asks for an account; once signed in, the assistant starts on it straight away. Log in
 * and Get started stay at the top right.
 */
import { Box, Button, Group, Stack, Text, Title } from '@mantine/core';
import { useReducedMotion } from '@mantine/hooks';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { SchemeLogo } from './brand/Logo.tsx';
import { PromptInput } from './PromptInput.tsx';
import { readPendingPrompt, savePendingPrompt } from './pending-prompt.ts';

/** The prompt's opening words; the ideas below are typed after them, one at a time, while the box is empty. */
const LEAD = 'Ask Sharable to build an app that ';
/** What Tab puts in the box: the idea being shown, said as the person would ask. */
const TAKEN = 'Build an app that ';

/** Kinds of app Sharable builds well, said as what the app does rather than who it is for. */
const IDEAS = [
	'routes expenses to a manager for approval',
	'lets clients book a time and sends them reminders',
	'turns our Salesforce pipeline into a live dashboard',
	'collects requests through a form and assigns them to the team',
	'tracks candidates and interview feedback',
	'keeps stock levels and flags what is running low',
	'plans projects on a board with owners and due dates',
];

const TYPE_MS = 45;
const ERASE_MS = 18;
const HOLD_MS = 2200;
const GAP_MS = 400;

/**
 * The placeholder, typing each idea after the lead, holding it, erasing it and moving on. Paused while `active` is
 * false (someone has typed). With reduced motion, each idea is shown whole and swapped every few seconds instead.
 */
function useTypedIdeas(active: boolean): { placeholder: string; idea: string } {
	const still = useReducedMotion();
	const [index, setIndex] = useState(0);
	const [shown, setShown] = useState(0);
	const [erasing, setErasing] = useState(false);
	const idea = IDEAS[index % IDEAS.length];

	useEffect(() => {
		if (!active) return;
		if (still) {
			const t = setTimeout(() => setIndex((i) => i + 1), HOLD_MS * 2);
			return () => clearTimeout(t);
		}
		let t: ReturnType<typeof setTimeout>;
		if (!erasing && shown < idea.length) t = setTimeout(() => setShown(shown + 1), TYPE_MS);
		else if (!erasing) t = setTimeout(() => setErasing(true), HOLD_MS);
		else if (shown > 0) t = setTimeout(() => setShown(shown - 1), ERASE_MS);
		else
			t = setTimeout(() => {
				setErasing(false);
				setIndex((i) => i + 1);
			}, GAP_MS);
		return () => clearTimeout(t);
	}, [active, still, erasing, shown, idea]);

	return { placeholder: LEAD + (still ? idea : idea.slice(0, shown)), idea };
}

export function Landing() {
	const navigate = useNavigate();
	const [idea, setIdea] = useState(() => readPendingPrompt() ?? '');
	const typed = useTypedIdeas(!idea);
	const start = () => {
		savePendingPrompt(idea);
		navigate('/sign-up');
	};
	return (
		<Box mih="100vh" style={{ display: 'flex', flexDirection: 'column', background: 'var(--sharable-canvas)' }}>
			<Group
				component="header"
				justify="space-between"
				wrap="nowrap"
				px={{ base: 'md', sm: 'xl' }}
				py="md"
				maw={1200}
				w="100%"
				mx="auto"
			>
				<Link to="/" aria-label="Sharable home" style={{ display: 'flex' }}>
					<SchemeLogo layout="inline" height={28} />
				</Link>
				<Group gap="sm" wrap="nowrap">
					<Button component={Link} to="/sign-in" variant="default" radius="xl">
						Log in
					</Button>
					<Button radius="xl" onClick={start}>
						Get started
					</Button>
				</Group>
			</Group>

			{/* The glow in an inset card with rounded corners, below the bar. */}
			<Stack
				component="main"
				className="sharable-hero sharable-hero-panel sharable-hero-alive sharable-hero-card"
				align="center"
				justify="center"
				gap="xl"
				px="md"
				pt={64}
				pb={96}
				style={{ flex: 1 }}
			>
				<Stack align="center" gap="sm" maw={760}>
					<Title
						order={1}
						ta="center"
						fz={{ base: 40, sm: 64 }}
						fw={800}
						lh={1.05}
						style={{ letterSpacing: '-0.035em' }}
					>
						Build it. Share it.
					</Title>
					<Text ta="center" fz={{ base: 'sm', sm: 'md' }} c="dimmed" maw={520}>
						Build apps, websites, and dashboards your team will love.
					</Text>
				</Stack>

				<PromptInput
					size="lg"
					maw={720}
					label="What do you want to build?"
					placeholder={typed.placeholder}
					// Tab takes the idea being typed out, whole, as the person would ask for it.
					tabFill={TAKEN + typed.idea}
					fontSize={17}
					hint={
						idea
							? "Press Enter to start. We'll keep your idea while you sign up."
							: 'Press Tab to use this idea, or type your own.'
					}
					submitLabel="Start building"
					autoFocus
					value={idea}
					onChange={setIdea}
					onSubmit={start}
				/>
			</Stack>
		</Box>
	);
}
