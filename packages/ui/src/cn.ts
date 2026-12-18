import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** Class names, with later Tailwind classes winning over earlier ones. */
export function cn(...values: ClassValue[]): string {
	return twMerge(clsx(values));
}
